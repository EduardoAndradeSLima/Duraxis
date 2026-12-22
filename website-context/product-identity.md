<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Product identity

**Name:** Duraxis. **Category:** Embedded Database Framework. **Ecosystem:** TypeScript and Node.js. **Model:** open-source framework under ISC. **Audience:** software engineers, backend developers and software architects.

**Headline:** Your application. Your choice. Your database.

**Tagline:** The stable embedded database framework for TypeScript and Node.js.

**Release maturity:** Stable / General Availability since 1.0.0. All nine public packages and V1 persistence formats are stable. See the [stability contract](../docs/reference/stability.md).

**Short description:** Duraxis runs a transactional database engine inside TypeScript/Node.js applications, with Core, ORM and NestJS integrations over a shared document and query model.

**Extended description:** Duraxis runs in the application process and shares its lifecycle. Developers choose an integration, documented storage driver, physical engine, codec and optimizer options while retaining the same logical document, query, index and transaction model. Not every combination is supported: CPSE remains the default, and fixed/manual APSE built-in compositions are stable and opt-in. Automatic APSE maintenance and custom codecs or drivers remain experimental. Duraxis does not select the best engine automatically, and a codec change does not convert persisted data. Each driver and physical composition carries its own operating and compatibility conditions.

Use Duraxis for the framework; Core for its execution engine; driver for physical storage; connection for a runtime/database boundary. Do not call Memory persistence durable, Disk ownership distributed, or S3 fixtures real AWS measurements.
