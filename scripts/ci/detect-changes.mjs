import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readFileSync, appendFileSync } from "node:fs";
import {
  embeddedExamples,
  readmeFiles,
  registeredExampleSources,
} from "../docs/example-sources.mjs";
const documentationPath =
  /^(?:(?:README|CONTRIBUTING|GOVERNANCE|SECURITY|SUPPORT|CODE_OF_CONDUCT)\.md|\.github\/PULL_REQUEST_TEMPLATE\.md|docs\/.*\.md|benchmarks\/.*\.md|packages\/[^/]+\/(?:README|CHANGELOG)\.md)$/;
const exampleSources = new Set(registeredExampleSources);
const exampleDocuments = new Set([
  ...readmeFiles,
  ...embeddedExamples.map(({ document }) => document),
]);
const documentationExamplePath = (file) =>
  exampleSources.has(file) || /^docs\/examples\/.*\.ts$/.test(file);
const documentationOnlyPath = (file) =>
  documentationPath.test(file) || documentationExamplePath(file);
export function validationPlan(files, eventName) {
  const classification = classify(files);
  return {
    classification,
    functional: eventName !== "pull_request" || classification !== "documentation-only",
    docsExamples: files.some(
      (file) => documentationExamplePath(file) || exampleDocuments.has(file),
    ),
    physicalCompatibility: requiresPhysicalCompatibility(files, eventName),
  };
}
export function requiresPhysicalCompatibility(files, eventName) {
  if (eventName !== "pull_request" || files.length === 0) return true;
  return files.some(
    (file) =>
      /^(?:packages\/[^/]+\/(?:src\/|package\.json|vite\.config\.|vitest\.config\.|tsconfig)|(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|vite\.config\.|vitest\.config\.|\.node-version)|\.github\/workflows\/|scripts\/(?:ci|qualification|packaging)\/)/.test(
        file,
      ) ||
      (!documentationOnlyPath(file) && !exampleDocuments.has(file)),
  );
}
export function categories(files) {
  const rules = [
    ["benchmark-documentation", /^benchmarks\/.*\.md$/],
    ["documentation", documentationPath],
    ["documentation-examples", documentationExamplePath],
    ["tests", /(?:\.spec\.ts$|\.test\.(?:ts|mjs)$|__test__)/],
    ["dependencies", /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/],
    ["changesets-versioning", /^\.changeset\//],
    ["workflows", /^\.github\//],
    ["security-release", /^scripts\/(?:ci\/|.*(?:security|secrets|release|packages))/],
    ["build", /(?:tsconfig|vite|vitest|\.node-version)/],
    ["runtime", /^packages\/[^/]+\/src\//],
  ];
  const matches = (matcher, file) =>
    typeof matcher === "function" ? matcher(file) : matcher.test(file);
  return [
    ...new Set(
      files.map((file) => rules.find(([, matcher]) => matches(matcher, file))?.[0] ?? "unknown"),
    ),
  ];
}
export function classify(files) {
  return files.length > 0 && files.every(documentationOnlyPath)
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
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const files = changedFiles(event, process.env.GITHUB_EVENT_NAME);
  const { classification, functional, docsExamples, physicalCompatibility } = validationPlan(
    files,
    process.env.GITHUB_EVENT_NAME,
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `functional=${functional}\nclassification=${classification}\ndocs_examples=${docsExamples}\nphysical_compatibility=${physicalCompatibility}\n`,
    );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Changed files: ${files.length}; classification: ${classification}; docs examples: ${docsExamples}; physical compatibility: ${physicalCompatibility}; categories: ${categories(files).join(", ") || "unknown"}. Missing/ambiguous ranges require comprehensive validation.\n`,
    );
}
