import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { StorageDriver } from "@duraxis/storage";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type CodecName = "json" | "segmented" | "binary" | "custom";
export type PhysicalStrategyName = "classic" | "adaptive";
export interface AdaptiveConformancePolicy {
  readonly records: "compact" | "grouped" | "selective";
  readonly indexes: "fixed" | "adaptive";
}

interface ConformanceTransaction {
  insertDocument(collection: string, value: Record<string, unknown>): Promise<unknown>;
  updateDocument(
    collection: string,
    id: number,
    changes: Record<string, unknown>,
  ): Promise<unknown>;
}

interface ConformanceDatabase {
  defineCollection(value: {
    name: string;
    fields: Record<string, { type: "number" | "string"; primary?: boolean }>;
    indexes: readonly { name: string; field: string; unique: boolean }[];
  }): Promise<unknown>;
  transaction<T>(operation: (transaction: ConformanceTransaction) => Promise<T> | T): Promise<T>;
  getDocument(collection: string, id: number): Promise<unknown>;
  queryAll(query: {
    collection: string;
    where?: {
      type: "comparison";
      field: string;
      operator: "gte";
      value: number;
    };
    projection?: readonly string[];
  }): Promise<readonly unknown[]>;
  aggregateAll(query: any): Promise<readonly unknown[]>;
  verifyIntegrity(): Promise<unknown>;
  close(): Promise<void>;
}

export function createPrefixJSONCodec(JSONCodec: new () => any): new () => any {
  return class PrefixJSONCodec extends JSONCodec {
    public readonly id = "prefix-json-v1";
    public readonly formatIdentity = "prefix-json-v1";
    public readonly records = (() => {
      const base = new JSONCodec().records,
        prefix = Uint8Array.of(0x43, 0x4a, 0x30, 0x31),
        addPrefix = (bytes: Uint8Array) => {
          const result = new Uint8Array(prefix.length + bytes.length);
          result.set(prefix);
          result.set(bytes, prefix.length);
          return result;
        },
        stripPrefix = (bytes: Uint8Array) => {
          if (
            bytes.length < prefix.length ||
            !prefix.every((value, index) => bytes[index] === value)
          )
            throw new Error("Invalid prefix JSON record");
          return bytes.subarray(prefix.length);
        };
      return Object.freeze({
        ...base,
        encode(...args: any[]) {
          return addPrefix(base.encode(...args));
        },
        encodeDetailed(...args: any[]) {
          const descriptor = base.encodeDetailed(...args),
            bytes = addPrefix(descriptor.bytes);
          return {
            ...descriptor,
            bytes,
            persistedBytes: bytes,
            preparedSize: bytes.byteLength,
            serializedSize: bytes.byteLength,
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
        decode(bytes: Uint8Array, ...args: any[]) {
          return base.decode(stripPrefix(bytes), ...args);
        },
        serializedSize(...args: any[]) {
          return base.serializedSize(...args) + prefix.byteLength;
        },
        verifyReference(reference: unknown, bytes: Uint8Array) {
          base.verifyReference(reference, stripPrefix(bytes));
        },
        decodeFields(bytes: Uint8Array, fields: readonly string[], ...args: any[]) {
          return base.decodeFields(stripPrefix(bytes), fields, ...args);
        },
      });
    })();
  };
}

export function createPhysicalCodecDatabaseAdapter(
  Database: new (options: any) => any,
  codecs: Readonly<Record<CodecName, new () => any>>,
): (
  storage: StorageDriver,
  namespace: string,
  codec: CodecName,
  strategy: PhysicalStrategyName,
  policy?: AdaptiveConformancePolicy,
) => ConformanceDatabase {
  return (storage, namespace, codec, strategy, policy) => {
    const database = new Database({
      storage,
      namespace,
      physicalCodec: codecs[codec],
      optimizer: {
        strategy: "cost-based",
        statistics: { autoAnalyze: false, persist: false },
      },
      ...(strategy === "adaptive"
        ? {
            physicalStorage: {
              strategy: "adaptive",
              records: { policy: policy?.records ?? "compact" },
              indexes: {
                policy: policy?.indexes ?? "fixed",
                leafBytes: 4096,
                internalBytes: 4096,
                maxEntries: 3,
              },
              maintenance: { mode: "manual" },
            },
          }
        : {}),
    });
    return {
      defineCollection: (value) => database.defineCollection(value),
      transaction: (operation) =>
        database.transaction((tx: ConformanceTransaction) => operation(tx)),
      getDocument: (collection, id) => database.getDocument(collection, id),
      queryAll: (query) => database.queryAll(query),
      aggregateAll: (query) => database.aggregateAll(query),
      verifyIntegrity: () => database.verifyIntegrity(),
      close: () => database.close(),
    };
  };
}

export function definePhysicalCodecDriverSuite(
  driverName: string,
  createStorage: () => StorageDriver | Promise<StorageDriver>,
  createDatabase: (
    storage: StorageDriver,
    namespace: string,
    codec: CodecName,
    strategy: PhysicalStrategyName,
    policy?: AdaptiveConformancePolicy,
  ) => ConformanceDatabase,
): void {
  it(`${driverName}: competing compositions race from empty storage and leave one consistent identity`, async () => {
    const storage = await createStorage(),
      namespace = `composition-admission-${driverName.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`,
      track = () => {
        let successfulPuts = 0;
        const driver = new Proxy(storage, {
          get(target, property) {
            if (property === "put")
              return async (...args: Parameters<StorageDriver["put"]>) => {
                const result = await target.put(...args);
                if (result.success) successfulPuts++;
                return result;
              };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        return { driver, successfulPuts: () => successfulPuts };
      },
      adaptiveStorage = track(),
      classicStorage = track(),
      adaptive = createDatabase(adaptiveStorage.driver, namespace, "binary", "adaptive"),
      classic = createDatabase(classicStorage.driver, namespace, "json", "classic");
    try {
      const racing = await Promise.allSettled([
        adaptive.defineCollection({
          name: "admission",
          fields: { id: { type: "number", primary: true } },
          indexes: [],
        }),
        classic.defineCollection({
          name: "admission",
          fields: { id: { type: "number", primary: true } },
          indexes: [],
        }),
      ]);
      expect(racing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(racing.filter((result) => result.status === "rejected")).toHaveLength(1);
      const prefix = `${namespace}/`,
        identityObject = await storage.get(`${prefix}composition`),
        manifestObject = await storage.get(`${prefix}manifest`);
      if (!identityObject || !manifestObject)
        throw new Error("Composition race did not publish identity and manifest");
      const identity = JSON.parse(new TextDecoder().decode(identityObject.data)) as {
        engineIdentity: string;
        codecFormatIdentity: string;
      };
      if (identity.engineIdentity === "adaptive-v1") {
        expect(identity.codecFormatIdentity).toBe("binary-v1");
        expect(new TextDecoder().decode(manifestObject.data.subarray(0, 4))).toBe("DBH1");
        expect(adaptiveStorage.successfulPuts()).toBeGreaterThan(0);
        expect(classicStorage.successfulPuts()).toBe(0);
        await expect(classic.verifyIntegrity()).rejects.toThrow(/composition|identity/i);
        await adaptive.verifyIntegrity();
      } else {
        expect(identity.engineIdentity).toBe("classic-v1");
        expect(identity.codecFormatIdentity).toBe("cpse-json-segmented-v1");
        expect(new TextDecoder().decode(manifestObject.data).trimStart()[0]).toBe("{");
        expect(classicStorage.successfulPuts()).toBeGreaterThan(0);
        expect(adaptiveStorage.successfulPuts()).toBe(0);
        await expect(adaptive.verifyIntegrity()).rejects.toThrow(/composition|identity/i);
        await classic.verifyIntegrity();
      }
      expect(await storage.get(`${prefix}composition`)).toMatchObject({
        version: identityObject.version,
        data: identityObject.data,
      });
    } finally {
      await adaptive.close();
      await classic.close();
      await storage.close?.();
    }
  });

  const adaptivePolicies: readonly AdaptiveConformancePolicy[] = [
    { records: "compact", indexes: "fixed" },
    { records: "compact", indexes: "adaptive" },
    { records: "grouped", indexes: "fixed" },
    { records: "grouped", indexes: "adaptive" },
    { records: "selective", indexes: "fixed" },
    { records: "selective", indexes: "adaptive" },
  ];
  for (const strategy of ["classic", "adaptive"] as const)
    for (const codec of ["json", "segmented", "binary", "custom"] as const)
      for (const policy of strategy === "adaptive" ? adaptivePolicies : [undefined])
        it(`${driverName}: ${strategy} + ${codec}${policy ? ` + ${policy.records}/${policy.indexes}/manual` : ""} creates, reopens, mutates and queries`, async () => {
          const storage = await createStorage(),
            namespace = "codec-conformance",
            database = createDatabase(storage, namespace, codec, strategy, policy);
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
            expect(
              await database.aggregateAll({
                collection: "matrix",
                relational: {
                  select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
                },
              }),
            ).toEqual([{ count: 40 }]);
            expect(
              await database.aggregateAll({
                collection: "matrix",
                alias: "left",
                where: { type: "comparison", field: "left.$id", operator: "gte", value: 39 },
                joins: [
                  {
                    type: "inner",
                    collection: "matrix",
                    alias: "right",
                    source: "left",
                    keys: [{ source: "value", target: "value" }],
                  },
                ],
                relational: {
                  select: [
                    { type: "field", field: "left.value", alias: "value" },
                    { type: "field", field: "right.payload", alias: "payload" },
                  ],
                },
              }),
            ).toEqual([{ value: "value-39", payload: "p-39" }]);
            await database.transaction((tx) =>
              tx.updateDocument("matrix", 2, { value: "changed" }),
            );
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

          const reopened = createDatabase(storage, namespace, codec, strategy, policy);
          try {
            expect(await reopened.getDocument("matrix", 1)).toEqual({
              value: "héllo",
              payload: "p-1",
            });
            expect(await reopened.queryAll({ collection: "matrix" })).toHaveLength(40);
            await reopened.verifyIntegrity();
          } finally {
            await reopened.close();
          }

          if (strategy === "classic" && codec === "binary") {
            const records = await storage.list(`${namespace}/objects/`);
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
            const incompatible = createDatabase(
              storage,
              namespace,
              codec === "binary" ? "json" : "binary",
              strategy,
              policy,
            );
            try {
              await expect(incompatible.getDocument("matrix", 1)).rejects.toThrow(/codec|layout/i);
            } finally {
              await incompatible.close();
            }
          }
          if (strategy === "adaptive" && (codec === "json" || codec === "segmented")) {
            const compatible = createDatabase(
              storage,
              namespace,
              codec === "json" ? "segmented" : "json",
              strategy,
              policy,
            );
            try {
              expect(await compatible.getDocument("matrix", 1)).toEqual({
                value: "héllo",
                payload: "p-1",
              });
            } finally {
              await compatible.close();
            }
          }
          if (strategy === "classic" && codec === "custom") {
            const before = await storage.list(""),
              incompatible = createDatabase(storage, namespace, "json", strategy);
            try {
              await expect(incompatible.getDocument("matrix", 1)).rejects.toThrow(
                /codec identity/i,
              );
              expect(await storage.list("")).toEqual(before);
            } finally {
              await incompatible.close();
            }
          }
          await storage.close?.();
        });
}
