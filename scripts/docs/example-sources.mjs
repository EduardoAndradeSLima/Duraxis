import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
export const exampleNames = [
  "readme-core",
  "core",
  "apse",
  "standalone",
  "nestjs",
  "disk",
  "migration",
  "rest-api",
  "workspace",
  "reservations",
  "analytics",
  "nestjs-http",
];
const runnableCatalog = exampleNames.map((name) => ({
  id: name,
  source: `docs/examples/${name}.ts`,
  kind: "runnable",
}));
const auxiliaryCatalog = [
  { id: "s3-config", source: "docs/examples/s3-config.ts", kind: "compile-only" },
  { id: "nestjs-server", source: "docs/examples/nestjs-server.ts", kind: "compile-only" },
  { id: "cli-init", source: "packages/cli/src/registry/command-registry.ts", kind: "cli-smoke" },
];
function markdownPaths(root, directory) {
  const entries = readdirSync(join(root, directory), { withFileTypes: true });
  // Keep the example manifest independent of filesystem enumeration order.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries.flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory()
      ? markdownPaths(root, path)
      : entry.name.endsWith(".md")
        ? [path]
        : [];
  });
}
export function getExampleCatalog(root = process.cwd()) {
  const rendered = ["README.md", ...markdownPaths(root, "docs")];
  const excerpts = [];
  for (const document of rendered) {
    const text = readFileSync(join(root, document), "utf8");
    let number = 0;
    for (const match of text.matchAll(/^```([^\n]*)\n([\s\S]*?)^```/gm)) {
      const before = text.slice(0, match.index);
      if (/<!--[\t ]*docs-example:[\t ]*[a-z0-9-]+[\t ]*-->[\t ]*\n$/.test(before)) continue;
      excerpts.push({
        id: `excerpt-${document.replace(/[^a-z0-9-]+/gi, "-")}-${number++}`,
        source: document,
        kind: "excerpt",
        language: match[1].trim() || "text",
      });
    }
  }
  return [...runnableCatalog, ...auxiliaryCatalog, ...excerpts];
}
export const embeddedExamples = [
  { id: "readme-core", document: "README.md", source: "docs/examples/readme-core.ts" },
  { id: "core", document: "docs/getting-started/quick-start.md", source: "docs/examples/core.ts" },
  {
    id: "standalone",
    document: "docs/getting-started/standalone.md",
    source: "docs/examples/standalone.ts",
  },
  { id: "nestjs", document: "docs/getting-started/nestjs.md", source: "docs/examples/nestjs.ts" },
];
export const registeredExampleSources = [
  ...runnableCatalog.map(({ source }) => source),
  ...auxiliaryCatalog.filter(({ kind }) => kind === "compile-only").map(({ source }) => source),
  "docs/examples/workspace-model.ts",
  ...[
    "user.ts",
    "duraxis.config.ts",
    "users.service.ts",
    "users.controller.ts",
    "app.module.ts",
  ].map((name) => `docs/examples/nestjs-http-app/${name}`),
  "scripts/fixtures/migration-smoke.mjs",
  "scripts/fixtures/typescript-loader-smoke.mjs",
];
export const readmeFiles = [
  "README.md",
  ...[
    "core",
    "orm",
    "nestjs",
    "migrations",
    "cli",
    "storage",
    "storage-memory",
    "storage-disk",
    "storage-s3",
  ].map((n) => `packages/${n}/README.md`),
];
export function exampleFingerprints(root = process.cwd()) {
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  const fingerprints = {};
  for (const name of exampleNames)
    fingerprints[`docs/examples/${name}.ts`] = hash(
      readFileSync(`${root}/docs/examples/${name}.ts`, "utf8"),
    );
  fingerprints["docs/examples/nestjs-server.ts"] = hash(
    readFileSync(`${root}/docs/examples/nestjs-server.ts`, "utf8"),
  );
  fingerprints["docs/examples/s3-config.ts"] = hash(
    readFileSync(`${root}/docs/examples/s3-config.ts`, "utf8"),
  );
  fingerprints["docs/examples/workspace-model.ts"] = hash(
    readFileSync(`${root}/docs/examples/workspace-model.ts`, "utf8"),
  );
  for (const name of [
    "user.ts",
    "duraxis.config.ts",
    "users.service.ts",
    "users.controller.ts",
    "app.module.ts",
  ]) {
    const path = `docs/examples/nestjs-http-app/${name}`;
    fingerprints[path] = hash(readFileSync(`${root}/${path}`, "utf8"));
  }
  for (const path of [
    "scripts/fixtures/migration-smoke.mjs",
    "scripts/fixtures/typescript-loader-smoke.mjs",
  ])
    fingerprints[path] = hash(readFileSync(`${root}/${path}`, "utf8"));
  for (const file of readmeFiles) {
    let index = 0;
    for (const match of readFileSync(`${root}/${file}`, "utf8").matchAll(
      /^```(?:ts|typescript)\s*\n([\s\S]*?)^```/gm,
    ))
      if (/^import /m.test(match[1]))
        fingerprints[`${file}#complete-example-${index++}`] = hash(match[1]);
  }
  for (const { id, document, source } of embeddedExamples) {
    const documentText = readFileSync(`${root}/${document}`, "utf8");
    const snippet = documentText.match(
      new RegExp(
        `<!-- docs-example: ${id} -->\\s*\\n\\x60\\x60\\x60(?:ts|typescript)\\s*\\n([\\s\\S]*?)^\\x60\\x60\\x60`,
        "m",
      ),
    )?.[1];
    if (snippet === undefined) throw Error(`Missing embedded example in ${document}`);
    fingerprints[`${document}#embedded-example`] = hash(snippet);
    fingerprints[`${document}#canonical:${source}`] = hash(
      readFileSync(`${root}/${source}`, "utf8"),
    );
  }
  return fingerprints;
}
