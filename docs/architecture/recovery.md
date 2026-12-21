<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Recovery and outcomes

Distinguish storage recovery from application-level replay.

## Decision and implementation

RecoveryManager validates commit/history evidence and exposes known committed, known not committed, or unknown outcomes. The durable copy-on-write outcome root preserves evidence across checkpoints and logical ownership cleanup. Disk journal recovery operates below this transaction layer.

## Correctness, failure and cost

Missing or expired transient evidence never proves rollback. Durable outcomes have no automatic pruning and grow with transaction count. Bounded traversal may reject a valid large database if its administrative budget is too small; cancellation is not corruption.

## Implementation evidence

- [Source](../../packages/core/src/recovery/recovery-manager.ts)
- [Tests](../../packages/core/src/__test__/recovery/outcome-recovery.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
