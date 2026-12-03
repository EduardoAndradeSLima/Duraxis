import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const files = [];
function visit(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) visit(file);
    else if (/\.(spec|test)\.ts$/.test(file)) {
      const source = readFileSync(file, "utf8");
      if (
        /packages[\\/](core|cli|migrations|storage|storage-disk)[\\/]/.test(file) ||
        /storage-disk|node:(fs|path|os|child_process|worker_threads)|process\.platform/.test(source)
      )
        files.push(file);
    }
  }
}
for (const entry of readdirSync("packages")) {
  const path = join("packages", entry, "src");
  try {
    visit(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
console.log(
  `Windows compatibility: ${files.length} platform-sensitive test files; full workspace runs in extended/prepublication validation.`,
);
if (process.argv.includes("--list")) {
  console.log(files.join("\n"));
  process.exit(0);
}
const result = spawnSync(
  "pnpm",
  [
    "exec",
    "vitest",
    "run",
    "--maxWorkers=2",
    "--reporter=default",
    "--reporter=json",
    "--outputFile=.cache/vitest.json",
    ...files,
  ],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
  },
);
process.exitCode = result.status ?? 1;
