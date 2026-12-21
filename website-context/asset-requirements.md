<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Semantic asset requirements

The official visual identity is defined by the original [Duraxis wordmark](../assets/logo.svg) and [standalone D symbol](../assets/icon.svg). Use the wordmark for documentation headers and the symbol for compact branding and favicons. Reference these assets as the single source of truth, preserve their appearance, and ensure they remain legible on light and dark backgrounds.

Supporting illustrations may be supplied externally. Associate them with these stable identifiers at build time; their appearance, sizing, palette, typography, effects and motion are not prescribed.

## hero-visual

Communication objective and technical concept: Application, engine and selected storage form one coherent persistence architecture.

Website sections: hero. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## embedded-engine

Communication objective and technical concept: The engine executes in the Node.js application process; physical storage is separate.

Website sections: hero. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## storage-architecture

Communication objective and technical concept: Memory, Disk and S3 implement StorageDriver beneath Core; ownership and durability differ.

Website sections: pluggable-storage. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## transaction-flow

Communication objective and technical concept: Prepare immutable data/index state, validate dependencies, then conditionally publish the head.

Website sections: engineering-architecture. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## distributed-concurrency

Communication objective and technical concept: Multiple cooperating writers contend through one authoritative control CAS, leases and fences.

Website sections: engineering-architecture. Related [documentation](../docs/architecture/distributed-locks.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## query-engine

Communication objective and technical concept: Access, joins and WHERE precede aggregation, HAVING, projection, DISTINCT, ORDER BY and LIMIT.

Website sections: native-query-engine. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## index-structure

Communication objective and technical concept: New copy-on-write paths share unchanged nodes while snapshots retain old roots.

Website sections: engineering-architecture. Related [documentation](../docs/architecture/bplus-tree.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## aggregation-engine

Communication objective and technical concept: Global state, active ordered group or bounded hash groups consume relational rows before hydration.

Website sections: engineering-architecture. Related [documentation](../docs/architecture/aggregation-engine.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## developer-experience

Communication objective and technical concept: Typed domain definitions, repositories and immutable aliases map to native execution.

Website sections: developer-experience, application-use-cases, final-call-to-action. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## package-ecosystem

Communication objective and technical concept: Core owns execution; ORM/Nest add entry points; CLI/migrations support lifecycle; drivers own storage.

Website sections: application-use-cases. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## performance-visual

Communication objective and technical concept: Recorded driver-specific workloads, baselines and measured logical work are distinguished from cloud cost.

Website sections: performance-evidence. Related [documentation](../docs/performance/methodology.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.

## architecture-overview

Communication objective and technical concept: Application APIs, query/transaction engine, immutable indexes and conditional storage remain separate layers.

Website sections: why-duraxis, engineering-architecture. Related [documentation](../docs/architecture/overview.md). Required information: represent the named relationships and execution boundaries accurately. Preserve the documented ownership, ordering and consistency conditions; do not imply additional servers, distributed query execution or identical driver semantics.
