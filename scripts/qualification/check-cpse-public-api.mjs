// Compare built public declarations with main, ignoring private implementation identity.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  assertPublicMethodArities,
  assertRuntimeExportsCompatible,
} from "./cpse-public-api-policy.mjs";
const require = createRequire(new URL("../../packages/cli/package.json", import.meta.url));
const ts = require("typescript");
const root = resolve(import.meta.dirname, "../..");
if (!process.env.CPSE_BASELINE_CORE_PATH)
  throw Error("Set CPSE_BASELINE_CORE_PATH to the built main Core ESM module");
const baseline = resolve(process.env.CPSE_BASELINE_CORE_PATH);
const current = resolve(root, "packages/core/dist/index.js");
const oldRuntime = await import(pathToFileURL(baseline).href);
const newRuntime = await import(pathToFileURL(current).href);
assertRuntimeExportsCompatible(Object.keys(oldRuntime), Object.keys(newRuntime));
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const baselinePublicMethods = new Map();
for (const file of walk(dirname(baseline)).filter((item) => item.endsWith(".d.ts"))) {
  const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  function collect(node) {
    if (ts.isClassDeclaration(node) && node.name) {
      const methods = { instance: new Set(), static: new Set() };
      for (const member of node.members) {
        if (
          !ts.isMethodDeclaration(member) ||
          ts.isComputedPropertyName(member.name) ||
          member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword)
        )
          continue;
        const name = ts.isIdentifier(member.name) ? member.name.text : member.name.getText(ast),
          target = member.modifiers?.some(
            (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
          )
            ? methods.static
            : methods.instance;
        target.add(name.replace(/^['"]|['"]$/g, ""));
      }
      if (methods.instance.size || methods.static.size)
        baselinePublicMethods.set(node.name.text, methods);
    }
    ts.forEachChild(node, collect);
  }
  collect(ast);
}
for (const name of Object.keys(oldRuntime)) {
  const before = oldRuntime[name],
    after = newRuntime[name];
  if (typeof before !== "function") continue;
  assert.equal(after.name, before.name, `${name}: function identity name`);
  assert.equal(after.length, before.length, `${name}: constructor/function arity`);
  const methods = baselinePublicMethods.get(name) ?? { instance: [], static: [] };
  assertPublicMethodArities(name, before.prototype ?? {}, after.prototype ?? {}, methods.instance);
  assertPublicMethodArities(name, before, after, methods.static);
}
mkdirSync(resolve(root, ".cache"), { recursive: true });
const output = mkdtempSync(resolve(root, ".cache/cpse-public-api-"));
for (const [label, entry] of [
  ["baseline", baseline],
  ["current", current],
]) {
  const directory = dirname(entry);
  for (const file of walk(directory).filter((f) => f.endsWith(".d.ts"))) {
    let source = readFileSync(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const edits = [];
    function visit(node) {
      if (
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword) ||
        (node.name && ts.isPrivateIdentifier(node.name))
      )
        edits.push([node.getFullStart(), node.end]);
      else ts.forEachChild(node, visit);
    }
    visit(ast);
    for (const [start, end] of edits.sort((a, b) => b[0] - a[0]))
      source = source.slice(0, start) + source.slice(end);
    source = source.replaceAll("protected ", "public ");
    // Compare symbol members using one identity; runtime exports are checked separately.
    if (label === "baseline")
      source = source.replace(/export declare const (\w+): unique symbol;/g, (_, name) => {
        const target = relative(
          dirname(join(output, label, relative(directory, file))),
          join(output, "current", relative(directory, file)),
        )
          .replaceAll("\\", "/")
          .replace(/\.d\.ts$/, ".js");
        return `import { ${name} } from "${target}"; export { ${name} };`;
      });
    const destination = join(output, label, relative(directory, file));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, source);
  }
}
writeFileSync(join(output, "package.json"), '{"type":"module"}');
const options = {
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  baseUrl: root,
  paths: { "@duraxis/storage": ["packages/storage/dist/index.d.ts"] },
};
const entry = join(output, "check.ts");
let source =
  'import * as baseline from "./baseline/index.js";\nimport * as current from "./current/index.js";\nconst compatible: typeof baseline = current; void compatible;\n';
writeFileSync(entry, source);
const program = ts.createProgram([entry], options),
  checker = program.getTypeChecker();
const exportsOf = (file) =>
  checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)));
const before = exportsOf(join(output, "baseline/index.d.ts"));
const after = exportsOf(join(output, "current/index.d.ts"));
// Main adds these schema metadata types for experimental, non-activating encryption
// descriptions. They are intentionally additive and type-only; all pre-existing
// exports remain subject to the exact compatibility check below.
const additiveSchemaMetadata = new Set(["EncryptedValueMetadata", "FieldEncryptionOptions"]);
const fieldKeyTypes = new Set([
  "EncryptionKeyInspectionOptions",
  "EncryptionKeyReferenceReport",
  "EncryptionKeyRotationResult",
]);
for (const name of fieldKeyTypes) {
  assert(
    !before.some((item) => item.name === name),
    `${name} unexpectedly exists in the CPSE baseline`,
  );
  const symbol = after.find((item) => item.name === name);
  assert(symbol, `Missing field key administration type: ${name}`);
  const declaration =
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  assert(declaration.flags & ts.SymbolFlags.Type, `${name} must remain type-only`);
  assert(!(declaration.flags & ts.SymbolFlags.Value), `${name} must not add a runtime export`);
  assert(
    declaration.declarations?.some((item) =>
      item
        .getSourceFile()
        .fileName.replaceAll("\\", "/")
        .endsWith("/database/duraxis-database.d.ts"),
    ),
    `${name} must come from the database declaration`,
  );
}
for (const name of additiveSchemaMetadata)
  assert(
    !before.some((item) => item.name === name),
    `${name} unexpectedly exists in the CPSE baseline`,
  );
const additiveOptimizerDeclarations = new Set(["OptimizerProfile"]);
const additiveCompositionDeclarations = new Set([
  "PHYSICAL_COMPOSITION_CATALOG",
  "physicalCompositionMaturity",
  "ConfigurationMaturity",
  "BuiltInCodecName",
  "PhysicalCompositionCatalogEntry",
  "PhysicalCompositionMaturity",
  "PhysicalCompositionMaturityInput",
  "PhysicalPolicyProfile",
  "EffectivePhysicalConfiguration",
  "PhysicalEngineName",
  "PhysicalDriverName",
]);
for (const name of additiveOptimizerDeclarations) {
  assert(
    !before.some((item) => item.name === name),
    `${name} unexpectedly exists in the CPSE baseline`,
  );
  const symbol = after.find((item) => item.name === name);
  assert(symbol, `Missing intentional additive optimizer declaration: ${name}`);
  const declaration =
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  assert(declaration.flags & ts.SymbolFlags.Type, `${name} must remain type-only`);
  assert(!(declaration.flags & ts.SymbolFlags.Value), `${name} must not add a runtime export`);
  assert(
    declaration.declarations?.some((item) =>
      item
        .getSourceFile()
        .fileName.replaceAll("\\", "/")
        .endsWith("/query/planner/optimizer-options.d.ts"),
    ),
    `${name} must come from the optimizer options model`,
  );
}
for (const name of additiveCompositionDeclarations)
  assert(
    !before.some((item) => item.name === name),
    `${name} unexpectedly exists in the CPSE baseline`,
  );
for (const name of ["PHYSICAL_COMPOSITION_CATALOG", "physicalCompositionMaturity"]) {
  const symbol = after.find((item) => item.name === name);
  assert(symbol, `Missing intentional additive composition API: ${name}`);
  const declaration =
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  assert(declaration.flags & ts.SymbolFlags.Value, `${name} must remain a runtime API export`);
  assert(
    declaration.declarations?.some((item) =>
      item
        .getSourceFile()
        .fileName.replaceAll("\\", "/")
        .endsWith("/physical/configuration-model.d.ts"),
    ),
    `${name} must come from the shared physical composition model`,
  );
}
for (const name of [...additiveCompositionDeclarations].filter(
  (candidate) =>
    candidate !== "PHYSICAL_COMPOSITION_CATALOG" && candidate !== "physicalCompositionMaturity",
)) {
  const symbol = after.find((item) => item.name === name);
  assert(symbol, `Missing additive composition declaration: ${name}`);
  const declaration =
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  assert(declaration.flags & ts.SymbolFlags.Type, `${name} must remain type-only`);
  assert(!(declaration.flags & ts.SymbolFlags.Value), `${name} must not add a runtime export`);
  assert(
    declaration.declarations?.some((item) =>
      item
        .getSourceFile()
        .fileName.replaceAll("\\", "/")
        .endsWith("/physical/configuration-model.d.ts"),
    ),
    `${name} must come from the shared physical composition model`,
  );
}
for (const name of additiveSchemaMetadata) {
  const symbol = after.find((item) => item.name === name);
  assert(symbol, `Missing intentional additive schema metadata type: ${name}`);
  const declaration =
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  assert(declaration.flags & ts.SymbolFlags.Type, `${name} must remain type-only`);
  assert(!(declaration.flags & ts.SymbolFlags.Value), `${name} must not add a runtime export`);
  assert(
    declaration.declarations?.some((item) =>
      item
        .getSourceFile()
        .fileName.replaceAll("\\", "/")
        .endsWith("/catalog/collection-schema-model.d.ts"),
    ),
    `${name} must come from the shared collection schema model`,
  );
}
assert.deepEqual(
  after
    .map((s) => s.name)
    .filter(
      (name) =>
        !additiveSchemaMetadata.has(name) &&
        !fieldKeyTypes.has(name) &&
        !additiveOptimizerDeclarations.has(name) &&
        !additiveCompositionDeclarations.has(name),
    )
    .sort(),
  before
    .map((s) => s.name)
    .filter(
      (name) =>
        !additiveOptimizerDeclarations.has(name) && !additiveCompositionDeclarations.has(name),
    )
    .sort(),
  "Public declaration exports changed",
);
// Follow public signatures, including types reachable only through method parameters.
// Assignability alone accepts additional overloads and structurally compatible strategies.
function inspectSurface(symbols, label) {
  const seen = new Set();
  const signatures = new Map();
  function visit(type, path) {
    if (seen.has(type)) return;
    seen.add(type);
    for (const declaration of type.aliasSymbol?.declarations ?? type.symbol?.declarations ?? []) {
      const file = declaration.getSourceFile().fileName.replaceAll("\\", "/");
      const publicCodecExtension = file.endsWith("/physical/contracts/physical-codec.d.ts");
      assert(
        (!file.includes("/physical/contracts/") || publicCodecExtension) &&
          !file.endsWith("/physical/public-boundary.d.ts"),
        path + ": internal strategy contract exposed",
      );
    }
    if (type.isUnionOrIntersection()) type.types.forEach((t, i) => visit(t, path + ":" + i));
    for (const argument of type.aliasTypeArguments ?? []) visit(argument, path + "<argument>");
    if (type.objectFlags & ts.ObjectFlags.Reference)
      for (const argument of checker.getTypeArguments(type)) visit(argument, path + "<argument>");
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
      const list = checker.getSignaturesOfType(type, kind);
      if (list.length) signatures.set(path + ":" + kind, list.length);
      for (const signature of list) {
        for (const parameter of signature.parameters)
          visit(
            checker.getTypeOfSymbolAtLocation(
              parameter,
              parameter.valueDeclaration ?? parameter.declarations[0],
            ),
            path + "." + parameter.name,
          );
        visit(checker.getReturnTypeOfSignature(signature), path + "()");
      }
    }
    // Built-in and dependency members are outside Core's declaration surface.
    for (const member of checker.getPropertiesOfType(type)) {
      const declaration = member.valueDeclaration ?? member.declarations?.[0];
      if (
        !declaration ||
        !declaration
          .getSourceFile()
          .fileName.replaceAll("\\", "/")
          .startsWith(join(output, label).replaceAll("\\", "/"))
      )
        continue;
      visit(checker.getTypeOfSymbolAtLocation(member, declaration), path + "." + member.name);
    }
  }
  for (const symbol of symbols) {
    const actual = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = actual.valueDeclaration ?? actual.declarations?.[0];
    if (actual.flags & ts.SymbolFlags.Value)
      visit(checker.getTypeOfSymbolAtLocation(actual, declaration), symbol.name);
    if (actual.flags & ts.SymbolFlags.Type)
      visit(checker.getDeclaredTypeOfSymbol(actual), symbol.name + ":type");
  }
  return signatures;
}
const baselineSignatures = inspectSurface(before, "baseline");
// Deliberate additive administration APIs. Existing overloads and the internal
// contract traversal above retain the same compatibility checks.
const additiveAdministration = new Set(
  [
    "migratePhysicalStorage",
    "inspectEncryptionKeyReferences",
    "rotateEncryptionKey",
    "reorganizePhysicalIndex",
    "reorganizePhysicalRecords",
    "explainConfiguration",
    "physicalCodec",
    "getPhysicalMaintenanceStatus",
    "pausePhysicalMaintenance",
    "resumePhysicalMaintenance",
    "cancelPhysicalMaintenance",
  ].map((name) => `DuraxisDatabase().${name}:0`),
);
const additiveCompositionFunctions = new Set(["physicalCompositionMaturity:0"]);
const currentSignatures = inspectSurface(after, "current");
assert(currentSignatures.has("DuraxisDatabase().inspectEncryptionKeyReferences:0"));
assert(currentSignatures.has("DuraxisDatabase().rotateEncryptionKey:0"));
for (const [path, count] of currentSignatures)
  if (
    additiveAdministration.has(path) ||
    additiveCompositionFunctions.has(path) ||
    path.startsWith("DuraxisDatabase.options.physicalCodec:")
  )
    assert.equal(count, 1, path + ": administrative API overload count");
  else
    assert(count <= (baselineSignatures.get(path) ?? 0), path + ": newly exposed public overload");
for (const symbol of before) {
  const actual = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (!(actual.flags & ts.SymbolFlags.Type) || actual.flags & ts.SymbolFlags.Class) continue;
  const count = actual.declarations?.find((d) => d.typeParameters)?.typeParameters.length ?? 0;
  const parameters = count ? "<" + Array(count).fill("any").join(",") + ">" : "";
  source += `declare let old_${symbol.name}: baseline.${symbol.name}${parameters}; declare let new_${symbol.name}: current.${symbol.name}${parameters}; old_${symbol.name} = new_${symbol.name}; new_${symbol.name} = old_${symbol.name};\n`;
}
writeFileSync(entry, source);
const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([entry], options));
if (diagnostics.length)
  throw Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (x) => x,
      getNewLine: () => "\n",
    }),
  );
console.log(
  `PASS ${before.length} baseline public declaration exports, constructors, members and indirect types; only explicitly allowlisted runtime exports were added`,
);
