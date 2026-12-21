import type { DurableOutcome } from "../../../../commit/metadata-models.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeOutcome(id: string, status: Exclude<DurableOutcome, "unknown">): Uint8Array {
  return encoder.encode(`duraxis.stable.outcome:1|${status}|${id}`);
}

export function decodeOutcome(value: Uint8Array, id: string): DurableOutcome {
  const result = decoder.decode(value);

  if (result === `duraxis.stable.outcome:1|committed|${id}`) return "committed";
  if (result === `duraxis.stable.outcome:1|not_committed|${id}`) return "not_committed";

  throw new Error("Transaction outcome identity mismatch");
}
