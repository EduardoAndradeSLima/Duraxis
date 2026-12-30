import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { BinaryCodec } from "../../physical/codecs/binary/binary-codec.js";
import { PhysicalLayoutStore } from "../../physical/shared/layouts/layout-store.js";
import { classicReferences } from "../../physical/strategies/classic/references/reference-storage.js";
import { ResourceScope } from "../../resources/resource-manager.js";
import { tracksPendingRead, TraversalBudget } from "../../resources/traversal-budget.js";

function fixture(signal?: AbortSignal) {
  const storage = new MemoryStorageDriver();
  const parent = new ResourceScope({ pendingOperations: 2 });
  const codec = new BinaryCodec();
  const refs = classicReferences("test", codec.references, codec.layouts);
  const a = new TraversalBudget(storage, signal ? { signal } : {}, parent);
  const b = new TraversalBudget(storage, {}, parent);
  const prepare = () =>
    layouts.prepare({
      name: "items",
      fields: { id: { type: "string", primary: true } },
      indexes: [],
    });
  const pending = () =>
    [parent, a.resources, b.resources].map(
      (scope) => scope.metrics().current.pendingOperations ?? 0,
    );
  const duringDecode: number[][] = [];
  const layouts = new PhysicalLayoutStore(
    storage,
    refs,
    parent,
    {
      ...codec.layouts,
      decode(bytes) {
        duringDecode.push(pending());
        return codec.layouts.decode(bytes);
      },
    },
    { cacheBytes: 0 },
  );
  const close = () => {
    a.close();
    b.close();
    layouts.close();
    parent.close();
  };
  return { storage, parent, layouts, a, b, prepare, pending, duringDecode, close };
}

it("keeps layout reservations for ordinary reads and unrelated scopes", async () => {
  const { storage, parent, layouts, a, b, prepare, pending, close } = fixture();
  try {
    const { reference, layout } = await prepare();
    const get = storage.get.bind(storage);
    const samples: number[][] = [];
    vi.spyOn(storage, "get").mockImplementation((...args) => {
      samples.push(pending());
      return get(...args);
    });
    await expect(layouts.load(reference)).resolves.toEqual(layout);
    await expect(layouts.load(reference, undefined, a.storage, b.resources)).resolves.toEqual(
      layout,
    );
    await expect(layouts.load(reference, undefined, a.storage, parent)).resolves.toEqual(layout);
    // Parent totals include reservations from both child scopes.
    expect(samples).toEqual([
      [1, 0, 0],
      [2, 1, 1],
      [2, 1, 0],
    ]);
    expect(pending()).toEqual([0, 0, 0]);
  } finally {
    close();
  }
});

it("charges one pending read per traversal sharing the same driver", async () => {
  const { storage, layouts, a, b, prepare, pending, duringDecode, close } = fixture();
  try {
    const { reference, layout } = await prepare();
    const get = storage.get.bind(storage);
    vi.spyOn(storage, "get").mockImplementation((...args) => {
      expect(pending()).toEqual([1, 1, 0]);
      return get(...args);
    });
    await expect(layouts.load(reference, undefined, a.storage, a.resources)).resolves.toEqual(
      layout,
    );
    expect(pending()).toEqual([0, 0, 0]);
    a.close();
    vi.mocked(storage.get).mockImplementation((...args) => {
      expect(pending()).toEqual([1, 0, 1]);
      return get(...args);
    });
    await expect(layouts.load(reference, undefined, b.storage, b.resources)).resolves.toEqual(
      layout,
    );
    // Resizing the memory lease must not charge the completed read again.
    expect(duringDecode).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect(pending()).toEqual([0, 0, 0]);
  } finally {
    close();
  }
});

it("keeps a cancelled layout read charged until the driver settles without blocking another traversal", async () => {
  const controller = new AbortController();
  const { storage, layouts, a, b, prepare, pending, close } = fixture(controller.signal);
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  let read: Promise<unknown> | undefined;
  try {
    const { reference, layout } = await prepare();
    const get = storage.get.bind(storage);
    vi.spyOn(storage, "get").mockImplementationOnce(async (...args) => {
      start();
      await resume;
      return get(...args);
    });
    read = layouts.load(reference, a.signal, a.storage, a.resources);
    await Promise.race([started, read]);
    expect(pending()).toEqual([1, 1, 0]);
    const reason = new Error("cancel layout read");
    controller.abort(reason);
    await expect(read).rejects.toBe(reason);
    expect(tracksPendingRead(a.storage, a.resources)).toBe(true);
    a.close();
    expect(tracksPendingRead(a.storage, a.resources)).toBe(false);
    expect(tracksPendingRead(b.storage, b.resources)).toBe(true);
    expect(pending()).toEqual([1, 1, 0]);
    await expect(layouts.load(reference, b.signal, b.storage, b.resources)).resolves.toEqual(
      layout,
    );
    expect(pending()).toEqual([1, 1, 0]);
    release();
    await expect.poll(pending).toEqual([0, 0, 0]);
  } finally {
    release();
    if (read) await Promise.allSettled([read]);
    close();
  }
});
