import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const exampleNames = [
  "core",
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
  return fingerprints;
}
