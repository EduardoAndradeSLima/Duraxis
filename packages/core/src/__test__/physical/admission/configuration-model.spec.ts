import { describe, expect, it } from "vitest";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { builtInStorageDriverName } from "@duraxis/storage/internal/driver-provenance";
import { JSONCodec } from "../../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import {
  PHYSICAL_COMPOSITION_CATALOG,
  physicalCompositionMaturity,
} from "../../../physical/configuration-model.js";
import { STORAGE_COST_PROFILES } from "../../../query/planner/optimizer-options.js";

describe("effective physical configuration", () => {
  const supportedApseProfiles = (["json", "segmented", "binary"] as const).flatMap((codec) =>
    (["memory", "disk", "s3"] as const).flatMap((driver) =>
      (["compact", "grouped", "selective"] as const).flatMap((records) =>
        (["fixed", "adaptive"] as const).map((indexes) => ({ codec, driver, records, indexes })),
      ),
    ),
  );
  it("reports the compatible CPSE JSON default as stable without changing policy", () => {
    const storage = new MemoryStorageDriver();
    const report = new DuraxisDatabase({
      storage,
    }).explainConfiguration();
    expect(builtInStorageDriverName(storage)).toBe("memory");
    expect(report).toMatchObject({
      engine: "cpse",
      codec: { id: "json-v1", formatIdentity: "cpse-json-segmented-v1", builtIn: true },
      driver: { kind: "memory", boundedReads: true },
      policies: { records: "codec-default", indexes: "classic", maintenance: "manual" },
      optimizer: { profile: null, strategy: "rule-based", objective: "balanced" },
      maturity: { status: "stable", automaticMaintenanceStatus: "unsupported" },
    });
  });

  it.each(["memory", "disk", "s3"] as const)(
    "does not treat a custom driver advertising %s cost as built-in provenance",
    (costProfile) => {
      const official = new MemoryStorageDriver(),
        custom = Object.create(official) as MemoryStorageDriver;
      Object.defineProperty(custom, "capabilities", {
        value: Object.freeze({ ...official.capabilities, costProfile }),
      });
      const report = new DuraxisDatabase({ storage: custom }).explainConfiguration();
      expect(report.driver).toMatchObject({ kind: "custom", costProfile });
      expect(report.optimizer.storageProfile).toBe(costProfile);
      expect(report.maturity).toMatchObject({ status: "experimental" });
    },
  );

  it.each([
    [JSONCodec, "json-v1"],
    [SegmentedCodec, "segmented-v1"],
    [BinaryCodec, "binary-v1"],
  ] as const)("does not treat codec identity %s as built-in selection provenance", (Codec, id) => {
    const report = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalCodec: Codec,
    }).explainConfiguration();
    expect(report.codec).toMatchObject({ id, builtIn: false });
    expect(report.maturity.status).toBe("experimental");
  });

  it.each([
    ["balanced", "balanced"],
    ["latency", "latency"],
    ["throughput", "throughput"],
    ["memory", "memory"],
  ] as const)("resolves the %s profile through the existing objective", (profile, objective) => {
    const database = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      optimizer: { profile },
    });
    expect(database.explainConfiguration().optimizer).toMatchObject({
      profile,
      strategy: "cost-based",
      objective,
      storageProfile: "memory",
    });
  });

  it("accepts valid advanced overrides and requires prices for the storage-cost profile", () => {
    const override = new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        optimizer: { profile: "latency", strategy: "rule-based", objective: "memory" },
      }).explainConfiguration(),
      priceProfile = {
        ...STORAGE_COST_PROFILES.memory,
        requestPriceUsd: 0.001,
        writeRequestPriceUsd: 0.001,
        transferPricePerGbUsd: 0.01,
        monetaryUnitUsd: 0.01,
      };
    expect(override.optimizer).toMatchObject({
      profile: "latency",
      strategy: "rule-based",
      objective: "memory",
    });
    expect(
      () =>
        new DuraxisDatabase({
          storage: new MemoryStorageDriver(),
          optimizer: { profile: "storage-cost" },
        }),
    ).toThrow(/Monetary optimization requires configured request\/transfer prices/);
    expect(
      new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        optimizer: { profile: "storage-cost", storageProfile: priceProfile },
      }).explainConfiguration().optimizer,
    ).toMatchObject({
      profile: "storage-cost",
      objective: "monetary-cost",
      storageProfile: "custom",
    });
  });

  it("keeps fixed/manual APSE stable while automatic maintenance remains experimental", () => {
    const database = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        records: { policy: "selective" },
        indexes: { policy: "adaptive" },
        maintenance: { mode: "automatic" },
      },
    });
    expect(database.explainConfiguration()).toMatchObject({
      engine: "apse",
      policies: { records: "selective", indexes: "adaptive", maintenance: "automatic" },
      maturity: {
        status: "experimental",
        fixedPolicyStatus: "stable",
        automaticMaintenanceStatus: "experimental",
      },
    });
    expect(
      PHYSICAL_COMPOSITION_CATALOG.filter(
        ({ engine, maintenanceModes }) =>
          engine === "apse" && maintenanceModes.includes("automatic"),
      ).every(({ policyProfiles }) =>
        policyProfiles
          .filter(({ maintenance }) => maintenance === "automatic")
          .every(({ status }) => status === "experimental"),
      ),
    ).toBe(true);
    const fixed = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: { strategy: "adaptive" },
    }).explainConfiguration();
    expect(fixed.maturity).toMatchObject({
      status: "stable",
      fixedPolicyStatus: "stable",
      automaticMaintenanceStatus: "experimental",
    });
  });

  it("reports the resolved built-in Binary identity and exact fixed manual APSE policies", () => {
    const report = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalCodec: "binary",
      physicalStorage: {
        strategy: "adaptive",
        records: { policy: "compact" },
        indexes: { policy: "fixed", leafBytes: 4096, internalBytes: 4096 },
        maintenance: { mode: "manual" },
      },
    }).explainConfiguration();
    expect(report).toMatchObject({
      engine: "apse",
      codec: { id: "binary-v1", formatIdentity: "binary-v1", builtIn: true },
      driver: { kind: "memory" },
      policies: {
        records: "compact",
        indexes: "fixed",
        indexPages: {
          minBytes: 4096,
          targetBytes: 16384,
          maxBytes: 262144,
          leafBytes: 4096,
          internalBytes: 4096,
        },
        maintenance: "manual",
      },
      maturity: {
        status: "stable",
        fixedPolicyStatus: "stable",
        automaticMaintenanceStatus: "experimental",
      },
    });
  });

  it("reports all supported APSE fixed/manual built-in policy profiles as stable", () => {
    const candidate = PHYSICAL_COMPOSITION_CATALOG.find(
      (entry) => entry.engine === "apse" && entry.codec === "binary" && entry.driver === "memory",
    );
    expect(candidate?.policyProfiles).toContainEqual(
      expect.objectContaining({
        records: "compact",
        indexes: "fixed",
        maintenance: "manual",
        status: "stable",
      }),
    );
    const exact = physicalCompositionMaturity({
        engine: "apse",
        codecName: "binary",
        codecProvenance: "binary",
        driverName: "memory",
        driverProvenance: "memory",
        recordPolicy: "compact",
        indexPolicy: "fixed",
        maintenanceMode: "manual",
      }),
      otherPageSize = physicalCompositionMaturity({
        engine: "apse",
        codecName: "binary",
        codecProvenance: "binary",
        driverName: "memory",
        driverProvenance: "memory",
        recordPolicy: "compact",
        indexPolicy: "fixed",
        maintenanceMode: "manual",
      });
    expect(exact.status).toBe("stable");
    expect(otherPageSize.status).toBe("stable");
    expect(candidate?.policyProfiles).toContainEqual(
      expect.objectContaining({
        records: "grouped",
        indexes: "adaptive",
        maintenance: "manual",
        status: "stable",
      }),
    );
    const unsupported = physicalCompositionMaturity({
      engine: "apse",
      codecName: "binary",
      codecProvenance: "binary",
      driverName: "memory",
      driverProvenance: "memory",
      recordPolicy: "compact",
      indexPolicy: "adaptive",
      maintenanceMode: "automatic",
    });
    expect(unsupported).toMatchObject({
      status: "experimental",
      fixedPolicyStatus: "stable",
      automaticMaintenanceStatus: "experimental",
    });
    expect(
      physicalCompositionMaturity({
        engine: "apse",
        codecName: "binary",
        codecProvenance: "binary",
        driverName: "memory",
        driverProvenance: "memory",
        recordPolicy: "unknown",
        indexPolicy: "fixed",
        maintenanceMode: "manual",
      }).status,
    ).toBe("unsupported");
  });

  it.each(supportedApseProfiles)(
    "marks APSE $codec/$driver/$records/$indexes manual stable and automatic independently experimental",
    ({ codec, driver, records, indexes }) => {
      const base = {
        engine: "apse" as const,
        codecName: codec,
        codecProvenance: codec,
        driverName: driver,
        driverProvenance: driver,
        recordPolicy: records,
        indexPolicy: indexes,
      };
      expect(physicalCompositionMaturity({ ...base, maintenanceMode: "manual" })).toMatchObject({
        status: "stable",
        fixedPolicyStatus: "stable",
        automaticMaintenanceStatus: "experimental",
      });
      expect(physicalCompositionMaturity({ ...base, maintenanceMode: "automatic" })).toMatchObject({
        status: "experimental",
        fixedPolicyStatus: "stable",
        automaticMaintenanceStatus: "experimental",
      });
    },
  );

  it("keeps custom codecs and drivers experimental for APSE", () => {
    const official = new MemoryStorageDriver(),
      customDriver = Object.create(official) as MemoryStorageDriver;
    expect(
      new DuraxisDatabase({
        storage: official,
        physicalCodec: BinaryCodec,
        physicalStorage: { strategy: "adaptive" },
      }).explainConfiguration().maturity.status,
    ).toBe("experimental");
    expect(
      new DuraxisDatabase({
        storage: customDriver,
        physicalCodec: "binary",
        physicalStorage: { strategy: "adaptive" },
      }).explainConfiguration().maturity.status,
    ).toBe("experimental");
  });

  it("reports a safe complete-record fallback when authenticated ranges are unavailable", () => {
    const storage = new MemoryStorageDriver(),
      withoutRanges = new Proxy(storage, {
        get(target, property, receiver) {
          if (property === "getRange") return undefined;
          return Reflect.get(target, property, receiver);
        },
      });
    const report = new DuraxisDatabase({
      storage: withoutRanges,
      physicalCodec: "segmented",
    }).explainConfiguration();
    expect(report.driver).toMatchObject({
      authenticatedRanges: true,
      rangeReadMode: "complete-record-fallback",
    });
    expect(report.resolution.some((reason) => reason.includes("complete-record reads"))).toBe(true);
  });

  it("rejects unknown codec and engine values with actionable errors", () => {
    expect(
      () =>
        new DuraxisDatabase({
          storage: new MemoryStorageDriver(),
          physicalCodec: "constructor" as never,
        }),
    ).toThrow(/Unsupported physical codec constructor/);
    expect(
      () =>
        new DuraxisDatabase({
          storage: new MemoryStorageDriver(),
          physicalStorage: { strategy: "third-party" } as never,
        }),
    ).toThrow("Invalid physical storage strategy");
  });
});
