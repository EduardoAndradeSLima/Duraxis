import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { StorageError } from "@duraxis/storage";

const FILE = ".duraxis-format";
const IDENTITY = Buffer.from("Duraxis stable disk storage V1\n");

export async function verifyStableDirectory(root: string, requireMarker = false): Promise<boolean> {
  let handle;

  try {
    handle = await open(
      join(root, FILE),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;

    const entries = await readdir(root);

    if (
      requireMarker ||
      entries.some((name) => ![".duraxis-owner.lock", ".duraxis-owner.recovery"].includes(name))
    )
      throw new StorageError(
        "Incompatible or unmarked database; stable V1 requires a fresh directory",
        "CORRUPTION",
      );

    return false;
  }

  try {
    const info = await handle.stat();
    const bytes = Buffer.alloc(IDENTITY.length);

    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size !== bytes.length ||
      (await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length ||
      !bytes.equals(IDENTITY)
    )
      throw new StorageError("Unsupported stable Disk format identity", "CORRUPTION");

    return true;
  } finally {
    await handle.close();
  }
}

export async function createStableDirectoryMarker(root: string): Promise<void> {
  const handle = await open(join(root, FILE), "wx", 0o600);

  try {
    await handle.writeFile(IDENTITY);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
