import type { PhysicalCodecConstructor } from "../contracts/physical-codec.js";

export type BuiltInPhysicalCodec = "json" | "segmented" | "binary";

export type PhysicalCodecSelection = BuiltInPhysicalCodec | PhysicalCodecConstructor;
