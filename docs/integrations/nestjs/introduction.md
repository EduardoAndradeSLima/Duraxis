<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# NestJS integration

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
