import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { AdaptiveLayoutStore } from "../../../physical/strategies/adaptive/layout-store.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { ResourceScope } from "../../../resources/resource-manager.js";
import { layoutIdentity } from "../../../physical/codecs/binary/layout-format.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import type { EntityLayout } from "../../../physical/codecs/binary/layout-format.js";

const schema = {
  name: "items",
  fields: { id: { type: "string", primary: true }, a: { type: "number" } },
  indexes: [],
} as const;

it("prepares immutable layout candidates, historical references, removals and recreations", async () => {
  const storage = new MemoryStorageDriver(),
    scope = new ResourceScope({ workingBytes: 32 * 1024 * 1024, pendingOperations: 4 });
  const refs = createAdaptiveReferences(
      "test",
      new BinaryCodec().references,
      new BinaryCodec().layouts,
    ),
    store = new AdaptiveLayoutStore(storage, refs, scope, new BinaryCodec().layouts!, {
      cacheBytes: 4096,
    });
  try {
    const first = await store.prepare(schema);
    expect(await store.prepare(schema, first.reference)).toEqual(first);
    const changed = {
      ...schema,
      fields: { id: schema.fields.id, z: { type: "boolean" as const } },
    };
    const before = new Map([[schema.name, schema]]),
      after = new Map([[changed.name, changed]]),
      roots = new Map([[schema.name, first.reference]]);
    const next = await store.prepareCatalog(roots, before, after);
    const historical = (await store.load(first.reference)) as EntityLayout,
      current = (await store.load(next.get(schema.name)!)) as EntityLayout;
    expect(historical.fields.some((field) => field.name === "a")).toBe(true);
    expect(current.identities.some((field) => field.name === "a")).toBe(true);
    expect(await store.prepareCatalog(roots, before, new Map())).toEqual(new Map());
    const recreated = await store.prepareCatalog(roots, before, after, {
      recreated: new Set([schema.name]),
    });
    expect(
      ((await store.load(recreated.get(schema.name)!)) as EntityLayout).identities.some(
        (field) => field.name === "a",
      ),
    ).toBe(false);
    expect(() =>
      refs.validateLayoutKey(
        createAdaptiveReferences(
          "foreign",
          new BinaryCodec().references,
          new BinaryCodec().layouts,
        ).layoutKey(layoutIdentity(historical)),
      ),
    ).toThrow();
    await expect(store.prepareCatalog(new Map(), before, after)).rejects.toThrow("Missing");
  } finally {
    store.close();
    expect(scope.metrics().current.workingBytes).toBe(0);
    scope.close();
  }
});

it("bounds caching by bytes without imposing a 1024-layout database limit", async () => {
  const storage = new MemoryStorageDriver(),
    scope = new ResourceScope({ workingBytes: 32 * 1024 * 1024 });
  const store = new AdaptiveLayoutStore(
    storage,
    createAdaptiveReferences("test", new BinaryCodec().references, new BinaryCodec().layouts),
    scope,
    new BinaryCodec().layouts!,
    {
      cacheBytes: 4096,
    },
  );
  try {
    let first = "";
    for (let i = 0; i < 1025; i++) {
      const prepared = await store.prepare({ ...schema, name: `entity${i}` });
      if (!i) first = prepared.reference;
    }
    expect(((await store.load(first)) as EntityLayout).entity).toBe("entity0");
    expect(scope.metrics().current.workingBytes).toBeLessThanOrEqual(4096);
  } finally {
    store.close();
    scope.close();
  }
});

it("reconciles uncertain immutable writes and rejects corruption, cancellation and exhausted resources", async () => {
  const storage = new MemoryStorageDriver(),
    scope = new ResourceScope({ workingBytes: 32 * 1024 * 1024 });
  const refs = createAdaptiveReferences(
      "test",
      new BinaryCodec().references,
      new BinaryCodec().layouts,
    ),
    store = new AdaptiveLayoutStore(storage, refs, scope, new BinaryCodec().layouts!, {
      cacheBytes: 0,
    });
  const put = storage.put.bind(storage);
  storage.put = async (key, data, options) => {
    await put(key, data, options);
    throw Error("uncertain write");
  };
  try {
    const prepared = await store.prepare(schema);
    expect(((await store.load(prepared.reference)) as EntityLayout).entity).toBe(schema.name);
    const control = new AbortController();
    control.abort();
    await expect(store.load(prepared.reference, control.signal)).rejects.toThrow();
    const get = storage.get.bind(storage);
    storage.get = async (key, options) => {
      const value = await get(key, options);
      if (!value) return value;
      const data = value.data.slice();
      data[data.length - 1] = data[data.length - 1]! ^ 1;
      return { ...value, data };
    };
    await expect(store.load(prepared.reference)).rejects.toThrow("integrity");
    const tight = new ResourceScope({ workingBytes: 1 }),
      limited = new AdaptiveLayoutStore(storage, refs, tight, new BinaryCodec().layouts!, {
        cacheBytes: 0,
      });
    await expect(limited.load(prepared.reference)).rejects.toThrow("resource limit");
    limited.close();
    tight.close();
  } finally {
    store.close();
    scope.close();
  }
});
