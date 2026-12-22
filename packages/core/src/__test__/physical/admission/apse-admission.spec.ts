import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
const schema = {
  name: "items",
  fields: { id: { type: "string", primary: true } },
  indexes: [],
} as const;
it("captures index configuration independently of later caller mutation", async () => {
  const storage = new MemoryStorageDriver(),
    indexes = { overrides: { primary: { pageBytes: { target: 8192 } } } };
  const db = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive", indexes } });
  indexes.overrides.primary.pageBytes.target = 4096;
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("items", { id: "captured" }));
    const physical = db.getMetrics().physical!.decisions as Record<
      string,
      { policy: { maxNodeBytes: number; leafBytes: number } }
    >;
    expect(physical.primary!.policy.maxNodeBytes).toBe(262144);
    expect(physical.primary!.policy.leafBytes).toBe(8192);
  } finally {
    await db.close();
  }
});

it.for(["classic", "adaptive"] as const)(
  "rejects an incompatible engine before modifying an existing %s namespace",
  async (strategy) => {
    const storage = new MemoryStorageDriver(),
      first = new DuraxisDatabase({ storage, physicalStorage: { strategy } });
    await first.defineCollection(schema);
    await first.close();
    const put = vi.spyOn(storage, "put"),
      second = new DuraxisDatabase({
        storage,
        physicalStorage: { strategy: strategy === "classic" ? "adaptive" : "classic" },
      });
    try {
      await expect(second.defineCollection({ ...schema, name: "other" })).rejects.toThrow();
      expect(put).not.toHaveBeenCalled();
    } finally {
      await second.close();
    }
  },
);

it("admits one engine under concurrent initial creation and reconciles uncertain initialization", async () => {
  const storage = new MemoryStorageDriver(),
    classic = new DuraxisDatabase({ storage }),
    adaptive = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } });
  try {
    const results = await Promise.allSettled([
      classic.defineCollection(schema),
      adaptive.defineCollection(schema),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  } finally {
    await classic.close();
    await adaptive.close();
  }
  const uncertain = new MemoryStorageDriver(),
    write = uncertain.put.bind(uncertain);
  let first = true;
  uncertain.put = async (key, bytes, options) => {
    const result = await write(key, bytes, options);
    if (first && key.endsWith("/manifest")) {
      first = false;
      throw Error("uncertain initialization");
    }
    return result;
  };
  const db = new DuraxisDatabase({ storage: uncertain, physicalStorage: { strategy: "adaptive" } });
  try {
    await db.defineCollection(schema);
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("admits concurrent matching codecs and rejects a competing initial composition", async () => {
  const storage = new MemoryStorageDriver(),
    matchingA = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } }),
    matchingB = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } }),
    competing = new DuraxisDatabase({ storage });
  try {
    const results = await Promise.allSettled([
      matchingA.getCollectionDefinitions(),
      matchingB.getCollectionDefinitions(),
      competing.getCollectionDefinitions(),
    ]);
    expect(results[0]?.status).toBe("fulfilled");
    expect(results[1]?.status).toBe("fulfilled");
    expect(results[2]?.status).toBe("rejected");
    const identity = await storage.get("__duraxis/v1/composition");
    expect(identity).not.toBeNull();
    expect(new TextDecoder().decode(identity!.data)).toContain('"engineIdentity":"adaptive-v1"');
    expect(await storage.get("__duraxis/v1/manifest")).not.toBeNull();
  } finally {
    await matchingA.close();
    await matchingB.close();
    await competing.close();
  }
});

it("rejects unresolved initialization without issuing integrated data writes", async () => {
  const storage = new MemoryStorageDriver(),
    put = vi.spyOn(storage, "put").mockRejectedValue(Error("unresolved initialization"));
  const db = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } });
  try {
    await expect(db.defineCollection(schema)).rejects.toThrow("unresolved initialization");
    expect(
      put.mock.calls.every(([key]) => key.endsWith("/manifest") || key.endsWith("/composition")),
    ).toBe(true);
  } finally {
    await db.close();
  }
  expect(
    () =>
      new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        physicalStorage: { strategy: "adaptive" },
        recordFormat: "json",
      }),
  ).toThrow("recordFormat");
});
