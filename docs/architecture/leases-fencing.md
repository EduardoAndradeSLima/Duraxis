<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Leases and fencing

Make delayed or revoked owners unable to publish under the protocol.

## Decision and implementation

A transaction renews its lease without shortening expiry and drains renewal before commit. Conditional publication validates the final lease and fencing priority; terminal revocation and committed outcomes use the same control update.

## Correctness, failure and cost

Expiry recovery requires an explicit clock-skew assumption and authoritative CAS revocation/grant. Time passing alone is not an ownership transfer. Unknown acquisitions are reconciled before access, and uncertain commits retain outcome/ownership evidence. Bounded caches and lock counts contain local state.

## Implementation evidence

- [Source](../../packages/core/src/concurrency/ownership-tables.ts)
- [Tests](../../packages/core/src/__test__/control-head.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
