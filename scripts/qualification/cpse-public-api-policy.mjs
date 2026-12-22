import assert from "node:assert/strict";

// These are intentionally additive runtime exports for the public composition API.
export const additiveRuntimeExports = new Set([
  "PHYSICAL_COMPOSITION_CATALOG",
  "physicalCompositionMaturity",
]);

export function assertRuntimeExportsCompatible(baselineNames, currentNames) {
  const baseline = new Set(baselineNames),
    current = new Set(currentNames);
  const removed = [...baseline].filter((name) => !current.has(name)).sort(),
    unexpected = [...current]
      .filter((name) => !baseline.has(name) && !additiveRuntimeExports.has(name))
      .sort(),
    missingAdditions = [...additiveRuntimeExports].filter((name) => !current.has(name)).sort();

  assert.deepEqual(removed, [], "Existing CPSE runtime exports were removed");
  assert.deepEqual(
    [...additiveRuntimeExports].filter((name) => baseline.has(name)),
    [],
    "An additive runtime export already exists in the CPSE baseline",
  );
  assert.deepEqual(unexpected, [], "Unexpected runtime exports were added");
  assert.deepEqual(missingAdditions, [], "An intended additive runtime export is missing");
}

export function assertPublicMethodArities(
  name,
  baselinePrototype,
  currentPrototype,
  publicMethods,
) {
  for (const method of publicMethods) {
    const before = Object.getOwnPropertyDescriptor(baselinePrototype, method)?.value,
      after = Object.getOwnPropertyDescriptor(currentPrototype, method)?.value;
    assert.equal(typeof before, "function", `${name}.${method}: baseline public method missing`);
    assert.equal(typeof after, "function", `${name}.${method}: current public method missing`);
    assert.equal(after.length, before.length, `${name}.${method}: public method arity`);
  }
}
