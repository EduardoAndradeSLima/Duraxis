import { readFile, writeFile, unlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

const require = createRequire(new URL("../../packages/cli/package.json", import.meta.url));
if (process.argv[2] !== "--child") {
  const cases = [];
  for (const rows of [100, 1000])
    for (const concurrency of [1, 4]) {
      cases.push(
        JSON.parse(
          execFileSync(
            process.execPath,
            ["--expose-gc", import.meta.filename, "--child", String(rows), String(concurrency)],
            { encoding: "utf8", maxBuffer: 1024 * 1024 },
          ),
        ),
      );
    }
  const report = {
    node: process.version,
    platform: process.platform,
    sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0,
    method:
      "Fresh process per case; one indexed Core transaction, 4 KiB JSON field per row; fake conditional S3 with 1 ms latency per GET. Entire physical + Core + second-inventory verification. Baseline differs only in physical worker count. RSS sampled every 2 ms and at read admission. No external S3 or production-capacity claim; one sample per case, no confidence interval.",
    cases,
  };
  const path = resolve("benchmarks/results/offline-ownership-recovery.json");
  await writeFile(path, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} else {
  const rows = Number(process.argv[3]),
    concurrency = Number(process.argv[4]);
  const token = randomUUID();
  const directory = resolve("packages/storage-s3/dist");
  const variant = `${directory}/recovery-bench-${token}.mjs`;
  const transport = `${directory}/transport-bench-${token}.mjs`;
  try {
    const source = await readFile(`${directory}/index.js`, "utf8");
    if ((source.match(/maxConcurrentReads: 4/g) ?? []).length !== 1)
      throw new Error(
        "Build the current S3 driver before benchmarking; expected one recovery worker constant",
      );
    await writeFile(
      variant,
      source.replace("maxConcurrentReads: 4", `maxConcurrentReads: ${concurrency}`),
    );
    const ts = require("typescript");
    await writeFile(
      transport,
      ts.transpileModule(
        await readFile("packages/storage-s3/src/__test__/driver/fake-s3.transport.ts", "utf8"),
        { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } },
      ).outputText,
    );
    const { FakeS3Transport } = await import(pathToFileURL(transport));
    const sdk = createRequire(pathToFileURL(variant))("@aws-sdk/client-s3");
    const { S3StorageDriver, S3OwnershipRecovery } = await import(pathToFileURL(variant));
    const { DuraxisDatabase, verifyOfflineRecovery } = await import(
      new URL("../../packages/core/dist/index.js", import.meta.url)
    );
    const service = new FakeS3Transport();
    sdk.S3Client.prototype.send = async function (command) {
      requests++;
      const read = command instanceof sdk.GetObjectCommand;
      if (read) {
        active++;
        peakReads = Math.max(peakReads, active);
        sample();
      }
      try {
        if (measure && read) await new Promise((done) => setTimeout(done, 1));
        return await service.send(command);
      } finally {
        if (read) active--;
      }
    };
    let requests = 0,
      active = 0,
      peakReads = 0,
      peakRss = 0,
      measure = false;
    const sample = () => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    };
    const options = {
      bucket: "benchmark",
      prefix: "same",
      client: {
        region: "us-east-1",
        maxAttempts: 1,
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      },
    };
    const db = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
    await db.defineCollection({
      name: "records",
      fields: { id: { type: "number", primary: true }, text: { type: "string" } },
      indexes: [{ name: "by_id", field: "id", unique: false }],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < rows; id++)
        await tx.insertDocument("records", { id, text: "x".repeat(4096) });
    });
    await db.close({ closeStorage: true });
    const admin = new S3OwnershipRecovery(options);
    const observed = await admin.inspect();
    global.gc();
    requests = 0;
    active = 0;
    peakReads = 0;
    const baselineRss = process.memoryUsage().rss;
    peakRss = baselineRss;
    measure = true;
    const sampler = setInterval(sample, 2);
    const start = performance.now();
    try {
      await admin.validate({ expectedVersion: observed.version, validate: verifyOfflineRecovery });
    } finally {
      clearInterval(sampler);
      sample();
      await admin.close();
    }
    console.log(
      JSON.stringify({
        rows,
        payloadBytes: 4096,
        physicalObjects: service.entries.size - 1,
        concurrency,
        elapsedMs: performance.now() - start,
        storageRequests: requests,
        maximumInFlightReads: peakReads,
        baselineRssBytes: baselineRss,
        peakRssBytes: peakRss,
        peakRssIncreaseBytes: peakRss - baselineRss,
      }),
    );
  } finally {
    await Promise.all(
      [variant, transport].map((path) =>
        unlink(path).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        }),
      ),
    );
  }
}
