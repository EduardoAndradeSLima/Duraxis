<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Conflict handling

Catch TransactionConflictError outside the transaction. Re-read and recompute only when the entire operation is safe to repeat; keep external side effects idempotent. Instrument conflict rates and consider pessimistic ownership for contended known identities. Predicate and catalog dependencies can conservatively reject otherwise disjoint-looking changes. Lock timeout, deadlock prevention, resource failure and unknown commit outcome require different responses; do not turn every error into an unbounded retry loop.

## Apply a bounded retry policy

Instrument conflicts by operation and connection. Catch a `TransactionConflictError` outside the transaction callback, back off, and start a fresh transaction only when the complete business action is safe to repeat. Stop after the application's configured number of attempts and report contention to the caller. Recompute decisions from the new snapshot rather than reusing values read in the failed callback.

Where a known capacity record is highly contended, assess [pessimistic writes](../transactions/pessimistic-concurrency.md); WAIT, NOWAIT and selection skipping have different user-visible behavior. If publication returned an unknown outcome, follow [reconciliation](unknown-outcomes.md) instead of treating it as a known conflict. Monitor retry rates, latency and lock failures to verify the policy under load.
