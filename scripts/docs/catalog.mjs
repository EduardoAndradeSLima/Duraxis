import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { baseline, documents } from "./metadata.mjs";
import { deriveEvidence } from "./evidence.mjs";
import { getExampleCatalog } from "./example-sources.mjs";
import { brandingHeader } from "./branding.mjs";
import { PHYSICAL_COMPOSITION_CATALOG } from "../../packages/core/dist/index.js";

export function physicalCompositionMatrix() {
  const rows = PHYSICAL_COMPOSITION_CATALOG.map((entry) => {
    const engine = entry.engine === "cpse" ? "CPSE" : "APSE",
      fixed = entry.maturity,
      automatic = entry.engine === "apse" ? "experimental" : "unsupported",
      profiles = entry.policyProfiles
        .map(
          (profile) =>
            `${profile.records}/${profile.indexes}/${profile.maintenance}: ${profile.status}`,
        )
        .join("; ");
    return `| ${engine} | ${entry.codec} | ${entry.driver} | ${fixed} | ${automatic} | ${entry.recordPolicies.join(", ")} | ${entry.indexPolicies.join(", ")} | ${profiles} |`;
  });
  return [
    "## Supported physical composition maturity",
    "",
    "This table is generated from Core's exported `PHYSICAL_COMPOSITION_CATALOG`; the Core runtime diagnostic uses the same source. Policy profile status is specific to engine, codec, driver, record policy, index policy and maintenance mode. APSE automatic maintenance remains experimental even when the selected fixed policy is stable.",
    "",
    "| Engine | Codec | Driver | Composition status | Automatic maintenance | Record policies | Index policies | Policy profile maturity |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

export function updatePhysicalCompositionSection(root = process.cwd()) {
  const path = join(root, "docs/reference/compatibility.md"),
    start = "<!-- BEGIN GENERATED PHYSICAL COMPOSITIONS -->",
    end = "<!-- END GENERATED PHYSICAL COMPOSITIONS -->",
    text = readFileSync(path, "utf8"),
    section = `${start}\n${physicalCompositionMatrix()}\n${end}`;
  const next =
    text.includes(start) && text.includes(end)
      ? text.replace(new RegExp(`${start}[\\s\\S]*?${end}`), section)
      : `${text.trimEnd()}\n\n${section}\n`;
  writeFileSync(path, next);
}
export function derived(root = process.cwd()) {
  const docs = documents(root);
  const capabilityData = JSON.parse(
    readFileSync(join(root, "website-context/capabilities.json"), "utf8"),
  );
  const packageRecords = readdirSync(join(root, "packages"))
    .map((name) =>
      JSON.parse(
        execFileSync("git", ["show", `${baseline}:packages/${name}/package.json`], {
          cwd: root,
          encoding: "utf8",
        }),
      ),
    )
    .map((p) => ({
      name: p.name,
      versionAtBaseline: p.version,
      private: !!p.private,
      releaseAvailability: p.private ? "private-development" : "published",
      maturity: p.private ? "private-development" : "stable",
      engines: p.engines ?? {},
      peers: p.peerDependencies ?? {},
      dependencies: p.dependencies ?? {},
    }));
  const legacy = [];
  function inventory(dir, result) {
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${item.name}`;
      if (item.isDirectory()) inventory(path, result);
      else if (path.endsWith(".json")) {
        const bytes = readFileSync(join(root, path));
        const data = JSON.parse(bytes);
        result.push({
          path,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          metadata: {
            runtime: data.runtime ?? data.node ?? null,
            commit: data.commit ?? null,
            platform: data.platform ?? null,
            configuration: data.configuration ?? null,
            sourceMetadata: data.sources ?? null,
          },
          rootKeys: Object.keys(data),
          interpretation:
            "Original recorded file; null metadata means not recorded at this level. Inspect source metadata and raw samples, never infer absent values.",
        });
      }
    }
  }
  const benchmarks = [];
  inventory("benchmarks/results", benchmarks);
  for (const name of readdirSync(join(root, "docs/engineering-reports")))
    if (name.endsWith(".md") && name !== "README.md")
      legacy.push({
        path: `docs/engineering-reports/${name}`,
        kind: "historical-evidence",
        policy: "Preserved dated evidence; do not treat as a universal current claim.",
      });
  const output = {};
  output["website-context/content-manifest.json"] = {
    schemaVersion: 1,
    baseline,
    framework: capabilityData.framework,
    packageRecords,
    documents: docs,
    legacyDocuments: legacy,
    examples: getExampleCatalog(root).map((example) => ({
      id: `example-${example.id}`,
      path: example.source,
      kind: example.kind,
      execution:
        example.kind === "runnable"
          ? "local-memory-or-temporary-disk"
          : example.kind === "cli-smoke"
            ? "offline-cli"
            : example.kind,
      validation: "pnpm validate:docs:examples",
    })),
  };
  output["website-context/sitemap.json"] = {
    schemaVersion: 1,
    baseline,
    pages: docs
      .filter(
        (d) =>
          (d.path.startsWith("docs/") &&
            d.visibility === "public" &&
            !["historical", "contributor", "decision"].includes(d.documentType)) ||
          [
            "/",
            "/product",
            "/architecture",
            "/performance",
            "/documentation",
            "/ecosystem",
            "/use-cases",
            "/faq",
          ].includes(d.slug),
      )
      .map((d) => ({ id: d.id, slug: d.slug, path: d.path })),
  };
  const navigationGroups = ["Start", "Build", "Deploy & Operate", "Reference"];
  const secondaryGroups = ["Architecture", "Contributing"];
  const eligible = (d) =>
    d.path.startsWith("docs/") &&
    d.visibility === "public" &&
    !["historical", "contributor", "decision"].includes(d.documentType);
  const navigationEntries = (group) =>
    docs
      .filter((d) => eligible(d) && d.navigationGroup === group)
      .sort(
        (a, b) =>
          Number(!a.path.endsWith("/README.md")) - Number(!b.path.endsWith("/README.md")) ||
          a.order - b.order ||
          a.id.localeCompare(b.id),
      )
      .map((d) => d.id);
  output["website-context/navigation.json"] = {
    schemaVersion: 1,
    baseline,
    primary: [
      "website-homepage",
      "website-product-positioning",
      "website-architecture-page",
      "website-performance-page",
      "website-ecosystem-page",
      "documentation-home",
      "website-use-cases",
      "website-faq",
    ],
    documentation: navigationGroups.map((category) => ({
      category,
      documents: navigationEntries(category),
    })),
    secondary: secondaryGroups.map((category) => ({
      category,
      documents: navigationEntries(category),
    })),
  };
  output["website-context/benchmark-evidence.json"] = {
    schemaVersion: 1,
    baseline,
    benchmarks: deriveEvidence(root),
  };
  output["docs/performance/benchmark-inventory.json"] = {
    schemaVersion: 1,
    baseline,
    methodology: "docs/performance/methodology.md",
    historicalInterpretations: legacy.filter((d) => d.kind === "historical-evidence"),
    sources: benchmarks,
  };
  return output;
}
export function featureCatalog(data) {
  return (
    brandingHeader("website-context/feature-catalog.md") +
    "# Verified feature catalog\n\nGenerated from capabilities.json. Duraxis 1.0.0 is stable and generally available. Public packages are published; capability maturity and operational requirements are classified independently.\n\n" +
    data.capabilities
      .map(
        (c) =>
          `## ${c.name}\n\nID: \`${c.id}\`. **${c.headline}.** ${c.summary}\n\nMaturity: **${c.maturity}**. Availability: ${c.releaseAvailability}.\n\nBenefits: ${c.benefits.join(" ")}\n\nRequirements: ${c.operationalRequirements.join(" ")}\n\n[Documentation](../${c.documentation[0]}) · [Source](../${c.sources[0]}).\n`,
      )
      .join("\n") +
    "\n## Experimental capabilities\n\n" +
    data.experimentalCapabilities
      .map((c) => `- ${c.name}: **${c.maturity}**; ${c.qualification}\n`)
      .join("") +
    "\n## Unsupported and future scope\n\n" +
    data.unsupportedCapabilities
      .map(
        (c) => `- ${c.name}: **${c.maturity}**; no stable support or delivery date is implied.\n`,
      )
      .join("")
  );
}
if (process.argv[1]?.endsWith("catalog.mjs")) {
  updatePhysicalCompositionSection();
  // Adoption pages embed the executable source; keep one code authority.
  for (const [page, name] of [
    ["quick-start", "core"],
    ["standalone", "standalone"],
    ["nestjs", "nestjs"],
  ]) {
    const path = `docs/getting-started/${page}.md`;
    const text = readFileSync(path, "utf8");
    writeFileSync(
      path,
      text.replace(
        /^```ts\s*\n[\s\S]*?^```/m,
        `\x60\x60\x60ts\n${readFileSync(`docs/examples/${name}.ts`, "utf8").trim()}\n\x60\x60\x60`,
      ),
    );
  }
  const capabilityData = JSON.parse(readFileSync("website-context/capabilities.json", "utf8"));
  const body = featureCatalog(capabilityData);
  if (!documents().some((record) => record.path === "website-context/feature-catalog.md"))
    throw new Error("Register feature catalog in document-metadata.json before generation");
  writeFileSync("website-context/feature-catalog.md", body);
  for (const [path, value] of Object.entries(derived()))
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
  console.log("Updated manifests, navigation, capability view and recorded benchmark evidence.");
}
