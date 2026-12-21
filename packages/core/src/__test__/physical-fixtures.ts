import { createPhysicalStorage } from "../physical/composition/physical-storage-factory.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
export { emptyManifest } from "../commit/metadata-models.js";
export const MANIFEST_KEY = "__duraxis/v1/manifest";
const metadata = (keys?: PublicStorageContext) =>
  (keys ? normalizePhysicalStorage(keys) : createPhysicalStorage({})).physical.metadata;
export const encodeManifest = (
  value: import("../commit/metadata-models.js").Manifest,
  keys?: PublicStorageContext,
) => metadata(keys).encodeManifest(value);
export const decodeManifest = (bytes: Uint8Array, keys?: PublicStorageContext) =>
  metadata(keys).decodeManifest(bytes);
export const encodeControlHead = (
  value: import("../commit/metadata-models.js").AtomicControlHead,
  keys?: PublicStorageContext,
) => metadata(keys).encodeControlHead(value);
export const decodeControlHead = (bytes: Uint8Array, keys?: PublicStorageContext) =>
  metadata(keys).decodeControlHead(bytes);
