<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Cursor security

Version 4 cursors use AES-256-GCM with a fresh cryptographically random 96-bit nonce and a
128-bit authentication tag. They encrypt the continuation values, primary identity, query
binding, data generation, namespace and expiration. Version, key ID and namespace are also
bound as authenticated additional data. A changed query, namespace or data generation rejects
the cursor. Ownership-only control revisions preserve the data generation and do not invalidate
pagination. A history checkpoint changes the data generation and invalidates old cursors.

The outer key ID, nonce, ciphertext and tag are base64url encoded in a JSON wrapper, which is
itself base64url encoded. Maximum encoded cursor length is 16,384 characters; decoding rejects
larger inputs before parsing. Encryption authenticates the representation. There is no separate
plaintext or signing-only cursor mode. Query binding is HMAC-SHA-256 over the canonical query
shape using the selected key. Ordinary checksums used elsewhere in storage are unrelated.

Prefer `cursorEncryption: { activeKeyId, keys, ttlMs }`. Keys contain exactly 32 random bytes;
there may be at most 16 key IDs, each containing 1–32 ASCII letters, digits, underscores or
hyphens. TTL defaults to 15 minutes. The legacy configuration name `cursorSigningKey` accepts
at least 32 bytes and derives a 256-bit AES key using SHA-256; it uses the key ID `default`.
It also supplies authenticated encryption. These raw-key and keyring derivation rules differ:
to switch configurations without invalidating existing cursors, explicitly use the derived
key with ID `default` until outstanding cursors expire.

Without either configuration the database generates instance-local random key material.
Cursors then stop working after a restart and do not work on other instances. Independent
instances must share the same keyring, namespace, query definition and current data generation.
Use a secret manager or application configuration to distribute keys. Duraxis captures supplied
keys at database construction. Key bytes are never embedded in cursors.

To rotate, distribute the new key to every participant, retain the old key, and then change
`activeKeyId`. Remove old keys only after all cursors issued under them have expired. A removed
or unknown key ID rejects continuation. Expiry uses application wall time, so clocks must be
synchronized; TTL is not a distributed snapshot pin. Choose a rotation policy limiting the
number of random nonces used under one GCM key; Duraxis does not coordinate a cross-instance
issuance counter. Cursor encryption does not grant database authorization or protect a
compromised application key.
