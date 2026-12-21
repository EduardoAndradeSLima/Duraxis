import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, mkdtemp, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const scanner = process.argv[2];
if (!scanner) throw new Error("Usage: node scripts/security/scan-secrets.mjs /path/to/gitleaks");
const { stdout } = await promisify(execFile)(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { maxBuffer: 16 * 1024 * 1024 },
);
const directory = await mkdtemp(join(tmpdir(), "duraxis-secret-scan-"));
try {
  for (const file of new Set(stdout.split("\0").filter(Boolean))) {
    let info;
    try {
      info = await lstat(file);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    } // A tracked deletion.
    if (!info.isFile()) throw new Error(`Secret scan requires a regular repository file: ${file}`);
    const destination = resolve(directory, file);
    if (!destination.startsWith(directory + "/")) throw new Error("Invalid repository path");
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(file, destination);
  }
  await new Promise((resolveScan, reject) => {
    const child = spawn(
      scanner,
      [
        "dir",
        "--redact=100",
        "--no-banner",
        "--verbose",
        `--config=${resolve(".gitleaks.toml")}`,
        "--timeout",
        "300",
        directory,
      ],
      { stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0
        ? resolveScan()
        : reject(new Error(`Secret scan failed (exit ${code}, signal ${signal})`)),
    );
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
