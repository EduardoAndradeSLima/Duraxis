import { createRequire } from "node:module";
const ts = createRequire(new URL("../../packages/cli/package.json", import.meta.url))("typescript");
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { relative } from "node:path";
import { baseline, documents } from "./metadata.mjs";
import { brandingHeader } from "./branding.mjs";
const names = [
  "core",
  "orm",
  "nestjs",
  "migrations",
  "cli",
  "storage",
  "storage-memory",
  "storage-disk",
  "storage-s3",
];
const entries = names.map((name) => `packages/${name}/src/index.ts`);
const program = ts.createProgram(entries, {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  experimentalDecorators: true,
  emitDecoratorMetadata: true,
  skipLibCheck: true,
});
const checker = program.getTypeChecker();
const printer = ts.createPrinter({ removeComments: false });
const application = new Set([
  "DuraxisDatabase",
  "Transaction",
  "defineDuraxisConfig",
  "createDatabase",
  "createORM",
  "DuraxisORM",
  "Repository",
  "QueryBuilder",
  "Entity",
  "Column",
  "PrimaryColumn",
  "PrimaryGeneratedColumn",
  "CreateDateColumn",
  "UpdateDateColumn",
  "Index",
  "ManyToOne",
  "OneToMany",
  "OneToOne",
  "ManyToMany",
  "JoinTable",
  "DuraxisModule",
  "Transactional",
  "InjectDuraxisRepository",
  "InjectDuraxisDatabase",
  "InjectDuraxisOrm",
  "TransactionConcurrency",
  "MigrationRunner",
  "defineMigration",
  "MemoryStorageDriver",
  "AsyncDiskStorageDriver",
  "S3StorageDriver",
  "StorageDriver",
  "runCLI",
]);
const catalog = [];
const fingerprints = Object.fromEntries(
  entries.map((path) => [path, createHash("sha256").update(readFileSync(path)).digest("hex")]),
);
for (const [i, name] of names.entries()) {
  const file = program.getSourceFile(entries[i]);
  const module = checker.getSymbolAtLocation(file);
  const symbols = checker.getExportsOfModule(module).sort((a, b) => a.name.localeCompare(b.name));
  let body = `# @duraxis/${name} API reference\n\nGenerated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.\n\n`;
  for (const symbol of symbols) {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declarations = target.getDeclarations() ?? [];
    if (!declarations.length) throw Error(`No declaration for ${name}:${symbol.name}`);
    const paths = [
      ...new Set(
        declarations.map((d) =>
          relative(process.cwd(), d.getSourceFile().fileName)
            .replaceAll("\\", "/")
            .replace("/dist/", "/src/")
            .replace(/\.d\.ts$/, ".ts"),
        ),
      ),
    ];
    for (const path of paths)
      if (existsSync(path))
        fingerprints[path] = createHash("sha256").update(readFileSync(path)).digest("hex");
    const role = application.has(symbol.name)
      ? "Application API"
      : "Engine/extension or supporting type";
    const signatures = [];
    for (let declaration of declarations) {
      if (ts.isClassDeclaration(declaration)) {
        // Omit private implementation and emit public call signatures with inferred returns.
        const members = declaration.members.filter(
          (m) =>
            !ts.getJSDocTags(m).some((tag) => tag.tagName.text === "internal") &&
            !(
              m.body &&
              declaration.members.some(
                (other) =>
                  other !== m &&
                  !other.body &&
                  ts.getJSDocTags(other).some((tag) => tag.tagName.text === "internal") &&
                  ((ts.isConstructorDeclaration(m) && ts.isConstructorDeclaration(other)) ||
                    (ts.isMethodDeclaration(m) &&
                      ts.isMethodDeclaration(other) &&
                      m.name.getText() === other.name.getText())),
              )
            ) &&
            !m.modifiers?.some(
              (x) =>
                x.kind === ts.SyntaxKind.PrivateKeyword ||
                x.kind === ts.SyntaxKind.ProtectedKeyword,
            ),
        );
        const parts = [];
        for (const member of members) {
          if (
            ts.isMethodDeclaration(member) ||
            ts.isConstructorDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)
          ) {
            const signature = checker.getSignatureFromDeclaration(member);
            if (signature) {
              let text = checker.signatureToString(
                signature,
                member,
                ts.TypeFormatFlags.NoTruncation,
              );
              if (ts.isConstructorDeclaration(member))
                text = text.slice(0, text.lastIndexOf("): ") + 1);
              const prefix = ts.isConstructorDeclaration(member)
                ? "constructor"
                : `${member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) ? "static " : ""}${ts.isGetAccessorDeclaration(member) ? "get " : ts.isSetAccessorDeclaration(member) ? "set " : ""}${member.name?.getText() ?? ""}`;
              parts.push(`${prefix}${text};`);
            }
          } else if (ts.isPropertyDeclaration(member))
            parts.push(
              `${member.name.getText()}: ${checker.typeToString(checker.getTypeAtLocation(member), member, ts.TypeFormatFlags.NoTruncation)};`,
            );
        }
        signatures.push(
          `class ${symbol.name}${declaration.typeParameters?.length ? "<" + declaration.typeParameters.map((p) => p.getText()).join(", ") + ">" : ""}${declaration.heritageClauses?.length ? " " + declaration.heritageClauses.map((h) => h.getText()).join(" ") : ""} {\n${parts.map((x) => "  " + x).join("\n")}\n}`,
        );
      } else if (ts.isFunctionDeclaration(declaration)) {
        const signature = checker.getSignatureFromDeclaration(declaration);
        signatures.push(
          `function ${symbol.name}${checker.signatureToString(signature, declaration, ts.TypeFormatFlags.NoTruncation)};`,
        );
      } else if (ts.isVariableDeclaration(declaration))
        signatures.push(
          `const ${symbol.name}: ${checker.typeToString(checker.getTypeAtLocation(declaration), declaration, ts.TypeFormatFlags.NoTruncation)};`,
        );
      else
        signatures.push(
          printer.printNode(ts.EmitHint.Unspecified, declaration, declaration.getSourceFile()),
        );
    }
    const publicSignatures = signatures.map((signature) =>
      signature
        .replaceAll(process.cwd().replaceAll("\\", "/") + "/", "")
        .replaceAll("packages/core/dist/index", "@duraxis/core"),
    );
    catalog.push({
      package: `@duraxis/${name}`,
      name: symbol.name,
      role,
      sources: paths,
      signatures: publicSignatures,
    });
    body += `## ${symbol.name}\n\n${role}. [Declaration](../../${paths[0]}).\n\n\`\`\`ts\n${publicSignatures.join("\n")}\n\`\`\`\n\n`;
  }
  const path = `docs/reference/${name}-api.md`;
  if (!documents().some((record) => record.path === path))
    throw new Error(`Register ${path} in document-metadata.json before generation`);
  writeFileSync(path, brandingHeader(path) + body);
}
writeFileSync(
  "website-context/api-catalog.json",
  JSON.stringify(
    { schemaVersion: 1, baseline, sourceFingerprints: fingerprints, exports: catalog },
    null,
    2,
  ) + "\n",
);
console.log(`Generated ${catalog.length} public exports across ${names.length} packages.`);
