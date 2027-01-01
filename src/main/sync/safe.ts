import { safeStorage } from "electron";
import type { Safe } from "./account";

/** The system's own place for passwords. */
export const systemSafe: Safe = {
  async encrypt(text) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
    const data = await safeStorage.encryptStringAsync(text);
    // Without a keyring, Chromium on Linux uses a password that everybody can look up. Only this mark says so:
    // the name of the keyring is what the desktop should have, even if it isn't there.
    return process.platform === "linux" && data.subarray(0, 3).toString() === "v10" ? null : data;
  },
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};
