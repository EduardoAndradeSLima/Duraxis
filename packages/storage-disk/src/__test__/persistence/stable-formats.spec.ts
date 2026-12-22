import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AsyncDiskStorageDriver } from "../../async-disk-storage.driver.js";
import { encodeJournalFrame, decodeJournal } from "../../disk-format.js";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
it.each([Buffer.alloc(0), Buffer.from('{"format":1}'), Buffer.from("DXOBJ001beta")])(
  "rejects unmarked beta directories before initialization or repair (%s)",
  async (beta) => {
    const root = await mkdtemp(join(tmpdir(), "duraxis-beta-refusal-"));
    roots.push(root);
    await writeFile(join(root, "journal.log"), beta);
    await expect(AsyncDiskStorageDriver.open({ directory: root })).rejects.toMatchObject({
      code: "CORRUPTION",
    });
    await expect(
      AsyncDiskStorageDriver.recoverAbandonedOwnership({
        directory: root,
        confirmation: "I_HAVE_VERIFIED_EXCLUSIVE_ACCESS",
      }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
    expect(await readFile(join(root, "journal.log"))).toEqual(beta);
    expect(await readdir(root)).toEqual(["journal.log"]);
  },
);
it("initializes and reopens stable V1 and rejects a changed identity without rewriting files", async () => {
  const root = await mkdtemp(join(tmpdir(), "duraxis-stable-v1-"));
  roots.push(root);
  const driver = await AsyncDiskStorageDriver.open({ directory: root });
  await driver.put("key", new Uint8Array([7]), { condition: { type: "if-absent" } });
  expect(JSON.parse(await readFile(join(root, ".duraxis-owner.lock"), "utf8"))).toMatchObject({
    identity: "duraxis.stable.disk-owner",
    format: 1,
  });
  await driver.close();
  expect(await readFile(join(root, ".duraxis-format"), "utf8")).toBe(
    "Duraxis stable disk storage V1\n",
  );
  const reopened = await AsyncDiskStorageDriver.open({ directory: root });
  expect((await reopened.get("key"))?.data).toEqual(new Uint8Array([7]));
  await reopened.close();
  const before = await readFile(join(root, "journal.log"));
  await writeFile(join(root, ".duraxis-format"), "Duraxis beta disk storage V1\n");
  await expect(AsyncDiskStorageDriver.open({ directory: root })).rejects.toMatchObject({
    code: "CORRUPTION",
  });
  expect(await readFile(join(root, "journal.log"))).toEqual(before);
});
it("requires stable journal V1 identity even when a beta frame has the same version", () => {
  const frame = encodeJournalFrame({ format: 1, sequence: 1, op: "delete", key: "key" });
  const stable = JSON.parse(Buffer.from(frame.subarray(4)).toString());
  expect(stable).toMatchObject({ identity: "duraxis.stable.journal", format: 1 });
  expect(decodeJournal(frame).frames).toHaveLength(1);
  delete stable.identity;
  const bytes = Buffer.from(JSON.stringify(stable)),
    beta = Buffer.alloc(bytes.length + 4);
  beta.writeUInt32BE(bytes.length);
  bytes.copy(beta, 4);
  expect(() => decodeJournal(beta)).toThrow();
});
