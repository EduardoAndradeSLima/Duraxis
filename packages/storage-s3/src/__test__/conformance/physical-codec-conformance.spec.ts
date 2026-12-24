import { randomUUID } from "node:crypto";
import { afterEach } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { BinaryCodec, JSONCodec, SegmentedCodec } from "@duraxis/core/codecs";
import { S3StorageDriver } from "../../s3-storage.driver.js";
import { FakeS3, testOptions } from "../driver/fake-s3.js";
import {
  createPhysicalCodecDatabaseAdapter,
  createPrefixJSONCodec,
  definePhysicalCodecDriverSuite,
} from "@duraxis/storage-testkit";

const fakes: FakeS3[] = [];

afterEach(() => {
  fakes.splice(0).forEach((fake) => fake.entries.clear());
});

const createDatabase = createPhysicalCodecDatabaseAdapter(DuraxisDatabase, {
  json: JSONCodec,
  segmented: SegmentedCodec,
  binary: BinaryCodec,
  custom: createPrefixJSONCodec(JSONCodec),
});

definePhysicalCodecDriverSuite(
  "S3 SDK test transport",
  () => {
    const fake = new FakeS3();
    fake.install();
    fakes.push(fake);
    return new S3StorageDriver({
      ...testOptions,
      prefix: `codec-matrix/${randomUUID()}`,
    });
  },
  createDatabase,
);
