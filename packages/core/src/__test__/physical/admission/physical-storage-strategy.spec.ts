import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, verifyOfflineRecovery } from "../../../index.js";
import { StorageKeyManager } from "../../../security/storage-key-manager.js";
import { emptyManifest } from "../../physical-fixtures.js";
import { BPlusTree } from "../../../indexes/bptree/bptree.js";
import { BPlusTreeNodeStore } from "../../../indexes/bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../../../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeBatchStore } from "../../../indexes/bptree/bptree-batch-store.js";
import { BPlusTreeValidator } from "../../../indexes/bptree/bptree-validator.js";
import { createPhysicalStorage } from "../../../physical/composition/physical-storage-factory.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";

const golden = JSON.parse(
  readFileSync(new URL("../../fixtures/cpse/codecs.json", import.meta.url), "utf8"),
);
const databases = JSON.parse(
  readFileSync(new URL("../../fixtures/cpse/databases.json", import.meta.url), "utf8"),
);
const bytes = (value: string) => new Uint8Array(Buffer.from(value, "base64"));
const base64 = (value: Uint8Array) => Buffer.from(value).toString("base64");

// The only implementation registered in the internal conformance harness is CPSE.
for (const create of [() => createPhysicalStorage({}).physical]) {
  describe("classic-v1 physical strategy conformance", () => {
    it("keeps independent immutable runtime compositions and the existing policy", () => {
      const physical = create(),
        other = create();
      expect(physical.id).toBe("classic-v1");
      expect(physical).not.toBe(other);
      expect(physical.references).not.toBe(other.references);
      expect(Object.isFrozen(physical)).toBe(true);
      expect(physical.indexes.resolvePagePolicy()).toEqual({ maxKeys: 32, maxNodeBytes: 65536 });
      expect(physical.indexes.resolvePagePolicy({ maxKeys: 4, maxNodeBytes: 2048 })).toEqual({
        maxKeys: 4,
        maxNodeBytes: 2048,
      });
      expect(() => physical.indexes.resolvePagePolicy({ maxKeys: 2 })).toThrow("maximum key count");
      expect(() => physical.indexes.resolvePagePolicy({ maxNodeBytes: 1024 })).toThrow(
        "page byte limit",
      );
    });

    it("matches baseline JSON and segmented bytes, full decoding, fields and limits", async () => {
      const { records } = create();
      const json = bytes(golden.json),
        segmented = bytes(golden.segmented);
      expect(base64(records.planWrite(json, true).encode())).toBe(golden.json);
      expect(
        base64(
          createPhysicalStorage({ recordFormat: "segmented" })
            .physical.records.planWrite(json, true)
            .encode(),
        ),
      ).toBe(golden.segmented);
      expect(records.decode(json)).toEqual(records.decode(segmented));
      expect(records.decode(segmented)).toEqual({
        name: "Ol" + String.fromCharCode(225),
        nested: { a: [null, true, 3] },
        empty: null,
      });
      expect(records.decode(segmented)).not.toHaveProperty("missing");
      expect(() => records.decode(json, 1)).toThrow();
      expect(() => records.decode(segmented, 1)).toThrow();
      expect(() => records.decode(Buffer.from("[]"))).toThrow("Invalid stored document");
      const keys = createPhysicalStorage({});
      const plan = (await records.planRead(golden.references.segmented, Infinity, Infinity))
        .projection!;
      const layout = plan.decodeMetadata({
        data: segmented.subarray(plan.range.offset, plan.range.offset + plan.range.length),
        offset: plan.range.offset,
        objectSize: segmented.byteLength,
        physicalBytesRead: plan.range.length,
        version: "fixture",
      });
      for (const field of layout.fields)
        expect(
          plan.fieldDecoder.decodeField(
            segmented.subarray(field.offset, field.offset + field.length),
            field,
          ),
        ).toEqual(records.decode(json)[field.field]);
      const corrupt = segmented.slice();
      corrupt[corrupt.length - 1]! ^= 1;
      expect(() => records.decode(corrupt)).toThrow();
    });

    it.each(["leaf", "internal"])("matches baseline %s page bytes and sizing", (kind) => {
      const { pages } = create().indexes;
      const fixture = golden[kind];
      expect(base64(pages.encode(fixture.input))).toBe(fixture.bytes);
      expect(pages.decode(bytes(fixture.bytes))).toEqual(fixture.input);
      expect(pages.measure(fixture.input)).toBe(bytes(fixture.bytes).length);
      // Staging must preserve the old envelope and its allocation accounting.
      expect(pages.cloneForStaging(fixture.input)).toEqual(
        JSON.parse(Buffer.from(bytes(fixture.bytes)).toString()),
      );
      expect(() => pages.decode(Buffer.from("{}"))).toThrow();
    });

    it("matches baseline control/manifest, commit, ownership, outcome and statistics representations", () => {
      const keys = createPhysicalStorage({}),
        { metadata } = keys.physical;
      const head = metadata.decodeControlHead(bytes(golden.manifest));
      expect(metadata.decodeManifest(bytes(golden.manifest))).toEqual(emptyManifest());
      // Reuse the baseline UUID; independent encodeManifest calls intentionally generate new revisions.
      expect(base64(metadata.encodeControlHead(head))).toBe(golden.manifest);
      expect(base64(metadata.encodeCommitRecord(golden.commit.input))).toBe(golden.commit.bytes);
      const commitBytes = bytes(golden.commit.bytes);
      expect(
        metadata.decodeCommitRecord(
          commitBytes,
          keys.physical.references.commitKey(golden.commit.input.transactionId, commitBytes),
        ),
      ).toEqual(golden.commit.input);
      expect(() =>
        metadata.decodeCommitRecord(
          commitBytes,
          keys.physical.references.commitKey("00000000-0000-4000-8000-000000000002", commitBytes),
        ),
      ).toThrow("identity mismatch");
      for (const kind of ["lock", "lease"]) {
        const lease = kind === "lease",
          fixture = golden[kind];
        expect(base64(metadata.encodeOwnership(fixture.input, lease))).toBe(fixture.bytes);
        expect(metadata.decodeOwnership(bytes(fixture.bytes), lease)).toEqual(fixture.input);
      }
      expect(base64(metadata.encodeOutcome(golden.outcome.id, "committed"))).toBe(
        golden.outcome.bytes,
      );
      expect(metadata.decodeOutcome(bytes(golden.outcome.bytes), golden.outcome.id)).toBe(
        "committed",
      );
      expect(() => metadata.decodeOutcome(bytes(golden.outcome.bytes), "foreign")).toThrow();
      expect(base64(metadata.encodeStatistics([]))).toBe(golden.statistics);
      expect(metadata.decodeStatistics(bytes(golden.statistics), new Map())).toEqual([]);
      expect(base64(metadata.encodeIdempotency(golden.idempotency.input))).toBe(
        golden.idempotency.bytes,
      );
      expect(metadata.decodeIdempotency(bytes(golden.idempotency.bytes))).toEqual(
        golden.idempotency.input,
      );
      expect(metadata.decodeSequences(bytes(golden.sequences.bytes))).toEqual(
        golden.sequences.input,
      );
      const corrupt = JSON.parse(Buffer.from(bytes(golden.manifest)).toString());
      corrupt.fencingSequence = "1";
      expect(() => metadata.decodeControlHead(Buffer.from(JSON.stringify(corrupt)))).toThrow();
    });

    it("retains reference grammar, namespace binding and digest checks", () => {
      const references = create().references;
      references.verifyObject(golden.references.json, bytes(golden.json));
      references.verifyObject(golden.references.segmented, bytes(golden.segmented));
      expect(() => references.verifyObject(golden.references.json, new Uint8Array([1]))).toThrow();
      const foreign = createPhysicalStorage({ namespace: "foreign" }).physical.references;
      expect(() => foreign.validateObjectKey(golden.references.json)).toThrow("foreign");
      expect(() =>
        createPhysicalStorage({ namespace: "foreign" }).physical.records.planRead(
          golden.references.segmented,
          Infinity,
          Infinity,
        ),
      ).toThrow("foreign");
      expect(() => references.validateNodeReference("foreign")).toThrow("foreign");
    });

    it("propagates representation through caches, staging, batches and validation", async () => {
      const keys = createPhysicalStorage({}),
        nodes = new BPlusTreeNodeStore(new MemoryStorageDriver(), keys);
      const cache = new BPlusTreeNodeCache(nodes),
        staged = new BPlusTreeBatchStore(cache, keys.physical.indexes);
      try {
        const tree = new BPlusTree(cache, { maxKeys: 3, maxNodeBytes: 2048 });
        const root = await tree.batch(
          null,
          Array.from({ length: 50 }, (_, i) => ({
            type: "put" as const,
            key: new Uint8Array([i + 1]),
            value: new Uint8Array([i]),
          })),
        );
        expect((await new BPlusTreeValidator(cache, 3, 2048).validate(root)).valid).toBe(true);
        expect(await tree.get(root, new Uint8Array([21]))).toEqual(new Uint8Array([20]));
        const clone: BPlusTreeNode = { type: "leaf", keys: ["01"], values: ["AQ=="] };
        const id = await staged.write(clone);
        (clone.keys as string[])[0] = "02";
        expect((await staged.read(id)).keys).toEqual(["01"]);
      } finally {
        staged.dispose();
        cache.dispose();
      }
    });

    it("uses the inherited codec and policy for custom node IO without changing its public contract", async () => {
      const keys = createPhysicalStorage({});
      const nodes = new BPlusTreeNodeStore(new MemoryStorageDriver(), keys);
      const backing = { read: nodes.read.bind(nodes), write: nodes.write.bind(nodes) };
      const indexes = keys.physical.indexes;
      const measure = vi.fn(indexes.pages.measure),
        cloneForStaging = vi.fn(indexes.pages.cloneForStaging);
      const resolvePagePolicy = vi.fn(indexes.resolvePagePolicy);
      const instrumented = {
        ...indexes,
        pages: { ...indexes.pages, measure, cloneForStaging },
        resolvePagePolicy,
      };
      const cache = new BPlusTreeNodeCache(backing, undefined, undefined, undefined, instrumented);
      try {
        const tree = new BPlusTree(cache, { maxKeys: 3, maxNodeBytes: 2048 }, instrumented);
        const root = await tree.batch(
          null,
          Array.from({ length: 12 }, (_, i) => ({
            type: "put" as const,
            key: new Uint8Array([i + 1]),
            value: new Uint8Array([i]),
          })),
        );
        expect(cloneForStaging).toHaveBeenCalled();
        expect(measure).toHaveBeenCalled();
        expect(resolvePagePolicy.mock.calls).toEqual([
          [{ maxKeys: 3, maxNodeBytes: 2048 }],
          [{ maxKeys: 3, maxNodeBytes: 2048 }],
        ]);
        const count = measure.mock.calls.length;
        expect(
          (await new BPlusTreeValidator(cache, 3, 2048, instrumented).validate(root)).valid,
        ).toBe(true);
        expect(measure.mock.calls.length).toBeGreaterThan(count);
      } finally {
        cache.dispose();
      }
    });

    it.each(["json", "mixed"])(
      "reopens and updates a pinned baseline %s database without reconstruction",
      async (format) => {
        const storage = new MemoryStorageDriver();
        for (const entry of databases[format])
          await storage.put(entry.key, bytes(entry.data), { condition: { type: "if-absent" } });
        const put = vi.spyOn(storage, "put");
        const db = new DuraxisDatabase({
          storage,
          recordFormat: format === "mixed" ? "segmented" : "json",
        });
        try {
          expect((await db.getDocument("rows", 1))?.name).toBe(
            format === "mixed" ? "segmented" : "row-1",
          );
          expect(await db.queryAll({ collection: "rows" })).toHaveLength(40);
          expect(put).not.toHaveBeenCalled();
          await db.verifyIntegrity();
          expect(await db.verifyHistory()).toBeGreaterThan(0);
          await db.transaction((tx) => tx.updateDocument("rows", 1, { name: "cpse" }));
          await expect(
            db.transaction(async (tx) => {
              await tx.updateDocument("rows", 1, { name: "rolled-back" });
              throw Error("rollback");
            }),
          ).rejects.toThrow("rollback");
          expect((await db.getDocument("rows", 1))?.name).toBe("cpse");
          await db.verifyIntegrity();
        } finally {
          await db.close();
        }
        await verifyOfflineRecovery(storage);
        const reopened = new DuraxisDatabase({ storage });
        try {
          expect((await reopened.getDocument("rows", 1))?.name).toBe("cpse");
        } finally {
          await reopened.close();
        }
      },
    );
  });
}

it.each([undefined, "json", "segmented"] as const)(
  "conversion eligibility follows the configured writer: %s",
  async (recordFormat) => {
    const storage = new MemoryStorageDriver();
    const options = { storage, recordFormat };
    const db = new DuraxisDatabase(options);
    options.recordFormat = recordFormat === "segmented" ? "json" : "segmented";
    try {
      await db.defineCollection({
        name: "conversion",
        indexes: [],
        fields: { id: { type: "number", primary: true } },
      });
      if (recordFormat === "segmented")
        await expect(db.convertRecords("conversion")).resolves.toMatchObject({ converted: 0 });
      else
        await expect(db.convertRecords("conversion")).rejects.toThrow(
          "Record conversion requires the segmented writer encoding",
        );
    } finally {
      await db.close();
    }
  },
);
