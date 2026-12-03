import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

for (const file of await readdir(new URL("../.github/workflows/", import.meta.url))) {
  if (!/\.ya?ml$/.test(file)) continue;
  const content = await readFile(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
  for (const match of content.matchAll(/uses:\s*([^\s#]+)/g)) {
    if (match[1].startsWith("./")) continue;
    assert.match(match[1], /@[0-9a-f]{40}$/, `${file}: action must be pinned by commit`);
  }
  assert.doesNotMatch(
    content,
    /(?:NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN)\s*:/,
    `${file}: publication must use trusted publishing`,
  );
  assert.doesNotMatch(
    content,
    /pull_request_target\s*:/,
    `${file}: untrusted PR code must not execute in a privileged workflow`,
  );
}
const release = await readFile(
  new URL("../.github/workflows/publish.yml", import.meta.url),
  "utf8",
);
assert.match(release, /environment: npm/);
assert.match(release, /id-token: write/);
assert.match(release, /permissions:\s*\n\s*contents: read/);
assert.match(release, /pnpm install --frozen-lockfile/);
assert.match(release, /pnpm validate:release/);
console.log(
  "Pinned actions, frozen installs and credential-free release policy passed. Remote environment approvals and npm trusted-publisher configuration require administrator verification.",
);
