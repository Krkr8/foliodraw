import { readFile, rm, writeFile } from "node:fs/promises";

export interface Safe {
  /** Null if the system has nowhere to keep the key for it. */
  encrypt(text: string): Promise<Buffer | null>;
  decrypt(data: Buffer): Promise<string>;
}

/** Keeps the Google sign-in on this computer, encrypted if the system can do that. */
export class Account {
  constructor(
    private readonly file: string,
    private readonly safe: Safe,
  ) {}

  /** False if the user has to agree first: other programs could read it. */
  async isSafe(): Promise<boolean> {
    return !!(await this.safe.encrypt("?").catch(() => null));
  }

  async save(token: string): Promise<void> {
    const data = await this.safe.encrypt(token).catch(() => null);
    await this.forget(); // an old file could have other rights
    await writeFile(this.file, JSON.stringify(data ? { encrypted: data.toString("base64") } : { plain: token }), { mode: 0o600 });
  }

  /** Empty if there's none that can be read: the keyring may be locked, or have been reset. */
  async load(): Promise<string> {
    try {
      const { encrypted, plain } = JSON.parse(await readFile(this.file, "utf8"));
      return encrypted ? await this.safe.decrypt(Buffer.from(encrypted, "base64")) : `${plain ?? ""}`;
    } catch {
      return "";
    }
  }

  forget(): Promise<void> {
    return rm(this.file, { force: true });
  }
}
