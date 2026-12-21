<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build a NestJS HTTP application

Expose user CRUD through a Nest controller while the service keeps writes inside declarative Duraxis transactions. The [complete runnable application](../examples/nestjs-http.ts) uses a root module and separate feature service, controller, entity and shared configuration.

## Files and dependencies

```text
src/
  nestjs-server.ts            # long-running server
  nestjs-http.ts              # automated local HTTP assertions
  nestjs-http-app/
    user.ts                   # entity
    duraxis.config.ts         # shared connection configuration
    users.service.ts          # repository and transaction boundaries
    users.controller.ts       # HTTP routes
    app.module.ts             # feature and root modules
package.json
tsconfig.json
```

Install Core, ORM, NestJS integration and Memory storage along with aligned Nest common/core/platform-express packages, `reflect-metadata`, `rxjs`, TypeScript and Node types. Use the [TypeScript settings](../getting-started/installation.md). Copy both entry files and the `nestjs-http-app` directory into `src`, preserving the relative imports.

## Configure and register

`defineDuraxisConfig` supplies a Memory driver factory, `[User]`, and schema create mode for a new local database. `DuraxisModule.forRoot(config)` registers the shared connection in the root module. `DuraxisModule.forFeature([User])` registers its repository in the feature module. `@InjectDuraxisRepository(User)` supplies it to the service.

The entity has a string primary ID and required email. The controller delegates requests to the service. The service validates input and returns 400 for missing/invalid fields or mismatched URL identity; it returns 404 when `findById` returns null. `@Transactional()` protects insert, update and delete service methods. Application-specific conflict, authorization and unknown-commit handling should be added at the service boundary.

## Run and verify

Copy the example files to `src` and compile using `npx tsc`. Start a long-running server with `PORT=3000 node dist/nestjs-server.js`. It listens on loopback until interrupted; Ctrl+C invokes Nest shutdown hooks. Use an integer port between 0 and 65535.

Both entry points use `withDuraxisBootstrap` around create and listen with `abortOnError: false`.
This closes owned Duraxis connections when initialization, unrelated providers or listening fail;
enable shutdown hooks for cooperative termination. Forced watch restarts are process crashes,
including the Nest CLI's Windows tree kill. Stop the watcher and establish isolation/quiescence
before [administrative recovery](../operations/s3-offline-recovery.md).

In a separate invocation, run `node dist/nestjs-http.js` for the automated self-test. The example starts a server on an ephemeral loopback port, makes real HTTP requests, asserts results and shuts down. Expected output: `NestJS HTTP example passed`.

It checks POST `/users` → 201, GET `/users/u1` → 200, PATCH → 200 with the new email, DELETE → 200, subsequent GET → 404 and invalid POST → 400. It also calls `/users/rollback-check`: the transactional service inserts a record and throws, the HTTP request returns 500, and a following GET returns 404. This confirms the failed callback did not publish its staged insert. The service enables Nest shutdown hooks and awaits `app.close()` in `finally`; the framework-owned Memory driver closes with the application.

The requests performed by the self-test are equivalent to the following sequence against a running instance (replace `PORT` with its listening port):

```bash
curl -i -X POST http://127.0.0.1:PORT/users -H 'content-type: application/json' -d '{"id":"u1","email":"user@example.com"}'
curl -i http://127.0.0.1:PORT/users/u1
curl -i -X PATCH http://127.0.0.1:PORT/users/u1 -H 'content-type: application/json' -d '{"id":"u1","email":"new@example.com"}'
curl -i -X DELETE http://127.0.0.1:PORT/users/u1
curl -i http://127.0.0.1:PORT/users/u1
```

The final GET returns 404. The PATCH body includes the ID because the sample service checks that it matches the URL; an invalid body returns 400.

For deployment beyond this local demonstration, configure the listening interface, add authentication and complete request validation, and choose a persistent driver. Apply [migrations](../migrations/workflow.md) before starting with schema validation. A lost commit response must be reconciled; do not blindly replay external effects.
