import { performance } from "node:perf_hooks";
import {
  DuraxisDatabase,
  TransactionConflictError,
  TransactionConcurrency,
} from "../../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../../packages/storage-memory/dist/index.js";

const rounds = Number(process.argv[2] ?? 50);
const clients = Number(process.argv[3] ?? 4);
const concurrency = process.argv[4] ?? TransactionConcurrency.OPTIMISTIC;
if (!Object.values(TransactionConcurrency).includes(concurrency))
  throw new Error("Expected optimistic or pessimistic_write");
if (
  !Number.isSafeInteger(rounds) ||
  rounds < 1 ||
  rounds > 10000 ||
  !Number.isSafeInteger(clients) ||
  clients < 2 ||
  clients > 32
)
  throw new Error("Expected rounds 1..10000 and clients 2..32");

for (const workload of ["independent", "contended"]) {
  const storage = new MemoryStorageDriver();
  const databases = Array.from({ length: clients }, () => new DuraxisDatabase({ storage }));
  const latency = [];
  let committed = 0;
  let conflicts = 0;
  const cpu = process.cpuUsage();
  const started = performance.now();
  try {
    await databases[0].defineCollection({
      name: "accounts",
      fields: {
        id: { type: "number", primary: true },
        balance: { type: "number", required: true },
      },
      indexes: [],
    });
    await databases[0].transaction(async (tx) => {
      for (let id = 0; id < clients; id++) await tx.insertDocument("accounts", { id, balance: 0 });
    });
    for (let round = 0; round < rounds; round++) {
      let arrived = 0;
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      await Promise.all(
        databases.map(async (database, index) => {
          const start = performance.now();
          try {
            await database.transaction(
              async (tx) => {
                const id = workload === "independent" ? index : 0;
                const record = await tx.getDocument("accounts", id);
                if (concurrency === TransactionConcurrency.OPTIMISTIC) {
                  if (++arrived === clients) release();
                  await gate;
                }
                await tx.updateDocument("accounts", id, { balance: record.balance + 1 });
              },
              { concurrency },
            );
            committed++;
          } catch (error) {
            if (!(error instanceof TransactionConflictError)) throw error;
            conflicts++;
          } finally {
            latency.push(performance.now() - start);
          }
        }),
      );
    }
    let balance = 0;
    for (let id = 0; id < clients; id++)
      balance += (await databases[0].getDocument("accounts", id)).balance;
    if (balance !== committed) throw new Error("Committed updates were lost");
    await databases[0].verifyIntegrity();
    latency.sort((a, b) => a - b);
    const percentile = (p) =>
      latency[Math.min(latency.length - 1, Math.ceil(latency.length * p) - 1)];
    const elapsedMs = performance.now() - started;
    console.log(
      JSON.stringify({
        protocol: `current ${concurrency}`,
        driver: "memory",
        workload,
        clients,
        rounds,
        committed,
        conflicts,
        elapsedMs,
        commitsPerSecond: (committed * 1000) / elapsedMs,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        cpu: process.cpuUsage(cpu),
        memory: process.memoryUsage(),
        storage: storage.getMetrics?.(),
      }),
    );
  } finally {
    await Promise.all(databases.map((database) => database.close()));
  }
}
