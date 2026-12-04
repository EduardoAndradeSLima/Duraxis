import assert from "node:assert/strict";
import { defineDuraxisConfig } from "@duraxis/core";
import { Column, Entity, Index, PrimaryColumn, createORM } from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) email!: string;
}
@Index("document_node", [
  { property: "documentId", order: "ASC" },
  { property: "nodeId", order: "ASC" },
])
@Entity("comments")
export class Comment {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) documentId!: string;
  @Column({ type: "string", required: true }) nodeId!: string;
  @Column({ type: "string", required: true }) body!: string;
}
const config = defineDuraxisConfig({
  driver: () => new MemoryStorageDriver(),
  entities: [User, Comment],
  schema: { mode: "create" },
});
const orm = await createORM(config);
try {
  const users = orm.getRepository(User);
  await users.insert({ id: "user-1", email: "user@example.com" });
  assert.equal((await users.findById("user-1"))?.email, "user@example.com");
  await users.update("user-1", { email: "updated@example.com" });
  await orm.transaction(async (manager) => {
    const comments = manager.getRepository(Comment);
    await comments.insert({
      id: "comment-1",
      documentId: "document-1",
      nodeId: "node-1",
      body: "Review",
    });
    const rows = await comments
      .createQueryBuilder("comment")
      .select({ nodeId: "comment.nodeId" })
      .count("*", "count")
      .where("comment.documentId", "eq", "document-1")
      .groupBy(["comment.nodeId"])
      .getRawMany();
    const inferred: readonly { readonly nodeId: string | null; count: number }[] = rows;
    assert.equal(inferred[0]?.count, 1);
  });
  await users.delete("user-1");
  assert.equal(await users.count(), 0);
  console.log("Standalone ORM example passed");
} finally {
  await orm.close();
}
