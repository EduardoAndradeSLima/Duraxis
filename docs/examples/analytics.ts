import assert from "node:assert/strict";
import { DuraxisDatabase, type AggregateQuery } from "@duraxis/core";
import { DuraxisORM } from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { User, Project, Document, Comment, Tag } from "./workspace-model.js";

const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
const orm = new DuraxisORM({
  database,
  entities: [User, Project, Document, Comment, Tag],
  schema: { mode: "create" },
});
await orm.initialize();
try {
  await orm.transaction(async (manager) => {
    await manager.getRepository(User).insert({ id: "u1", email: "user@example.com" });
    await manager.getRepository(Project).insert({ id: "p1", name: "Project", ownerId: "u1" });
    await manager.getRepository(Document).insert({ id: "d1", projectId: "p1", content: "Draft" });
    for (const [nodeId, score] of [
      ["n1", 2],
      ["n1", 4],
      ["n2", 4],
    ] as const)
      await manager
        .getRepository(Comment)
        .insert({ documentId: "d1", nodeId, score, body: "Review" });
  });
  const comments = orm.getRepository(Comment);
  const base = comments
    .createQueryBuilder("c")
    .select({ node: "c.nodeId" })
    .count("*", "count")
    .countDistinct("c.score", "different")
    .sum("c.score", "total")
    .avg("c.score", "average")
    .min("c.score", "minimum")
    .max("c.score", "maximum")
    .where("c.documentId", "eq", "d1")
    .groupBy(["c.nodeId"]);
  const rows = await base.having("total", "gte", 4).orderBy("total", "DESC").limit(2).getRawMany();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { node: "n1", count: 2, different: 2, total: 6, average: 3, minimum: 2, maximum: 4 },
      { node: "n2", count: 1, different: 1, total: 4, average: 4, minimum: 4, maximum: 4 },
    ],
  );
  const distinct = await comments
    .createQueryBuilder("c")
    .select({ node: "c.nodeId" })
    .distinct()
    .orderBy("node", "ASC")
    .getRawMany();
  assert.deepEqual(
    distinct.map((row) => row.node),
    ["n1", "n2"],
  );
  const streamed: string[] = [];
  for await (const row of comments
    .createQueryBuilder("c")
    .select({ node: "c.nodeId" })
    .where("c.documentId", "eq", "d1")
    .streamRaw())
    if (row.node) streamed.push(row.node);
  assert.equal(streamed.length, 3);
  const covered: AggregateQuery = {
    collection: "workspace_comments",
    where: { type: "comparison", field: "documentId", operator: "eq", value: "d1" },
    relational: {
      select: [
        { type: "field", field: "nodeId", alias: "node" },
        { type: "aggregate", function: "count", field: "*", alias: "count" },
      ],
      groupBy: ["nodeId"],
    },
  };
  const explain = await database.explain(covered);
  assert.equal(explain.indexOnly, true);
  let coveredGets = -1,
    materializedGets = -1;
  const grouped = await database.aggregateAll(covered, {
    onMetrics: (m) => {
      coveredGets = m.documentsRetrieved;
    },
  });
  const requiringBody: AggregateQuery = {
    ...covered,
    relational: {
      select: [{ type: "aggregate", function: "count", field: "body", alias: "count" }],
    },
  };
  const count = await database.aggregateAll(requiringBody, {
    onMetrics: (m) => {
      materializedGets = m.documentsRetrieved;
    },
  });
  assert.equal(grouped.length, 2);
  assert.equal(count[0]?.count, 3);
  assert.equal(coveredGets, 0);
  assert.equal(materializedGets, 3);
  console.log(
    `Analytics example passed: covered document reads ${coveredGets}; materialized reads ${materializedGets}`,
  );
} finally {
  await orm.close();
  await database.close();
}
