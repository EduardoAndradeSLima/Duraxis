import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  PrimaryIndex,
  parseRecordKey,
  IndexRequiredError,
  MultipleRecordsFoundError,
  DuplicateMutationTargetError,
  TransactionConcurrency,
  type QueryPredicate,
} from "../../index.js";
import { QueryContext } from "../../query/context/query-context.js";
const eq = (field: string, value: string | number): QueryPredicate => ({
  type: "comparison",
  field,
  operator: "eq",
  value,
});
async function fixture(count = 120, maxSelectionCandidates?: number) {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    resources: maxSelectionCandidates ? { maxSelectionCandidates } : undefined,
  });
  await db.defineCollection({
    name: "items",
    fields: {
      id: { type: "number", primary: true },
      email: { type: "string", unique: true },
      group: { type: "string" },
      score: { type: "number" },
      note: { type: "string" },
    },
    indexes: [
      { name: "group", field: "group", unique: false },
      { name: "score", field: "score", unique: false },
      {
        name: "group_score",
        fields: [
          { field: "group", order: "ASC" },
          { field: "score", order: "DESC" },
        ],
        unique: false,
      },
    ],
  });
  await db.transaction(async (tx) => {
    for (let id = 0; id < count; id++)
      await tx.insertDocument("items", {
        id,
        email: `${id}@test`,
        group: id % 2 ? "odd" : "even",
        score: id,
        note: "initial",
      });
  });
  return db;
}
afterEach(() => vi.restoreAllMocks());
describe("index-first mutations", () => {
  it("rolls back unique and immutable column failures", async () => {
    const db = await fixture(4);
    await expect(
      db.transaction((tx) => tx.updateByIds("items", [0, 1], { email: "duplicate@test" })),
    ).rejects.toThrow("Unique index violation");
    expect(await db.getDocument("items", 0)).toMatchObject({ email: "0@test" });
    expect(await db.getDocument("items", 1)).toMatchObject({ email: "1@test" });
    await expect(
      db.transaction((tx) => tx.updateMany("items", eq("group", "even"), { id: 999 })),
    ).rejects.toThrow("Immutable");
    expect(await db.getDocument("items", 0)).not.toBeNull();
    await db.verifyIntegrity();
  });
  it("closes streams and releases reservations after candidate admission fails", async () => {
    const db = await fixture(4, 1);
    let closed = false;
    async function* source() {
      try {
        yield 0;
        yield 1;
        yield 2;
      } finally {
        closed = true;
      }
    }
    await expect(
      db.transaction((tx) => tx.updateByIds("items", source(), { note: "over budget" })),
    ).rejects.toThrow("resource limit");
    expect(closed).toBe(true);
    expect(await db.getDocument("items", 0)).toMatchObject({ note: "initial" });
    expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    expect(db.getMetrics().resources.current.snapshots ?? 0).toBe(0);
  });

  it("counts skipped ownership without hiding ambiguous single selectors", async () => {
    const db = await fixture(4);
    let locked!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.lockRecord("items", 1);
      locked();
      await gate;
    });
    await ready;
    try {
      const result = await db.transaction((tx) =>
        tx.updateMany(
          "items",
          eq("group", "odd"),
          { note: "unlocked" },
          { lock: { mode: "pessimistic_write", onLocked: "skip_locked" } },
        ),
      );
      expect(result).toMatchObject({ matchedCount: 2, modifiedCount: 1, skippedCount: 1 });
      await expect(
        db.transaction((tx) =>
          tx.deleteOne("items", eq("group", "odd"), { lock: { onLocked: "skip_locked" } }),
        ),
      ).rejects.toBeInstanceOf(MultipleRecordsFoundError);
    } finally {
      release();
      await holder;
    }
    expect(await db.getDocument("items", 1)).toMatchObject({ note: "initial" });
  });

  it("bounds observed execution work as the collection grows", async () => {
    for (const size of [30, 600]) {
      const db = await fixture(size);
      const before = db.getMetrics().mutations;
      const scan = vi.spyOn(QueryContext.prototype, "scanCollection").mockImplementation(() => {
        throw new Error("Full scan");
      });
      const original = QueryContext.prototype.scanIndex;
      const index = vi.spyOn(QueryContext.prototype, "scanIndex").mockImplementation(function (
        this: QueryContext,
        collection,
        name,
        options = {},
      ) {
        if (!options.eq && !options.prefix?.length && !options.range)
          throw new Error("Unrestricted index scan");
        return original.call(this, collection, name, options);
      });
      await db.transaction((tx) =>
        tx.updateOne("items", eq("email", "1@test"), { note: "selective" }),
      );
      const after = db.getMetrics().mutations;
      expect(after.documentsExamined - before.documentsExamined).toBe(1);
      expect(after.indexEntriesExamined - before.indexEntriesExamined).toBeLessThanOrEqual(3);
      expect(after.btreeNodesVisited - before.btreeNodesVisited).toBeLessThan(20);
      expect(scan).not.toHaveBeenCalled();
      index.mockRestore();
      scan.mockRestore();
      await db.close();
    }
  });
  it.each(["CASCADE", "SET_NULL", "RESTRICT"] as const)(
    "preserves indexed %s actions and direct result counts",
    async (onDelete) => {
      const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
      await db.defineCollections([
        { name: "parents", fields: { id: { type: "number", primary: true } }, indexes: [] },
        {
          name: "children",
          fields: {
            id: { type: "number", primary: true },
            parent: { type: "number", nullable: true },
          },
          indexes: [],
          foreignKeys: [
            {
              name: "parent_fk",
              field: "parent",
              references: { collection: "parents", field: "$id" },
              onDelete,
            },
          ],
        },
      ]);
      await db.transaction(async (tx) => {
        await tx.insertDocument("parents", { id: 1 });
        await tx.insertDocument("children", { id: 2, parent: 1 });
      });
      const scan = vi.spyOn(QueryContext.prototype, "scanCollection").mockImplementation(() => {
        throw new Error("Cascade full scan");
      });
      const foreignScan = vi
        .spyOn(PrimaryIndex.prototype, "scanReferences")
        .mockImplementation(() => {
          throw new Error("Foreign key collection scan");
        });
      const remove = () =>
        db.transaction((tx) => tx.deleteOne("parents", eq("$id", 1)), {
          concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
        });
      if (onDelete === "RESTRICT") {
        await expect(remove()).rejects.toThrow();
        expect(await db.getDocument("parents", 1)).not.toBeNull();
      } else {
        expect((await remove()).deletedCount).toBe(1);
        if (onDelete === "CASCADE") expect(await db.getDocument("children", 2)).toBeNull();
        else expect(await db.getDocument("children", 2)).toMatchObject({ parent: null });
      }
      expect(scan).not.toHaveBeenCalled();
      scan.mockRestore();
      expect(foreignScan).not.toHaveBeenCalled();
      foreignScan.mockRestore();
      await db.verifyIntegrity();
      await db.close();
    },
  );
  it("recognizes contradictory unindexed constraints and empty IN without scanning", async () => {
    const db = await fixture(3);
    const scan = vi.spyOn(QueryContext.prototype, "scanCollection").mockImplementation(() => {
      throw new Error("Full scan");
    });
    expect(
      (
        await db.transaction((tx) =>
          tx.deleteMany("items", { type: "and", predicates: [eq("note", "a"), eq("note", "b")] }),
        )
      ).deletedCount,
    ).toBe(0);
    expect(
      await db.transaction((tx) =>
        tx.updateMany("items", { type: "in", field: "note", values: [] }, { note: "x" }),
      ),
    ).toMatchObject({ matchedCount: 0, modifiedCount: 0 });
    expect(scan).not.toHaveBeenCalled();
  });

  it("uses primary lookups, multi lookups, ranges and >64 secondary IN values without collection scans", async () => {
    const db = await fixture();
    const scan = vi.spyOn(QueryContext.prototype, "scanCollection").mockImplementation(() => {
      throw new Error("Forbidden full scan");
    });
    const originalPrimaryScan = PrimaryIndex.prototype.scanReferences;
    const primaryScan = vi
      .spyOn(PrimaryIndex.prototype, "scanReferences")
      .mockImplementation(function (this: PrimaryIndex, root, options = {}) {
        if (
          ![options.gt, options.gte, options.lt, options.lte].some(
            (bound) => bound && parseRecordKey(new TextDecoder().decode(bound)),
          )
        )
          throw new Error("Unrestricted primary traversal");
        return originalPrimaryScan.call(this, root, options);
      });
    expect(
      (await db.transaction((tx) => tx.updateOne("items", eq("$id", 0), { note: "one" })))
        .modifiedCount,
    ).toBe(1);
    expect(
      (
        await db.transaction((tx) =>
          tx.updateMany(
            "items",
            { type: "in", field: "$id", values: [1, 1, 2] },
            { note: "multi" },
          ),
        )
      ).matchedCount,
    ).toBe(2);
    expect(
      (
        await db.transaction((tx) =>
          tx.updateMany(
            "items",
            {
              type: "and",
              predicates: [
                { type: "comparison", field: "$id", operator: "gte", value: 10 },
                { type: "comparison", field: "$id", operator: "lt", value: 15 },
              ],
            },
            { note: "range" },
          ),
        )
      ).matchedCount,
    ).toBe(5);
    expect(
      (
        await db.transaction((tx) =>
          tx.deleteMany("items", {
            type: "in",
            field: "score",
            values: Array.from({ length: 70 }, (_, i) => i + 30),
          }),
        )
      ).deletedCount,
    ).toBe(70);
    expect(scan).not.toHaveBeenCalled();
    primaryScan.mockRestore();
    await db.verifyIntegrity();
  });
  it("rejects unindexed predicates and ambiguous selectors without staging writes", async () => {
    const db = await fixture(4);
    await expect(
      db.transaction((tx) => tx.deleteMany("items", eq("note", "initial"))),
    ).rejects.toBeInstanceOf(IndexRequiredError);
    await expect(
      db.transaction((tx) => tx.updateOne("items", eq("group", "odd"), { note: "bad" })),
    ).rejects.toBeInstanceOf(MultipleRecordsFoundError);
    await expect(
      db.transaction(async (tx) => {
        try {
          await tx.updateBatch("items", [
            { id: 0, changes: { note: "first" } },
            { where: eq("email", "0@test"), changes: { note: "second" } },
          ]);
        } catch (error) {
          expect(error).toBeInstanceOf(DuplicateMutationTargetError);
        }
      }),
    ).rejects.toThrow();
    expect(await db.getDocument("items", 0)).toMatchObject({ note: "initial" });
  });
  it("freezes statement membership including previous writes and prevents Halloween effects", async () => {
    const db = await fixture(8);
    await db.transaction(async (tx) => {
      await tx.updateDocument("items", 0, { score: 100 });
      const result = await tx.updateMany(
        "items",
        { type: "comparison", field: "score", operator: "lt", value: 6 },
        { score: 0 },
      );
      expect(result).toMatchObject({ matchedCount: 5, modifiedCount: 5 });
      expect((await tx.getDocument("items", 0))?.score).toBe(100);
    });
    await db.verifyIntegrity();
  });
  it("rolls back intermediate failures even when the caller catches them", async () => {
    const db = await fixture(3);
    await expect(
      db.transaction(async (tx) => {
        try {
          await tx.updateBatch("items", [
            { id: 0, changes: { note: "staged" } },
            { id: 1, changes: { score: "wrong" } },
          ]);
        } catch {}
      }),
    ).rejects.toThrow();
    expect(await db.getDocument("items", 0)).toMatchObject({ note: "initial" });
    await expect(
      db.transaction((tx) => tx.deleteMany("items", eq("group", "even"), { maxAffectedRows: 1 })),
    ).rejects.toThrow("maxAffectedRows");
    expect(await db.getDocument("items", 0)).not.toBeNull();
  });
  it("closes failing and cancelled async inputs and deduplicates IDs", async () => {
    const db = await fixture(3);
    let closed = false;
    async function* source() {
      try {
        yield { id: 0, changes: { note: "bad" } };
        throw new Error("input failed");
      } finally {
        closed = true;
      }
    }
    await expect(db.transaction((tx) => tx.updateBatch("items", source()))).rejects.toThrow(
      "input failed",
    );
    expect(closed).toBe(true);
    expect(
      (await db.transaction((tx) => tx.updateByIds("items", [0, 0, 1, 999], { note: "ok" })))
        .matchedCount,
    ).toBe(2);
    const controller = new AbortController();
    closed = false;
    async function* cancelled() {
      try {
        yield 0;
        controller.abort(new Error("cancelled"));
        yield 1;
      } finally {
        closed = true;
      }
    }
    await expect(
      db.transaction((tx) => tx.deleteByIds("items", cancelled(), { signal: controller.signal })),
    ).rejects.toThrow("cancelled");
    expect(await db.getDocument("items", 0)).not.toBeNull();
  });
  it("rejects schema-related fallback and recursively checks OR alternatives", async () => {
    const db = await fixture(3);
    await expect(
      db.transaction(async (tx) => {
        tx.addIndex("items", { name: "note", field: "note", unique: false });
        await tx.deleteMany("items", eq("note", "initial"));
      }),
    ).rejects.toBeInstanceOf(IndexRequiredError);
    await expect(
      db.transaction((tx) =>
        tx.deleteMany("items", {
          type: "or",
          predicates: [eq("email", "0@test"), eq("note", "initial")],
        }),
      ),
    ).rejects.toBeInstanceOf(IndexRequiredError);
    expect(
      (
        await db.transaction((tx) =>
          tx.deleteMany("items", {
            type: "and",
            predicates: [eq("group", "even"), { type: "not", predicate: eq("note", "other") }],
          }),
        )
      ).deletedCount,
    ).toBe(2);
  });
  it("handles unique and composite predicates and read-only explain", async () => {
    const db = await fixture(8);
    const plan = await db.transaction((tx) => tx.explainMutation("items", eq("email", "0@test")));
    expect(plan.plan.access.type).toBe("unique-index-lookup");
    expect(plan.plan.accessPolicy).toBe("require-index");
    expect(
      (
        await db.transaction((tx) =>
          tx.deleteOne("items", eq("email", "0@test"), { returning: "entities" }),
        )
      ).entities?.[0]?.document.email,
    ).toBe("0@test");
    expect(
      (
        await db.transaction((tx) =>
          tx.updateMany(
            "items",
            {
              type: "and",
              predicates: [
                eq("group", "odd"),
                { type: "comparison", field: "score", operator: "gte", value: 5 },
              ],
            },
            { note: "composite" },
          ),
        )
      ).matchedCount,
    ).toBe(2);
  });
  it("supports pessimistic ownership through the lazy facade", async () => {
    const db = await fixture(4);
    expect(
      (
        await db.transaction(
          (tx) => tx.updateMany("items", eq("group", "odd"), { note: "protected" }),
          { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
        )
      ).modifiedCount,
    ).toBe(2);
    await db.verifyIntegrity();
  });
});
