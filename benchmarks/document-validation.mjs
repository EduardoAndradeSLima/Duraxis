import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const iterations = Number(process.env.BENCH_ITERATIONS ?? 200);
const repeats = Number(process.env.BENCH_REPEATS ?? 5);
if (![iterations, repeats].every((value) => Number.isSafeInteger(value) && value > 0))
  throw new Error("Invalid benchmark parameters");

const implementations = [
  ...(process.env.BASELINE_CORE_PATH
    ? [["baseline", await import(pathToFileURL(resolve(process.env.BASELINE_CORE_PATH)).href)]]
    : []),
  ["current", await import("../packages/core/dist/index.js")],
];
const payload = { text: "x".repeat(32 * 1024), values: Array.from({ length: 128 }, (_, i) => i) };
const cases = [
  ["small-scalars", { label: "example", count: 1, enabled: true }],
  ["declared-json-32k", { data: payload }],
  ["additional-json-32k", { extra: payload }],
];

for (const [name, input] of cases) {
  for (const [implementation, core] of implementations) {
    const schema = core.normalizeCollection({
      name: "benchmark",
      fields: { id: { type: "number", primary: true }, data: { type: "json" } },
      allowAdditionalFields: true,
      indexes: [],
    });
    const run = () => core.encodeDocument(core.validateDocument(schema, input)).byteLength;
    for (let i = 0; i < Math.max(1000, iterations); i++) run();
    const samples = [];
    let encodedBytes = 0;
    for (let sample = 0; sample < repeats; sample++) {
      globalThis.gc?.();
      const started = performance.now();
      for (let i = 0; i < iterations; i++) encodedBytes = run();
      samples.push((performance.now() - started) / iterations);
    }
    samples.sort((a, b) => a - b);
    const p50Ms = samples[Math.floor(samples.length / 2)];
    console.log(
      JSON.stringify({
        workload: name,
        implementation,
        iterations,
        repeats,
        warmup: Math.max(1000, iterations),
        encodedBytes,
        p50Ms,
        throughputDocumentsPerSecond: 1000 / p50Ms,
      }),
    );
  }
}
