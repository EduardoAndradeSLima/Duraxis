# @duraxis/core

Motor embutido do Duraxis. Ele usa um `StorageDriver` para manter catálogo, documentos, índices,
manifests e histórico de commits, e expõe transações, snapshots, consultas e manutenção.

## Instalação

Escolha também um driver:

```bash
pnpm add @duraxis/core @duraxis/storage-memory
npm install @duraxis/core @duraxis/storage-memory
yarn add @duraxis/core @duraxis/storage-memory
```

## Uso

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });

await database.defineCollection({
  name: "notes",
  fields: { title: { type: "string", required: true } },
  allowAdditionalFields: true,
  indexes: [],
});

await database.transaction((transaction) => {
  transaction.putDocument("notes", "1", { title: "Duraxis" });
});

const note = await database.getDocument("notes", "1");
await database.close();
```

## API principal

- `DuraxisDatabase`, `Transaction` e leitura por snapshot;
- definições de coleção, campos e índices;
- modelo, validação, planejamento e execução de consultas;
- B+ tree, índices primário/secundário e verificadores;
- recuperação, integridade, checkpoint de histórico e garbage collection;
- erros de conflito, estado de transação e resultado de commit desconhecido.

O pacote depende somente de `@duraxis/storage` em runtime. Drivers são instalados
separadamente. `@duraxis/orm` adiciona entidades e repositórios sobre esta API.

Duraxis ainda está em `0.x`. As garantias efetivas dependem do driver; não há coordenação
distribuída, e o formato persistido pode evoluir. Requer Node.js 24.15.0+.

## Transactional schema evolution

Transactions expose `getCollectionDefinitions()`, `alterCollection(name,
definition)`, `dropCollection(name)`, and streaming `scanCollection(name)`.
Catalog changes are visible to subsequent transaction operations. Replacement
validates existing and pending documents against the final schema, including
foreign keys; indexes rebuild when indexed field definitions change. Collection
drops remove logical records and index roots while captured snapshots retain
visibility. Physical deletion remains the garbage collector's responsibility.
A dropped collection cannot be recreated in the same transaction.

Trusted subsystems can use `getMetadata(namespace)` and `putMetadata(namespace,
bytes)` for protected transactional metadata. Ordinary raw-key writes still
reject reserved namespaces. This is an explicit internal extension mechanism,
not access control against code with direct storage access. Metadata uses existing
primary-tree entries and format-1 manifests. Older Core versions cannot perform
all full-tree operations on databases containing these new reserved entries;
upgrade Core before adopting migrations and do not downgrade migrated databases.

Affected-schema validation stages final records in memory. Streaming reads do not
bound transaction memory, and schema-mutated index queries may scan and sort.
For versioned evolution use [`@duraxis/migrations`](../migrations/README.md).

## Production resource and lifecycle limits

See the [production hardening guide](../../docs/PRODUCTION-HARDENING.md) for bounded defaults, cancellation, verified maintenance, tenant trust boundaries, encrypted cursors, upgrade instructions and remaining pilot limitations. Core rejects storage adapters without bounded-read capability; destructive shared-storage garbage collection is unsupported.

## CLI project setup

Run `npx --package @duraxis/cli@latest duraxis init` to generate one source-root configuration. NestJS AppModule integration is automatic; standalone applications call the public runtime factories. See the [shared configuration API and examples](../../docs/CLI-SETUP.md) and [setup guide](../../docs/CLI-SETUP.md).

`defineDuraxisConfig`, `selectDuraxisConnection`, `normalizeDuraxisConnection`, `duraxisDriverContext` and `createDatabase` are framework-independent exports. Configuration accepts a driver/driver factory or a centralized named `connections` map. Core does not import ORM, NestJS or CLI. `createDatabase` owns factory-created drivers and closes them on initialization failure and default shutdown; supplied instances remain externally owned unless requested.

## JSON columns and field constraints

```typescript
import type { JsonValue } from "@duraxis/core";

await database.defineCollection({
  name: "profiles",
  fields: {
    id: { type: "string", primary: true },
    metadata: { type: "json", default: {} },
    name: { type: "string", minLength: 3, maxLength: 100 },
    score: { type: "number", min: 0, max: 100, integer: true },
  },
  indexes: [],
});
```

JSON columns store standard JSON values directly in documents using the existing
`JSON.stringify()` / `JSON.parse()` format. Objects, arrays, strings, finite numbers,
booleans and nested nulls are supported. Root null requires `nullable: true`; omitted
required columns need an explicit value or default. Each insertion gets an independent
copy of a literal JSON default, including arrays and objects with `kind` or `version` keys.
Unsupported JavaScript values, cycles, sparse arrays, accessors, serialization hooks,
and unsafe keys (`__proto__`, `constructor`, `prototype`, `toJSON`) are rejected.
Document size, depth and working memory limits still apply.

JSON columns support whole-column retrieval and projection. They cannot be primary or
foreign keys, unique columns, index components, scalar comparison operands, or sorting
fields. Null and missing predicates remain available where the query access policy
permits them. Internal path queries, structural equality, JSON indexing, and partial
JSON updates are not supported. Updating a JSON column replaces its entire value.

String length limits are inclusive and count Unicode code points without truncation.
Limits must be non-negative safe integers. Numeric limits are inclusive and finite;
`integer: true` uses `Number.isInteger()`, without rounding or clamping. All constraints
apply to explicit, default, and generated values through Core validation.
