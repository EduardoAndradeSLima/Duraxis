import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const catalogPath = "website-context/document-metadata.json";
const ownRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const baseline = JSON.parse(readFileSync(join(ownRoot, catalogPath), "utf8")).baseline;
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function checkedPath(root, path) {
  assert.match(
    path,
    /^(?:docs|website-context)\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.md$/,
    `Invalid document path: ${path}`,
  );
  assert.ok(
    !path.split("/").some((part) => part === "." || part === ".."),
    `Invalid document path: ${path}`,
  );
  const full = join(root, path);
  assert.ok(existsSync(full), `Missing Markdown document: ${path}`);
  assert.ok(lstatSync(full).isFile(), `Not a regular Markdown file: ${path}`);
  const actual = realpathSync(full);
  const contentRoot = realpathSync(join(root, path.split("/")[0]));
  assert.ok(
    contentRoot.startsWith(realpathSync(root) + sep) &&
      actual.startsWith(contentRoot + sep) &&
      !relative(root, actual).startsWith(".."),
    `Document escapes content directory: ${path}`,
  );
  return full;
}

export function loadCatalog(root = process.cwd()) {
  const catalog = JSON.parse(readFileSync(join(root, catalogPath), "utf8"));
  assert.ok(object(catalog), "Invalid metadata catalog");
  assert.deepEqual(
    Object.keys(catalog).sort(),
    ["baseline", "defaults", "documents", "schemaVersion", "uncataloged"],
    "Invalid metadata catalog keys",
  );
  assert.equal(catalog.schemaVersion, 1, "Unsupported metadata catalog version");
  assert.match(catalog.baseline, /^[0-9a-f]{40}$/, "Invalid catalog baseline");
  assert.ok(
    object(catalog.defaults) && object(catalog.documents) && object(catalog.uncataloged),
    "Invalid catalog records",
  );
  assert.ok(
    !Object.hasOwn(catalog.defaults, "path") && !Object.hasOwn(catalog.defaults, "baseline"),
    "Invalid metadata defaults",
  );
  assert.ok(Object.keys(catalog.documents).length > 0, "Empty metadata catalog");
  for (const [path, record] of Object.entries(catalog.documents)) {
    checkedPath(root, path);
    assert.ok(object(record), `Invalid metadata record: ${path}`);
    assert.ok(!Object.hasOwn(record, "path"), `Metadata must not override path: ${path}`);
  }
  for (const [path, reason] of Object.entries(catalog.uncataloged)) {
    checkedPath(root, path);
    assert.ok(!Object.hasOwn(catalog.documents, path), `Duplicate catalog classification: ${path}`);
    assert.ok(
      [
        "historical-evidence",
        "contributor-reference",
        "architectural-decision",
        "technical-specification",
      ].includes(reason),
      `Invalid exclusion reason: ${path}`,
    );
  }
  return catalog;
}

export function documents(root = process.cwd()) {
  const catalog = loadCatalog(root);
  // Retain the manifest's established field order while including unknown fields for validation.
  const fields = [
    "id",
    "title",
    "description",
    "category",
    "audience",
    "slug",
    "order",
    "packages",
    "keywords",
    "related",
    "baseline",
    "status",
    "documentType",
    "visibility",
    "navigationGroup",
    "prerequisites",
    "nextSteps",
  ];
  return Object.entries(catalog.documents)
    .map(([path, record]) => {
      const effective = { baseline: catalog.baseline, ...catalog.defaults, ...record };
      const ordered = Object.fromEntries(
        fields.filter((key) => Object.hasOwn(effective, key)).map((key) => [key, effective[key]]),
      );
      const extra = Object.fromEntries(
        Object.entries(effective).filter(([key]) => !Object.hasOwn(ordered, key)),
      );
      return { path, ...ordered, ...extra };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

// Every Markdown file in the content roots must have an explicit classification.
export function validateDocumentFiles(root = process.cwd()) {
  const catalog = loadCatalog(root);
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (path.endsWith(".md")) {
        checkedPath(root, path);
        assert.ok(
          Object.hasOwn(catalog.documents, path) || Object.hasOwn(catalog.uncataloged, path),
          `Missing metadata or explicit classification: ${path}`,
        );
        const text = readFileSync(join(root, path), "utf8");
        assert.doesNotMatch(
          text,
          /^---\r?\n(?:(?:[ \t]*#.*|[ \t]+.*|[A-Za-z_][\w-]*[ \t]*:.*|[ \t]*)\r?\n)+---(?:\r?\n|$)/,
          `YAML frontmatter is not allowed: ${path}`,
        );
      }
    }
  }
  visit("docs");
  visit("website-context");
}
