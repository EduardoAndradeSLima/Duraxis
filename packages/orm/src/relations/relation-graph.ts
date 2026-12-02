import type { EntityMetadata } from "../metadata/entity-metadata.js";
import type { Relations } from "../query/find-options.js";
import type { MetadataRegistry } from "../metadata/metadata-registry.js";
import { JoinGraph } from "../query/join-graph.js";

interface RelationTree {
  readonly [property: string]: true | RelationTree | undefined;
}

export function relationGraph<TEntity extends object>(
  metadata: EntityMetadata<TEntity>,
  registry: MetadataRegistry,
  requested?: Relations<TEntity>,
): JoinGraph {
  let graph = new JoinGraph(metadata as unknown as EntityMetadata, registry, "root");

  const visit = (tree: RelationTree, source: string, depth: number) => {
    if (depth >= 8) throw new Error("Relation depth exceeds 8");
    for (const [property, nested] of Object.entries(tree)) {
      if (!nested) continue;
      const alias = `related${graph.edges.length}`;
      graph = graph.relation(`${source}.${property}`, alias, "left", true);
      if (nested !== true) visit(nested, alias, depth + 1);
    }
  };

  if (requested) visit(requested as RelationTree, "root", 0);

  return graph;
}
