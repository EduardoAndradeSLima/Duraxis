import { exampleFingerprints } from "./example-sources.mjs";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { documents, loadCatalog, validateDocumentFiles } from "./metadata.mjs";
import { execFileSync } from "node:child_process";
import { derived, featureCatalog } from "./catalog.mjs";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
export function validateSchema(value, rule, label) {
  if (rule.type === "object") {
    assert.ok(value && typeof value === "object" && !Array.isArray(value), label);
    for (const key of rule.required ?? [])
      assert.ok(Object.hasOwn(value, key), `${label}: missing ${key}`);
    for (const [key, item] of Object.entries(value)) {
      assert.ok(
        rule.properties[key] || rule.additionalProperties !== false,
        `${label}: unknown ${key}`,
      );
      if (rule.properties[key]) validateSchema(item, rule.properties[key], `${label}.${key}`);
    }
  } else if (rule.type === "array") {
    assert.ok(Array.isArray(value), label);
    assert.ok(value.length >= (rule.minItems ?? 0), label);
    if (rule.uniqueItems) assert.equal(new Set(value).size, value.length, label);
    for (const item of value) validateSchema(item, rule.items, label);
  } else if (rule.type === "integer")
    assert.ok(
      Number.isSafeInteger(value) && value >= (rule.minimum ?? Number.MIN_SAFE_INTEGER),
      label,
    );
  else if (rule.type === "boolean") assert.equal(typeof value, "boolean", label);
  else if (rule.type === "string") {
    assert.equal(typeof value, "string", label);
    assert.ok(value.length >= (rule.minLength ?? 0), label);
    if (rule.pattern) assert.match(value, new RegExp(rule.pattern), label);
  }
  if (Object.hasOwn(rule, "const"))
    assert.deepEqual(value, rule.const, `${label}: invalid constant`);
  if (rule.enum) assert.ok(rule.enum.includes(value), `${label}: invalid value`);
}
export function validateMetadata(records, schema, packages) {
  const ids = new Set(),
    slugs = new Set();
  for (const { path, ...record } of records) {
    validateSchema(record, schema, path);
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
export function validateMaturityText(text, label, classification = "current") {
  if (classification === "historical") return;
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  for (const sentence of prose.split(/(?<=[.!?])\s+|\n/)) {
    // Check explicit product-status assertions, not ordinary beta-format or test terminology.
    assert.doesNotMatch(
      sentence,
      /(?:Duraxis(?:\s+(?:V1|1\.0\.0))?|Amazon S3(?: Storage| storage backend| driver| backend)?|@duraxis\/storage-s3|1\.0\.0)\s+(?:is|remains|is classified as)\s+(?:an?\s+)?(?:NO[- ]GO|beta|experimental|preview|unpublished|not stable|not ready for publication)/i,
      `${label}: obsolete active product status`,
    );
    if (
      !/\b(?:not|no|never|optional|historical|previous|recorded)\b|\bfor (?:this|a specific) (?:deployment|change)\b/i.test(
        sentence,
      )
    )
      assert.doesNotMatch(
        sentence,
        /(?:real AWS|external|provider)\s+(?:infrastructure\s+)?(?:qualification|testing|validation)\s+(?:is |remains )?(?:required|pending|a prerequisite)|qualification requirements before stable release/i,
        `${label}: obsolete initial-release gate`,
      );
  }
  assert.doesNotMatch(
    prose,
    /\]\((?:(?:\.\.\/)*|https:\/\/github\.com\/Joaopdiasventura\/Duraxis\/blob\/main\/)(?:docs\/)?(?:contributing\/)?release-(?:scope|validation|decision)-1\.0\.0\.(?:md|json)/,
    `${label}: retired assessment used as active authority`,
  );
}
export function validateStability(data, packageRecords, schema, catalog) {
  validateSchema(data, schema, "capabilities");
  const publishedBaseline = schema.properties.baseline.const;
  assert.equal(catalog.baseline, publishedBaseline, "Published documentation baseline drift");
  assert.equal(data.framework.releaseCommit, publishedBaseline);
  for (const path of [data.framework.stabilityContract, data.framework.releasePolicy]) {
    const record = catalog.documents[path];
    assert.ok(record, `${path}: missing canonical policy`);
    assert.equal(
      record.status ?? catalog.defaults.status,
      "current",
      `${path}: historical record used as current policy`,
    );
    assert.equal(record.visibility, "public", `${path}: canonical policy must be public`);
    assert.notEqual(
      record.documentType,
      "historical",
      `${path}: historical record used as current policy`,
    );
  }
  const publicPackages = packageRecords.filter((p) => !p.private);
  assert.equal(publicPackages.length, 9, "Stable ecosystem must contain nine public packages");
  assert.equal(new Set(publicPackages.map((p) => p.name)).size, 9);
  for (const p of publicPackages) {
    assert.equal(p.versionAtBaseline, "1.0.0", `${p.name}: incorrect stable baseline version`);
    assert.equal(p.maturity, "stable", `${p.name}: incorrect package maturity`);
    assert.equal(p.releaseAvailability, "published", `${p.name}: incorrect release availability`);
  }
  const stable = new Map(data.capabilities.map((c) => [c.id, c]));
  for (const cap of data.capabilities) {
    assert.equal(cap.baseline, publishedBaseline, `${cap.id}: stale baseline`);
    assert.equal(cap.maturity, "stable", `${cap.id}: released supported capability drift`);
    validateMaturityText(JSON.stringify(cap), cap.id);
  }
  assert.equal(stable.get("s3-storage")?.maturity, "stable");
  assert.ok(
    data.experimentalCapabilities.some(
      (c) =>
        c.id === "s3-multi-runtime" &&
        c.qualification ===
          "Concurrent shared writers remain experimental; shared ownership is the default." &&
        c.maturity === "experimental",
    ),
  );
  const ids = new Set(stable.keys());
  for (const cap of [...data.experimentalCapabilities, ...data.unsupportedCapabilities]) {
    assert.ok(!ids.has(cap.id), `Overlapping capability classification: ${cap.id}`);
    ids.add(cap.id);
  }
  for (const [path, record] of Object.entries(catalog.documents))
    if (record.documentType === "historical" || record.status === "historical")
      assert.equal(
        record.visibility,
        "internal",
        `${path}: historical evidence in current product navigation`,
      );
  for (const path of Object.keys(catalog.documents))
    assert.doesNotMatch(
      path,
      /release-(?:scope|validation|decision)-1\.0\.0/,
      "Retired assessment in active catalog",
    );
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
  const capabilityData = read("website-context/capabilities.json");
  const catalog = loadCatalog(root);
  validateStability(
    capabilityData,
    manifest.packageRecords,
    read("website-context/stability.schema.json"),
    catalog,
  );
  assert.deepEqual(
    manifest.framework,
    capabilityData.framework,
    "Generated framework maturity drift",
  );
  // Independently verify the generator's package records against the declared Git baseline.
  for (const record of manifest.packageRecords) {
    const source = JSON.parse(
      execFileSync(
        "git",
        ["show", `${catalog.baseline}:packages/${record.name.split("/")[1]}/package.json`],
        { cwd: root, encoding: "utf8" },
      ),
    );
    assert.equal(
      record.versionAtBaseline,
      source.version,
      `${record.name}: package version differs from baseline`,
    );
    assert.equal(
      record.private,
      !!source.private,
      `${record.name}: private boundary differs from baseline`,
    );
  }
  const activePaths = new Set([
    "README.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "SUPPORT.md",
    "GOVERNANCE.md",
    ...Object.keys(catalog.documents),
    ...Object.entries(catalog.uncataloged)
      .filter(([, kind]) => kind !== "historical-evidence")
      .map(([path]) => path),
    ...readdirSync(join(root, "packages")).map((name) => `packages/${name}/README.md`),
  ]);
  for (const path of activePaths) {
    const record = catalog.documents[path];
    validateMaturityText(
      readFileSync(join(root, path), "utf8"),
      path,
      record?.status === "historical" || record?.documentType === "historical"
        ? "historical"
        : "current",
    );
  }
  const caps = capabilityData.capabilities,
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
  assert.equal(
    featureText.trim(),
    featureCatalog(capabilityData).trim(),
    "Feature catalog is stale: run pnpm docs:catalog",
  );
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
  assert.equal(api.baseline, catalog.baseline, "API catalog baseline is stale: run pnpm docs:api");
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
