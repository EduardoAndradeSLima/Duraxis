import { vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { FakeS3Transport } from "./fake-s3.transport.js";
export { serviceError, testOptions } from "./fake-s3.transport.js";
export type { FakeEntry } from "./fake-s3.transport.js";
export class FakeS3 extends FakeS3Transport {
  public install(): void {
    vi.spyOn(S3Client.prototype, "send").mockImplementation(
      async (command: unknown) => await this.send(command),
    );
  }
}
