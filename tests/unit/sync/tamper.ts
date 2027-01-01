import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digestOf } from "../../../src/main/sync/storage";

/*
 * Changes what a device put into the storage, and everything that says what's
 * in there: like a device that is broken itself, not a file on its way.
 */

async function changeJson(file: string, change: (value: any) => void): Promise<string> {
  const value = JSON.parse(await readFile(file, "utf8"));
  change(value);
  const text = JSON.stringify(value);
  await writeFile(file, text);
  return digestOf(text);
}

export async function changeDocument(root: string, device: string, changes: object) {
  const [docId] = await readdir(join(root, "documents"));
  const digest = await changeJson(join(root, "documents", docId!, `${device}.json`), (copy) => Object.assign(copy, changes));
  await changeJson(join(root, "devices", `${device}.json`), (file) => (file.documents[docId!] = digest));
}

export async function changeCopy(root: string, device: string, pageId: string, text: string) {
  const [docId] = await readdir(join(root, "documents"));
  await writeFile(join(root, "pages", docId!, pageId, `${device}.json`), text);
  const file = join(root, "documents", docId!, `${device}.json`);
  const { pages } = JSON.parse(await readFile(file, "utf8"));
  await changeDocument(root, device, { pages: { ...pages, [pageId]: digestOf(text) } });
}
