<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# 1. Publish immutable state through a conditional control head

Status: implemented. This record documents the design visible in the current implementation; the original historical decision process is not available.

## Context

Multiple cooperating database instances may share a driver. A logical transaction can update documents, index roots, catalog state and ownership. Publishing each independently would expose partial state. The storage contract provides conditional object writes, but not a multi-object transaction.

## Decision

Prepare immutable objects and publish a new control head with a conditional write against the observed storage version. Validate dependencies when rebasing a transaction onto newer state. Keep ownership and data publication in the same authoritative control protocol. A lost response to publication has an unknown outcome and must be reconciled.

## Consequences

Readers capture a consistent generation; failed preparation may leave unreachable objects, and contention requires bounded retries or conflicts. The safety argument depends on correct conditional writes and cooperating participants; the protocol cannot defend against arbitrary direct storage mutation. Shared destructive garbage collection remains unsupported without distributed snapshot reachability. See [architecture](../architecture/engine-specification.md) and [distributed concurrency](../transactions/distributed-specification.md).
