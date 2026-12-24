import { BPlusTree } from "../../../indexes/bptree/bptree.js";
import { BPlusTreeNodeCache } from "../../../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeValidator } from "../../../indexes/bptree/bptree-validator.js";
import { CommitCoordinator } from "../../../commit/commit-coordinator.js";
import { OwnershipTables } from "../../../concurrency/ownership-tables.js";
import { QueryPlanningService } from "../../../query/planner/query-planning-service.js";
import { normalizePhysicalStorage } from "../../../physical/public-boundary.js";
import { BPlusTreeBatchStore } from "../../../indexes/bptree/bptree-batch-store.js";
import { createPhysicalStorage } from "../../../physical/composition/physical-storage-factory.js";
import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, verifyOfflineRecovery } from "../../../index.js";
import * as composition from "../../../physical/composition/physical-storage-factory.js";
import type { PhysicalStorageContext } from "../../../physical/contracts/physical-storage-context.js";
import type {
  RecordStorageStrategy,
  RecordProjectionRead,
} from "../../../physical/contracts/record-storage-strategy.js";
import { RecordMaterializer } from "../../../query/context/record-materializer.js";
import { QueryContext } from "../../../query/context/query-context.js";
import { ResourceScope } from "../../../resources/resource-manager.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import {
  resolveOptimizerOptions,
  STORAGE_COST_PROFILES,
} from "../../../query/planner/optimizer-options.js";
import { emptyManifest } from "../../physical-fixtures.js";

it("propagates one instrumented runtime strategy through foreground, coordination, verification, maintenance and recovery", async () => {
  const create = composition.createPhysicalStorage;
  const calls = new Map<string, number>();
  const observe = <T extends object>(group: string, value: T): T =>
    Object.fromEntries(
      Object.entries(value).map(([name, fn]) => [
        name,
        typeof fn === "function"
          ? function (...args: unknown[]) {
              calls.set(group + "." + name, (calls.get(group + "." + name) ?? 0) + 1);
              return fn.apply(value, args);
            }
          : fn,
      ]),
    ) as T;
  const root = vi.spyOn(composition, "createPhysicalStorage").mockImplementation((namespace) => {
    const context = create(namespace),
      physical = context.physical;
    return {
      ...context,
      physical: {
        ...physical,
        records: observe("records", physical.records),
        references: observe("references", physical.references),
        metadata: observe("metadata", physical.metadata),
        indexes: {
          ...physical.indexes,
          pages: observe("pages", physical.indexes.pages),
          resolvePagePolicy: observe("policy", physical.indexes).resolvePagePolicy,
        },
      },
    };
  });
  const storage = new MemoryStorageDriver();
  let db: DuraxisDatabase | undefined;
  try {
    db = new DuraxisDatabase({
      storage,
      recordFormat: "segmented",
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
    });
    await db.defineCollection({
      name: "rows",
      fields: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        body: { type: "string" },
      },
      indexes: [{ name: "name", field: "name", unique: true }],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 36; id++)
        await tx.insertDocument("rows", { id, name: `row-${id}`, body: "x".repeat(2048) });
    });
    await db.getDocument("rows", 1);
    await db.queryAll({ collection: "rows", projection: ["name"] });
    await db.transactionOnce("instrumented", (tx) =>
      tx.updateDocument("rows", 1, { name: "updated" }),
    );
    await db.addIndex("rows", {
      name: "name_reverse",
      fields: [{ field: "name", order: "DESC" }],
      unique: false,
    });
    await db.analyze("rows");
    await db.convertRecords("rows", { maxRecords: 2 });
    await db.verifyIntegrity();
    await db.verifyHistory();
    await db.checkpointHistory();
    await db.collectGarbage(storage, { dryRun: true, olderThanMs: 0 });
    expect(root).toHaveBeenCalledTimes(1);
    await db.close();
    db = undefined;
    await verifyOfflineRecovery(storage);
    // Offline namespace traversal and its normal integrity-verification database are separate roots.
    expect(root).toHaveBeenCalledTimes(3);
    for (const name of [
      "records.planWrite",
      "records.decode",

      "records.verifyReference",
      "records.planRead",
      "metadata.encodeManifest",
      "metadata.encodeControlHead",
      "metadata.decodeManifest",
      "metadata.decodeControlHead",
      "metadata.encodeCommitRecord",
      "metadata.decodeCommitRecord",
      "metadata.encodeOutcome",
      "metadata.decodeOutcome",
      "references.validateObjectKey",
      "references.verifyObject",
      "references.nodeReference",
      "references.validateNodeReference",
      "pages.encode",
      "pages.decode",
      "pages.measure",
      "pages.cloneForStaging",
      "policy.resolvePagePolicy",
    ])
      expect(calls.get(name), name).toBeGreaterThan(0);
  } finally {
    await db?.close();
    vi.restoreAllMocks();
  }
});

it("executes strategy-owned projection ranges and decoders without directory/header or JSON assumptions", async () => {
  const base = composition.createPhysicalStorage({}, BinaryCodec),
    storage = new MemoryStorageDriver();
  const metadata = new Uint8Array(9).fill(255),
    payload = new Uint8Array(4).fill(254);
  const plan: RecordProjectionRead = {
    range: { offset: 17, length: 9 },
    expectedDigest: "a".repeat(64),
    recordBytes: 100000,
    workingBytes: () => 72,
    decodeMetadata: vi.fn(() => ({
      logicalBytes: 10,
      recordBytes: 100000,
      cacheBytes: 512,
      fields: [{ field: "value", offset: 81, length: 4, digest: "b".repeat(64) }],
    })),
    validateFieldResponse(response) {
      if (!response) throw Error("missing test field");
      return response;
    },
    fieldDecoder: {
      kind: "individual",
      decodeField: vi.fn(() => "strategy-decoded"),
    },
  };
  const records: RecordStorageStrategy = {
    ...base.physical.records,
    planRead: () => ({ maxBytes: 100000, projection: plan, decoding: {} }),
  };
  const context: PhysicalStorageContext = {
    ...base,
    physical: { ...base.physical, id: "test-layout", records },
  };
  const ranges: unknown[] = [];
  const driver = {
    capabilities: { ...storage.capabilities, authenticatedRanges: true },
    get: storage.get.bind(storage),
    put: storage.put.bind(storage),
    delete: storage.delete.bind(storage),
    list: storage.list.bind(storage),
    getRange: async (_ref: string, range: { offset: number; length: number }) => {
      ranges.push(range);
      return {
        offset: range.offset,
        objectSize: 100000,
        version: "v",
        data: range.offset === 17 ? metadata : payload,
        physicalBytesRead: range.length,
      };
    },
  };
  const resources = new ResourceScope({}),
    query = new QueryContext(driver, { manifest: emptyManifest(), storageVersion: null }, context);
  const options = resolveOptimizerOptions({
    strategy: "cost-based",
    storageProfile: { ...STORAGE_COST_PROFILES.memory, requestCost: 0, randomReadCost: 0 },
  });
  const materializer = new RecordMaterializer(options, resources),
    full = vi.fn(async () => {
      throw Error("Unexpected whole read");
    });
  try {
    expect(
      await materializer.readPhysical("test-reference", ["value"], driver, context, query, full),
    ).toEqual({ value: "strategy-decoded" });
    expect(ranges).toEqual([
      { offset: 17, length: 9 },
      { offset: 81, length: 4 },
    ]);
    expect(plan.decodeMetadata).toHaveBeenCalledTimes(1);
    expect(plan.fieldDecoder.decodeField).toHaveBeenCalledTimes(1);
    expect(full).not.toHaveBeenCalled();
    expect(query.metrics.projectedPhysicalBytesRead).toBe(13);
  } finally {
    materializer.close();
    query.close();
    resources.close();
  }
});

it("requires context in generic node propagation while retaining historical public defaults", () => {
  const io = {
    read: async () => ({ type: "leaf" as const, keys: [], values: [] }),
    write: async () => "node",
  };
  expect(() => new BPlusTreeBatchStore(io, undefined as never)).toThrow(
    "Missing physical index storage context",
  );
  expect(createPhysicalStorage({}).physical.indexes.resolvePagePolicy()).toEqual({
    maxKeys: 32,
    maxNodeBytes: 65536,
  });
});

it("rejects missing internal dependencies without resolving another strategy", () => {
  const storage = new MemoryStorageDriver(),
    resources = new ResourceScope({});
  const root = vi.spyOn(composition, "createPhysicalStorage").mockImplementation(() => {
    throw Error("Unexpected strategy resolution");
  });
  try {
    expect(() => new CommitCoordinator(storage, undefined as never)).toThrow(
      "Missing physical storage context",
    );
    expect(() => new OwnershipTables(storage, undefined as never)).toThrow(
      "Missing physical storage context",
    );
    expect(
      () => new QueryPlanningService(undefined, resources, undefined, undefined as never),
    ).toThrow("Missing physical metadata storage context");
    expect(() => normalizePhysicalStorage({} as never)).toThrow("Missing physical storage context");
    const nodes = {
      read: async () => ({ type: "leaf" as const, keys: [], values: [] }),
      write: async () => "node",
    };
    expect(() => new BPlusTree(nodes, {}, undefined as never)).toThrow(
      "Missing physical index storage context",
    );
    expect(() => new BPlusTreeNodeCache(nodes, 256, 65536, resources, undefined as never)).toThrow(
      "Missing physical index storage context",
    );
    expect(() => new BPlusTreeValidator(nodes, undefined, undefined, undefined as never)).toThrow(
      "Missing physical index storage context",
    );
    expect(root).not.toHaveBeenCalled();
  } finally {
    resources.close();
    vi.restoreAllMocks();
  }
});
