import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { verifyOfflineRecovery } from "@duraxis/core";
import { loadConfig } from "../../config.js";
import { runCLI } from "../../cli.js";
import { administerOwnership } from "../../commands/ownership.command.js";
import { parseCommand } from "../../registry/argument-parser.js";
import { ownershipFailure } from "../../commands/ownership-error.js";

vi.mock("../../config.js", () => ({ loadConfig: vi.fn() }));
vi.mock("@duraxis/core", async (original) => ({
  ...(await original<typeof import("@duraxis/core")>()),
  verifyOfflineRecovery: vi.fn(async () => {}),
}));
const roots: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const args = [
  "ownership:recover",
  "--expected-version",
  '"observed"',
  "--confirm-offline",
  "--yes",
];

async function fixture(signal: "SIGINT" | "SIGTERM", stage: string, cleanup = false) {
  const root = await mkdtemp(join(tmpdir(), "duraxis-cancel-"));
  roots.push(root);
  const path = join(root, "duraxis.config.mjs");
  await writeFile(
    path,
    'import { S3StorageDriver } from "@duraxis/storage-s3"; export default { driver: () => new S3StorageDriver({}) };',
  );
  const unknown = Object.assign(new Error("credential secret signed-url"), {
    code: "OUTCOME_UNKNOWN",
  });
  const closeFailure = new Error("secret cleanup details");
  const publish = vi.fn();
  const storage = {
    capabilities: { costProfile: "s3" },
    ownershipRecovery: () => admin,
    close: async () => {},
  };
  const admin = {
    inspect: async () => {
      if (stage === "before") process.emit(signal);
      return { state: "active", namespace: "test/", version: '"observed"' };
    },
    recover: vi.fn(async (options) => {
      await options.validate(storage);
      publish();
      process.emit(signal);
      if (stage === "unknown") throw unknown;
    }),
    close: vi.fn(async () => {
      if (cleanup) throw closeFailure;
    }),
  };
  vi.mocked(loadConfig).mockResolvedValue({
    root,
    path,
    config: { createDatabase: vi.fn(), createStorage: async () => storage as never },
  });
  vi.mocked(verifyOfflineRecovery).mockImplementation(async () => {
    if (stage === "validation") process.emit(signal);
  });
  return { root, admin, publish, unknown, closeFailure };
}

it.each(["SIGINT", "SIGTERM"] as const)(
  "preserves publication outcome under %s at every cancellation boundary",
  async (signal) => {
    for (const stage of ["before", "validation", "unknown", "success"]) {
      const { root, publish, admin } = await fixture(signal, stage);
      const errors: string[] = [],
        output: string[] = [];
      const code = await runCLI([...args, "--json"], {
        cwd: root,
        error: (value) => errors.push(value),
        out: (value) => output.push(value),
      });
      expect(code).toBe(stage === "success" ? 0 : 1);
      if (stage === "success") expect(JSON.parse(output[0]!).recovered).toBe(true);
      else
        expect(JSON.parse(errors[0]!).error.code).toBe(
          stage === "unknown" ? "OUTCOME_UNKNOWN" : "CANCELLED",
        );
      expect(publish).toHaveBeenCalledTimes(["unknown", "success"].includes(stage) ? 1 : 0);
      expect(admin.recover.mock.calls.length).toBeLessThanOrEqual(1);
      expect(errors.join()).not.toContain("secret");
    }
  },
);

it.each(["SIGINT", "SIGTERM"] as const)(
  "reports cleanup and unknown outcomes together despite %s",
  async (signal) => {
    for (const json of [true, false]) {
      const { root } = await fixture(signal, "unknown", true);
      const errors: string[] = [];
      expect(
        await runCLI([...args, ...(json ? ["--json"] : [])], {
          cwd: root,
          error: (value) => errors.push(value),
        }),
      ).toBe(1);
      const message = json ? JSON.parse(errors[0]!).error.message : errors[0];
      if (json) expect(JSON.parse(errors[0]!).error.code).toBe("CLEANUP_FAILED");
      expect(message).toContain("mutation outcome remains unknown");
      expect(errors.join()).not.toContain("secret");
    }
  },
);

it("preserves both original causes when administration and cleanup fail", async () => {
  const { root, unknown, closeFailure } = await fixture("SIGINT", "unknown", true);
  // Direct administration has no CLI signal handler; use the supplied AbortSignal instead.
  const controller = new AbortController();
  const handler = () => controller.abort();
  process.once("SIGINT", handler);
  try {
    await administerOwnership(parseCommand(args), { cwd: root, signal: controller.signal });
    expect.unreachable();
  } catch (cause) {
    expect(cause).toMatchObject({ code: "CLEANUP_FAILED" });
    expect((cause as Error).cause).toBeInstanceOf(AggregateError);
    expect(((cause as Error).cause as AggregateError).errors).toEqual([unknown, closeFailure]);
  } finally {
    process.removeListener("SIGINT", handler);
  }
});

it("keeps critical outcomes visible through deep and cyclic error causes", () => {
  const unknown = Object.assign(new Error("sensitive provider data"), { code: "OUTCOME_UNKNOWN" });
  let cause: Error = unknown;
  for (let depth = 0; depth < 64; depth++) cause = new Error("nested secret", { cause });
  Object.assign(unknown, { cause });
  expect(ownershipFailure(cause, true)).toMatchObject({ code: "OUTCOME_UNKNOWN" });
  const cleanup = Object.assign(new AggregateError([cause, new Error("secret cleanup")]), {
    code: "CLEANUP_FAILED",
  });
  expect(ownershipFailure(cleanup, true)).toMatchObject({ code: "CLEANUP_FAILED" });
  expect(ownershipFailure(cleanup, true).message).toContain("mutation outcome remains unknown");
});

it.each([
  "INVALID_KEY",
  "UNKNOWN",
  "OWNERSHIP_CONFLICT",
  "RESOURCE_LIMIT",
  "ACCESS_DENIED",
  "CORRUPTION",
  "CLOSED",
  "TIMEOUT",
  "UNAVAILABLE",
])("retains recognized storage code %s below cancellation", (code) => {
  const cause = Object.assign(new Error("sensitive SDK message"), { code });
  expect(ownershipFailure(cause, false).code).toBe(code);
  expect(ownershipFailure(cause, true).code).toBe("CANCELLED");
  expect(ownershipFailure(cause, false).message).not.toContain("sensitive");
});
