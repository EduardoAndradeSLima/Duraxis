<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# NestJS application

Inject repositories and execute native queries inside service transactions. This complete example uses a fresh Memory driver and closes its owned resources.

## Install and run

```bash
npm install @duraxis/core @duraxis/orm @duraxis/nestjs @duraxis/storage-memory @nestjs/common @nestjs/core reflect-metadata rxjs
npm install --save-dev typescript @types/node
```

Use the [TypeScript settings](installation.md), save the following as `src/main.ts`, compile with `npx tsc` and run `node dist/main.js`. For a generated project, start with `npx --package @duraxis/cli@latest duraxis init` and select this adoption path.

### 1. Register the connection and entity

`forRoot` creates the Memory-backed connection. `forFeature` exposes the User repository to the module. The entity decorators require the TypeScript settings above.

### 2. Inject a repository

Nest constructs `UsersService` and injects its repository. A managed service provider is necessary for `@Transactional()` to receive its transaction manager.

### 3. Write and read within a transaction

`register()` inserts, reads, updates and deletes a user, and counts records using the same active transaction. Await both operations before leaving the callback. A thrown exception rolls staged database writes back.

### 4. Close and continue

The application context invokes the service and asserts the count. `app.close()` drains and closes owned resources. Expected output: `NestJS example passed`. A web application additionally registers controllers and an HTTP platform adapter.

## Complete runnable example

<!-- docs-example: nestjs -->

```ts
import "reflect-metadata";
import assert from "node:assert/strict";
import { Injectable, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Column, Entity, PrimaryColumn, Repository } from "@duraxis/orm";
import { DuraxisModule, InjectDuraxisRepository, Transactional } from "@duraxis/nestjs";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("users")
class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) email!: string;
}
@Injectable()
class UsersService {
  constructor(@InjectDuraxisRepository(User) private readonly users: Repository<User>) {}
  @Transactional()
  async register() {
    await this.users.insert({ id: "user-1", email: "user@example.com" });
    const found = await this.users.findById("user-1");
    assert.equal(found?.email, "user@example.com");
    await this.users.update("user-1", { email: "updated@example.com" });
    assert.equal((await this.users.findById("user-1"))?.email, "updated@example.com");
    const count = await this.users.createQueryBuilder().count("*", "count").getRawOne();
    await this.users.delete("user-1");
    assert.equal(await this.users.findById("user-1"), null);
    return count;
  }
}
@Module({
  imports: [
    DuraxisModule.forRoot({
      driver: () => new MemoryStorageDriver(),
      entities: [User],
      schema: { mode: "create" },
    }),
    DuraxisModule.forFeature([User]),
  ],
  providers: [UsersService],
})
class ApplicationModule {}
const app = await NestFactory.createApplicationContext(ApplicationModule, {
  logger: false,
  abortOnError: false,
});
app.enableShutdownHooks();
try {
  assert.equal((await app.get(UsersService).register())?.count, 1);
  console.log("NestJS example passed");
} finally {
  await app.close();
}
```

The same [executable source](../examples/nestjs.ts) is compiled and run during documentation example validation. Memory data is scoped to this application. For persistence use the [Disk application](../guides/disk-applications.md) or [S3 deployment](../guides/s3-deployment.md).

## Extend the application

[Repositories](../orm/repositories.md), [indexes](../fundamentals/indexes.md), [relationships](../orm/relationships.md), [queries](../queries/query-builder.md) and [migrations](../migrations/workflow.md) build on these definitions. Validate transport input, handle [transaction errors](../transactions/error-handling.md) and preserve [lifecycle ownership](../operations/lifecycle.md).
