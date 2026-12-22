import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { readCommitRecord } from "../commit/commit-record.js";
import { TraversalBudget, type TraversalOptions } from "../resources/traversal-budget.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import { OutcomeTable, assertTransactionId } from "./outcome-table.js";
import type { StorageDriver } from "@duraxis/storage";

import { emptyManifest } from "../commit/metadata-models.js";

import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";

export type CommitStatus = "committed" | "not_committed" | "unknown";

export interface HistoryPageOptions extends TraversalOptions {
  readonly pageSize?: number;
  readonly start?: string | null;
}

export interface HistoryPage {
  readonly checked: number;
  readonly next: string | null;
  readonly head: string | null;
}

export class RecoveryManager {
  private readonly keys: PhysicalStorageContext;

  constructor(
    storage: StorageDriver,
    keys: StorageKeyManager,
    resources?: ResourceScope | undefined,
    sharedBudget?: TraversalBudget | undefined,
  );

  /** @internal */
  constructor(
    storage: StorageDriver,
    keys: PublicStorageContext,
    resources?: ResourceScope | undefined,
    sharedBudget?: TraversalBudget | undefined,
  );

  public constructor(
    private readonly storage: StorageDriver,
    keys: PublicStorageContext,
    private readonly resources?: ResourceScope,
    private readonly sharedBudget?: TraversalBudget,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.keys = keys;
  }

  public async getCommitStatus(
    transactionId: string,
    options: TraversalOptions = {},
  ): Promise<CommitStatus> {
    const budget = this.sharedBudget ?? new TraversalBudget(this.storage, options, this.resources);

    try {
      return await this.lookup(transactionId, budget);
    } finally {
      if (!this.sharedBudget) budget.close();
    }
  }

  private async lookup(transactionId: string, budget: TraversalBudget): Promise<CommitStatus> {
    assertTransactionId(transactionId);

    const stored = await budget.storage.get(this.keys.manifestKey);

    if (stored) {
      const head = this.keys.physical.metadata.decodeControlHead(stored.data);
      const table = new OutcomeTable(budget.storage, this.keys, budget.resources);

      try {
        return await table.status(head.outcomeRoot, transactionId);
      } finally {
        table.dispose();
      }
    }

    return "unknown";
  }

  public async verifyHistory(options: TraversalOptions = {}): Promise<number> {
    const budget = this.sharedBudget ?? new TraversalBudget(this.storage, options, this.resources);

    try {
      return await this.verify(budget);
    } finally {
      if (!this.sharedBudget) budget.close();
    }
  }

  public async verifyHistoryPage(options: HistoryPageOptions = {}): Promise<HistoryPage> {
    options = { ...options };

    const pageSize = options.pageSize ?? 256;

    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 10_000)
      throw new RangeError("Invalid history verification page size");

    const budget = this.sharedBudget ?? new TraversalBudget(this.storage, options, this.resources);

    try {
      const stored = await budget.storage.get(this.keys.manifestKey);
      const manifest = stored
        ? this.keys.physical.metadata.decodeManifest(stored.data)
        : emptyManifest();

      let cursor = options.start === undefined ? manifest.commitHead : options.start;

      const seen = new Set<string>();

      let checked = 0;

      while (cursor && checked < pageSize) {
        if (seen.has(cursor)) throw new Error("Commit history cycle detected");

        budget.retain(cursor.length * 2 + 64);
        seen.add(cursor);

        const record = await readCommitRecord(budget.storage, this.keys, cursor);

        if (
          checked == 0 &&
          options.start === undefined &&
          record.transactionId != manifest.transactionId
        )
          throw new Error("Broken commit history link");

        cursor = record.previous;
        checked++;
      }

      return { checked, next: cursor ?? null, head: manifest.commitHead };
    } finally {
      if (!this.sharedBudget) budget.close();
    }
  }

  private async verify(budget: TraversalBudget): Promise<number> {
    const stored = await budget.storage.get(this.keys.manifestKey);

    if (!stored) return 0;

    const manifest = this.keys.physical.metadata.decodeManifest(stored.data);

    let cursor = manifest.commitHead ?? null;
    let count = 0;

    const seen = new Set<string>();
    let expectedId = manifest.transactionId;

    while (cursor) {
      if (seen.has(cursor)) throw new Error("Commit history cycle detected");

      budget.retain(cursor.length * 2 + 64);
      seen.add(cursor);

      const record = await readCommitRecord(budget.storage, this.keys, cursor);

      if (count == 0 && record.transactionId != expectedId)
        throw new Error("Broken commit history link");

      expectedId = "";
      cursor = record.previous;
      count++;
    }

    return count;
  }
}
