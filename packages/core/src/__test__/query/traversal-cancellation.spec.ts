import { expect, it, vi } from "vitest";
import { ResourceScope, OperationCancelledError } from "../../resources/resource-manager.js";
import { TraversalBudget } from "../../resources/traversal-budget.js";
import { OperationOwner } from "../../resources/operation-owner.js";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

it("cancels promptly while retaining admission until ignored I/O cancellation drains", async () => {
  const parent = new ResourceScope({ workingBytes: 1024, pendingOperations: 1 });
  const controller = new AbortController();
  const budget = new TraversalBudget(
    undefined,
    { signal: controller.signal, maxWorkingBytes: 1024 },
    parent,
  );
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = budget.readOperation(() => blocked, 512);
  controller.abort(new Error("cancel ignored I/O"));
  await expect(result).rejects.toThrow("cancel ignored I/O");
  budget.close();
  expect(parent.metrics().current.workingBytes).toBe(512);
  expect(parent.metrics().current.pendingOperations).toBe(1);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(parent.metrics().current.workingBytes).toBe(0);
  expect(parent.metrics().current.pendingOperations).toBe(0);
  parent.close();
});

it("rejects an expired owner before a delayed timer callback can run", () => {
  const owner = new OperationOwner(
    new ResourceScope({}),
    new MemoryStorageDriver(),
    1000,
    () => {},
  );
  const now = performance.now();
  const clock = vi.spyOn(performance, "now").mockReturnValue(now + 2000);
  try {
    expect(() => owner.assertActive()).toThrow(OperationCancelledError);
  } finally {
    clock.mockRestore();
    owner.finish();
  }
});
