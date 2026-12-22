import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";

const artifacts = [
  {
    name: "Core 1.1.2",
    url: "https://registry.npmjs.org/@duraxis/core/-/core-1.1.2.tgz",
    integrity:
      "9iAJt1xbr2oecK2Xe1oYjQaBjpXNlOc1d/MTRq46ZmCE+a6SNOQAanq/hDUsyGOJQFV/LW6w4Lb0w5KgqjWM9A==",
    archive: "core-1.1.2.tgz",
    target: "package",
  },
  {
    name: "Storage 1.1.0",
    url: "https://registry.npmjs.org/@duraxis/storage/-/storage-1.1.0.tgz",
    integrity:
      "9A8vYEAj8mVQvBYzk5BfUZHQcCquBo2noNjcUb/h6P+SMpl9sOWpG3NoLWywdRSHHQiFfEM+JFoSbTGmlc+FfQ==",
    archive: "storage-1.1.0.tgz",
    target: "package/node_modules/@duraxis/storage",
  },
];
const root = resolve(import.meta.dirname, "../..");
const destination = resolve(process.argv[2] ?? `${root}/.cache/compatibility/core-1.1.2`);
mkdirSync(destination, { recursive: true });
rmSync(join(destination, "package"), { recursive: true, force: true });
for (const artifact of artifacts) {
  const response = await fetch(artifact.url);
  if (!response.ok) throw new Error(`${artifact.name} download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha512").update(archive).digest("base64");
  assert.equal(actual, artifact.integrity, `${artifact.name} tarball integrity changed`);
  const tarball = resolve(destination, artifact.archive);
  writeFileSync(tarball, archive);
  const extraction = resolve(destination, `.extract-${artifact.name.replaceAll(" ", "-")}`);
  rmSync(extraction, { recursive: true, force: true });
  mkdirSync(extraction, { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "-C", extraction]);
  const target = resolve(destination, artifact.target);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(join(extraction, "package"), target);
  rmSync(extraction, { recursive: true, force: true });
  console.log(`Verified ${artifact.url} (${artifact.integrity})`);
}
console.log(
  `Provisioned historical admission runtime at ${resolve(destination, "package/dist/index.js")}`,
);
