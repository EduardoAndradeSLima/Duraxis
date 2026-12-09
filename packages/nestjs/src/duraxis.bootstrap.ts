import { AsyncLocalStorage } from "node:async_hooks";
import type { DuraxisNestConnection } from "./duraxis.connection.js";

interface BootstrapScope {
  failed: boolean;
  active: boolean;
  failure?: unknown;
  readonly pending: Set<Promise<void>>;
  readonly connections: Set<DuraxisNestConnection>;
  readonly failures: unknown[];
}
const bootstrap = new AsyncLocalStorage<BootstrapScope>();

/** Register initialization and cleanup in the originating bootstrap scope. */
export function trackBootstrapConnection(
  creation: Promise<DuraxisNestConnection>,
): Promise<DuraxisNestConnection> {
  const scope = bootstrap.getStore();
  if (!scope) return creation;
  const tracked = creation.then(
    async (connection) => {
      if (scope.failed) {
        try {
          await connection.close();
        } catch (error) {
          if (scope.active) scope.failures.push(error);
          throw error;
        }
        throw new Error("Duraxis bootstrap already failed");
      }
      if (scope.active) scope.connections.add(connection);
      return connection;
    },
    (error) => {
      if (scope.active && error !== scope.failure) scope.failures.push(error);
      throw error;
    },
  );
  // Track settlement, including late cleanup, without creating a secondary rejection.
  const settled = tracked.then(
    () => {},
    () => {},
  );
  scope.pending.add(settled);
  void settled.then(() => {
    scope.pending.delete(settled);
  });
  return tracked;
}

/** Wrap NestFactory.create/init/listen with abortOnError:false to clean up failed bootstraps. */
export function withDuraxisBootstrap<T>(callback: () => Promise<T>): Promise<T> {
  return bootstrap.run(
    { failed: false, active: true, pending: new Set(), connections: new Set(), failures: [] },
    async () => {
      const scope = bootstrap.getStore()!;
      try {
        const result = await callback();
        while (scope.pending.size) await Promise.all([...scope.pending]);
        if (scope.failures.length) throw scope.failures[0];
        return result;
      } catch (cause) {
        scope.failed = true;
        scope.failure = cause;
        const connections = [...scope.connections];
        scope.connections.clear();
        // Close ready connections immediately; a slower provider must not delay their cleanup.
        await Promise.all(
          connections.map(async (connection) => {
            try {
              await connection.close();
            } catch (error) {
              scope.failures.push(error);
            }
          }),
        );
        while (scope.pending.size) await Promise.all([...scope.pending]);
        const failures = [...new Set(scope.failures.filter((error) => error !== cause))];
        if (failures.length)
          throw new AggregateError(
            [cause, ...failures],
            "Nest bootstrap and Duraxis cleanup failed",
          );
        throw cause;
      } finally {
        scope.active = false;
        scope.failure = undefined;
        scope.connections.clear();
        scope.failures.length = 0;
      }
    },
  );
}
