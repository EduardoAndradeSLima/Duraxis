import assert from "node:assert/strict";
import { defineDuraxisConfig, TransactionConflictError } from "@duraxis/core";
import { createORM } from "@duraxis/orm";
import { User, Project, Document, Comment, Tag } from "./workspace-model.js";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const orm = await createORM(
  defineDuraxisConfig({
    driver: () => new MemoryStorageDriver(),
    entities: [User, Project, Document, Comment, Tag],
    schema: { mode: "create" },
  }),
);
try {
  await orm.transaction(async (manager) => {
    await manager.getRepository(User).insert({ id: "u1", email: "user@example.com" });
    await manager.getRepository(User).insert({ id: "u2", email: "second@example.com" });
    await manager.getRepository(Project).insert({ id: "p1", ownerId: "u1", name: "Project" });
    await manager.getRepository(Document).insert({ id: "d1", projectId: "p1", content: "Draft" });
    await manager.getRepository(Tag).insert({ id: "t1", label: "review" });
    await manager.getRepository(Document).relations("tags").add("d1", "t1");
    await manager.getRepository(Comment).insert({ documentId: "d1", nodeId: "n1", body: "Review" });
  });
  const document = await orm
    .getRepository(Document)
    .findById("d1", { relations: { tags: true, comments: true } });
  assert.equal(document?.tags?.[0]?.label, "review");
  assert.equal(document?.comments?.[0]?.nodeId, "n1");
  const rows = await orm
    .getRepository(Comment)
    .createQueryBuilder("comment")
    .select({ nodeId: "comment.nodeId" })
    .count("*", "count")
    .where("comment.documentId", "eq", "d1")
    .groupBy(["comment.nodeId"])
    .getRawMany();
  assert.equal(rows[0]?.count, 1);
  const generated = document?.comments?.[0]?.id;
  assert.ok(generated);
  assert.equal((await orm.getRepository(User).findById("u1"))?.active, true);
  assert.ok((await orm.getRepository(Project).findById("p1"))?.createdAt instanceof Date);
  assert.deepEqual(document?.metadata, {});
  const joined = await orm
    .getRepository(Project)
    .createQueryBuilder("project")
    .leftJoinAndSelect("project.documents", "document")
    .where("project.id", "eq", "p1")
    .getOne();
  assert.equal(joined?.documents?.[0]?.id, "d1");
  const raw = orm
    .getRepository(Comment)
    .createQueryBuilder("comment")
    .select({ nodeId: "comment.nodeId" })
    .where("comment.documentId", "eq", "d1");
  const streamed = [];
  for await (const row of raw.streamRaw()) streamed.push(row.nodeId);
  assert.deepEqual(streamed, ["n1"]);
  const first = await orm
    .getRepository(User)
    .createQueryBuilder("user")
    .orderBy("user.id", "ASC")
    .limit(1)
    .getPage();
  assert.equal(first.items[0]?.id, "u1");
  assert.ok(first.nextCursor);
  const second = await orm
    .getRepository(User)
    .createQueryBuilder("user")
    .orderBy("user.id", "ASC")
    .limit(1)
    .cursor(first.nextCursor)
    .getPage();
  assert.equal(second.items[0]?.id, "u2");
  const changed = await orm
    .getRepository(Comment)
    .updateMany({ documentId: "d1" }, { body: "Reviewed" }, { maxAffectedRows: 1 });
  assert.equal(changed.modifiedCount, 1);
  assert.equal((await orm.getRepository(Comment).findById(generated))?.body, "Reviewed");
  await assert.rejects(
    orm.transaction(async (manager) => {
      await manager.getRepository(User).insert({ id: "rollback", email: "rollback@example.com" });
      throw new Error("rollback");
    }),
    /rollback/,
  );
  assert.equal(await orm.getRepository(User).findById("rollback"), null);
  await assert.rejects(
    orm.getRepository(User).insert({ id: "duplicate", email: "user@example.com" }),
  );
  await orm.transaction(async (manager) => {
    await manager
      .getRepository(Document)
      .update("d1", { metadata: { reviewed: true }, content: "Published" });
  });
  assert.deepEqual((await orm.getRepository(Document).findById("d1"))?.metadata, {
    reviewed: true,
  });
  let arrivals = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const change = (name: string) =>
    orm.transaction(async (manager) => {
      const projects = manager.getRepository(Project);
      assert.ok(await projects.findById("p1"));
      if (++arrivals === 2) release();
      await barrier;
      await projects.update("p1", { name });
    });
  const contenders = await Promise.allSettled([change("First"), change("Second")]);
  assert.equal(contenders.filter((result) => result.status === "fulfilled").length, 1);
  const conflict = contenders.find((result) => result.status === "rejected");
  assert.ok(conflict?.status === "rejected" && conflict.reason instanceof TransactionConflictError);
  await orm.getRepository(Document).delete("d1");
  assert.equal(await orm.getRepository(Comment).findById(generated), null);
  console.log("Duraxis Workspace example passed");
} finally {
  await orm.close();
}
