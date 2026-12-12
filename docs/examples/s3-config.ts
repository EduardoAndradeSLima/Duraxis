import { defineDuraxisConfig } from "@duraxis/core";
import { S3StorageDriver } from "@duraxis/storage-s3";

// Importing this module constructs configuration only; it does not contact AWS.
export const config = defineDuraxisConfig({
  driver: () => {
    const bucket = process.env.DURAXIS_S3_BUCKET;
    if (!bucket) throw new Error("DURAXIS_S3_BUCKET is required");
    return new S3StorageDriver({
      bucket,
      // Shared ownership is the default; configure "exclusive" only for a single owning runtime.
      prefix: process.env.DURAXIS_S3_PREFIX ?? "duraxis-workspace",
      client: { region: process.env.AWS_REGION ?? "us-east-1" },
    });
  },
  migrations: true,
  schema: { mode: "validate" },
});
