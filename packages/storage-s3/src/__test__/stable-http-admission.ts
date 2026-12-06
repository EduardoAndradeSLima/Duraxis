import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Fresh test namespaces only; data-path HTTP assertions remain in each test server. */
export function stableHttpAdmission() {
  const claims = new Map<string, { body: Buffer; etag: string }>();
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const url = new URL(request.url!, "http://localhost");
    if (url.searchParams.get("list-type") === "2") {
      response.writeHead(200, { "Content-Type": "application/xml" });
      response.end(
        '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated></ListBucketResult>',
      );
      return true;
    }
    const key = decodeURIComponent(url.pathname);
    if (!key.endsWith("/runtime")) return false;
    const current = claims.get(key);
    if (request.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (
        (request.headers["if-none-match"] === "*" && current) ||
        (request.headers["if-match"] && request.headers["if-match"] !== current?.etag)
      ) {
        response.writeHead(412);
        response.end("<Error><Code>PreconditionFailed</Code></Error>");
        return true;
      }
      if (!request.headers["if-match"] && request.headers["if-none-match"] !== "*")
        throw new Error("Unconditional claim");
      const body = Buffer.concat(chunks);
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      claims.set(key, { body, etag });
      response.writeHead(200, { ETag: etag });
      response.end();
      return true;
    }
    if (!current) {
      response.writeHead(404);
      response.end("<Error><Code>NoSuchKey</Code></Error>");
      return true;
    }
    response.writeHead(200, { ETag: current.etag, "Content-Length": current.body.length });
    response.end(current.body);
    return true;
  };
}
