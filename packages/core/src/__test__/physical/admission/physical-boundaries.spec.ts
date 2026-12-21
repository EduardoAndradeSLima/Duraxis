import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { expect, it } from "vitest";
const root = resolve(import.meta.dirname, "../../..");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === "__test__"
      ? []
      : e.isDirectory()
        ? walk(resolve(dir, e.name))
        : e.name.endsWith(".ts")
          ? [resolve(dir, e.name)]
          : [],
  );
const files = walk(root),
  source = new Map(
    files.map((p) => [relative(root, p).replaceAll("\\", "/"), readFileSync(p, "utf8")]),
  );
function dependencies(name: string) {
  const text = source.get(name)!;
  return [
    ...text.matchAll(
      /^(import\s+[^;]+?|export\s+(?:type\s+)?(?:\{[^}]+\}|\*)\s*)\s+from\s+["']([^"']+)["'];/gm,
    ),
  ]
    .filter((m) => m[2]!.startsWith("."))
    .map((m) => ({
      target: relative(
        root,
        resolve(root, dirname(name), m[2]!.replace(/\.js$/, ".ts")),
      ).replaceAll("\\", "/"),
      typeOnly:
        /^(?:import|export)\s+type\b/.test(m[1]!) ||
        (/^import\s*\{/.test(m[1]!) &&
          m[1]!
            .replace(/^import\s*\{|\}\s*$/g, "")
            .split(",")
            .filter((x) => x.trim())
            .every((x) => x.trim().startsWith("type "))),
    }));
}
const adapters = new Set([
  "security/storage-key-manager.ts",
  "indexes/bptree/bptree-node-store.ts",
  "concurrency/record-lock-manager.ts",
  "transactions/transaction.ts",
  "relations/foreign-key-manager.ts",
  "indexes/bptree/bptree.ts",
  "indexes/bptree/bptree-validator.ts",
  "indexes/bptree/bptree-node-cache.ts",
  "indexes/primary/primary-index.ts",
  "indexes/secondary/secondary-index-manager.ts",
  "query/context/query-context.ts",
  "query/context/record-materializer.ts",
  "recovery/recovery-manager.ts",
  "gc/garbage-collector.ts",
  "gc/reachability-scanner.ts",
  "snapshots/snapshot-reader.ts",
]);
const roots = new Set(["database/duraxis-database.ts", "recovery/offline-recovery.ts"]);
it("enforces contracts, concrete strategies, composition roots and public API boundaries", () => {
  const violations: string[] = [];
  for (const [name, text] of source) {
    if (name.startsWith("physical/contracts/")) {
      if (/\btypeof\b|\bPick\s*</.test(text))
        violations.push(`${name}: implementation-derived contract`);
      if (/classic-v1|RecordDirectory|FieldSegment|directoryBytes|segmented/.test(text))
        violations.push(`${name}: concrete format in contract`);
    }
    for (const dep of dependencies(name)) {
      if (
        name.startsWith("physical/contracts/") &&
        (dep.target.startsWith("physical/strategies/") ||
          dep.target.startsWith("physical/composition/") ||
          dep.target.startsWith("physical/compatibility/"))
      )
        violations.push(`${name} -> ${dep.target}`);
      if (
        !name.startsWith("physical/") &&
        dep.target.startsWith("physical/strategies/") &&
        !["index.ts", "security/storage-key-manager.ts"].includes(name)
      )
        violations.push(`${name}: direct concrete dependency`);
      if (
        !name.startsWith("physical/") &&
        dep.target.startsWith("physical/composition/") &&
        !roots.has(name)
      )
        violations.push(`${name}: composition outside a root`);
      if (
        !name.startsWith("physical/") &&
        dep.target === "physical/public-boundary.ts" &&
        !adapters.has(name)
      )
        violations.push(`${name}: unapproved fallback/compatibility dependency`);
      if (
        !name.startsWith("physical/") &&
        !adapters.has(name) &&
        dep.target === "security/storage-key-manager.ts"
      )
        violations.push(`${name}: legacy key manager dependency`);
    }
    if (
      !name.startsWith("physical/") &&
      !adapters.has(name) &&
      /\b(?:RecordDirectory|FieldSegment|directoryBytes|payloadBytes|headerBytes|maxDirectoryBytes|segmentedReference|isSegmentedRecord)\b/.test(
        text,
      )
    )
      violations.push(`${name}: representation assumption`);
  }
  expect(violations).toEqual([]);
});
it("keeps all concrete runtime dependencies free of compatibility/composition cycles", () => {
  const violations: string[] = [];
  for (const name of source.keys())
    if (name.startsWith("physical/strategies/")) {
      const seen = new Set<string>();
      function visit(current: string, trace: string[]) {
        if (seen.has(current)) return;
        seen.add(current);
        for (const dep of dependencies(current).filter((x) => !x.typeOnly)) {
          if (
            dep.target.startsWith("physical/composition/") ||
            dep.target.startsWith("physical/compatibility/")
          )
            violations.push([...trace, dep.target].join(" -> "));
          else if (source.has(dep.target)) visit(dep.target, [...trace, dep.target]);
        }
      }
      visit(name, [name]);
    }
  expect(violations).toEqual([]);
});
it("restricts contracts to contracts and shared domain models", () => {
  const allowed = new Set([
    "commit/metadata-models.ts",
    "catalog/collection-schema-model.ts",
    "indexes/bptree/bptree-node.ts",
    "query/statistics/statistics.types.ts",
    "resources/resource-manager.ts",
  ]);
  for (const name of source.keys())
    if (name.startsWith("physical/contracts/"))
      for (const dep of dependencies(name)) {
        if (dep.target === "resources/resource-manager.ts") expect(dep.typeOnly).toBe(true);
        expect(
          dep.target.startsWith("physical/contracts/") || allowed.has(dep.target),
          name + " -> " + dep.target,
        ).toBe(true);
      }
});
it("requires explicit physical injection at every internal tree construction", () => {
  expect([...source.keys()].some((name) => name.startsWith("physical/compatibility/"))).toBe(false);
  for (const [name, text] of source) {
    expect(text, name).not.toMatch(
      /legacyPhysicalContext|legacyIndexStorage|legacyNodeStoreContext|duraxis\.physical\.indexes/,
    );
    const required: Record<string, number> = {
      BPlusTree: 3,
      BPlusTreeValidator: 4,
      BPlusTreeNodeCache: 5,
      BPlusTreeBatchStore: 2,
      QueryPlanningService: 4,
      CommitCoordinator: 2,
    };
    for (const match of text.matchAll(
      /new (BPlusTree|BPlusTreeValidator|BPlusTreeNodeCache|BPlusTreeBatchStore|QueryPlanningService|CommitCoordinator)\(/g,
    )) {
      let depth = 1,
        quote = "",
        escaped = false,
        begin = match.index! + match[0].length;
      const args: string[] = [];
      for (let i = match.index! + match[0].length; i < text.length; i++) {
        const c = text[i]!;
        if (quote) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === quote) quote = "";
          continue;
        }
        if (c === '"' || c === "'" || c === "\x60") {
          quote = c;
          continue;
        }
        if ("({[".includes(c)) depth++;
        if (")}]".includes(c) && --depth === 0) {
          args.push(text.slice(begin, i).trim());
          break;
        }
        if (c === "," && depth === 1) {
          args.push(text.slice(begin, i).trim());
          begin = i + 1;
        }
      }
      const count = required[match[1]!]!;
      expect(args.filter(Boolean).length, name + ": " + match[1]).toBeGreaterThanOrEqual(count);
      expect(args[count - 1], name + ": " + match[1]).not.toMatch(/^(?:undefined|null)$/);
    }
  }
});
