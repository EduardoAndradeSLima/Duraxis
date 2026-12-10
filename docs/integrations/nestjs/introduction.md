<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# NestJS integration

S3 defaults to shared ownership in either `forRoot()` or `forRootAsync()`. Standard
`yarn start:dev` / `nest start --watch` needs no additional restart
command or framework-specific ownership option:

```ts
driver: () => new S3StorageDriver({ bucket: "catlas" }),
```

Keep `withDuraxisBootstrap()`, `app.enableShutdownHooks()` and owned-storage cleanup enabled.
They drain cooperative shutdown; shared admission also permits reopening after forced termination
without requiring the previous process to release a global claim. Existing active exclusive
namespaces must first be gracefully released or recovered offline. A shared namespace cannot
convert back to exclusive ownership. Concurrent shared writers remain experimental, and
interrupted pessimistic transactions retain their existing lock and fencing recovery requirements.
Forced termination never guarantees graceful cleanup; reconcile unknown commits before retrying.

Register a root connection with DuraxisModule.forRoot/forRootAsync and expose entities through forFeature. Inject repositories with InjectDuraxisRepository. The [complete Nest application](../../getting-started/nestjs.md) includes module registration, transaction decorators and shutdown. Services remain ordinary Nest class providers; constructor calls are too early for transactional instrumentation. DEFAULT, REQUEST and TRANSIENT scope support is exercised in provider regression tests.

## Register modules and inject a repository

Install `@duraxis/nestjs`, Core, ORM and the chosen storage driver alongside compatible Nest packages. In the [HTTP application](../../guides/nestjs-application.md), the root module registers shared configuration and a feature module exposes `User`:

```ts
@Module({
  imports: [DuraxisModule.forFeature([User])],
  providers: [UsersService],
  controllers: [UsersController],
})
class UsersModule {}
@Module({ imports: [DuraxisModule.forRoot(config), UsersModule] })
class ApplicationModule {}
```

The service constructor receives `@InjectDuraxisRepository(User) private readonly users: Repository<User>`. Register the entity in `config.entities`, or use the supported discovery and auto-loading configuration. Define routes and validation in Nest rather than in the database layer. The [runnable HTTP guide](../../guides/nestjs-application.md) provides both a manual server and a self-test.

## Bootstrap and restarts

Wrap the entire create/init/listen sequence in `withDuraxisBootstrap`, pass `abortOnError: false`
to `NestFactory.create`, and call `app.enableShutdownHooks()`. On failure, ready Duraxis connections
close concurrently while late initializations finish and clean up through the existing connection
lifecycle. Original initialization and cleanup errors remain observable. Concurrent bootstrap
scopes are isolated; settled work and completed scopes release their tracking references.

CLI-generated new Nest entry points include this pattern. Existing application entry points are
preserved and must adopt it explicitly. The wrapper manages Duraxis resources; application-owned
resources still need their own lifecycle cleanup. Await `app.close()` for cooperative restarts.
The actual Nest CLI 12.0.15 watch runner is exercised by `pnpm test:nest-watch`, which provisions
the CLI temporarily for test qualification, without a permanent workspace dependency. CI runs
this qualification on Linux and Windows, with macOS included in extended validation. Its Windows
file-change restart uses forced tree termination, which cannot run graceful hooks. Shared
ownership reopens without administrative recovery; exclusive ownership requires
[offline recovery](../../operations/s3-offline-recovery.md) with the watcher stopped and isolated.
Cooperative close followed by watch restart reuses the same namespace.
SIGKILL, OOM and forced Windows termination provide no graceful cleanup guarantee.
