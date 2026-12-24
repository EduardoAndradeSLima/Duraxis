import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

import {
  emptyManifest,
  encodeManifest,
  decodeManifest,
  MANIFEST_KEY,
} from "../physical-fixtures.js";

import { sha256 } from "../../integrity/integrity.js";

import { DuraxisDatabase } from "../../database/duraxis-database.js";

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
      format: 1,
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
    expect(head.format).toBe(1);
    expect(head.dataGeneration).toBe(head.manifest.transactionId);
    const raw = head.manifest;

    expect(Object.keys(raw).sort()).toEqual([
      "catalog",
      "checksum",
      "commitHead",
      "format",
      "identity",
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
it("rejects beta data-only manifests without rewriting the authoritative object", async () => {
  const storage = new MemoryStorageDriver();
  const head = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
  const beta = encoder.encode(JSON.stringify(head.manifest));
  await storage.put(MANIFEST_KEY, beta, { condition: { type: "if-absent" } });
  const writes = storage.getMetrics().writes;
  const db = new DuraxisDatabase({ storage });
  await expect(db.transaction((tx) => tx.put("blocked", new Uint8Array([1])))).rejects.toThrow();
  expect(storage.getMetrics().writes).toBe(writes);
  expect((await storage.get(MANIFEST_KEY))?.data).toEqual(beta);
  await db.close();
});

// Recompute both checksums so rejection tests version support, rather than tampering.
it.each([0, 2, 3, "1"])(
  "rejects unsupported manifest version %s on encode and decode",
  (format) => {
    expect(() => encodeManifest({ ...emptyManifest(), format } as never)).toThrow(
      "manifest format",
    );
    const head = JSON.parse(decoder.decode(encodeManifest(emptyManifest())));
    const { checksum: _manifestChecksum, ...manifest } = head.manifest;
    manifest.format = format;
    head.manifest = { ...manifest, checksum: sha256(encoder.encode(JSON.stringify(manifest))) };
    const { checksum: _controlChecksum, ...control } = head;
    const bytes = encoder.encode(
      JSON.stringify({ ...control, checksum: sha256(encoder.encode(JSON.stringify(control))) }),
    );
    expect(() => decodeManifest(bytes)).toThrow("Invalid Duraxis manifest metadata");
  },
);
