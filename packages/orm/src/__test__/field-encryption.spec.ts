import { describe, expect, it } from "vitest";
import { decodeDocument, DuraxisDatabase, recordKey, TransactionConcurrency } from "@duraxis/core";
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

function readerOrm(database: DuraxisDatabase) {
  return new DuraxisORM({
    database,
    entities: [Reader],
    schema: { mode: "create" },
    closeDatabase: true,
  });
}

async function fixture(storage = new MemoryStorageDriver(), personalKey = Buffer.alloc(32, 2)) {
  const database = new DuraxisDatabase({
    storage,
    encryption: { keys: { default: Buffer.alloc(32, 1), "personal-data": personalKey } },
  });
  const orm = readerOrm(database);
  await orm.initialize();
  return { database, orm, readers: orm.getRepository(Reader) };
}

const reader = { id: "r1", name: "Ada", cpf: "test-id", notes: "private" };

async function storedReader(database: DuraxisDatabase) {
  const raw = await database.snapshot((snapshot) => snapshot.get(recordKey("readers", reader.id)));
  return decodeDocument(raw!);
}

describe("explicit field decryption", () => {
  it("maps entity properties to storage fields and respects projections", async ({
    onTestFinished,
  }) => {
    const { readers, orm } = await fixture();
    onTestFinished(() => orm.close());
    await readers.save(reader);
    expect(await readers.findById(reader.id)).toEqual({ id: "r1", name: "Ada" });
    expect(await readers.findById(reader.id, { decrypt: ["cpf"] })).toEqual({
      id: "r1",
      name: "Ada",
      cpf: reader.cpf,
    });
    expect(await readers.findById("missing", { decrypt: true })).toBeNull();
    expect(await readers.find({ projection: ["name", "cpf"], decrypt: true })).toEqual([
      { id: "r1", name: "Ada", cpf: reader.cpf },
    ]);
    expect(await readers.findOne({ projection: ["name"], decrypt: ["cpf"] })).toEqual({
      id: "r1",
      name: "Ada",
    });
    expect(await readers.findOne({ decrypt: true })).toEqual(reader);
    await expect(readers.find({ decrypt: ["name"] })).rejects.toThrow(/encrypted/i);
    await expect(readers.find({ decrypt: ["cpf", "cpf"] })).rejects.toThrow(/duplicate/i);
  });

  it("maps qualified properties without enabling decryption on the original builder", async ({
    onTestFinished,
  }) => {
    const { readers, orm } = await fixture();
    onTestFinished(() => orm.close());
    await readers.save(reader);
    const base = readers.createQueryBuilder("r").select(["r.cpf", "name"]);
    const selected = base.decrypt(["r.cpf"]);
    expect(selected.toLogicalQuery().decrypt).toEqual(["personal_document"]);
    expect(await selected.getOne()).toEqual({ id: "r1", name: "Ada", cpf: reader.cpf });
    expect(await base.getOne()).toEqual({ id: "r1", name: "Ada" });
    expect(await readers.createQueryBuilder().decrypt(true).select(["notes"]).getMany()).toEqual([
      { id: "r1", notes: reader.notes },
    ]);
    expect(() => base.decrypt(true).delete()).toThrow(/mutation builder/i);
    await expect(
      readers.createQueryBuilder().select({ label: "name" }).decrypt(true).getRawMany(),
    ).rejects.toThrow(/decryption/i);
  });

  it("skips decryption for count and existence checks", async ({ onTestFinished }) => {
    const storage = new MemoryStorageDriver();
    const writer = await fixture(storage);
    try {
      await writer.readers.save(reader);
    } finally {
      await writer.orm.close();
    }
    const { orm, readers } = await fixture(storage, Buffer.alloc(32, 3));
    onTestFinished(() => orm.close());
    const query = readers.createQueryBuilder().decrypt(["cpf"]);
    await expect(query.getOne()).rejects.toThrow(/authenticate/i);
    expect(await query.getCount()).toBe(1);
    expect(await readers.exists({ decrypt: true })).toBe(true);
  });

  it("decrypts a locked entity by identity within a pessimistic transaction", async ({
    onTestFinished,
  }) => {
    const { readers, orm } = await fixture();
    onTestFinished(() => orm.close());
    await readers.save(reader);
    await orm.transaction(
      async (manager) => {
        const locked = await manager
          .getRepository(Reader)
          .findById(reader.id, { lock: { mode: "pessimistic_write" }, decrypt: ["cpf"] });
        expect(locked).toEqual({ id: reader.id, name: reader.name, cpf: reader.cpf });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
  });

  it("preserves the encrypted bytes when saving a partial entity", async ({ onTestFinished }) => {
    const { readers, database, orm } = await fixture();
    onTestFinished(() => orm.close());
    await readers.save(reader);
    const before = await storedReader(database);
    expect(before.personal_document).toMatchObject({ keyId: "personal-data" });
    expect(before.notes).toMatchObject({ keyId: "default" });
    const partial = await readers.createQueryBuilder().select(["name"]).getOne();
    expect(Object.keys(partial!).sort()).toEqual(["id", "name"]);
    partial!.name = "Grace";
    await readers.save(partial!);
    expect(await storedReader(database)).toStrictEqual({ ...before, name: "Grace" });
    expect(await readers.findById(reader.id, { decrypt: true })).toEqual({
      ...reader,
      name: "Grace",
    });
  });

  it("preserves partial saves and uses the new active key when notes change", async () => {
    const storage = new MemoryStorageDriver();
    const keys = {
      first: Buffer.alloc(32, 1),
      second: Buffer.alloc(32, 2),
      "personal-data": Buffer.alloc(32, 3),
    };
    const open = (activeKeyId: string) => {
      const database = new DuraxisDatabase({ storage, encryption: { keys, activeKeyId } });
      return { database, orm: readerOrm(database) };
    };
    const writer = open("first");
    let before: ReturnType<typeof decodeDocument>;
    try {
      await writer.orm.initialize();
      await writer.orm.getRepository(Reader).save(reader);
      before = await storedReader(writer.database);
    } finally {
      await writer.orm.close();
    }
    expect(before.notes).toMatchObject({ keyId: "first" });
    expect(before.personal_document).toMatchObject({ keyId: "personal-data" });

    const { orm, database } = open("second");
    try {
      await orm.initialize();
      const readers = orm.getRepository(Reader);
      const partial = await readers.createQueryBuilder().select(["name"]).getOne();
      expect(partial).toEqual({ id: reader.id, name: reader.name });
      expect(Object.keys(partial!).sort()).toEqual(["id", "name"]);
      partial!.name = "Grace";
      await readers.save(partial!);
      expect(await storedReader(database)).toStrictEqual({ ...before, name: "Grace" });

      const edited = await readers.findById(reader.id, { decrypt: true });
      expect(edited).toEqual({ ...reader, name: "Grace" });
      edited!.notes = "updated";
      await readers.save(edited!);
      const after = await storedReader(database);
      expect(after.notes).toMatchObject({ keyId: "second" });
      expect(after.personal_document).toStrictEqual(before.personal_document);
      const expected = { ...reader, name: "Grace", notes: "updated" };
      expect(await readers.findById(reader.id, { decrypt: true })).toEqual(expected);

      await readers.save({ id: reader.id, cpf: "updated-id" });
      const updated = await storedReader(database);
      expect(updated.personal_document).toMatchObject({ keyId: "personal-data" });
      expect(updated.notes).toStrictEqual(after.notes);
      expect(await readers.findById(reader.id, { decrypt: true })).toEqual({
        ...expected,
        cpf: "updated-id",
      });
    } finally {
      await orm.close();
    }
  });

  it("reads pending writes and paginates with the same decryption options", async ({
    onTestFinished,
  }) => {
    const { readers, orm } = await fixture();
    onTestFinished(() => orm.close());
    await orm.transaction(async (tx) => {
      const scoped = tx.getRepository(Reader);
      await scoped.save(reader);
      expect(await scoped.findById(reader.id, { decrypt: true })).toEqual(reader);
      await scoped.save({ ...reader, id: "r2", cpf: null });
      expect(
        (await scoped.createQueryBuilder().where("id", "eq", "r2").decrypt(["cpf"]).getOne())!.cpf,
      ).toBeNull();
    });
    const page = await readers.findPage({ limit: 1, decrypt: ["cpf"] });
    expect(page.items[0]!.cpf).toBe(reader.cpf);
    expect(page.nextCursor).toBeTruthy();
    const next = await readers
      .createQueryBuilder()
      .limit(1)
      .cursor(page.nextCursor!)
      .decrypt(["cpf"])
      .getPage();
    expect(next.items[0]!.cpf).toBeNull();
    expect(next.items[0]).not.toHaveProperty("notes");
  });
});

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
    const orm = readerOrm(database);
    try {
      await expect(orm.initialize()).rejects.toThrow(/Could not create collections/);
      expect(await database.getCollectionDefinitions()).toHaveLength(0);
    } finally {
      await orm.close();
    }
  });
});
