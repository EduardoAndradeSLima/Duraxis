import { describe, expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisORM } from "../database/duraxis-orm.js";

describe("ORM effective configuration forwarding", () => {
  it("reports the same resolved composition as its Core database", () => {
    const database = new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        physicalStorage: { strategy: "adaptive", records: { policy: "grouped" } },
        optimizer: { profile: "latency" },
      }),
      orm = new DuraxisORM({ database, entities: [] });
    expect(orm.explainConfiguration()).toEqual(database.explainConfiguration());
  });
});
