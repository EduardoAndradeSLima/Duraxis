import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

import { emptyManifest, encodeManifest, decodeManifest, MANIFEST_KEY } from "../commit/manifest.js";

import { DuraxisDatabase } from "../database/duraxis-database.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe("Manifest v1 - indexed layout", () => {
  it("round-trips an empty indexed manifest", () => {
    const original = emptyManifest();

    const decoded = decodeManifest(encodeManifest(original));

    expect(decoded).toEqual(original);
    expect(decoded.primaryRoot).toBeNull();
    expect(decoded.indexRoots.size).toBe(0);
    expect(decoded.catalog.size).toBe(0);
  });

  it("rejects manifests without required index metadata", () => {
    const invalid = {
      format: 2,
      transactionId: "",
      commitHead: null,
      entries: {},
    };

    expect(() => decodeManifest(encoder.encode(JSON.stringify(invalid)))).toThrow(
      "Invalid Duraxis manifest layout",
    );
  });

  it("rejects manifest fields from other layouts", () => {
    const valid = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));

    valid.entries = {};

    expect(() => decodeManifest(encoder.encode(JSON.stringify(valid)))).toThrow(
      "Invalid Duraxis manifest layout",
    );
  });

  it("rejects a modified checksum", () => {
    const valid = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));

    valid.checksum = "0".repeat(64);

    expect(() => decodeManifest(encoder.encode(JSON.stringify(valid)))).toThrow(
      "integrity check failed",
    );
  });

  it("persists only index roots and catalog metadata", async () => {
    const storage = new MemoryStorageDriver();
    const db = new DuraxisDatabase({ storage });

    await db.defineCollection({
      fields: { id: { type: "string", primary: true } },
      allowAdditionalFields: true,
      name: "users",
      indexes: [
        {
          name: "email",
          field: "email",
          unique: true,
        },
      ],
    });

    await db.transaction(async (tx) => {
      await tx.upsertDocument("users", {
        ...{
          email: "a@example.com",
        },
        id: "1",
      });
    });

    const stored = await storage.get(MANIFEST_KEY);
    expect(stored).not.toBeNull();

    const head = JSON.parse(decoder.decode(stored!.data));
    expect(head.format).toBe(2);
    expect(head.dataGeneration).toBe(head.manifest.transactionId);
    const raw = head.manifest;

    expect(Object.keys(raw).sort()).toEqual([
      "catalog",
      "checksum",
      "commitHead",
      "format",
      "indexRoots",
      "primaryRoot",
      "transactionId",
    ]);

    expect(raw).not.toHaveProperty("entries");
    expect(raw.primaryRoot).toBeTypeOf("string");
    expect(raw.indexRoots["users/email"]).toBeTypeOf("string");

    const decoded = decodeManifest(stored!.data);

    expect(decoded.format).toBe(1);
    expect(decoded.catalog.has("users")).toBe(true);
  });
});

it("separates control revisions from data generations", () => {
  const first = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
  const second = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
  expect(first.controlRevision).not.toBe(second.controlRevision);
  expect(first.dataGeneration).toBe(second.dataGeneration);
});
it("migrates the data manifest at the same publication key", () => {
  const head = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
  const previous = encoder.encode(JSON.stringify(head.manifest));
  expect(decodeManifest(previous)).toEqual(emptyManifest());
  const upgraded = JSON.parse(decoder.decode(encodeManifest(decodeManifest(previous))));
  expect(upgraded.format).toBe(2);
  expect(decodeManifest(encoder.encode(JSON.stringify(upgraded)))).toEqual(emptyManifest());
});

it("fences a format-1 writer captured before conditional format migration", async () => {
  const storage = new MemoryStorageDriver();
  const head = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
  const legacyBytes = encoder.encode(JSON.stringify(head.manifest));
  const initial = await storage.put(MANIFEST_KEY, legacyBytes, {
    condition: { type: "if-absent" },
  });
  if (!initial.success) throw new Error("Expected initial publication");
  const old = await storage.get(MANIFEST_KEY);
  const database = new DuraxisDatabase({ storage });
  try {
    await database.transaction((tx) => tx.put("migration", new Uint8Array([1])));
    const migrated = await storage.get(MANIFEST_KEY);
    expect(JSON.parse(decoder.decode(migrated!.data)).format).toBe(2);
    expect(
      (
        await storage.put(MANIFEST_KEY, legacyBytes, {
          condition: { type: "if-version", version: old!.version },
        })
      ).success,
    ).toBe(false);
    expect(await database.transaction((tx) => tx.get("migration"))).toEqual(new Uint8Array([1]));
  } finally {
    await database.close();
  }
});
