import { exampleFingerprints } from "./example-sources.mjs";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { documents, validateDocumentFiles } from "./metadata.mjs";
import { derived } from "./catalog.mjs";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
export function validateMetadata(records, schema, packages) {
  const ids = new Set(),
    slugs = new Set();
  function check(value, rule, label) {
    if (rule.type === "object") {
      assert.ok(value && typeof value === "object" && !Array.isArray(value), label);
      for (const key of rule.required ?? [])
        assert.ok(Object.hasOwn(value, key), `${label}: missing ${key}`);
      for (const [key, item] of Object.entries(value)) {
        assert.ok(
          rule.properties[key] || rule.additionalProperties !== false,
          `${label}: unknown ${key}`,
        );
        if (rule.properties[key]) check(item, rule.properties[key], `${label}.${key}`);
      }
    } else if (rule.type === "array") {
      assert.ok(Array.isArray(value), label);
      assert.ok(value.length >= (rule.minItems ?? 0), label);
      if (rule.uniqueItems) assert.equal(new Set(value).size, value.length, label);
      for (const item of value) check(item, rule.items, label);
    } else if (rule.type === "integer")
      assert.ok(
        Number.isSafeInteger(value) && value >= (rule.minimum ?? Number.MIN_SAFE_INTEGER),
        label,
      );
    else if (rule.type === "string") {
      assert.equal(typeof value, "string", label);
      assert.ok(value.length >= (rule.minLength ?? 0), label);
      if (rule.pattern) assert.match(value, new RegExp(rule.pattern), label);
    }
    if (rule.enum) assert.ok(rule.enum.includes(value), `${label}: invalid value`);
  }
  for (const { path, ...record } of records) {
    check(record, schema, path);
    assert.ok(!ids.has(record.id), `Duplicate ID: ${record.id}`);
    ids.add(record.id);
    assert.ok(!slugs.has(record.slug), `Duplicate slug: ${record.slug}`);
    slugs.add(record.slug);
    for (const name of record.packages)
      assert.ok(packages.has(name), `${path}: unknown package ${name}`);
  }
  for (const record of records)
    for (const id of [...record.related, ...record.prerequisites, ...record.nextSteps])
      assert.ok(ids.has(id), `${record.id}: unknown related ID ${id}`);
  return ids;
}
export function validateNavigation(nav, records) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const expected = [
    "getting-started",
    "fundamentals",
    "orm",
    "queries",
    "transactions",
    "storage",
    "migrations",
    "cli",
    "integrations",
    "guides",
    "operations",
    "architecture",
    "reference",
    "product",
    "performance",
    "contributing",
    "decisions",
    "engineering-reports",
  ];
  assert.deepEqual(
    nav.documentation.map((group) => group.category),
    expected.filter((category) =>
      records.some(
        (record) =>
          record.path.startsWith("docs/") &&
          record.category === category &&
          record.visibility === "public" &&
          !["historical", "contributor", "decision"].includes(record.documentType),
      ),
    ),
    "Invalid navigation order",
  );
  for (const group of nav.documentation) {
    assert.ok(group.documents.length > 0, `Empty navigation group ${group.category}`);
    const members = group.documents.map((id) => {
      const record = byId.get(id);
      assert.ok(record, `Unknown navigation ID ${id}`);
      return record;
    });
    assert.equal(
      new Set(group.documents).size,
      group.documents.length,
      `Duplicate navigation in ${group.category}`,
    );
    for (const member of members) {
      assert.equal(member.visibility, "public", `Internal navigation entry ${member.id}`);
      assert.ok(
        !["historical", "contributor", "decision"].includes(member.documentType),
        `Non-developer navigation entry ${member.id}`,
      );
      assert.equal(member.category, group.category, `Incorrect group for ${member.id}`);
    }
    const index = members.findIndex((item) => item.path.endsWith("/README.md"));
    if (index >= 0) assert.equal(index, 0, `Overview must lead ${group.category}`);
  }
}
export function validateHomepage(home, sections, assets, capIds) {
  assert.doesNotMatch(
    home,
    /Section ID:|Semantic asset:|Capabilities:/,
    "Internal metadata in public homepage",
  );
  assert.equal(
    new Set(sections.map((s) => s.id)).size,
    sections.length,
    "Duplicate homepage section",
  );
  for (const required of [
    "hero",
    "why-duraxis",
    "developer-experience",
    "pluggable-storage",
    "native-query-engine",
    "performance-evidence",
    "engineering-architecture",
    "application-use-cases",
    "final-call-to-action",
  ])
    assert.ok(
      sections.some((s) => s.id === required),
      `Missing homepage section ${required}`,
    );
  for (const section of sections) {
    assert.ok(home.includes(section.title), `Missing homepage title ${section.title}`);
    assert.ok(assets.includes(`## ${section.asset}`), `Unknown asset ${section.asset}`);
    for (const id of section.capabilities)
      assert.ok(capIds.has(id), `Unknown homepage capability ${id}`);
  }
}
export function validateRedirects(root, mappings) {
  const from = new Set();
  for (const redirect of mappings) {
    assert.ok(!from.has(redirect.from), `Duplicate migration mapping ${redirect.from}`);
    from.add(redirect.from);
    assert.ok(
      !existsSync(join(root, redirect.from)) && existsSync(join(root, redirect.to)),
      `Invalid migration mapping ${redirect.from}`,
    );
    assert.match(redirect.historicalUrl, /blob\/[0-9a-f]{40}\//);
    assert.ok(
      redirect.historicalUrl.endsWith(`/${redirect.from}`),
      `Invalid historical source ${redirect.from}`,
    );
    const destination = readFileSync(join(root, redirect.to), "utf8");
    const anchors = new Set(
      [...destination.matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*$/gm)].map((m) =>
        m[1]
          .replace(/<[^>]*>/g, "")
          .replace(/[`*_~]/g, "")
          .toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, "")
          .replace(/ /g, "-"),
      ),
    );
    const oldAnchors = new Set();
    for (const anchor of redirect.anchors) {
      assert.ok(!oldAnchors.has(anchor.from), `Duplicate migrated anchor ${anchor.from}`);
      oldAnchors.add(anchor.from);
      assert.ok(
        anchors.has(anchor.to) || anchors.has(anchor.to.replace(/-\d+$/, "")),
        `Unknown migrated anchor ${redirect.to}#${anchor.to}`,
      );
    }
  }
}
export function validateKnowledge(root = process.cwd()) {
  const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  validateDocumentFiles(root);
  const records = documents(root),
    schema = read("website-context/metadata.schema.json");
  const packages = new Set(
    readdirSync(join(root, "packages")).map((name) => read(`packages/${name}/package.json`).name),
  );
  const ids = validateMetadata(records, schema, packages);
  for (const file of records)
    assert.ok(
      readFileSync(join(root, file.path), "utf8").length > 120,
      `${file.path}: empty content`,
    );
  for (const [path, expected] of Object.entries(derived(root))) {
    const actual = read(path);
    assert.deepEqual(actual, expected, `${path} is stale: run pnpm docs:catalog`);
  }
  for (const [page, name] of [
    ["quick-start", "core"],
    ["standalone", "standalone"],
    ["nestjs", "nestjs"],
  ]) {
    const text = readFileSync(join(root, `docs/getting-started/${page}.md`), "utf8");
    const code = text.match(/^```ts\s*\n([\s\S]*?)^```/m)?.[1].trim();
    assert.equal(
      code,
      readFileSync(join(root, `docs/examples/${name}.ts`), "utf8").trim(),
      `Stale adoption example: ${page}`,
    );
  }
  const manifest = read("website-context/content-manifest.json");
  for (const item of manifest.examples)
    assert.ok(existsSync(join(root, item.path)), `Missing example ${item.path}`);
  const caps = read("website-context/capabilities.json").capabilities,
    capIds = new Set();
  for (const cap of caps) {
    assert.ok(!capIds.has(cap.id), `Duplicate capability ${cap.id}`);
    capIds.add(cap.id);
    for (const key of [
      "name",
      "category",
      "headline",
      "summary",
      "description",
      "implementationStatus",
      "releaseAvailability",
    ])
      assert.equal(typeof cap[key], "string", `${cap.id}.${key}`);
    assert.equal(cap.implementationStatus, "implemented-at-baseline");
    for (const name of cap.packages) assert.ok(packages.has(name), `${cap.id}: invalid package`);
    for (const path of [...cap.documentation, ...cap.sources])
      assert.ok(existsSync(join(root, path)), `${cap.id}: missing ${path}`);
    assert.ok(cap.operationalRequirements.length && cap.benefits.length);
  }
  for (const cap of caps)
    for (const id of cap.relatedCapabilities) assert.ok(capIds.has(id), `Unknown capability ${id}`);
  const featureText = readFileSync(join(root, "website-context/feature-catalog.md"), "utf8");
  for (const cap of caps)
    assert.ok(
      featureText.includes(cap.id) && featureText.includes(cap.summary),
      `Stale feature catalog: ${cap.id}`,
    );
  assert.deepEqual(
    read("website-context/example-validation.json").sourceFingerprints,
    exampleFingerprints(root),
    "Complete examples changed: run pnpm validate:docs:examples --record after building.",
  );
  const api = read("website-context/api-catalog.json");
  for (const [path, hash] of Object.entries(api.sourceFingerprints)) {
    assert.ok(existsSync(join(root, path)), `API source missing: ${path}`);
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join(root, path)))
        .digest("hex"),
      hash,
      `API source changed: ${path}. Build and run pnpm docs:api, then pnpm docs:catalog.`,
    );
  }
  for (const entry of api.exports) {
    assert.ok(
      packages.has(entry.package) && entry.signatures.length && entry.sources.length,
      `Invalid API entry ${entry.name}`,
    );
    for (const path of entry.sources)
      assert.ok(existsSync(join(root, path)), `Missing declaration ${path}`);
  }
  const nav = read("website-context/navigation.json");
  validateNavigation(nav, records);
  for (const id of [...nav.primary, ...nav.documentation.flatMap((group) => group.documents)])
    assert.ok(ids.has(id), `Unknown navigation ID ${id}`);
  const home = readFileSync(join(root, "website-context/homepage.md"), "utf8");
  validateHomepage(
    home,
    read("website-context/homepage-sections.json").sections,
    readFileSync(join(root, "website-context/asset-requirements.md"), "utf8"),
    capIds,
  );
  assert.deepEqual(
    readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md")),
    ["README.md"],
    "Legacy root-level Markdown is not permitted",
  );
  validateRedirects(root, read("website-context/document-redirects.json").mappings);
  console.log(
    `Validated ${records.length} metadata records, ${caps.length} capabilities, ${api.exports.length} public exports, navigation and recorded benchmark calculations.`,
  );
}
if (process.argv[1]?.endsWith("validate.mjs")) validateKnowledge();
