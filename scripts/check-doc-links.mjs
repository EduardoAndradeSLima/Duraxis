import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const root = resolve(process.argv[2] ?? resolve(import.meta.dirname, ".."));
const markdown = [];
function visit(path) {
  if (
    ["node_modules", "dist", "coverage", "runs", ".git", ".cache"].includes(
      path.split(/[\\/]/).at(-1),
    )
  )
    return;
  const stat = statSync(path);
  if (stat.isFile()) {
    if (path.endsWith(".md")) markdown.push(path);
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) visit(resolve(path, entry.name));
  }
}
for (const name of ["README.md", ".changeset", "docs", "benchmarks", "packages"])
  visit(resolve(root, name));
if (existsSync(resolve(root, "website-context"))) visit(resolve(root, "website-context"));
const communityDocuments = [
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "SUPPORT.md",
  "GOVERNANCE.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
];
for (const name of communityDocuments)
  if (existsSync(resolve(root, name))) visit(resolve(root, name));
let errors = 0,
  diagrams = 0;
function fail(file, message) {
  console.error(`${relative(root, file)}: ${message}`);
  errors++;
}
function checkCase(path) {
  const segments = relative(root, path).split(sep);
  if (segments[0] === ".." || isAbsolute(relative(root, path))) return false;
  let current = root;
  for (const segment of segments) {
    if (!segment) continue;
    let names;
    try {
      names = readdirSync(current);
    } catch {
      return false;
    }
    if (!names.includes(segment)) return false;
    current = resolve(current, segment);
  }
  return true;
}
function stripFences(text) {
  return text.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, "");
}
function anchors(text) {
  const result = new Set();
  const used = new Set();
  for (const line of stripFences(text).split(/\r?\n/)) {
    const match = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (match) {
      const title = match[1]
        .replace(/<[^>]*>/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[`*_~]/g, "");
      const base = title
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, "")
        .replace(/ /g, "-");
      let slug = base;
      for (let suffix = 1; used.has(slug); suffix++) slug = `${base}-${suffix}`;
      used.add(slug);
      result.add(slug);
    }
    for (const id of line.matchAll(/\bid=["']([^"']+)["']/g)) result.add(id[1]);
  }
  return result;
}
for (const file of markdown) {
  const relativePath = relative(root, file).replaceAll(sep, "/");
  const name = relativePath.split("/").at(-1);
  if (
    /^(?:readme|changelog|contributing|security)\.md$/i.test(name) &&
    !/^(?:README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/.test(name)
  )
    fail(file, "conventional repository filenames must be uppercase");
  if (
    !relativePath.startsWith(".changeset/") &&
    !/^(?:README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/.test(name) &&
    !communityDocuments.includes(relativePath) &&
    !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:-[0-9]+\.[0-9]+\.[0-9]+)?\.md$/.test(name)
  )
    fail(
      file,
      "documentation filename must use lowercase kebab-case with an optional semantic version suffix",
    );
  const text = readFileSync(file, "utf8");
  for (const diagram of text.matchAll(/^```mermaid\s*\r?\n([\s\S]*?)^```\s*$/gm)) {
    diagrams++;
    const lines = diagram[1].trim().split(/\r?\n/);
    if (
      !/^(?:flowchart\s+(?:TB|TD|BT|RL|LR)|sequenceDiagram|stateDiagram-v2|classDiagram)$/.test(
        lines[0] ?? "",
      ) ||
      !lines.slice(1).some((line) => line.trim() && !line.trim().startsWith("%%"))
    )
      fail(file, "Mermaid diagram requires a supported diagram type and content");
  }
  const prose = stripFences(text);
  const targets = [...prose.matchAll(/\]\((<?[^\s)>]+>?)(?:\s+["'][^"']*["'])?\)/g)].map((match) =>
    match[1].replace(/^<|>$/g, ""),
  );
  for (const match of prose.matchAll(/^\s*\[[^\]]+\]:\s*<?([^\s>]+)>?/gm)) targets.push(match[1]);
  for (let target of targets) {
    if (
      /^packages\/[^/]+\/README\.md$/.test(relativePath) &&
      !relativePath.startsWith("packages/storage-testkit/") &&
      /^(?:\.\.\/|\.\/)/.test(target)
    )
      fail(file, `package README link does not work in an npm tarball: ${target}`);
    const repoUrl = "https://github.com/Joaopdiasventura/Duraxis/blob/main/";
    const fromRepo = target.startsWith(repoUrl);
    if (fromRepo) target = target.slice(repoUrl.length);
    else if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
    const hash = target.indexOf("#");
    let pathname = (hash < 0 ? target : target.slice(0, hash)).split("?")[0];
    let anchor = hash < 0 ? "" : target.slice(hash + 1);
    try {
      pathname = decodeURIComponent(pathname);
      anchor = decodeURIComponent(anchor);
    } catch {
      fail(file, `invalid URL encoding: ${target}`);
      continue;
    }
    const destination = pathname ? resolve(fromRepo ? root : dirname(file), pathname) : file;
    const repositoryTarget = relative(root, destination).replaceAll(sep, "/");
    if (
      !relativePath.startsWith(".changeset/") &&
      /^\.changeset\/(?!README\.md$|config\.json$)[^/]+\.md$/i.test(repositoryTarget)
    ) {
      fail(file, `permanent documentation must not reference consumable Changesets: ${target}`);
      continue;
    }
    if (!checkCase(destination)) {
      fail(file, `missing or incorrectly cased path: ${target}`);
      continue;
    }
    let actual = destination;
    if (statSync(actual).isDirectory()) {
      actual = resolve(actual, "README.md");
      if (!checkCase(actual)) {
        fail(file, `directory has no README.md: ${target}`);
        continue;
      }
    }
    if (
      anchor &&
      (!checkCase(actual) ||
        !actual.endsWith(".md") ||
        !anchors(readFileSync(actual, "utf8")).has(anchor))
    )
      fail(file, `missing anchor: ${target}`);
  }
}
if (errors) process.exitCode = 1;
else
  console.log(
    `Validated paths, casing and anchors in ${markdown.length} Markdown files; checked headers and content of ${diagrams} Mermaid diagrams (syntax not parsed).`,
  );
