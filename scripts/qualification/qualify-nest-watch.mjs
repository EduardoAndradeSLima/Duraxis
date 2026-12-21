import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";

// Test-only provisioning: the Nest CLI is not a permanent workspace dependency.
const root = await mkdtemp(join(tmpdir(), "duraxis-watch-qualification-"));
const run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0 ? resolve() : reject(new Error(`Qualification exited: ${code ?? signal}`)),
    );
  });
try {
  await writeFile(join(root, "package.json"), '{"private":true}');
  const npmCli = [
    join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
  ].find(existsSync);
  if (!npmCli) throw new Error("Nest watch qualification requires the npm bundled with Node.js");
  await run(
    process.execPath,
    [
      npmCli,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "@nestjs/cli@12.0.15",
    ],
    { cwd: root },
  );
  await run(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "packages/storage-s3/src/__test__/ownership/process/ownership-watch.spec.ts",
      "--maxWorkers=1",
    ],
    {
      env: { ...process.env, DURAXIS_NEST_CLI: join(root, "node_modules/@nestjs/cli/bin/nest.js") },
    },
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
