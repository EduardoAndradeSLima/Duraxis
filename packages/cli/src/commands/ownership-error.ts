const storageCodes = new Set([
  "OWNERSHIP_CONFLICT",
  "CORRUPTION",
  "ACCESS_DENIED",
  "RESOURCE_LIMIT",
  "UNAVAILABLE",
  "TIMEOUT",
  "CLOSED",
  "UNSUPPORTED_DRIVER",
  "INVALID_KEY",
  "UNKNOWN",
]);

/** Inspect causes for critical outcomes; never copy provider messages into diagnostics. */
export function ownershipFailure(cause: unknown, cancelled: boolean) {
  const codes = new Set<string>();
  const seen = new Set<object>();
  const pending: unknown[] = [cause];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if ("code" in value && typeof value.code === "string") codes.add(value.code);
    if (value instanceof AggregateError) for (const error of value.errors) pending.push(error);
    if ("cause" in value) pending.push(value.cause);
  }
  const unknown = codes.has("OUTCOME_UNKNOWN");
  const code = codes.has("CLEANUP_FAILED")
    ? "CLEANUP_FAILED"
    : unknown
      ? "OUTCOME_UNKNOWN"
      : cancelled
        ? "CANCELLED"
        : ([...codes].find((code) => storageCodes.has(code)) ?? "COMMAND_FAILED");
  const message =
    code === "CLEANUP_FAILED"
      ? `Ownership administration cleanup failed; ${unknown ? "the mutation outcome remains unknown; keep runtimes isolated and inspect ownership again" : "inspect storage health before retrying"}`
      : code === "OUTCOME_UNKNOWN"
        ? "Ownership mutation outcome remains unknown; keep runtimes isolated, inspect ownership again and verify integrity before further action."
        : code === "CANCELLED"
          ? "Ownership administration cancelled before ownership release."
          : code === "UNSUPPORTED_DRIVER"
            ? "Ownership administration requires a directly configured S3 driver factory. Memory, Disk, custom and unresolved factories are unsupported; inspect ownership again and review configuration."
            : code === "COMMAND_FAILED" && codes.has("INVALID_DRY_RUN")
              ? "Dry-run does not accept mutation confirmation flags."
              : code === "COMMAND_FAILED" && codes.has("MISSING_CONFIRMATION")
                ? "Recovery requires --expected-version, --confirm-offline and --yes. Confirm the previous runtime is stopped, isolated, prevented from restarting and has no outstanding writes."
                : `Offline ownership administration failed (${code}); inspect ownership again. Keep runtimes isolated and verify integrity; use namespace reconstruction if verification fails.`;
  return { code, message };
}
