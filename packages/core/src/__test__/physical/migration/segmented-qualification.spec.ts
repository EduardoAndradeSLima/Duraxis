import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  ReferenceQueryExecutor,
  type LogicalQuery,
  type QueryRow,
  type QueryMetrics,
} from "../../../index.js";
import { decodeManifest } from "../../physical-fixtures.js";
import { StorageKeyManager } from "../../../security/storage-key-manager.js";
import {
  encodeSegmentedRecord,
  decodeSegmentedRecord,
  decodeRecordDirectory,
} from "../../../physical/codecs/segmented/segmented-format.js";

const schema = {
  name: "items",
  fields: {
    id: { type: "number", primary: true },
    name: { type: "string", required: true },
    rank: { type: "number", required: true },
    at: { type: "date", required: true },
    nullable: { type: "string", nullable: true },
    body: { type: "string", required: true },
    payload: { type: "json" },
  },
  indexes: [
    { name: "name", field: "name", unique: false },
    {
      name: "rank_at",
      unique: false,
      fields: [
        { field: "rank", order: "ASC" },
        { field: "at", order: "DESC" },
      ],
    },
    { name: "sparse", field: "nullable", unique: false },
  ],
} as const;
const optimizer = {
  strategy: "cost-based",
  statistics: { autoAnalyze: false, persist: false },
} as const;
async function fixture() {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    recordFormat: "segmented",
    optimizer,
    cursorEncryption: { activeKeyId: "test", keys: { test: new Uint8Array(32).fill(3) } },
  });
  await db.defineCollection(schema);
  await db.transaction(async (tx) => {
    for (let id = 0; id < 18; id++)
      await tx.insertDocument("items", {
        id,
        name: ["é", "東京", "😀"][id % 3],
        rank: id % 4,
        at: new Date(Date.UTC(2026, 0, id + 1)),
        ...(id % 3 ? { nullable: id % 2 ? null : "present" } : {}),
        body: "x".repeat(120000),
        payload: { id, nested: [true, null] },
      });
  });
  await db.analyze("items", { maxBytes: 8 * 1024 * 1024 });
  return { db, storage };
}
async function reference(db: DuraxisDatabase, query: LogicalQuery): Promise<QueryRow[]> {
  return db.transaction(async (tx) => {
    const context = tx.createQueryContext();
    const rows: QueryRow[] = [];
    try {
      for await (const row of new ReferenceQueryExecutor().execute(context, query)) rows.push(row);
    } finally {
      context.close();
    }
    return rows;
  });
}

it("qualifies entity index-only Unicode/date encoding and sparse completeness against the reference", async () => {
  const { db } = await fixture();
  try {
    const queries: LogicalQuery[] = [
      {
        collection: "items",
        projection: ["name"],
        where: { type: "comparison", field: "name", operator: "eq", value: "東京" },
        orderBy: [{ field: "$id", direction: "DESC" }],
      },
      {
        collection: "items",
        projection: ["at", "rank"],
        where: { type: "comparison", field: "rank", operator: "eq", value: 2 },
        orderBy: [{ field: "at", direction: "ASC" }],
      },
      {
        collection: "items",
        projection: ["nullable"],
        orderBy: [{ field: "$id", direction: "ASC" }],
      },
      {
        collection: "items",
        projection: ["nullable"],
        where: { type: "comparison", field: "nullable", operator: "eq", value: null },
      },
    ];
    for (const query of queries)
      expect(await db.queryAll(query)).toEqual(await reference(db, query));
    let metrics: Readonly<QueryMetrics> | undefined;
    await db.queryAll(queries[0]!, {
      onMetrics: (value) => {
        metrics = value;
      },
    });
    expect(metrics?.fullDocumentReads).toBe(0);
    expect(metrics?.projectedDocumentReads).toBe(0);
    expect(metrics?.indexOnlyExecutions).toBeGreaterThan(0);
    expect((await db.explain(queries[0]!)).optimizer?.materialization).toBe("index-only");
    expect(await db.queryAll(queries[2]!)).toHaveLength(18);
  } finally {
    await db.close();
  }
});

it("combines index values with authenticated field reads without fetching indexed values twice", async () => {
  const { db } = await fixture();
  try {
    const query: LogicalQuery = {
      collection: "items",
      projection: ["name", "payload"],
      where: { type: "comparison", field: "name", operator: "eq", value: "é" },
    };
    let metrics: Readonly<QueryMetrics> | undefined;
    expect(
      await db.queryAll(query, {
        onMetrics: (value) => {
          metrics = value;
        },
      }),
    ).toEqual(await reference(db, query));
    expect(metrics?.combinedMaterializations).toBe(6);
    expect(metrics?.fieldsDecoded).toBe(6);
    expect(metrics?.physicalBytesRead).toBeLessThan(50000);
    const estimate = (await db.explain(query)).optimizer?.materializationEstimate;
    expect(estimate?.strategy).toBe("adaptive");
    expect(estimate?.alternatives.map((alternative) => alternative.strategy)).toEqual([
      "full-document",
    ]);
  } finally {
    await db.close();
  }
});

it("preserves cursor ties, pending updates/deletes and residual boolean predicates", async () => {
  const { db } = await fixture();
  try {
    const query: LogicalQuery = {
      collection: "items",
      projection: ["rank", "payload"],
      orderBy: [{ field: "rank", direction: "ASC" }],
      limit: 5,
    };
    const rows: QueryRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await db.queryPage({ ...query, cursor });
      rows.push(...page.rows);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(rows).toEqual(await reference(db, { ...query, limit: undefined }));
    expect(new Set(rows.map((r) => r.id)).size).toBe(18);
    await db.transaction(async (tx) => {
      await tx.updateDocument("items", 0, { name: "pending" });
      await tx.deleteDocument("items", 1);
      const logical: LogicalQuery = {
        collection: "items",
        projection: ["name", "payload"],
        where: {
          type: "or",
          predicates: [
            { type: "in", field: "rank", values: [0, 2] },
            {
              type: "not",
              predicate: { type: "comparison", field: "name", operator: "eq", value: "東京" },
            },
          ],
        },
        orderBy: [{ field: "$id", direction: "ASC" }],
      };
      const context = tx.createQueryContext();
      const expected = [];
      try {
        for await (const row of new ReferenceQueryExecutor().execute(context, logical))
          expected.push(row);
      } finally {
        context.close();
      }
      const actual = [];
      for await (const row of tx.query(logical)) actual.push(row);
      expect(actual).toEqual(expected);
    });
  } finally {
    await db.close();
  }
});

it("keeps old snapshots readable during bounded conversion, checkpoint, GC, and reopen", async () => {
  const storage = new MemoryStorageDriver();
  let db = new DuraxisDatabase({ storage });
  await db.defineCollection(schema);
  await db.transaction(async (tx) => {
    for (let id = 0; id < 5; id++)
      await tx.insertDocument("items", {
        id,
        name: "legacy",
        rank: id,
        at: new Date("2026-01-01"),
        body: "x".repeat(10000),
        payload: { retained: true },
      });
  });
  const expected = await db.queryAll({ collection: "items" });
  await db.close();
  db = new DuraxisDatabase({ storage, recordFormat: "segmented", optimizer });
  try {
    const first = await db.convertRecords("items", { maxRecords: 2 });
    expect(first.converted).toBe(2);
    expect(first.continuation).toBe(1);
    expect(await db.queryAll({ collection: "items" })).toEqual(expected);
    await db.close();
    db = new DuraxisDatabase({ storage, recordFormat: "segmented", optimizer });
    const last = await db.convertRecords("items", { after: first.continuation!, maxRecords: 10 });
    expect(last.converted).toBe(3);
    expect(last.continuation).toBeNull();
    const keys = new StorageKeyManager();
    expect(decodeManifest((await storage.get(keys.manifestKey))!.data).format).toBe(1);
    await db.verifyIntegrity();
    await db.checkpointHistory();
    await db.collectGarbage(storage, { dryRun: false, exclusiveMaintenance: true, olderThanMs: 0 });
    await db.close();
    // The default writer uses JSON while existing segmented records remain readable.
    db = new DuraxisDatabase({ storage });
    expect(await db.queryAll({ collection: "items" })).toEqual(expected);
    await db.transaction((tx) => tx.updateDocument("items", 0, { name: "updated" }));
    expect(decodeManifest((await storage.get(keys.manifestKey))!.data).format).toBe(1);
  } finally {
    await db.close();
  }
});

it("authenticates directory bounds and every decoded segment", () => {
  const input = Buffer.from(
    JSON.stringify({ absentIsAbsent: null, unicode: "東京😀", json: { values: [1, true, null] } }),
  );
  const encoded = encodeSegmentedRecord(input);
  expect(decodeSegmentedRecord(encoded)).toEqual(JSON.parse(input.toString()));
  const directoryLength = new DataView(encoded.buffer).getUint32(8, false);
  const directory = decodeRecordDirectory(encoded.subarray(0, directoryLength));
  expect(directory.fields.map((f) => f.field)).toEqual(["absentIsAbsent", "json", "unicode"]);
  const corrupt = encoded.slice();
  corrupt[corrupt.length - 1]! ^= 1;
  expect(() => decodeSegmentedRecord(corrupt)).toThrow();
  expect(() => decodeRecordDirectory(encoded.subarray(0, directoryLength - 1))).toThrow();
  const unknownHeader = encoded.slice();
  unknownHeader[7] = "3".charCodeAt(0);
  expect(() => decodeSegmentedRecord(unknownHeader)).toThrow("header");
  const invalidLength = encoded.slice();
  new DataView(invalidLength.buffer).setUint32(12, encoded.byteLength + 1, false);
  expect(() => decodeSegmentedRecord(invalidLength)).toThrow();
  const keys = new StorageKeyManager();
  const reference = keys.objectKey(encoded, true);
  expect(() => keys.validateObjectKey(reference + "~unknown")).toThrow("reference");
  expect(() => keys.validateObjectKey(reference.replace(/~[0-9]+~/, "~15~"))).toThrow(
    "directory size",
  );
  expect(
    () =>
      new DuraxisDatabase({ storage: new MemoryStorageDriver(), recordFormat: "unknown" as never }),
  ).toThrow("Invalid record format");
});

it("retrieves independent self-join alias fields and preserves complete entity bindings", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    recordFormat: "segmented",
    optimizer,
  });
  try {
    await db.defineCollection({
      name: "nodes",
      fields: {
        id: { type: "number", primary: true },
        link: { type: "number", required: true },
        name: { type: "string", required: true },
        body: { type: "string", required: true },
        unused: { type: "string", required: true },
      },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("nodes", {
        id: 1,
        link: 2,
        name: "root",
        body: "r".repeat(500000),
        unused: "unused",
      });
      await tx.insertDocument("nodes", {
        id: 2,
        link: 1,
        name: "target",
        body: "selected",
        unused: "u".repeat(500000),
      });
    });
    const base: LogicalQuery = {
      collection: "nodes",
      alias: "p",
      where: { type: "comparison", field: "p.$id", operator: "eq", value: 1 },
      joins: [
        {
          type: "inner",
          collection: "nodes",
          alias: "c",
          source: "p",
          keys: [{ source: "link", target: "id" }],
        },
      ],
    };
    const query = {
      ...base,
      relational: {
        select: [
          { type: "field" as const, field: "p.name", alias: "name" },
          { type: "field" as const, field: "c.body", alias: "body" },
        ],
      },
    };
    const expected = await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      const rows = [];
      try {
        for await (const row of new ReferenceQueryExecutor().aggregate(context, query))
          rows.push(row);
      } finally {
        context.close();
      }
      return rows;
    });
    let metrics: Readonly<QueryMetrics> | undefined;
    expect(
      await db.aggregateAll(query, {
        onMetrics: (value) => {
          metrics = value;
        },
      }),
    ).toEqual(expected);
    expect(metrics?.projectedDocumentReads).toBe(2);
    expect(metrics?.fieldsDecoded).toBe(3);
    expect(metrics?.physicalBytesRead).toBeLessThan(20000);
    const entity: LogicalQuery = { ...base, projection: ["name"] };
    const rows = await db.queryAll(entity);
    expect(rows).toEqual(await reference(db, entity));
    expect(rows[0]?.bindings?.c?.document.unused).toBe("u".repeat(500000));
  } finally {
    await db.close();
  }
});

it("uses the target collection statistics for a projected primary JOIN lookup", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    recordFormat: "segmented",
    optimizer,
  });
  try {
    for (const name of ["roots", "targets"])
      await db.defineCollection({
        name,
        fields: {
          id: { type: "number", primary: true },
          link: { type: "number", required: true },
          name: { type: "string", required: true },
          body: { type: "string", required: true },
          unused: { type: "string", required: true },
        },
        indexes: [],
      });
    await db.transaction(async (tx) => {
      await tx.insertDocument("roots", {
        id: 1,
        link: 2,
        name: "root",
        body: "r".repeat(500000),
        unused: "unused",
      });
      await tx.insertDocument("targets", {
        id: 2,
        link: 1,
        name: "target",
        body: "selected",
        unused: "u".repeat(500000),
      });
    });
    await db.analyze("roots");
    await db.analyze("targets");
    let projected = 0;
    expect(
      await db.aggregateAll(
        {
          collection: "roots",
          alias: "p",
          where: { type: "comparison", field: "p.$id", operator: "eq", value: 1 },
          joins: [
            {
              type: "inner",
              collection: "targets",
              alias: "c",
              source: "p",
              keys: [{ source: "link", target: "id" }],
            },
          ],
          relational: {
            select: [
              { type: "field", field: "p.name", alias: "name" },
              { type: "field", field: "c.body", alias: "body" },
            ],
          },
        },
        {
          onMetrics: (m) => {
            projected = m.projectedDocumentReads;
          },
        },
      ),
    ).toEqual([{ name: "root", body: "selected" }]);
    expect(projected).toBe(2);
  } finally {
    await db.close();
  }
});

it("qualifies INNER/LEFT alias requirements while preserving complete entity relationship bindings", async () => {
  const { db } = await fixture();
  try {
    await db.defineCollection({
      name: "children",
      fields: {
        id: { type: "number", primary: true },
        parent: { type: "number", required: true },
        label: { type: "string", required: true },
        at: { type: "date", required: true },
        body: { type: "string", required: true },
        unselected: { type: "string", required: true },
      },
      indexes: [
        {
          name: "parent_label_at",
          unique: false,
          fields: [
            { field: "parent", order: "ASC" },
            { field: "label", order: "ASC" },
            { field: "at", order: "ASC" },
          ],
        },
      ],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 10; id++)
        await tx.insertDocument("children", {
          id,
          parent: id % 5,
          label: "東京",
          at: new Date("2026-01-01"),
          body: "z".repeat(100000),
          unselected: "u".repeat(150000),
        });
    });
    await db.analyze("children", { maxBytes: 4 * 1024 * 1024 });
    for (const type of ["inner", "left"] as const) {
      const query: LogicalQuery = {
        collection: "items",
        alias: "p",
        joins: [
          {
            type,
            collection: "children",
            alias: "c",
            source: "p",
            keys: [{ source: "$id", target: "parent" }],
          },
        ],
        projection: ["name", "c.label", "c.at"],
        orderBy: [
          { field: "$id", direction: "ASC" },
          { field: "c.$id", direction: "ASC" },
        ],
      };
      let metrics: Readonly<QueryMetrics> | undefined;
      expect(
        await db.queryAll(query, {
          onMetrics: (value) => {
            metrics = value;
          },
        }),
      ).toEqual(await reference(db, query));
      expect((await db.explain(query)).plan.joins?.[0]?.indexOnly).not.toBe(true);
      expect(metrics?.projectedDocumentReads).toBeGreaterThan(0);
      const aggregate = {
        ...query,
        projection: undefined,
        orderBy: undefined,
        relational: {
          select: [
            { type: "field" as const, field: "c.label", alias: "label" },
            { type: "field" as const, field: "c.at", alias: "at" },
          ],
        },
      };
      expect((await db.explain(aggregate)).plan.joins?.[0]?.indexOnly).toBe(true);
      const expected = await db.transaction(async (tx) => {
        const context = tx.createQueryContext();
        const rows = [];
        try {
          for await (const row of new ReferenceQueryExecutor().aggregate(context, aggregate))
            rows.push(row);
        } finally {
          context.close();
        }
        return rows;
      });
      expect(await db.aggregateAll(aggregate)).toEqual(expected);
      const combined = {
        ...aggregate,
        orderBy: [
          { field: "name", direction: "ASC" as const },
          { field: "body", direction: "ASC" as const },
        ],
        relational: {
          select: [
            { type: "field" as const, field: "p.name", alias: "name" },
            { type: "field" as const, field: "c.body", alias: "body" },
          ],
        },
      };
      const expectedCombined = await db.transaction(async (tx) => {
        const context = tx.createQueryContext();
        const rows = [];
        try {
          for await (const row of new ReferenceQueryExecutor().aggregate(context, combined))
            rows.push(row);
        } finally {
          context.close();
        }
        return rows;
      });
      let combinedReads = 0;
      expect(
        await db.aggregateAll(combined, {
          onMetrics: (m) => {
            combinedReads = m.combinedMaterializations;
          },
        }),
      ).toEqual(expectedCombined);
      expect(combinedReads).toBe(10);
    }
  } finally {
    await db.close();
  }
});

it("rejects corrupt selected bytes and dishonest range versions without a complete-read retry", async () => {
  const { db, storage } = await fixture();
  try {
    const native = storage.getRange.bind(storage);
    let tamper: "digest" | "version" = "digest";
    const getRange = storage.getRange;
    storage.getRange = async (key, range, options) => {
      const result = await native(key, range, options);
      if (!result || range.offset === 0) return result;
      if (tamper === "version") return { ...result, version: "changed" };
      const data = result.data.slice();
      data[0]! ^= 1;
      return { ...result, data };
    };
    const query: LogicalQuery = {
      collection: "items",
      where: { type: "comparison", field: "$id", operator: "eq", value: 0 },
      projection: ["payload"],
    };
    await expect(db.queryAll(query)).rejects.toThrow();
    tamper = "version";
    await expect(db.queryAll(query)).rejects.toThrow("range response");
    storage.getRange = getRange;
    expect(await db.queryAll(query)).toEqual(await reference(db, query));
  } finally {
    await db.close();
  }
});
