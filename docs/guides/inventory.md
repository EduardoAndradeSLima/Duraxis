<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build an inventory service

Apply stock adjustments and batch maintenance with explicit safety limits.

## Scenario and requirements

A service needs nonnegative stock, auditable business identifiers and predictable maintenance boundaries.

## Architecture and configuration

Use Core/ORM transactions for each adjustment and indexed mutation selectors for maintenance. Start from the [working core application](../examples/core.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Adapt the Core protected-update example to a stock record. Define a required numeric available field with min:0 and integer:true. Validate quantity before updating. Use maxAffectedRows on maintenance selectors and request IDs instead of full entities when only acknowledgement is needed.

Use one transaction for a stock change and its audit document; external event delivery requires its own idempotent coordination design.

## Operation and verification

Chunked repository mutations commit independently; do not present them as one atomic inventory operation. Size write sets against transaction budgets and rehearse conflict handling.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.
