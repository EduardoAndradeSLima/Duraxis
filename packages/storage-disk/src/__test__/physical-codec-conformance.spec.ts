import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { BinaryCodec, JSONCodec, SegmentedCodec } from "@duraxis/core/codecs";
import { AsyncDiskStorageDriver } from "../async-disk-storage.driver.js";
import {
  createPhysicalCodecDatabaseAdapter,
  createPrefixJSONCodec,
  definePhysicalCodecDriverSuite,
} from "@duraxis/storage-testkit";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const createDatabase = createPhysicalCodecDatabaseAdapter(DuraxisDatabase, {
  json: JSONCodec,
  segmented: SegmentedCodec,
  binary: BinaryCodec,
  custom: createPrefixJSONCodec(JSONCodec),
});

definePhysicalCodecDriverSuite(
  "Disk",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "duraxis-codec-matrix-"));
    roots.push(root);
    return AsyncDiskStorageDriver.open({ directory: root });
  },
  createDatabase,
);
