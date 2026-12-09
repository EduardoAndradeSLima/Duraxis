---
"@duraxis/core": minor
"@duraxis/storage": minor
"@duraxis/storage-memory": minor
"@duraxis/storage-disk": minor
"@duraxis/storage-s3": minor
---

Introduce storage-aware cost-based query optimization with adaptive physical materialization.
Support entity index-only access, combined index/field retrieval, authenticated native ranges,
bounded directory reuse and automatic full/selective economic comparisons. Resolve official
driver profiles automatically and retain Rule-Based access as the default and deterministic
fallback. Expand cost-based ranking to cursors, existing batched joins, pending document changes
and mandatory indexed-access policies without introducing new join algorithms.

Add collection-aware statistics drift, weighted bounded sampling, controlled idle refresh,
versioned non-sensitive advisory persistence, execution counters and EXPLAIN cost alternatives.
Keep sampled cardinality advisory, restore known statistics drift without duplicate confidence
penalties, rank unknown encodings conservatively, and distinguish normal complete reads from
selective materialization fallbacks. Existing ORM, NestJS and shared configuration entry points
inherit these database options.
Complete entity relationship bindings and partial-entity save semantics remain intact.

Segmented records are an optional document encoding within Duraxis V1; JSON and Rule-Based
planning remain defaults. Manifests retain format 1. Older runtimes cannot read extended
segmented references and may open or mutate a namespace before encountering one; use compatible
readers, writers and administrative tools. Bounded `convertRecords()` batches preserve values
and generated timestamps. Storage envelopes remain unchanged.

Storage range capabilities are optional. Third-party drivers continue to use complete reads.
Strict physical projection remains unavailable. S3 qualification uses a local SDK fixture and
explicit simulations; no live AWS latency, billing or new topology guarantee is claimed.
