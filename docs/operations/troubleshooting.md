<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Troubleshooting

OWNERSHIP_CONFLICT: inspect actual Disk ownership and recovery guards; never force an automatic unlock. IndexRequiredError: add an appropriate index or choose a supported access path. TransactionalProviderNotReadyError: use managed Nest class providers and invoke after injection. Cursor failures: check keyring, query/generation/scope and lifetime. ResourceExhaustedError: inspect cardinality and the relevant budget rather than suppressing results. Migration checksum/drift errors: restore the immutable artifact or resolve drift through reviewed changes; never rewrite applied history to conceal it.

## Diagnose by boundary

| Symptom                           | First action                                                                           | Verification                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Disk ownership conflict           | Identify the live owner and check recovery guards; do not remove a lock automatically. | Stop the owner cleanly and reopen exclusively.                    |
| Indexed mutation rejected         | Inspect the selector and declared index prefix.                                        | Add a reviewed index migration and rerun the bounded operation.   |
| Cursor rejected                   | Check query, access scope, keyring and token lifetime.                                 | Start a fresh page or restore the correct configured keyring.     |
| Schema drift or checksum mismatch | Compare the deployed schema and immutable migration artifacts.                         | Apply a reviewed correction; do not edit applied history.         |
| Unknown commit                    | Preserve the transaction ID and reconcile its durable status.                          | Repeat the business action only after the outcome is established. |

For resource failures, record the operation and relevant budget; for lock or transaction conflicts, inspect contention before increasing retries. The [error reference](../reference/errors.md) identifies public error types.
