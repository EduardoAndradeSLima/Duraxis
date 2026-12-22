import { createServer } from "node:http";
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { FakeS3Transport } from "../driver/fake-s3.transport.js";

/** Real SDK transport for ownership/crash tests; shares the conditional fake service protocol. */
export async function ownershipHttpServer() {
  const service = new FakeS3Transport();
  const xml = (text: string) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, "http://localhost");
      const [Bucket, ...parts] = decodeURIComponent(url.pathname.slice(1)).split("/");
      const Key = parts.join("/");
      if (url.searchParams.get("list-type") === "2") {
        const command = new ListObjectsV2Command({
          Bucket,
          Prefix: url.searchParams.get("prefix") ?? "",
          MaxKeys: Number(url.searchParams.get("max-keys") ?? 1000),
          ContinuationToken: url.searchParams.get("continuation-token") ?? undefined,
        });
        const result = (await service.send(command)) as {
          Contents?: { Key: string; ETag: string; LastModified: Date }[];
          IsTruncated: boolean;
          NextContinuationToken?: string;
        };
        response.writeHead(200, { "Content-Type": "application/xml" });
        response.end(
          `<ListBucketResult><IsTruncated>${result.IsTruncated}</IsTruncated>${result.NextContinuationToken ? `<NextContinuationToken>${xml(result.NextContinuationToken)}</NextContinuationToken>` : ""}${(result.Contents ?? []).map((entry) => `<Contents><Key>${xml(entry.Key)}</Key><ETag>${xml(entry.ETag)}</ETag><LastModified>${entry.LastModified.toISOString()}</LastModified></Contents>`).join("")}</ListBucketResult>`,
        );
        return;
      }
      let command;
      if (request.method === "PUT") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const Metadata = Object.fromEntries(
          Object.entries(request.headers)
            .filter(([key]) => key.startsWith("x-amz-meta-"))
            .map(([key, value]) => [key.slice(11), String(value)]),
        );
        command = new PutObjectCommand({
          Bucket,
          Key,
          Body: Buffer.concat(chunks),
          Metadata,
          IfMatch: request.headers["if-match"] as string | undefined,
          IfNoneMatch: request.headers["if-none-match"] as string | undefined,
        });
      } else if (request.method === "HEAD") command = new HeadObjectCommand({ Bucket, Key });
      else
        command = new GetObjectCommand({
          Bucket,
          Key,
          IfMatch: request.headers["if-match"] as string | undefined,
          Range: request.headers.range,
        });
      const result = (await service.send(command)) as {
        ETag: string;
        Metadata?: Record<string, string>;
        ContentLength?: number;
        ContentRange?: string;
        LastModified?: Date;
        Body?: AsyncIterable<Uint8Array>;
      };
      const headers: Record<string, string | number> = { ETag: result.ETag };
      for (const [key, value] of Object.entries(result.Metadata ?? {}))
        headers[`x-amz-meta-${key}`] = value;
      if (result.ContentLength !== undefined) headers["Content-Length"] = result.ContentLength;
      if (result.ContentRange) headers["Content-Range"] = result.ContentRange;
      if (result.LastModified) headers["Last-Modified"] = result.LastModified.toUTCString();
      response.writeHead(result.ContentRange ? 206 : 200, headers);
      if (result.Body) for await (const chunk of result.Body) response.write(chunk);
      response.end();
    })().catch(
      (cause: { name?: string; code?: string; $metadata?: { httpStatusCode?: number } }) => {
        if (cause.code === "ECONNRESET") {
          response.destroy();
          return;
        }
        response.writeHead(cause.$metadata?.httpStatusCode ?? 500, {
          "Content-Type": "application/xml",
        });
        response.end(`<Error><Code>${xml(cause.name ?? "InternalError")}</Code></Error>`);
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return {
    service,
    endpoint: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
