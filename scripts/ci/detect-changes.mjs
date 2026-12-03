import { execFileSync } from "node:child_process";
import { readFileSync, appendFileSync } from "node:fs";
export function categories(files) {
  const rules = [
    ["benchmark-documentation", /^benchmarks\/.*\.md$/],
    ["documentation", /^(README\.md|docs\/.*\.md|packages\/[^/]+\/(README|CHANGELOG)\.md)$/],
    ["tests", /(?:\.spec\.ts$|\.test\.(?:ts|mjs)$|__test__)/],
    ["dependencies", /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/],
    ["changesets-versioning", /^\.changeset\//],
    ["workflows", /^\.github\//],
    ["security-release", /^scripts\/(?:ci\/|.*(?:security|secrets|release|packages))/],
    ["build", /(?:tsconfig|vite|vitest|\.node-version)/],
    ["runtime", /^packages\/[^/]+\/src\//],
  ];
  return [
    ...new Set(
      files.map((file) => rules.find(([, pattern]) => pattern.test(file))?.[0] ?? "unknown"),
    ),
  ];
}
export function classify(files) {
  return files.length > 0 &&
    files.every(
      (f) =>
        /^(?:README\.md|docs\/.*\.md|benchmarks\/.*\.md|packages\/[^/]+\/(?:README|CHANGELOG)\.md)$/.test(
          f,
        ) && !f.startsWith(".changeset/"),
    )
    ? "documentation-only"
    : "comprehensive";
}
export function changedFiles(
  event,
  name,
  git = (...args) => execFileSync("git", args, { encoding: "utf8" }),
) {
  const base = name === "pull_request" ? event.pull_request?.base?.sha : event.before;
  if (!/^[a-f0-9]{40}$/.test(base ?? "") || /^0+$/.test(base)) return [];
  try {
    const start = name === "pull_request" ? git("merge-base", base, "HEAD").trim() : base;
    return git("diff", "--name-only", "--no-renames", "-z", start, "HEAD")
      .split("\0")
      .filter(Boolean);
  } catch {
    return [];
  }
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const files = changedFiles(event, process.env.GITHUB_EVENT_NAME);
  const classification = classify(files);
  const functional = classification !== "documentation-only";
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `functional=${functional}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Changed files: ${files.length}; classification: ${classification}; categories: ${categories(files).join(", ") || "unknown"}. Missing/ambiguous ranges require comprehensive validation.\n`,
    );
}
