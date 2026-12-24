import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { windowsTestFiles } from "./windows-test-inventory.mjs";

test("Windows compatibility inventory is explicit and covers filesystem, lifecycle, CLI, and regression suites", () => {
  assert.equal(new Set(windowsTestFiles).size, windowsTestFiles.length);
  assert.equal(windowsTestFiles.length, 100);
  for (const file of windowsTestFiles) {
    assert.match(file, /^packages\/[^/]+\/src\/.+\.spec\.ts$/);
    assert.ok(existsSync(file), `Missing Windows suite: ${file}`);
  }
  for (const required of [
    "packages/core/src/__test__/resources/document-safety.spec.ts",
    "packages/storage-disk/src/__test__/driver/async-disk-storage.driver.spec.ts",
    "packages/cli/src/__test__/commands/ownership-cancellation.spec.ts",
    "packages/storage-s3/src/__test__/ownership/process/ownership-cli-signals.spec.ts",
    "packages/storage-s3/src/__test__/ownership/concurrency/s3-concurrency.spec.ts",
  ])
    assert.ok(windowsTestFiles.includes(required), `Missing platform regression: ${required}`);
  assert.ok(
    !windowsTestFiles.includes("packages/storage-s3/src/__test__/live/s3-integration.spec.ts"),
  );
});
