import { satisfies, version, type Version } from "../dependencies/version-compatibility.js";
import { installedPackage } from "../dependencies/installed-package.js";
import { existsSync } from "node:fs";
import { join, delimiter, dirname } from "node:path";
import { createRequire } from "node:module";
import { exists, readObject, type ProjectContext } from "../init/project-detector.js";
import { readFile } from "node:fs/promises";
interface Diagnostic {
  level: "PASS" | "WARN" | "FAIL" | "SKIP";
  check: string;
  message: string;
}
type TypeScriptResolution =
  | { status: "resolved"; version: string; parsed: Version }
  | { status: "missing" }
  | { status: "error"; reason: string };
type NodeTypesResolution =
  { status: "resolved" } | { status: "missing" } | { status: "error"; reason: string };
async function resolveConsumerTypeScript(root: string): Promise<TypeScriptResolution> {
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = await installedPackage(root, "typescript");
  } catch (error) {
    return {
      status: "error",
      reason: error instanceof Error ? error.message : "unreadable package metadata",
    };
  }
  if (!manifest) return { status: "missing" };
  if (typeof manifest.version !== "string")
    return { status: "error", reason: "missing version field in typescript/package.json" };
  try {
    return { status: "resolved", version: manifest.version, parsed: version(manifest.version) };
  } catch {
    return { status: "error", reason: `unsupported version "${manifest.version}"` };
  }
}
async function resolveNodeTypes(
  root: string,
  typeRoots?: readonly string[],
): Promise<NodeTypesResolution> {
  if (Array.isArray(typeRoots)) {
    for (const typeRoot of typeRoots) {
      const manifestPath = join(typeRoot, "node", "package.json");
      if (await exists(manifestPath)) {
        try {
          await readObject(manifestPath);
          return { status: "resolved" };
        } catch (error) {
          return {
            status: "error",
            reason: error instanceof Error ? error.message : "unreadable package metadata",
          };
        }
      }
      if (await exists(join(typeRoot, "node", "index.d.ts"))) return { status: "resolved" };
    }
    return { status: "missing" };
  }
  try {
    const manifest = await installedPackage(root, "@types/node");
    return manifest ? { status: "resolved" } : { status: "missing" };
  } catch (error) {
    return {
      status: "error",
      reason: error instanceof Error ? error.message : "unreadable package metadata",
    };
  }
}
function diagnoseNodeTypes(
  compiler: TypeScriptResolution,
  nodeTypes: NodeTypesResolution,
  types: readonly string[] | undefined,
): { level: Diagnostic["level"]; message: string } {
  if (nodeTypes.status === "error")
    return {
      level: "WARN",
      message: `Cannot resolve @types/node (${nodeTypes.reason}); install or repair @types/node for Node.js type declarations`,
    };
  if (nodeTypes.status === "missing")
    return {
      level: "WARN",
      message:
        "Missing @types/node declarations; install @types/node as a devDependency for Node.js types",
    };
  if (compiler.status === "missing")
    return {
      level: "WARN",
      message:
        "Cannot resolve consumer TypeScript compiler; install typescript in the project to verify compilerOptions.types compatibility",
    };
  if (compiler.status === "error")
    return {
      level: "WARN",
      message: `Cannot resolve consumer TypeScript version (${compiler.reason}); verify the installed typescript package`,
    };

  const hasNode = Array.isArray(types) && (types.includes("node") || types.includes("@types/node"));
  const hasWildcard = Array.isArray(types) && types.includes("*");

  if (compiler.parsed.major >= 6) {
    if (hasNode)
      return {
        level: "PASS",
        message: `TypeScript ${compiler.version} includes @types/node via compilerOptions.types`,
      };
    if (hasWildcard)
      return {
        level: "PASS",
        message: `TypeScript ${compiler.version} discovers @types/node via wildcard compilerOptions.types ["*"]`,
      };
    if (types === undefined)
      return {
        level: "WARN",
        message: `TypeScript ${compiler.version} disables automatic @types discovery when compilerOptions.types is omitted; add "node" or "*" to compilerOptions.types`,
      };
    return {
      level: "WARN",
      message: `TypeScript ${compiler.version} requires "node" or "*" in compilerOptions.types to include @types/node`,
    };
  }

  if (types === undefined)
    return {
      level: "PASS",
      message: `TypeScript ${compiler.version} automatically discovers @types/node when compilerOptions.types is omitted`,
    };
  if (hasWildcard)
    return {
      level: "WARN",
      message: `TypeScript ${compiler.version} does not support wildcard "*" in compilerOptions.types; include "node" or omit compilerOptions.types`,
    };
  if (hasNode)
    return {
      level: "PASS",
      message: `TypeScript ${compiler.version} includes @types/node via compilerOptions.types`,
    };
  return {
    level: "WARN",
    message: `TypeScript ${compiler.version} excludes @types/node because compilerOptions.types does not include "node"`,
  };
}
export function available(project: ProjectContext, name: string): boolean {
  if (
    !project.dependencies[name] &&
    !project.devDependencies[name] &&
    !existsSync(join(project.root, "node_modules", name))
  )
    return false;
  try {
    const require = createRequire(join(project.root, "package.json"));
    let installed = false;
    let directory = project.root;
    while (true) {
      if (
        existsSync(join(directory, ".pnp.cjs")) ||
        existsSync(join(directory, "node_modules", name))
      ) {
        installed = true;
        break;
      }
      if (dirname(directory) === directory) break;
      directory = dirname(directory);
    }
    if (!installed) return false;
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
}
export async function diagnostics(project: ProjectContext): Promise<Diagnostic[]> {
  const checks: Diagnostic[] = [];
  const add = (level: Diagnostic["level"], check: string, message: string) =>
    checks.push({ level, check, message });
  add(
    satisfies(process.versions.node, ">=24.15.0") ? "PASS" : "FAIL",
    "runtime",
    `Node.js ${process.versions.node}; requires >=24.15.0 (Bun is a package manager only)`,
  );
  add(
    project.hasManifest ? "PASS" : "FAIL",
    "manifest",
    project.hasManifest ? project.root : "Create package.json with duraxis init --yes",
  );
  add(
    project.managerConflict ? "FAIL" : "PASS",
    "package-manager",
    project.managerConflict
      ? "Conflicting lockfiles; choose --package-manager explicitly"
      : (project.manager ?? "npm default (no lockfile detected)"),
  );
  add(
    "PASS",
    "workspace",
    project.workspace
      ? `Application ${project.root}; workspace ${project.workspace}; installations use the application directory`
      : "Standalone package",
  );
  const manager = project.manager ?? "npm";
  const suffixes = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  const managerAvailable = (process.env.PATH ?? "")
    .split(delimiter)
    .slice(0, 512)
    .some((directory) => suffixes.some((suffix) => existsSync(join(directory, manager + suffix))));
  add(
    managerAvailable ? "PASS" : "WARN",
    "package-manager-availability",
    managerAvailable
      ? `${manager} executable found on PATH (not executed)`
      : `Install ${manager} or add it to PATH`,
  );
  add("PASS", "module-format", project.moduleFormat);
  if (await exists(join(project.root, "tsconfig.json"))) {
    const tsconfigPath = join(project.root, "tsconfig.json");
    try {
      const ts = (await import("typescript")).default;
      const parsed = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      if (parsed.error) add("FAIL", "typescript", "Cannot parse tsconfig.json");
      else {
        const config = ts.parseJsonConfigFileContent(
          parsed.config,
          ts.sys,
          project.root,
          undefined,
          tsconfigPath,
        );
        const configError = config.errors.find(
          (diagnostic) =>
            diagnostic.code === 5083 ||
            diagnostic.code === 6053 ||
            diagnostic.code === 18000 ||
            diagnostic.code === 18051 ||
            diagnostic.code < 2000 ||
            (diagnostic.code === 5024 &&
              /'(?:extends|types|typeRoots)'/.test(
                ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
              )),
        );
        if (configError)
          add(
            "FAIL",
            "typescript",
            `Cannot resolve tsconfig.json: ${ts.flattenDiagnosticMessageText(configError.messageText, " ")}`,
          );
        else {
          const compiler = config.options;
          add(
            compiler.experimentalDecorators &&
              compiler.emitDecoratorMetadata &&
              compiler.useDefineForClassFields === false
              ? "PASS"
              : "WARN",
            "typescript",
            "ORM entities require experimentalDecorators:true, emitDecoratorMetadata:true, useDefineForClassFields:false; source configs follow package module semantics; NodeNext is supported",
          );
          const nodeTypes = diagnoseNodeTypes(
            await resolveConsumerTypeScript(project.root),
            await resolveNodeTypes(project.root, compiler.typeRoots),
            compiler.types,
          );
          add(nodeTypes.level, "typescript-node-types", nodeTypes.message);
        }
      }
    } catch (error) {
      add(
        "WARN",
        "typescript",
        `Cannot inspect tsconfig.json (${error instanceof Error ? error.message : "compiler unavailable"})`,
      );
    }
  } else
    add(
      project.language === "typescript" ? "WARN" : "SKIP",
      "typescript",
      "No tsconfig.json; use explicit fields with JavaScript decorator functions",
    );
  if (project.configFiles.length === 1) {
    try {
      const { inspectStaticConfig, property } = await import("../init/static-config.js");
      const inspection = inspectStaticConfig(
        await readFile(join(project.root, project.configFiles[0]!), "utf8"),
        project.configFiles[0]!,
      );
      const ts = (await import("typescript")).default;
      const packages = new Set(["@duraxis/core"]);
      for (const statement of inspection.ast.statements) {
        if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))
          packages.add(statement.moduleSpecifier.text);
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations) {
            const call = declaration.initializer;
            if (
              call &&
              ts.isCallExpression(call) &&
              call.expression.getText(inspection.ast) === "require" &&
              call.arguments[0] &&
              ts.isStringLiteral(call.arguments[0])
            )
              packages.add(call.arguments[0].text);
          }
      }
      for (const connection of inspection.connections.values()) {
        if (property(connection, "entities") || property(connection, "autoLoadEntities"))
          packages.add("@duraxis/orm");
        const migrations = property(connection, "migrations");
        if (migrations && migrations.initializer.kind !== ts.SyntaxKind.FalseKeyword)
          packages.add("@duraxis/migrations");
      }
      if (project.nestjs) packages.add("@duraxis/nestjs");
      for (const name of packages)
        if (name.startsWith("@duraxis/"))
          add(
            available(project, name) ? "PASS" : "FAIL",
            `package:${name}`,
            `Runtime dependency ${name} must be installed in the application`,
          );
      add(
        "PASS",
        "static-configuration",
        `Connections: ${[...inspection.connections.keys()].join(", ")}; no executable code evaluated`,
      );
    } catch {
      add(
        "WARN",
        "static-configuration",
        "Dynamic or malformed configuration; inspect manually or use config:validate --evaluate for trusted code",
      );
    }
  }
  add(
    project.configFiles.length ? "WARN" : "FAIL",
    "configuration",
    project.configFiles.length
      ? "Executable configuration detected, not evaluated. Use config:validate --evaluate only for trusted code."
      : "Run duraxis init",
  );
  return checks;
}
