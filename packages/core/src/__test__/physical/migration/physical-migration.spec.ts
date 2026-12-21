import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
it("migrates bounded cyclic foreign keys atomically and rejects undersized batches before publishing a partial graph", async () => {
  const storage = new MemoryStorageDriver(),
    source = new DuraxisDatabase({ storage, namespace: "cyclic-source" }),
    target = new DuraxisDatabase({
      storage,
      namespace: "cyclic-target",
      physicalStorage: { strategy: "adaptive" },
    });
  try {
    await source.defineCollection({
      name: "nodes",
      fields: { id: { type: "number", primary: true }, parent: { type: "number" } },
      indexes: [],
      foreignKeys: [
        {
          name: "parent",
          field: "parent",
          references: { collection: "nodes", field: "$id" },
          onDelete: "RESTRICT",
        },
      ],
    });
    await source.transaction(async (tx) => {
      await tx.insertDocument("nodes", { id: 1, parent: 2 });
      await tx.insertDocument("nodes", { id: 2, parent: 1 });
    });
    await expect(
      source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 }),
    ).rejects.toMatchObject({ resource: "cyclicMigrationBatch" });
    expect(await target.getCollectionDefinitions()).toEqual([]);
    let phase = "";
    for (let i = 0; i < 30 && phase !== "ready"; i++)
      phase = (await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 2 }))
        .phase;
    expect(phase).toBe("ready");
    await source.migratePhysicalStorage(target, { authorize: true, cutover: true });
    expect(await target.queryAll({ collection: "nodes" })).toEqual(
      await source.queryAll({ collection: "nodes" }),
    );
    await expect(target.transaction((tx) => tx.deleteDocument("nodes", 1))).rejects.toThrow();
    await target.verifyIntegrity();
  } finally {
    await source.close();
    await target.close();
  }
});
it("reconstructs evolved APSE layouts under a new physical policy and migrates empty sources", async () => {
  for (const empty of [false, true]) {
    const storage = new MemoryStorageDriver(),
      source = new DuraxisDatabase({
        storage,
        namespace: "old-layout",
        physicalStorage: { strategy: "adaptive", records: { policy: "compact" } },
      }),
      target = new DuraxisDatabase({
        storage,
        namespace: "new-layout",
        physicalStorage: { strategy: "adaptive", records: { policy: "selective" } },
      });
    try {
      if (!empty) {
        const schema = {
          name: "items",
          fields: {
            id: { type: "number" as const, primary: true },
            value: { type: "string" as const },
          },
          indexes: [],
        };
        await source.defineCollection(schema);
        await source.transaction((tx) =>
          tx.insertDocument("items", { id: 1, value: "old record" }),
        );
        await source.transaction((tx) =>
          tx.alterCollection("items", {
            ...schema,
            fields: { ...schema.fields, extra: { type: "boolean" } },
          }),
        );
        await source.transaction((tx) =>
          tx.insertDocument("items", { id: 2, value: "new record", extra: true }),
        );
      }
      let phase = "";
      for (let i = 0; i < 40 && phase !== "ready"; i++)
        phase = (await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 }))
          .phase;
      expect(phase).toBe("ready");
      await source.migratePhysicalStorage(target, { authorize: true, cutover: true });
      if (!empty)
        expect(await target.queryAll({ collection: "items" })).toEqual(
          await source.queryAll({ collection: "items" }),
        );
      expect(await target.getCollectionDefinitions()).toEqual(
        await source.getCollectionDefinitions(),
      );
      await target.verifyIntegrity();
    } finally {
      await source.close();
      await target.close();
    }
  }
});
it("resumes CPSE to APSE to CPSE migration, verifies rows, retains sequences and remaps idempotency receipts", async () => {
  const storage = new MemoryStorageDriver(),
    source = new DuraxisDatabase({ storage, namespace: "source" }),
    adaptive = new DuraxisDatabase({
      storage,
      namespace: "adaptive",
      physicalStorage: { strategy: "adaptive", records: { policy: "grouped" } },
    }),
    classic = new DuraxisDatabase({ storage, namespace: "rollback" });
  try {
    await source.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true, generated: "increment" },
        value: { type: "json" },
      },
      indexes: [],
    });
    await source.transaction(async (tx) => {
      for (let i = 0; i < 7; i++)
        await tx.insertDocument("items", { value: { i, unicode: "é😀\ud800", nullable: null } });
    });
    await source.transactionOnce("once", (tx) => tx.insertDocument("items", { value: "once" }));
    const before = await source.queryAll({ collection: "items" });
    let progress;
    for (let attempts = 0; attempts < 100; attempts++) {
      progress = await source.migratePhysicalStorage(adaptive, { authorize: true, maxRecords: 2 });
      if (progress.phase === "ready") break;
    }
    expect(progress?.phase).toBe("ready");
    expect(progress?.records).toBe(8);
    expect(
      (await source.migratePhysicalStorage(adaptive, { authorize: true, cutover: true })).phase,
    ).toBe("cutover");
    expect(await adaptive.queryAll({ collection: "items" })).toEqual(before);
    expect(await source.queryAll({ collection: "items" })).toEqual(before);
    expect(
      (
        await adaptive.transactionOnce("once", () => {
          throw Error("must not rerun");
        })
      ).applied,
    ).toBe(false);
    expect(
      (await adaptive.transaction((tx) => tx.insertDocument("items", { value: "next" }))).id,
    ).toBe(9);
    for (let attempts = 0; attempts < 100; attempts++) {
      progress = await adaptive.migratePhysicalStorage(classic, { authorize: true, maxRecords: 3 });
      if (progress.phase === "ready") break;
    }
    expect(progress?.phase).toBe("ready");
    await adaptive.migratePhysicalStorage(classic, { authorize: true, cutover: true });
    expect(await classic.queryAll({ collection: "items" })).toEqual(
      await adaptive.queryAll({ collection: "items" }),
    );
    expect(
      (await classic.transaction((tx) => tx.insertDocument("items", { value: "continued" }))).id,
    ).toBe(10);
    await source.verifyIntegrity();
    await adaptive.verifyIntegrity();
    await classic.verifyIntegrity();
  } finally {
    await source.close();
    await adaptive.close();
    await classic.close();
  }
});

it("rejects changed source/destination generations and cleans up cancellation and failed publication", async () => {
  for (const changed of ["source", "destination", "publication", "cancel"] as const) {
    const storage = new MemoryStorageDriver(),
      source = new DuraxisDatabase({ storage, namespace: `src-${changed}` }),
      target = new DuraxisDatabase({
        storage,
        namespace: `dst-${changed}`,
        physicalStorage: { strategy: "adaptive" },
      });
    try {
      await source.defineCollection({
        name: "items",
        fields: { id: { type: "number", primary: true }, value: { type: "string" } },
        indexes: [],
      });
      await source.transaction(async (tx) => {
        for (let id = 0; id < 4; id++) await tx.insertDocument("items", { id, value: "safe" });
      });
      await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 });
      if (changed === "source") {
        await source.transaction((tx) => tx.updateDocument("items", 0, { value: "changed" }));
        await expect(source.migratePhysicalStorage(target, { authorize: true })).rejects.toThrow(
          "binding mismatch",
        );
      }
      if (changed === "destination") {
        await target.transaction((tx) => tx.updateDocument("items", 0, { value: "changed" }));
        await expect(source.migratePhysicalStorage(target, { authorize: true })).rejects.toThrow(
          "Destination changed",
        );
      }
      if (changed === "publication") {
        const put = storage.put.bind(storage),
          spy = vi.spyOn(storage, "put").mockImplementation((key, value, options) => {
            if (key === "dst-publication/manifest") throw Error("publication failed");
            return put(key, value, options);
          });
        await expect(
          source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 }),
        ).rejects.toThrow();
        spy.mockRestore();
        expect(await target.getDocument("items", 1)).toBeNull();
        expect(
          (await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 })).records,
        ).toBe(2);
      }
      if (changed === "cancel") {
        const abort = new AbortController();
        abort.abort(Error("cancel migration"));
        await expect(
          source.migratePhysicalStorage(target, { authorize: true, signal: abort.signal }),
        ).rejects.toThrow("cancel migration");
        expect(
          (await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 })).records,
        ).toBe(2);
      }
      await source.verifyIntegrity();
      await target.verifyIntegrity();
    } finally {
      await source.close();
      await target.close();
    }
  }
});

it("migrates foreign-key parents before children and preserves primary/secondary indexes", async () => {
  const storage = new MemoryStorageDriver(),
    source = new DuraxisDatabase({ storage, namespace: "parent-source" }),
    target = new DuraxisDatabase({
      storage,
      namespace: "child-target",
      physicalStorage: { strategy: "adaptive" },
    });
  try {
    await source.defineCollections([
      {
        name: "parents",
        fields: { id: { type: "number", primary: true }, name: { type: "string" } },
        indexes: [{ name: "name", field: "name", unique: true }],
      },
      {
        name: "children",
        fields: { id: { type: "number", primary: true }, parent: { type: "number" } },
        indexes: [],
        foreignKeys: [
          {
            name: "parent",
            field: "parent",
            references: { collection: "parents", field: "$id" },
            onDelete: "RESTRICT",
          },
        ],
      },
    ]);
    await source.transaction(async (tx) => {
      await tx.insertDocument("parents", { id: 1, name: "one" });
      await tx.insertDocument("children", { id: 2, parent: 1 });
    });
    let phase = "";
    for (let i = 0; i < 30 && phase !== "ready"; i++)
      phase = (await source.migratePhysicalStorage(target, { authorize: true, maxRecords: 1 }))
        .phase;
    expect(phase).toBe("ready");
    await source.migratePhysicalStorage(target, { authorize: true, cutover: true });
    expect(await target.getDocument("children", 2)).toEqual({ parent: 1 });
    await expect(
      target.transaction((tx) => tx.insertDocument("parents", { id: 3, name: "one" })),
    ).rejects.toThrow();
    await target.verifyIntegrity();
  } finally {
    await source.close();
    await target.close();
  }
});
