import { describe, it, expect } from "vitest";
import {
  decodeControlHead,
  encodeControlHead,
  decodeManifest,
  encodeManifest,
  emptyManifest,
} from "../physical-fixtures.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
const root = "__duraxis/v1/indexes/nodes/00000000-0000-4000-8000-000000000001-" + "a".repeat(64);
describe("lossless authoritative control codec", () => {
  it("preserves ownership roots and fencing independently of the data view", () => {
    const base = decodeControlHead(encodeManifest(emptyManifest()));
    const head = {
      ...base,
      lockRoot: root,
      leaseRoot: root,
      fencingSequence: "18446744073709551616",
    };
    const bytes = encodeControlHead(head);
    expect(decodeControlHead(bytes)).toEqual(head);
    expect(decodeManifest(bytes)).toEqual(emptyManifest());
  });
  it("rejects foreign namespaces, invalid fences and modified ownership", () => {
    const base = decodeControlHead(encodeManifest(emptyManifest()));
    expect(() =>
      encodeControlHead({ ...base, lockRoot: root }, new StorageKeyManager("other")),
    ).toThrow();
    for (const fencingSequence of ["-1", "01", "1.0", "9".repeat(79)])
      expect(() => encodeControlHead({ ...base, fencingSequence })).toThrow("fencing");
    const parsed = JSON.parse(new TextDecoder().decode(encodeControlHead(base)));
    parsed.fencingSequence = "1";
    expect(() => decodeControlHead(new TextEncoder().encode(JSON.stringify(parsed)))).toThrow(
      "integrity",
    );
  });
});
