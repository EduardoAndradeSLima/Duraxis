<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Frequently asked questions

## What is Duraxis?

An open-source embedded database framework for TypeScript and Node.js, with a native transactional engine and pluggable storage.

## Do I operate a database server?

The engine runs in the application. You still provision and operate its local filesystem or object storage and application resources.

## Is ORM required?

No. Core provides direct collection/document APIs. ORM and NestJS are optional application layers.

## Can I share a Disk directory between services?

Disk provides exclusive local ownership. Use the documented S3 conditional model for cooperating shared-storage writers.

## Are aggregates performed on loaded entities?

Native aggregates execute on relational rows inside Core. Eligible covering queries avoid document GETs and entity hydration.

## Is the recorded S3 benchmark real AWS?

The aggregate archive uses an in-process SDK fixture. It supplies no AWS latency or billing claim.

## Where are support and maturity conditions documented?

See [compatibility](../docs/reference/compatibility.md), driver operations and package changelogs. Branch capabilities and published release availability are separate facts.
