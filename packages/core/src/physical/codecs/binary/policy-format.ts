import type { IndexPagePolicy } from "../../contracts/physical-codec.js";
import { BinaryReader, BinaryWriter, bounded } from "./binary-format.js";

export const POLICY_BYTES = 20;

export function encodePagePolicy(policy: IndexPagePolicy): Uint8Array {
  const maxKeys = bounded(policy.maxKeys, 4096),
    max = bounded(policy.maxNodeBytes, 1024 * 1024),
    leaf = bounded(policy.leafBytes ?? max, max),
    internal = bounded(policy.internalBytes ?? max, max),
    occupancy = policy.targetOccupancy ?? 0.75;

  if (
    maxKeys < 3 ||
    Math.min(max, leaf, internal) < 256 ||
    !Number.isFinite(occupancy) ||
    occupancy < 0.5 ||
    occupancy > 0.95 ||
    !Number.isInteger(occupancy * 10000)
  )
    throw new Error("Invalid APSE persisted page policy");

  const writer = new BinaryWriter(POLICY_BYTES);

  writer.u16(1);
  writer.u16(maxKeys);
  writer.u32(max);
  writer.u32(leaf);
  writer.u32(internal);
  writer.u16(Math.round(occupancy * 10000));
  writer.u16(0);

  return writer.finish();
}

export function decodePagePolicy(bytes: Uint8Array): IndexPagePolicy {
  const reader = new BinaryReader(bytes);

  if (reader.u16() !== 1) throw new Error("Unsupported APSE page policy revision");

  const policy = {
    maxKeys: reader.u16(),
    maxNodeBytes: reader.u32(),
    leafBytes: reader.u32(),
    internalBytes: reader.u32(),
    targetOccupancy: reader.u16() / 10000,
  };

  if (reader.u16() !== 0) throw new Error("Invalid APSE policy flags");

  reader.end();

  encodePagePolicy(policy);

  return Object.freeze(policy);
}

export function rootPolicy(key: string): IndexPagePolicy {
  const token = key.slice(key.lastIndexOf("/") + 1),
    bytes = Buffer.from(token, "base64url");

  if (bytes.length !== 48 + POLICY_BYTES || bytes.toString("base64url") !== token)
    throw new Error("Missing APSE root policy");

  return decodePagePolicy(bytes.subarray(48));
}
