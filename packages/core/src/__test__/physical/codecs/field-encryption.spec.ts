import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, recordKey } from "../../../index.js";
import { FieldEncryption } from "../../../security/field-encryption.js";
import { PrefixJSONCodec } from "../../physical-codec-driver-conformance.js";

const schema = {
  name: "readers",
  allowAdditionalFields: false,
  fields: {
    id: { type: "string", primary: true },
    name: { type: "string" },
    notes: { type: "string", required: true, encrypted: { mode: "randomized" } },
    count: { type: "number", encrypted: { mode: "randomized" } },
  },
  indexes: [],
} as const;
const encryption = { keys: { personal: Buffer.alloc(32, 1) } };
const reader = { id: "a", name: "Ada", notes: "private note", count: 42 };

for (const physicalCodec of ["json", "segmented", "binary", PrefixJSONCodec] as const)
  for (const strategy of ["classic", "adaptive"] as const)
    it(`${strategy} + ${typeof physicalCodec === "string" ? physicalCodec : physicalCodec.name} preserves encrypted fields across updates and reopen`, async () => {
      const options = {
        storage: new MemoryStorageDriver(),
        physicalCodec,
        encryption,
        ...(strategy === "adaptive" ? { physicalStorage: { strategy } } : {}),
      };
      let db = new DuraxisDatabase(options);
      try {
        await db.defineCollection(schema);
        await db.transaction(async (tx) => {
          await tx.insertDocument("readers", reader);
          expect(await tx.getDocument("readers", "a")).toStrictEqual({ name: "Ada" });
        });
        const raw = await db.snapshot((r) => r.get(recordKey("readers", "a")));
        expect(Buffer.from(raw!).includes(reader.notes)).toBe(false);
        await db.transaction((tx) => tx.updateDocument("readers", "a", { name: "Grace" }));
        await db.close();
        db = new DuraxisDatabase(options);
        expect(await db.getDocument("readers", "a")).toStrictEqual({ name: "Grace" });
        const rows = await db.queryAll({
          collection: "readers",
          projection: ["notes"],
          decrypt: true,
        });
        expect(rows[0]!.document).toStrictEqual({ notes: reader.notes });
        expect(
          (await db.queryAll({ collection: "readers", decrypt: ["count"] }))[0]!.document,
        ).toStrictEqual({ name: "Grace", count: 42 });
        await db.verifyIntegrity();
      } finally {
        await db.close();
      }
    });

it("reorganizes encrypted records without decrypting or replacing envelopes", async () => {
  const options = {
    storage: new MemoryStorageDriver(),
    encryption,
    physicalStorage: { strategy: "adaptive" as const, records: { policy: "compact" as const } },
  };
  let db = new DuraxisDatabase(options);
  const notes = "x".repeat(32768);
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("readers", { ...reader, notes }));
    const encrypt = vi.spyOn(FieldEncryption.prototype, "encrypt");
    const decrypt = vi.spyOn(FieldEncryption.prototype, "decrypt");
    try {
      const result = await db.reorganizePhysicalRecords("readers", {
        authorize: true,
        projectedFields: ["name"],
        expectedReads: 1000,
        policy: "selective",
      });
      expect(result.converted).toBe(1);
      expect(encrypt).not.toHaveBeenCalled();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      encrypt.mockRestore();
      decrypt.mockRestore();
    }
    await db.close();
    db = new DuraxisDatabase(options);
    expect(
      (await db.queryAll({ collection: "readers", decrypt: true }))[0]!.document,
    ).toStrictEqual({ name: "Ada", notes, count: 42 });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("keeps encrypted fields when converting classic records to segmented storage", async () => {
  const storage = new MemoryStorageDriver();
  let db = new DuraxisDatabase({ storage, encryption });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("readers", reader));
    await db.close();
    db = new DuraxisDatabase({ storage, encryption, recordFormat: "segmented" });
    expect((await db.convertRecords("readers")).converted).toBe(1);
    await db.close();
    db = new DuraxisDatabase({ storage, encryption, recordFormat: "segmented" });
    expect(
      (await db.queryAll({ collection: "readers", decrypt: true }))[0]!.document,
    ).toStrictEqual({ name: "Ada", notes: reader.notes, count: 42 });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("rejects a namespace migration before creating the destination catalog", async () => {
  const storage = new MemoryStorageDriver();
  const source = new DuraxisDatabase({ storage, encryption, namespace: "source" });
  const target = new DuraxisDatabase({
    storage,
    encryption,
    namespace: "target",
    physicalStorage: { strategy: "adaptive" },
  });
  try {
    await source.defineCollection(schema);
    await source.transaction((tx) => tx.insertDocument("readers", reader));
    await expect(source.migratePhysicalStorage(target, { authorize: true })).rejects.toThrow(
      /encrypted fields/,
    );
    expect(await target.getCollectionDefinitions()).toHaveLength(0);
  } finally {
    await source.close();
    await target.close();
  }
});
