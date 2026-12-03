import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Point at an isolated installed consumer to verify another supported Nest major.
const require = createRequire(resolve(process.argv[2] ?? "packages/nestjs", "package.json"));
require("reflect-metadata");
const { Injectable, Module } = require("@nestjs/common");
const { NestFactory } = require("@nestjs/core");
const { Entity, PrimaryColumn, Column } = require("@duraxis/orm");
const { DuraxisModule, InjectDuraxisRepository, Transactional } = require("@duraxis/nestjs");
const { MemoryStorageDriver } = require("@duraxis/storage-memory");

class Entry {}
Entity("aggregate_smoke_entries")(Entry);
PrimaryColumn({ type: "string" })(Entry.prototype, "id");
Column({ type: "number", required: true })(Entry.prototype, "value");

class Service {
  async run(rollback = false) {
    await this.entries.save({ id: "one", value: 3 });
    await this.entries.save({ id: "two", value: 7 });
    const query = this.entries.createQueryBuilder().count("*", "count").sum("value", "sum");
    assert.deepEqual({ ...(await query.getRawOne()) }, { count: 2, sum: 10 });
    const streamed = [];
    for await (const row of query.streamRaw()) streamed.push({ ...row });
    assert.deepEqual(streamed, [{ count: 2, sum: 10 }]);
    if (rollback) throw new Error("smoke rollback");
    return streamed;
  }
  async escape() {
    return this.entries.createQueryBuilder().count("*", "count").streamRaw();
  }
}
Injectable()(Service);
InjectDuraxisRepository(Entry)(Service.prototype, "entries");
for (const method of ["run", "escape"]) {
  const descriptor = Object.getOwnPropertyDescriptor(Service.prototype, method);
  Transactional()(Service.prototype, method, descriptor);
  Object.defineProperty(Service.prototype, method, descriptor);
}

class NamedService {
  async run() {
    await this.entries.save({ id: "named", value: 13 });
    return this.entries.createQueryBuilder().sum("value", "sum").getRawOne();
  }
}
Injectable()(NamedService);
InjectDuraxisRepository(Entry, "named")(NamedService.prototype, "entries");
const namedDescriptor = Object.getOwnPropertyDescriptor(NamedService.prototype, "run");
Transactional({ connectionName: "named" })(NamedService.prototype, "run", namedDescriptor);
Object.defineProperty(NamedService.prototype, "run", namedDescriptor);

class Application {}
Module({
  imports: [
    DuraxisModule.forRoot({
      driver: new MemoryStorageDriver(),
      entities: [Entry],
      schema: { mode: "create" },
    }),
    DuraxisModule.forFeature([Entry]),
    DuraxisModule.forRoot({
      name: "named",
      driver: new MemoryStorageDriver(),
      entities: [Entry],
      schema: { mode: "create" },
    }),
    DuraxisModule.forFeature([Entry], "named"),
  ],
  providers: [Service, NamedService],
})(Application);
const app = await NestFactory.createApplicationContext(Application, {
  logger: false,
  abortOnError: false,
});
try {
  const service = app.get(Service);
  await assert.rejects(service.run(true), /smoke rollback/);
  assert.equal(await service.entries.count(), 0);
  await service.run();
  assert.deepEqual({ ...(await app.get(NamedService).run()) }, { sum: 13 });
  assert.equal(await service.entries.count(), 2);
  const escaped = await service.escape();
  await assert.rejects(async () => {
    for await (const _ of escaped) {
      assert.fail("closed transaction stream produced a row");
    }
  });
  console.log(JSON.stringify({ nest: require("@nestjs/core/package.json").version, passed: true }));
} finally {
  await app.close();
}
