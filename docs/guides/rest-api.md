<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build a REST API

Expose typed persistence through a Node HTTP boundary.

## Scenario and requirements

Users and projects need validated writes, consistent reads and explicit error responses.

## Architecture and configuration

Use standalone ORM with Disk for one self-contained service, or the Nest adoption path for controller-based applications. Start from the [working standalone application](../examples/standalone.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Create a User repository after initialization. In a POST handler validate the transport payload, await repository.insert and return a DTO. In GET use findById and map null to 404. Use createQueryBuilder for bounded listing; route cursor failures and ResourceExhaustedError to explicit client/service errors, without exposing storage keys.

The complete ORM example supplies the repository lifecycle. Put domain invariants spanning collections in orm.transaction and use the callback manager. Return from a service only after awaited persistence completes.

## Operation and verification

Keep the generated shared configuration, apply migrations before serving traffic and close ORM after draining requests. HTTP retries require idempotency; unknown commits must be reconciled.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.

## Working HTTP application

The [complete Node HTTP example](../examples/rest-api.ts) starts a local server, validates a small user payload, commits a record, verifies GET through a real request and closes the server/database. Compile it with the shared TypeScript settings and run the emitted file. It uses an ephemeral loopback port and Memory for validation. Replace the driver with a configured factory for persistence; add application authentication, domain conflict responses and unknown-outcome reconciliation before exposing a service.

## NestJS application

For an injectable service with real local HTTP requests, run the [NestJS HTTP application](../examples/nestjs-http.ts). It registers the shared configuration in a root module, exposes the User repository through a feature module, injects it into a transactional service and routes requests through a controller. Input validation rejects malformed user data; missing users produce HTTP 404. The example enables shutdown hooks and awaits `app.close()`.

Install `@duraxis/core`, `@duraxis/orm`, `@duraxis/nestjs`, `@duraxis/storage-memory`, aligned `@nestjs/common`, `@nestjs/core` and `@nestjs/platform-express`, plus `reflect-metadata` and `rxjs`. Compile with the [TypeScript settings](../getting-started/installation.md). The executable starts an ephemeral loopback server and issues these requests itself:

| Request                                                    | Expected response          |
| ---------------------------------------------------------- | -------------------------- |
| POST `/users` with `{"id":"u1","email":"one@example.com"}` | 201                        |
| GET `/users/u1`                                            | 200, matching email        |
| PATCH `/users/u1` with matching ID and new email           | 200, updated record        |
| DELETE `/users/u1`                                         | 200, `{ "deleted": true }` |
| GET `/users/u1` after deletion                             | 404                        |
| POST with an invalid email                                 | 400                        |

The example separates the module, controller, service, entity and shared configuration into feature files. For a long-running service, run the separate [manual server entry point](../examples/nestjs-server.ts) as described in the [NestJS application guide](nestjs-application.md). Do not use the basic email check as a complete production input policy. Unknown commit outcomes and unique conflicts need application-specific responses; never expose internal storage errors to callers.
