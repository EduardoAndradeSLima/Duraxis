import { describe, it, expect, expectTypeOf, vi } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { Column, Entity, PrimaryColumn, Index, DuraxisORM } from "../index.js";

@Index("diagram_node", [
  { property: "diagramId", order: "ASC" },
  { property: "nodeId", order: "ASC" },
])
@Entity("comments")
class Comment {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) diagramId!: string;
  @Column({ type: "string", required: true }) nodeId!: string;
  @Column({ type: "number", nullable: true }) amount!: number | null;
}
@Index("comment_amount", [
  { property: "commentId", order: "ASC" },
  { property: "amount", order: "DESC" },
])
@Entity("comment_values")
class CommentValue {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) commentId!: string;
  @Column({ type: "number", required: true }) amount!: number;
}
async function fixture() {
  const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  const orm = new DuraxisORM({
    database,
    entities: [Comment, CommentValue],
    schema: { mode: "create" },
  });
  await orm.initialize();
  return { database, orm, repository: orm.getRepository(Comment) };
}
describe("typed native ORM aggregates", () => {
  it("executes immutable grouped selections, alias predicates and all aggregate terminals", async () => {
    const { orm, repository } = await fixture();
    try {
      await repository.save({ id: "1", diagramId: "d", nodeId: "a", amount: 4 });
      await repository.save({ id: "2", diagramId: "d", nodeId: "a", amount: 6 });
      await repository.save({ id: "3", diagramId: "d", nodeId: "b", amount: null });
      expect(() => repository.createQueryBuilder().select(["nodeId"]).count("*", "count")).toThrow(
        /aliased object selections/,
      );
      const base = repository
        .createQueryBuilder("comment")
        .select({ nodeId: "comment.nodeId" })
        .count("*", "count")
        .where("comment.diagramId", "eq", "d")
        .groupBy(["comment.nodeId"]);
      const rows = await base.getRawMany();
      expectTypeOf(rows[0]!.nodeId).toEqualTypeOf<string | null>();
      expectTypeOf(rows[0]!.count).toEqualTypeOf<number>();
      expect(rows).toEqual([
        { nodeId: "a", count: 2 },
        { nodeId: "b", count: 1 },
      ]);
      expect((await base.explain()).aggregationStrategy).toBe("streaming");
      expect((await base.explain()).indexOnly).toBe(true);
      expect(
        await base.having("count", "gt", 1).orderBy("count", "DESC").limit(1).getRawOne(),
      ).toEqual({ nodeId: "a", count: 2 });
      const sums = await repository
        .createQueryBuilder("c")
        .count("c.amount", "present")
        .countDistinct("c.amount", "different")
        .sum("c.amount", "sum")
        .avg("c.amount", "avg")
        .min("c.amount", "min")
        .max("c.amount", "max")
        .getRawOne();
      expectTypeOf(sums!.sum).toEqualTypeOf<number | null>();
      expect(sums).toEqual({ present: 2, different: 2, sum: 10, avg: 5, min: 4, max: 6 });
      const streamed = [];
      for await (const row of base.streamRaw()) streamed.push(row);
      expect(streamed).toEqual(rows);
      expect(await repository.count()).toBe(3);
      expect(await repository.createQueryBuilder().getCount()).toBe(3);
      if (false) {
        // @ts-expect-error numeric aggregates reject string properties
        repository.createQueryBuilder("c").sum("c.nodeId", "bad");
        // @ts-expect-error duplicate aliases are rejected statically
        repository.createQueryBuilder("c").count("*", "n").count("*", "n");
      }
    } finally {
      await orm.close();
    }
  });
  it("reads transaction-local writes and rolls back without entity hydration", async () => {
    const { orm, repository } = await fixture();
    try {
      await expect(
        orm.transaction(async (manager) => {
          const repo = manager.getRepository(Comment);
          await repo.save({ id: "1", diagramId: "d", nodeId: "a", amount: 2 });
          expect(await repo.createQueryBuilder().sum("amount", "total").getRawOne()).toEqual({
            total: 2,
          });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await repository.count()).toBe(0);
    } finally {
      await orm.close();
    }
  });
  it("preserves selected aliases across joins and distinguishes joined-row counts from root counts", async () => {
    const { database, orm, repository } = await fixture();
    try {
      for (const [id, nodeId] of [
        ["1", "a"],
        ["2", "a"],
        ["3", "b"],
      ])
        await repository.save({ id, diagramId: "d", nodeId });
      const values = orm.getRepository(CommentValue);
      for (const [id, commentId, amount] of [
        ["v1", "1", 10],
        ["v2", "1", 20],
        ["v3", "2", 30],
      ] as const)
        await values.save({ id, commentId, amount });
      const base = repository
        .createQueryBuilder("c")
        .select({ nodeId: "c.nodeId" })
        .leftJoin(CommentValue, "v", "c.id", "commentId");
      const grouped = base
        .count("*", "rows")
        .count("v.amount", "matched")
        .sum("v.amount", "revenue")
        .groupBy(["c.nodeId"])
        .where("c.diagramId", "eq", "d")
        .orderBy("nodeId", "ASC");
      const rows = await grouped.getRawMany();
      expectTypeOf(rows[0]!.nodeId).toEqualTypeOf<string | null>();
      expectTypeOf(rows[0]!.revenue).toEqualTypeOf<number | null>();
      expect(rows).toEqual([
        { nodeId: "a", rows: 3, matched: 3, revenue: 60 },
        { nodeId: "b", rows: 1, matched: 0, revenue: null },
      ]);
      expect((await grouped.explain()).indexOnly).toBe(true);
      expect((await grouped.explain()).aggregationStrategy).toBe("streaming");
      const joined = repository
        .createQueryBuilder("c")
        .leftJoin(CommentValue, "v", "c.id", "commentId");
      const aggregateAll = database.aggregateAll.bind(database);
      const nativeCounts = vi.spyOn(database, "aggregateAll").mockImplementation((query, options) =>
        aggregateAll(query, {
          ...options,
          onMetrics: (metrics) => expect(metrics.documentsRetrieved).toBe(0),
        }),
      );
      expect(await joined.getCount()).toBe(3);
      expect(nativeCounts.mock.calls[0]![0].relational.select[0]).toMatchObject({
        function: "countDistinct",
        field: "$id",
      });
      nativeCounts.mockRestore();
      expect(await joined.count("*", "rows").getRawOne()).toEqual({ rows: 4 });
      const projected = await joined.select({ parent: "c.id", value: "v.amount" }).getRawMany();
      expectTypeOf(projected[0]!.value).toEqualTypeOf<number | null>();
      expect(projected.some((row) => row.parent === "3" && row.value === null)).toBe(true);
    } finally {
      await orm.close();
    }
  });
});
