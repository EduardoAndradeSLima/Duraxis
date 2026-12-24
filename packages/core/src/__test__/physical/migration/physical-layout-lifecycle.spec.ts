import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import { createAdaptiveMetadata } from "../../../physical/strategies/adaptive/metadata.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { verifyOfflineRecovery } from "../../../recovery/offline-recovery.js";

const schemaV1 = {
  name: "layout_items",
  fields: {
    id: { type: "string", primary: true },
    value: { type: "string" },
  },
  indexes: [],
} as const;

const schemaV2 = {
  ...schemaV1,
  fields: { ...schemaV1.fields, extra: { type: "boolean", nullable: true } },
} as const;

async function manifest(storage: MemoryStorageDriver, strategy: "classic" | "adaptive") {
  const value = await storage.get("__duraxis/v1/manifest");
  if (!value) throw new Error("Missing persisted manifest");
  const codec = new BinaryCodec();
  if (strategy === "classic")
    return codec.metadata.manifests.decode(value.data, { scope: "global" });
  const references = createAdaptiveReferences("__duraxis/v1", codec.references, codec.layouts);
  return createAdaptiveMetadata(
    "__duraxis/v1",
    references,
    undefined,
    undefined,
    codec.metadata,
  ).decodeManifest(value.data);
}

it.for(["classic", "adaptive"] as const)(
  "publishes, evolves, rolls back, reopens, recovers and reclaims %s Binary layouts safely",
  async (strategy) => {
    const storage = new MemoryStorageDriver(),
      physicalStorage = strategy === "adaptive" ? { strategy } : undefined,
      options = {
        storage,
        ...(physicalStorage ? { physicalStorage } : {}),
        physicalCodec: BinaryCodec,
      },
      recoveryOptions = {
        ...(physicalStorage ? { physicalStorage } : {}),
        physicalCodec: BinaryCodec,
      };
    let database = new DuraxisDatabase(options);

    try {
      await database.defineCollection(schemaV1);
      const published = await manifest(storage, strategy),
        initialLayout = published.physicalLayouts?.get("layout_items"),
        initialLineage = published.physicalLineages?.get("layout_items");
      expect(initialLayout).toBeDefined();
      expect(initialLineage).toBe(published.transactionId);

      await database.transaction((transaction) =>
        transaction.insertDocument("layout_items", { id: "old", value: "before" }),
      );

      const initial = await manifest(storage, strategy);
      expect(initial.physicalLayouts?.get("layout_items")).toBe(initialLayout);
      expect(initial.physicalLineages?.get("layout_items")).toBe(initialLineage);
      expect(await storage.get(initialLayout!)).not.toBeNull();

      await expect(
        database.transaction((transaction) => {
          transaction.alterCollection("layout_items", schemaV2);
          throw new Error("rollback layout binding");
        }),
      ).rejects.toThrow("rollback layout binding");
      const rolledBack = await manifest(storage, strategy);
      expect(rolledBack.physicalLayouts?.get("layout_items")).toBe(initialLayout);
      expect(rolledBack.physicalLineages?.get("layout_items")).toBe(initialLineage);
      expect((await database.getDocument("layout_items", "old"))?.value).toBe("before");

      await database.transaction((transaction) =>
        transaction.alterCollection("layout_items", schemaV2),
      );
      await database.transaction((transaction) =>
        transaction.insertDocument("layout_items", {
          id: "new",
          value: "after",
          extra: true,
        }),
      );
      const evolved = await manifest(storage, strategy),
        evolvedLayout = evolved.physicalLayouts?.get("layout_items");
      expect(evolvedLayout).toBeDefined();
      expect(evolvedLayout).not.toBe(initialLayout);
      expect(evolved.physicalLineages?.get("layout_items")).toBe(initialLineage);
      expect(await database.getDocument("layout_items", "old")).toEqual({ value: "before" });
      expect(await database.getDocument("layout_items", "new")).toEqual({
        value: "after",
        extra: true,
      });
      expect(await storage.get(initialLayout!)).not.toBeNull();
      await database.collectGarbage(storage, {
        dryRun: false,
        exclusiveMaintenance: true,
        olderThanMs: 0,
      });
      expect(await storage.get(initialLayout!)).not.toBeNull();

      await database.close();
      await verifyOfflineRecovery(storage, recoveryOptions);
      database = new DuraxisDatabase(options);
      expect(await database.getDocument("layout_items", "old")).toEqual({ value: "before" });
      expect(await database.getDocument("layout_items", "new")).toEqual({
        value: "after",
        extra: true,
      });

      await database.transaction((transaction) => transaction.dropCollection("layout_items"));
      await database.defineCollection(schemaV2);
      const recreated = await manifest(storage, strategy);
      expect(recreated.physicalLineages?.get("layout_items")).not.toBe(initialLineage);
      expect(recreated.physicalLayouts?.has("layout_items")).toBe(true);
      expect(await database.getDocument("layout_items", "old")).toBeNull();

      await database.collectGarbage(storage, {
        dryRun: false,
        exclusiveMaintenance: true,
        olderThanMs: 0,
      });
      expect(await storage.get(recreated.physicalLayouts!.get("layout_items")!)).not.toBeNull();
      expect(await storage.get(initialLayout!)).toBeNull();
      const definitions = await database.getCollectionDefinitions();
      expect(definitions).toHaveLength(1);
      expect(definitions[0]?.name).toBe("layout_items");
      expect(definitions[0]?.fields?.extra?.type).toBe("boolean");
      await database.verifyIntegrity();
    } finally {
      await database.close();
    }
  },
);
