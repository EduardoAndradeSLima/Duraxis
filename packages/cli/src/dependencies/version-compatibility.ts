export interface Version {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}
const NUMERIC = "(?:0|[1-9]\\d*)";
const PRERELEASE_ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const PRERELEASE = `${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*`;
const BUILD = "[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*";
const VERSION_PATTERN = new RegExp(
  `^(?:v)?(${NUMERIC})\\.(${NUMERIC})\\.(${NUMERIC})(?:-(${PRERELEASE}))?(?:\\+(${BUILD}))?$`,
);
const RANGE_PART_PATTERN = new RegExp(
  `^(\\^|~|>=|<=|>|<|=)?(${NUMERIC})(?:\\.(${NUMERIC}|x|\\*))?(?:\\.(${NUMERIC}|x|\\*))?(?:-(${PRERELEASE}))?(?:\\+(${BUILD}))?$`,
);
export function version(value: string): Version {
  const m = VERSION_PATTERN.exec(value);
  if (!m) throw new Error("Unsupported version format in package metadata");
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? "" };
}
function comparePrerelease(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const left = a.split("."),
    right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i],
      y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x),
      yNum = /^\d+$/.test(y);
    if (xNum && yNum) return BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0;
    if (xNum) return -1;
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function compareVersions(x: Version, y: Version): number {
  return (
    x.major - y.major ||
    x.minor - y.minor ||
    x.patch - y.patch ||
    comparePrerelease(x.prerelease, y.prerelease)
  );
}
export function compare(a: string, b: string): number {
  return compareVersions(version(a), version(b));
}
export function satisfies(actual: string, range: string): boolean {
  const target = version(actual);
  return range
    .trim()
    .replace(/([><=~^])\s+/g, "$1")
    .split(/\s*\|\|\s*/)
    .map((branch) => {
      if (!branch) throw new Error("Empty version range");
      let prereleaseAllowed = !target.prerelease;
      const matched = branch
        .split(/\s+/)
        .map((part) => {
          if (part === "*" || part === "latest") return true;
          const m = RANGE_PART_PATTERN.exec(part);
          const anyMinor = m?.[3] === undefined || /^(x|\*)$/.test(m[3]);
          const anyPatch = m?.[4] === undefined || /^(x|\*)$/.test(m[4]);
          if (
            !m ||
            ((anyMinor || anyPatch) && (m[5] || m[6])) ||
            (anyMinor && m[4] !== undefined && !anyPatch)
          )
            throw new Error(
              "Unsupported version range syntax. Use exact, caret, tilde, wildcard or comparator ranges.",
            );
          const op = m[1] ?? "";
          const major = Number(m[2]);
          const minor = anyMinor ? 0 : Number(m[3]);
          const patch = anyMinor || anyPatch ? 0 : Number(m[4]);
          const prerelease = m[5] ?? "";
          if (
            prerelease &&
            target.major === major &&
            target.minor === minor &&
            target.patch === patch
          )
            prereleaseAllowed = true;
          const base: Version = { major, minor, patch, prerelease };
          const delta = compareVersions(target, base);
          const partialUpper: Version | undefined = anyMinor
            ? { major: major + 1, minor: 0, patch: 0, prerelease: "" }
            : anyPatch
              ? { major, minor: minor + 1, patch: 0, prerelease: "" }
              : undefined;
          if (op === ">" && partialUpper) return compareVersions(target, partialUpper) >= 0;
          if (op === "<=" && partialUpper)
            return compareVersions(target, { ...partialUpper, prerelease: "0" }) < 0;
          if (op === "<" && partialUpper)
            return compareVersions(target, { ...base, prerelease: "0" }) < 0;
          if (op === ">=") return delta >= 0;
          if (op === ">") return delta > 0;
          if (op === "<=") return delta <= 0;
          if (op === "<") return delta < 0;
          let upper = partialUpper;
          if (op === "^")
            upper =
              anyMinor || major
                ? { major: major + 1, minor: 0, patch: 0, prerelease: "" }
                : minor || anyPatch
                  ? { major: 0, minor: minor + 1, patch: 0, prerelease: "" }
                  : { major: 0, minor: 0, patch: patch + 1, prerelease: "" };
          else if (op === "~")
            upper = anyMinor
              ? { major: major + 1, minor: 0, patch: 0, prerelease: "" }
              : { major, minor: minor + 1, patch: 0, prerelease: "" };
          return (
            delta >= 0 &&
            (upper ? compareVersions(target, { ...upper, prerelease: "0" }) < 0 : delta === 0)
          );
        })
        .every(Boolean);
      return matched && prereleaseAllowed;
    })
    .some(Boolean);
}
