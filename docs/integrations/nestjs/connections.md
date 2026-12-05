<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# NestJS connections

Use the same name in root configuration, forFeature, injection and Transactional options. Shared configuration supports entity lists or bounded discovery; autoLoadEntities combines registered feature entities. Factories create owned drivers; supplied instances require explicit closeStorage if Nest should close them. Root module registration identities keep independent named/default connections distinct across supported Nest majors. Follow the [shared configuration specification](../../cli/setup-reference.md).

## Keep connection names aligned

For two independent databases, register each root with a different `name`, then name the feature and injection explicitly:

```ts
DuraxisModule.forRoot({ name: "first", driver: () => new MemoryStorageDriver(), autoLoadEntities: true, schema: { mode: "create" } });
DuraxisModule.forFeature([User], "first");
// Inside a provider constructor:
@InjectDuraxisRepository(User, "first") private readonly users: Repository<User>
```

Import `MemoryStorageDriver` for local use and apply the same `connectionName: "first"` to `@Transactional` methods using that repository. Replace the driver with the application's shared persistent configuration for deployment. Feature auto-loading collects entities registered for that connection; explicit entity lists and bounded discovery are alternatives. `forRootAsync` permits an injected configuration factory when the connection depends on other Nest providers. Missing or mismatched names fail rather than silently selecting a fallback database.
