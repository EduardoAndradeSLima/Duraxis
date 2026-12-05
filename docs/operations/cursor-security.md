<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Cursor operations

Cursors use AES-256-GCM authenticated encryption, not plaintext signing. The legacy cursorSigningKey name supplies key material for derivation; cursorEncryption supplies a rotating keyring. Default random per-instance material is unsuitable for restart-surviving shared continuation. Provision stable keys securely, retain old keys for the continuation window and avoid logging opaque cursor contents as identifiers. Generation, query, namespace and access-scope binding reject mismatched continuation. The [cursor specification](cursor-specification.md) defines the complete format and rotation rules.

## Provision and rotate keys

Provide the same configured encryption keyring to all instances that must accept each other's cursors, and protect key material using your deployment secret store. Before changing the active key, retain the previous keys for the permitted continuation window. Test a token created before rotation against the new configuration, then remove retired keys only after that window has elapsed. Losing the relevant key makes its tokens unreadable; issue a fresh first page rather than weakening authentication.

A cursor is opaque, tied to a query and access scope, and does not replace request authorization. Avoid logging it. Reject continuation when the scope, query or generation is incompatible; use the [cursor specification](cursor-specification.md) for the exact keyring options and lifetime controls.
