import { appendFileSync } from "node:fs";
export function evaluate(jobs) {
  const docs = jobs.changes?.result === "success" && jobs.changes.outputs?.functional === "false";
  const required = ["changes", "validate", "compatibility", "quality-security"];
  return required.every(
    (name) =>
      jobs[name]?.result === "success" ||
      (docs && ["validate", "compatibility"].includes(name) && jobs[name]?.result === "skipped"),
  );
}
if (process.env.RESULTS) {
  const jobs = JSON.parse(process.env.RESULTS);
  const success = evaluate(jobs);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `CI gate: ${success ? "passed" : "failed"}\n${Object.entries(jobs)
      .map(([name, job]) => `${name}: ${job.result}`)
      .join(
        "\n",
      )}\nIntentional functional skips permitted only for classified documentation changes.\n`,
  );
  if (!success) process.exitCode = 1;
}
