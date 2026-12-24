import type { IndexScalar } from "../../catalog/collection-schema-model.js";

export interface FieldStatistics {
  readonly field: string;
  readonly averageBytes: number;
  readonly nullFraction: number;
  readonly missingFraction: number;
  readonly distinctValues: number;
  readonly distinctValuesExact: boolean;
  readonly valueCounts: readonly { readonly value: IndexScalar; readonly count: number }[];
}

export interface IndexStatistics {
  readonly index: string;
  readonly entryCount: number;
  readonly distinctPrefixes: readonly number[];
  readonly distinctPrefixesExact: readonly boolean[];
  readonly averageEntryBytes: number;
}

export interface CollectionStatistics {
  readonly samplingStopped?: string;
  readonly analyzedGeneration?: string;
  readonly distributionRecordCount?: number;
  readonly recordCountLowerBound?: number;
  readonly recordCountUpperBound?: number;
  readonly analyzedAt?: number;
  readonly recordCountExact?: boolean;
  readonly mutationCount?: number;
  readonly revision?: number;
  readonly collection: string;
  readonly schemaSignature: string;
  readonly generation: string;
  readonly recordCount: number;
  readonly totalRecordBytes: number;
  readonly averageRecordBytes: number;
  readonly sampleSize: number;
  readonly confidence: number;
  readonly fields: readonly FieldStatistics[];
  readonly indexes: readonly IndexStatistics[];
}

export interface AnalyzeOptions {
  readonly persist?: boolean;
  readonly mode?: "full" | "sample";
  readonly maxDurationMs?: number;
  readonly maxStorageRequests?: number;
  readonly maxWorkingBytes?: number;
  readonly seed?: number;
  readonly maxRecords?: number;
  readonly maxBytes?: number;
  readonly maxDistinctValues?: number;
  readonly signal?: AbortSignal;
}

export interface PersistedStatistics extends CollectionStatistics {
  readonly analyzedGeneration: string;
  readonly analyzedAt: number;
  readonly mutationCount: number;
  readonly revision: number;
  readonly recordCountExact: boolean;
  readonly lifecycle: {
    readonly baseConfidence: number;
    readonly baseExact: boolean;
    readonly mutations: number;
    readonly puts: number;
    readonly deletes: number;
    readonly unknown: boolean;
  };
}

export interface PhysicalPageObservation {
  readonly samples: number;
  readonly pointReads: number;
  readonly rangeRows: number;
  readonly writes: number;
  readonly entryBytes: number;
  readonly keyBytes: number;
  readonly valueBytes: number;
  readonly sizeSamples: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly pageReads: number;
  readonly readBytes: number;
  readonly lastObservedAt?: number;
}

export interface PhysicalRecordObservation {
  readonly reads: number;
  readonly requests: number;
  readonly bytes: number;
  readonly decodedBytes: number;
  readonly cacheHits: number;
  readonly fields: readonly string[] | null;
  readonly writes?: number;
  readonly writeBytes?: number;
  readonly codecMs?: number;
  readonly lastObservedAt?: number;
}

export interface PhysicalStatisticsSnapshot {
  readonly indexes: {
    readonly identity: string;
    readonly entries: readonly (readonly [string, PhysicalPageObservation])[];
  };
  readonly records: readonly (readonly [string, PhysicalRecordObservation])[];
}

export interface StatisticsMetadata {
  readonly entries: readonly PersistedStatistics[];
  readonly physical: PhysicalStatisticsSnapshot | null;
}
