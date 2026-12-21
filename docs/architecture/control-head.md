<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Control Head

Coordinate data publication and record ownership with one authoritative CAS.

## Decision and implementation

The control envelope distinguishes control revisions from data generations and references immutable ownership/lease/outcome roots. Control-only changes preserve data generations so ordinary read cursors are not invalidated solely by unlock bookkeeping.

## Correctness, failure and cost

Every publisher preserves current control roots and validates the final expected token. Older decoders reject incompatible envelopes. Head conditional mutation is the atomic boundary; immutable preparations may remain orphaned after failed attempts and need a safe reclamation protocol.

## Implementation evidence

- [Source](../../packages/core/src/physical/codecs/json/metadata/manifest-format.ts)
- [Tests](../../packages/core/src/__test__/transactions/control-head.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
