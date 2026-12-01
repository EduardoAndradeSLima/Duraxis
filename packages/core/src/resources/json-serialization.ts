import { types } from "node:util";

export function serializeJson(value: unknown, maximum: number, exceeded: () => never): string {
  const chunks: string[] = [];

  let bytes = 0;

  const append = (token: string) => {
    bytes += Buffer.byteLength(token);
    if (bytes > maximum) exceeded();
    chunks.push(token);
  };

  type Frame = { value: Record<string, unknown>; keys: string[]; offset: number; array: boolean };

  const stack: Frame[] = [];

  let current = value;

  for (;;) {
    if (types.isDate(current)) {
      append(JSON.stringify(Date.prototype.toISOString.call(current)));
    } else if (current && typeof current === "object") {
      const array = Array.isArray(current);

      append(array ? "[" : "{");

      stack.push({
        value: current as Record<string, unknown>,
        keys: Object.keys(current),
        offset: 0,
        array,
      });
    } else {
      if (typeof current === "string" && current.length > maximum) exceeded();
      append(JSON.stringify(current));
    }

    while (stack.length) {
      const frame = stack[stack.length - 1]!;

      if (frame.offset === frame.keys.length) {
        append(frame.array ? "]" : "}");
        stack.pop();
        continue;
      }

      if (frame.offset) append(",");

      const key = frame.keys[frame.offset++]!;

      if (!frame.array) {
        append(JSON.stringify(key));
        append(":");
      }

      current = frame.value[key];

      break;
    }

    if (!stack.length) break;
  }

  return chunks.join("");
}
