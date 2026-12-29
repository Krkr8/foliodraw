import type { Vault } from "../../../src/main/vault/vault";

/** Opens a document and reads its first page, as a whiteboard does. */
export async function openFirst(vault: Vault, path: string) {
  const opened = await vault.open(path);
  return { ...opened, ...(await vault.readPage(path, opened.pages[0]!.id)) };
}
