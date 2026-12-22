import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { summarizeCampaign } from "./qualify-apse-maintenance.mjs";

const input = resolve(process.argv[2] ?? "benchmarks/results/apse-maintenance-campaign.json"),
  output = resolve(process.argv[3] ?? input.replace(/\.json$/, ".summary.json")),
  report = JSON.parse(await readFile(input, "utf8")),
  summary = summarizeCampaign(report);
await writeFile(output, JSON.stringify(summary, null, 2) + "\n");
console.log(
  `Wrote ${output}; qualified=${summary.qualified}; open errors=${summary.errors.length}`,
);
if (!summary.qualified) process.exitCode = 2;
