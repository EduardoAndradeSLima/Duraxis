import { estimateBytes } from "../../../resources/resource-manager.js";
import type { QueryContext } from "../../context/query-context.js";
import type { PhysicalAccess } from "../../planner/physical-plan.js";
import type { QueryOperator } from "./operators.js";
import type { QueryRow } from "../predicate.js";
import { encodeScalar } from "../../../indexes/index-key.js";
import { PrimaryKeyValue } from "../../../generation/primary-key.js";
import { primaryIdentity } from "../../../generation/primary-key.js";
import type { DocumentRecord } from "../../../catalog/collection-schema-model.js";

export class PrimaryKeyOnlyScan implements QueryOperator {
  public readonly name: string = "PrimaryKeyOnlyScan";
  public readonly ordering;

  public constructor(readonly access: PhysicalAccess) {
    this.ordering = { fields: access.producedOrdering, deterministic: true };
  }

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    const a = this.access;

    if (a.type === "primary-multi-lookup") {
      context.metrics.indexOnlyExecutions++;
      return context.getDocumentsMany(a.collection, a.ids, true);
    }

    return context.scanPrimaryKeys(
      a.collection,
      a.type === "primary-range-scan"
        ? a.range
        : a.type === "primary-lookup"
          ? { gte: a.id, lte: a.id }
          : undefined,
      a.scanDirection,
    );
  }
}

export class SecondaryIndexOnlyScan implements QueryOperator {
  public readonly name: string = "SecondaryIndexOnlyScan";

  public constructor(
    readonly access: Extract<PhysicalAccess, { index: string }>,
    readonly ordering: NonNullable<QueryOperator["ordering"]>,
  ) {}

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    const a = this.access;

    if (a.type === "secondary-multi-lookup")
      return (async function* () {
        const scope = context.resources.child({});

        const memory = scope.reserve({});
        const seen = new Set<string>();

        let bytes = 0;

        try {
          for (const value of a.values) {
            const key = Buffer.from(encodeScalar(value)).toString("hex");

            if (seen.has(key)) continue;

            bytes += key.length * 2 + 80;

            memory.resize({ workingBytes: bytes });
            seen.add(key);

            yield* context.scanIndexOnly(a.collection, a.index, { prefix: [...a.prefix, value] });
          }
        } finally {
          scope.close();
        }
      })();

    return context.scanIndexOnly(
      a.collection,
      a.index,
      a.type === "secondary-index-range-scan"
        ? { prefix: a.prefix, range: a.range, direction: a.direction }
        : a.type === "unique-index-lookup"
          ? { eq: a.values }
          : { direction: "direction" in a ? a.direction : "ASC" },
    );
  }
}

export class SecondaryIndexOnlyRangeScan extends SecondaryIndexOnlyScan {
  public override readonly name = "SecondaryIndexOnlyRangeScan";
}

export class LateMaterialization implements QueryOperator {
  public readonly name = "LateMaterialization";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly collection: string,
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const scope = context.resources.child({});

    const memory = scope.reserve({});
    const candidateMemory = scope.reserve({});

    let candidateBytes = 0;
    let ids: PrimaryKeyValue[] = [];
    const available = new Map<string, DocumentRecord>();

    const identity = (id: PrimaryKeyValue) =>
      id instanceof Date ? `d${id.getTime()}` : `${typeof id}:${id}`;

    async function* fetch(): AsyncIterable<QueryRow> {
      const rows = new Map<string, QueryRow>();

      let bytes = 0;

      for await (const row of context.getDocumentsMany(collection, ids, false, available)) {
        bytes += estimateBytes(row);
        memory.resize({ workingBytes: bytes });

        context.metrics.lateMaterializationFetches++;
        rows.set(identity(row.id), row);
      }

      for (const id of ids) {
        const row = rows.get(identity(id));

        if (!row) throw new Error("Index references missing document");

        yield row;
      }

      memory.resize({});
    }

    const collection = this.collection;

    try {
      for await (const candidate of this.input.execute(context)) {
        candidateBytes += String(candidate.id).length * 2 + 64 + estimateBytes(candidate.document);

        candidateMemory.resize({ workingBytes: candidateBytes });

        ids.push(candidate.id);

        available.set(primaryIdentity(candidate.id), candidate.document);

        if (ids.length === 32) {
          yield* fetch();
          ids = [];
          available.clear();
          candidateBytes = 0;
          candidateMemory.resize({});
        }
      }

      if (ids.length) yield* fetch();
    } finally {
      scope.close();
    }
  }
}
