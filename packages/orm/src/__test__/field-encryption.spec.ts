import { describe, expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  Column,
  DuraxisORM,
  Entity,
  EntityMapper,
  MetadataRegistry,
  PrimaryColumn,
  exportSchema,
} from "../index.js";

@Entity("readers")
class Reader {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string" }) name!: string;
  @Column({
    type: "string",
    name: "personal_document",
    nullable: true,
    encrypted: { mode: "randomized", keyId: "personal-data" },
  })
  cpf!: string | null;
  @Column({ type: "string", encrypted: { mode: "randomized" } }) notes!: string;
}

describe("experimental field encryption metadata", () => {
  it("exports the policy under the persisted field name and preserves omitted key IDs", () => {
    const [schema] = exportSchema([Reader]);
    expect(schema!.fields!.personal_document!.encrypted).toEqual({
      mode: "randomized",
      keyId: "personal-data",
    });
    expect(schema!.fields!.notes!.encrypted).toStrictEqual({ mode: "randomized" });
    expect(schema!.fields!.name!.encrypted).toBeUndefined();
  });

  it("freezes the encryption policy when finalizing column metadata", () => {
    const metadata = new MetadataRegistry([Reader]).finalize().get(Reader);
    const policy = metadata.columns.find((column) => column.property === "cpf")!.encrypted!;
    expect(Reflect.set(policy, "keyId", "other")).toBe(false);
    expect(policy.keyId).toBe("personal-data");
  });

  it("omits unloaded encrypted fields when serializing a partial update", () => {
    const mapper = new EntityMapper(new MetadataRegistry([Reader]).finalize().get(Reader));
    const reader = mapper.hydrate("r1", { name: "Ada" });
    reader.name = "Grace";
    expect(Object.keys(mapper.serialize(reader).document).sort()).toEqual(["id", "name"]);
    expect(mapper.serialize(reader).document).toEqual({ id: "r1", name: "Grace" });
    expect(Object.keys(mapper.serialize({ cpf: undefined }).document)).toEqual([]);
    expect(mapper.serialize({ cpf: null }).document).toEqual({ personal_document: null });
  });

  it("rejects initialization before an encrypted collection can be created", async () => {
    const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    const orm = new DuraxisORM({ database, entities: [Reader], schema: { mode: "create" } });
    try {
      await expect(orm.initialize()).rejects.toThrow(/Could not create collections/);
      expect(await database.getCollectionDefinitions()).toHaveLength(0);
    } finally {
      await orm.close();
    }
  });
});
