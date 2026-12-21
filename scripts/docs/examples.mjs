import {
  embeddedExamples,
  getExampleCatalog,
  exampleFingerprints,
  exampleNames,
  readmeFiles,
} from "./example-sources.mjs";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  writeFile,
  symlink,
  rm,
  copyFile,
  cp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
const root = process.cwd(),
  temp = await mkdtemp(join(tmpdir(), "duraxis-doc-examples-"));
const exampleCatalog = getExampleCatalog(root);
const execute = (args, cwd = temp) => {
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw Error(`Example validation failed: ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};
try {
  await mkdir(join(temp, "node_modules/@duraxis"), { recursive: true });
  for (const name of await readdir(join(root, "packages")))
    if (name !== "storage-testkit")
      await symlink(
        join(root, "packages", name),
        join(temp, "node_modules/@duraxis", name),
        process.platform === "win32" ? "junction" : "dir",
      );
  await mkdir(join(temp, "node_modules/@nestjs"), { recursive: true });
  for (const name of ["common", "core"])
    await symlink(
      join(root, "packages/nestjs/node_modules/@nestjs", name),
      join(temp, "node_modules/@nestjs", name),
      process.platform === "win32" ? "junction" : "dir",
    );
  await symlink(
    join(root, "node_modules/@nestjs/platform-express"),
    join(temp, "node_modules/@nestjs/platform-express"),
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const name of ["reflect-metadata", "rxjs"])
    await symlink(
      join(root, "packages/nestjs/node_modules", name),
      join(temp, "node_modules", name),
      process.platform === "win32" ? "junction" : "dir",
    );
  await writeFile(
    join(temp, "package.json"),
    JSON.stringify({ name: "duraxis-documentation-validation", private: true, type: "module" }),
  );
  await mkdir(join(temp, "src"));
  const names = exampleNames;
  for (const { id, document, source } of embeddedExamples) {
    const text = await readFile(join(root, document), "utf8");
    const blocks = [
      ...text.matchAll(
        new RegExp(
          `<!-- docs-example: ${id} -->\\s*\\n\\x60\\x60\\x60(?:ts|typescript)\\s*\\n([\\s\\S]*?)^\\x60\\x60\\x60`,
          "gm",
        ),
      ),
    ];
    if (blocks.length !== 1)
      throw Error(`${document}: expected exactly one canonical runnable block tagged ${id}`);
    const canonical = await readFile(join(root, source), "utf8");
    if (blocks[0][1] !== canonical)
      throw Error(`${document}: runnable example ${id} drifted from ${source}`);
  }
  for (const name of names)
    await copyFile(join(root, `docs/examples/${name}.ts`), join(temp, `src/${name}.ts`));
  await copyFile(
    join(root, "docs/examples/workspace-model.ts"),
    join(temp, "src/workspace-model.ts"),
  );
  await cp(join(root, "docs/examples/nestjs-http-app"), join(temp, "src/nestjs-http-app"), {
    recursive: true,
  });
  // Compile the long-running server without starting it during the self-test.
  await copyFile(join(root, "docs/examples/nestjs-server.ts"), join(temp, "src/nestjs-server.ts"));
  // Compile the S3 configuration without invoking the factory or accessing AWS.
  await copyFile(join(root, "docs/examples/s3-config.ts"), join(temp, "src/s3-config.ts"));
  // Root and changed package quick-start blocks with imports are independently typechecked.
  let blocks = 0;
  for (const file of readmeFiles) {
    const text = await readFile(join(root, file), "utf8");
    for (const match of text.matchAll(/^```(?:ts|typescript)\s*\n([\s\S]*?)^```/gm)) {
      if (!/^import /m.test(match[1])) continue;
      await writeFile(join(temp, `src/readme-${blocks++}.ts`), match[1]);
    }
  }
  await writeFile(
    join(temp, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        skipLibCheck: true,
        outDir: "dist",
        rootDir: "src",
        types: ["node"],
        typeRoots: [join(root, "node_modules/@types")],
      },
      include: ["src/**/*.ts"],
    }),
  );
  execute([join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"]);
  for (const name of names) console.log(execute([`dist/${name}.js`]).trim());
  // Exercise the manual server entry point on an ephemeral port and shut it down.
  const server = spawn(process.execPath, ["dist/nestjs-server.js"], {
    cwd: temp,
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const origin = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Server startup timed out")), 15_000);
      server.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/Listening at (http:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      server.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      server.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Server exited early: ${code}`));
      });
    });
    const response = await fetch(`${origin}/users/missing`);
    if (response.status !== 404) throw new Error(`Unexpected server response: ${response.status}`);
    console.log("Long-running NestJS server startup and HTTP request passed");
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGTERM");
      await new Promise((resolve) => server.once("exit", resolve));
    }
  }
  // This plan runs offline, writes no application files and invokes no installer.
  const cli = join(root, "packages/cli/dist/bin.js");
  const help = execute([cli, "help", "init"]);
  if (!help.includes("--driver")) throw Error("Initializer help does not match documented flags");
  const plan = execute([
    cli,
    "init",
    "--framework",
    "standalone",
    "--driver",
    "memory",
    "--no-orm",
    "--no-migrations",
    "--no-install",
    "--dry-run",
    "--yes",
    "--json",
  ]);
  JSON.parse(plan);
  // Keep CLI discovery isolated from the example project and its nested configs.
  const cliProject = join(temp, "cli-lifecycle");
  await mkdir(cliProject);
  await writeFile(
    join(cliProject, "package.json"),
    JSON.stringify({ name: "duraxis-cli-lifecycle", private: true, type: "module" }),
  );
  await symlink(
    join(temp, "node_modules"),
    join(cliProject, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const name of ["migration-smoke.mjs", "typescript-loader-smoke.mjs"])
    await copyFile(join(root, "scripts/fixtures", name), join(cliProject, name));
  console.log(execute(["migration-smoke.mjs"], cliProject).trim());
  console.log(
    `Typechecked and ran ${names.length} runnable examples; compiled ${exampleCatalog.filter((item) => item.kind === "compile-only").length} compile-only examples; checked ${embeddedExamples.length} canonical rendered examples; classified ${exampleCatalog.filter((item) => item.kind === "excerpt").length} rendered code blocks as excerpts; typechecked ${blocks} package README blocks. CLI smoke passed. No cloud access or package installation.`,
  );
  if (process.argv.includes("--record"))
    await writeFile(
      join(root, "website-context/example-validation.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          compiler: JSON.parse(
            await readFile(join(root, "node_modules/typescript/package.json"), "utf8"),
          ).version,
          sourceFingerprints: exampleFingerprints(root),
          checks: [
            "strict TypeScript compilation",
            `${names.length} local runnable examples and ${embeddedExamples.length} canonical rendered examples`,
            "compile-only S3 and NestJS server examples",
            "CLI help and offline initialization",
            "isolated CLI migration lifecycle on temporary disk",
          ],
        },
        null,
        2,
      ) + "\n",
    );
} finally {
  await rm(temp, { recursive: true, force: true });
}
