export interface MutationMetrics {
  pendingWritesExamined: number;
  primaryLookups: number;
  secondaryIndexLookups: number;
  updateOperations: number;
  deleteOperations: number;
  batchInputOperations: number;
  matchedRecords: number;
  modifiedRecords: number;
  deletedRecords: number;
  skippedRecords: number;
  /** Documents inspected by statement selection; storage counters also cover protected reads and commits. */
  documentsExamined: number;
  indexEntriesExamined: number;
  btreeNodesVisited: number;
  storageReads: number;
  rejectedUnindexedMutations: number;
  durationMs: number;
}
export function createMutationMetrics(): MutationMetrics {
  return {
    pendingWritesExamined: 0,
    primaryLookups: 0,
    secondaryIndexLookups: 0,
    updateOperations: 0,
    deleteOperations: 0,
    batchInputOperations: 0,
    matchedRecords: 0,
    modifiedRecords: 0,
    deletedRecords: 0,
    skippedRecords: 0,
    documentsExamined: 0,
    indexEntriesExamined: 0,
    btreeNodesVisited: 0,
    storageReads: 0,
    rejectedUnindexedMutations: 0,
    durationMs: 0,
  };
}
