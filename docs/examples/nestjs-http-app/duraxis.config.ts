import { defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { User } from "./user.js";
export const config = defineDuraxisConfig({
  driver: () => new MemoryStorageDriver(),
  entities: [User],
  schema: { mode: "create" },
});
