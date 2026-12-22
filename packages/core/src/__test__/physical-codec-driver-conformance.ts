import { expect, it } from "vitest";
import type { StorageDriver } from "@duraxis/storage";
import { DuraxisDatabase } from "../database/duraxis-database.js";
import { JSONCodec } from "../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../physical/codecs/binary/binary-codec.js";
import { sha256 } from "../integrity/integrity.js";

export class PrefixJSONCodec extends JSONCodec {
  public override readonly id: string = "prefix-json-v1";
  public override readonly formatIdentity: string = "prefix-json-v1";
  public override readonly records = (() => {
    const base = new JSONCodec().records,
      prefix = Uint8Array.of(0x43, 0x4a, 0x30, 0x31),
      addPrefix = (bytes: Uint8Array) => {
        const result = new Uint8Array(prefix.length + bytes.length);
        result.set(prefix);
        result.set(bytes, prefix.length);
        return result;
      },
      stripPrefix = (bytes: Uint8Array) => {
        if (bytes.length < prefix.length || !prefix.every((value, index) => bytes[index] === value))
          throw new Error("Invalid prefix JSON record");
        return bytes.subarray(prefix.length);
      };
    return Object.freeze({
      ...base,
      encode(
        value: Parameters<typeof base.encode>[0],
        schema?: Parameters<typeof base.encode>[1],
        layout?: unknown,
        limits?: Parameters<typeof base.encode>[3],
        encoding?: Parameters<typeof base.encode>[4],
      ) {
        return addPrefix(base.encode(value, schema, layout, limits, encoding));
      },
      encodeDetailed(
        value: Parameters<typeof base.encodeDetailed>[0],
        schema?: Parameters<typeof base.encodeDetailed>[1],
        layout?: unknown,
        limits?: Parameters<typeof base.encodeDetailed>[3],
        encoding?: Parameters<typeof base.encodeDetailed>[4],
      ) {
        const bytes = addPrefix(base.encode(value, schema, layout, limits, encoding));
        return {
          bytes,
          persistedBytes: bytes,
          preparedSize: bytes.length,
          serializedSize: bytes.length,
          logicalSize: base.logicalSize(value, schema, layout),
          integrity: { algorithm: "sha-256" as const, digest: sha256(bytes) },
          representation: {
            kind: "self-describing" as const,
            formatIdentity: "prefix-json-v1",
          },
        };
      },
      finalize(bytes: Uint8Array) {
        return bytes;
      },
      finalizationWorkingBytes() {
        return 0;
      },
      decode(
        bytes: Uint8Array,
        schema?: Parameters<typeof base.decode>[1],
        layout?: unknown,
        maximum?: number,
      ) {
        return base.decode(stripPrefix(bytes), schema, layout, maximum);
      },
      serializedSize(
        value: Parameters<typeof base.serializedSize>[0],
        schema?: Parameters<typeof base.serializedSize>[1],
        layout?: unknown,
      ) {
        return base.serializedSize(value, schema, layout) + prefix.length;
      },
      verifyReference(_reference: Parameters<typeof base.verifyReference>[0], bytes: Uint8Array) {
        stripPrefix(bytes);
      },
      decodeFields(
        bytes: Uint8Array,
        fields: readonly string[],
        schema?: Parameters<typeof base.decodeFields>[2],
        layout?: unknown,
      ) {
        return base.decodeFields(stripPrefix(bytes), fields, schema, layout);
      },
    });
  })();
}

const codecs = [JSONCodec, SegmentedCodec, BinaryCodec, PrefixJSONCodec] as const;

export function definePhysicalCodecDriverSuite(
  driverName: string,
  createStorage: () => StorageDriver | Promise<StorageDriver>,
): void {
  for (const strategy of ["classic", "adaptive"] as const)
    for (const Codec of codecs)
      it(`${driverName}: ${strategy} + ${Codec.name} creates, reopens, mutates and queries`, async () => {
        const storage = await createStorage(),
          options = {
            storage,
            namespace: "codec-conformance",
            physicalCodec: Codec,
            optimizer: {
              strategy: "cost-based" as const,
              statistics: { autoAnalyze: false, persist: false },
            },
            ...(strategy === "adaptive"
              ? {
                  physicalStorage: {
                    strategy: "adaptive" as const,
                    indexes: { maxEntries: 3 },
                  },
                }
              : {}),
          },
          database = new DuraxisDatabase(options);
        try {
          await database.defineCollection({
            name: "matrix",
            fields: {
              id: { type: "number", primary: true },
              value: { type: "string" },
              payload: { type: "string" },
            },
            indexes: [{ name: "by_value", field: "value", unique: false }],
          });
          await database.transaction(async (tx) => {
            for (let id = 0; id < 40; id++)
              await tx.insertDocument("matrix", {
                id,
                value: id === 1 ? "héllo" : `value-${id}`,
                payload: `p-${id}`,
              });
          });
          expect(await database.getDocument("matrix", 1)).toEqual({
            value: "héllo",
            payload: "p-1",
          });
          expect(
            await database.queryAll({
              collection: "matrix",
              where: { type: "comparison", field: "$id", operator: "gte", value: 38 },
              projection: ["value"],
            }),
          ).toEqual([
            { id: 38, document: { value: "value-38" } },
            { id: 39, document: { value: "value-39" } },
          ]);
          await database.transaction((tx) => tx.updateDocument("matrix", 2, { value: "changed" }));
          await expect(
            database.transaction(async (tx) => {
              await tx.updateDocument("matrix", 2, { value: "rolled-back" });
              throw new Error("rollback");
            }),
          ).rejects.toThrow("rollback");
          expect(await database.getDocument("matrix", 2)).toMatchObject({ value: "changed" });
          await database.verifyIntegrity();
        } finally {
          await database.close();
        }

        const reopened = new DuraxisDatabase(options);
        try {
          expect(await reopened.getDocument("matrix", 1)).toEqual({
            value: "héllo",
            payload: "p-1",
          });
          expect(await reopened.queryAll({ collection: "matrix" })).toHaveLength(40);
        } finally {
          await reopened.close();
        }

        if (strategy === "classic" && Codec === BinaryCodec) {
          const records = await storage.list(`${options.namespace}/objects/`);
          expect(records.length).toBeGreaterThan(0);
          let verifiedRecords = 0;
          for (const record of records) {
            const stored = await storage.get(record.key);
            expect(stored).not.toBeNull();
            expect(new TextDecoder().decode(stored!.data.subarray(0, 4))).toBe("DBF1");
            verifiedRecords++;
          }
          expect(verifiedRecords).toBe(records.length);
        }
        if (strategy === "adaptive") {
          const Incompatible = Codec === BinaryCodec ? JSONCodec : BinaryCodec,
            mismatched = new DuraxisDatabase({ ...options, physicalCodec: Incompatible });
          try {
            await expect(mismatched.getDocument("matrix", 1)).rejects.toThrow(/codec|layout/i);
          } finally {
            await mismatched.close();
          }
        }
        if (strategy === "adaptive" && (Codec === JSONCodec || Codec === SegmentedCodec)) {
          const Compatible = Codec === JSONCodec ? SegmentedCodec : JSONCodec,
            compatible = new DuraxisDatabase({ ...options, physicalCodec: Compatible });
          try {
            expect(await compatible.getDocument("matrix", 1)).toEqual({
              value: "héllo",
              payload: "p-1",
            });
          } finally {
            await compatible.close();
          }
        }
        if (strategy === "classic" && Codec === PrefixJSONCodec) {
          const writes = storage.getMetrics?.().writes,
            mismatched = new DuraxisDatabase({ ...options, physicalCodec: JSONCodec });
          try {
            await expect(mismatched.getDocument("matrix", 1)).rejects.toThrow(/codec identity/i);
            expect(storage.getMetrics?.().writes).toBe(writes);
          } finally {
            await mismatched.close();
          }
        }
        await storage.close?.();
      });
}
