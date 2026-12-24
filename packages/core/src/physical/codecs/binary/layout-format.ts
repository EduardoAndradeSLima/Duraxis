import type { CollectionDefinition, FieldType } from "../../../catalog/collection-schema-model.js";
import {
  BinaryReader,
  BinaryWriter,
  bounded,
  digest,
  frame,
  MAX_BINARY_ITEMS,
  stringSize,
  unframe,
  varintSize,
} from "./binary-format.js";

const TYPES = ["string", "number", "boolean", "date", "json"] as const;

const immutableLayouts = new WeakSet<EntityLayout>();
const layoutIdentities = new WeakMap<EntityLayout, string>();
const layoutFieldsByName = new WeakMap<EntityLayout, ReadonlyMap<string, LayoutField>>();

export interface LayoutField {
  readonly id: number;
  readonly name: string;
  readonly type: FieldType;
  readonly nullable: boolean;
  readonly fixedOffset?: number;
  readonly variableSlot?: number;
}

export interface EntityLayout {
  readonly recordPolicy: "compact" | "grouped" | "selective";
  readonly groupFields: number;
  readonly entity: string;
  readonly revision: number;
  readonly allowAdditionalFields: boolean;
  readonly identities: readonly { readonly name: string; readonly id: number }[];
  readonly fields: readonly LayoutField[];
  readonly fixedBytes: number;
  readonly variableSlots: number;
}

export function layoutField(layout: EntityLayout, name: string): LayoutField | undefined {
  return (
    layoutFieldsByName.get(layout)?.get(name) ?? layout.fields.find((field) => field.name === name)
  );
}

function immutableLayout(layout: EntityLayout): EntityLayout {
  for (const field of layout.identities) Object.freeze(field);
  for (const field of layout.fields) Object.freeze(field);

  const compiled = Object.freeze({
    ...layout,
    identities: Object.freeze(layout.identities),
    fields: Object.freeze(layout.fields),
  });

  immutableLayouts.add(compiled);
  layoutFieldsByName.set(compiled, new Map(compiled.fields.map((field) => [field.name, field])));

  return compiled;
}

export function compileLayout(
  schema: CollectionDefinition,
  previous?: EntityLayout,
  policy: EntityLayout["recordPolicy"] = previous?.recordPolicy ?? "selective",
): EntityLayout {
  if (!["compact", "grouped", "selective"].includes(policy))
    throw new Error("Invalid APSE record policy");

  if (previous && previous.entity !== schema.name) throw new Error("APSE layout entity mismatch");

  const identities = new Map(previous?.identities.map((field) => [field.name, field.id]));

  let nextId = Math.max(0, ...identities.values()) + 1;

  for (const name of Object.keys(schema.fields ?? {}).sort())
    if (!identities.has(name)) identities.set(name, nextId++);

  bounded(identities.size, 4096);

  let fixedBytes = 0,
    variableSlots = 0;

  const fields: LayoutField[] = Object.entries(schema.fields ?? {})
    .map(([name, rule]) => ({
      name,
      id: identities.get(name)!,
      type: rule.type,
      nullable: rule.nullable === true,
    }))
    .sort((a, b) => a.id - b.id)
    .map((field) => {
      const width = field.type === "number" ? 8 : field.type === "boolean" ? 1 : 0;

      if (width) {
        const fixedOffset = fixedBytes;

        fixedBytes += width;

        return { ...field, fixedOffset };
      }

      return { ...field, variableSlot: variableSlots++ };
    });

  const layout: EntityLayout = {
    recordPolicy: policy,
    groupFields: policy === "compact" ? 0 : policy === "selective" ? 1 : 4,
    entity: schema.name,
    revision: bounded((previous?.revision ?? 0) + 1, 0xffffffff),
    allowAdditionalFields: schema.allowAdditionalFields === true,
    identities: [...identities].map(([name, id]) => ({ name, id })).sort((a, b) => a.id - b.id),
    fields,
    fixedBytes,
    variableSlots,
  };

  // The schema has already been normalized by the layout store. Construct the
  // runtime descriptor directly instead of serializing and decoding it again.
  const compiled = immutableLayout(layout),
    encoded = encodeLayout(compiled);

  layoutIdentities.set(compiled, Buffer.from(digest(encoded)).toString("hex"));

  return compiled;
}

export function encodeLayout(layout: EntityLayout): Uint8Array {
  let size =
    stringSize(layout.entity) +
    6 +
    1 +
    varintSize(layout.identities.length) +
    varintSize(layout.fields.length);

  for (const field of layout.identities) size = bounded(size + 4 + stringSize(field.name));

  size = bounded(size + layout.fields.length * 6);

  const writer = new BinaryWriter(size);

  writer.string(layout.entity);
  writer.u32(layout.revision);
  writer.u8(["compact", "grouped", "selective"].indexOf(layout.recordPolicy));
  writer.u8(layout.groupFields);
  writer.u8(Number(layout.allowAdditionalFields));
  writer.varint(layout.identities.length);

  for (const field of layout.identities) {
    writer.u32(field.id);
    writer.string(field.name);
  }

  writer.varint(layout.fields.length);

  for (const field of layout.fields) {
    writer.u32(field.id);
    writer.u8(TYPES.indexOf(field.type));
    writer.u8(Number(field.nullable));
  }

  return frame("DBM1", writer.finish());
}

export function decodeLayout(bytes: Uint8Array): EntityLayout {
  const reader = new BinaryReader(unframe("DBM1", bytes));

  const entity = reader.string(),
    revision = reader.u32();

  const recordPolicy = (["compact", "grouped", "selective"] as const)[reader.u8()],
    groupFields = reader.u8();

  if (
    !recordPolicy ||
    groupFields !== (recordPolicy === "compact" ? 0 : recordPolicy === "selective" ? 1 : 4)
  )
    throw new Error("Invalid APSE record policy");

  const additional = reader.u8();

  if (!entity || !revision || additional > 1) throw new Error("Invalid APSE layout header");

  const count = reader.varint(4096),
    identities: { name: string; id: number }[] = [];

  const byId = new Map<number, string>(),
    names = new Set<string>();

  let lastId = 0;

  for (let i = 0; i < count; i++) {
    const id = reader.u32(),
      name = reader.string();

    if (id <= lastId || !name || names.has(name)) throw new Error("Invalid APSE field identity");

    lastId = id;

    names.add(name);
    byId.set(id, name);
    identities.push(Object.freeze({ id, name }));
  }

  const active = reader.varint(Math.min(count, MAX_BINARY_ITEMS));
  const fields: LayoutField[] = [];

  let fixedBytes = 0,
    variableSlots = 0;

  lastId = 0;

  for (let i = 0; i < active; i++) {
    const id = reader.u32(),
      type = TYPES[reader.u8()],
      nullable = reader.u8(),
      name = byId.get(id);

    if (!name || !type || nullable > 1 || id <= lastId)
      throw new Error("Invalid APSE layout field");

    lastId = id;

    const width = type === "number" ? 8 : type === "boolean" ? 1 : 0;
    const common = { id, name, type, nullable: nullable === 1 };

    if (width) {
      fields.push(Object.freeze({ ...common, fixedOffset: fixedBytes }));
      fixedBytes += width;
    } else fields.push(Object.freeze({ ...common, variableSlot: variableSlots++ }));
  }

  reader.end();

  const layout = immutableLayout({
    recordPolicy,
    groupFields,
    entity,
    revision,
    allowAdditionalFields: additional === 1,
    identities: Object.freeze(identities),
    fields: Object.freeze(fields),
    fixedBytes,
    variableSlots,
  });

  return layout;
}

export function layoutIdentity(layout: EntityLayout): string {
  let identity = layoutIdentities.get(layout);

  if (identity === undefined) {
    const encoded = encodeLayout(layout);

    identity = Buffer.from(digest(encoded)).toString("hex");

    if (immutableLayouts.has(layout)) layoutIdentities.set(layout, identity);
  }

  return identity;
}

export class LayoutSnapshot {
  private readonly layouts: ReadonlyMap<string, EntityLayout>;

  public constructor(layouts: readonly EntityLayout[], maxLayouts = Number.MAX_SAFE_INTEGER) {
    bounded(maxLayouts, Number.MAX_SAFE_INTEGER);
    bounded(layouts.length, maxLayouts);

    this.layouts = new Map(
      layouts.map((layout) => {
        const immutable = immutableLayouts.has(layout)
          ? layout
          : decodeLayout(encodeLayout(layout));
        return [layoutIdentity(immutable), immutable];
      }),
    );
  }

  public resolve(identity: string): EntityLayout {
    const layout = this.layouts.get(identity);

    if (!layout) throw new Error("APSE layout absent from snapshot");

    return layout;
  }
}
