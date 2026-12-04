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
