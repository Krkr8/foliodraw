/** Marks a document's folder. */
export const DOCUMENT_ENDING = ".folio";

/** The name can't be used. The message is for the user. */
export class BadName extends Error {
  override name = "BadName";
}

const WINDOWS_DEVICES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Returns the name as it's stored, or throws if Windows or Linux can't use it. */
export function checkName(input: string): string {
  const name = input.normalize("NFC");
  if (!name.trim()) throw new BadName("Type a name.");
  if (name !== name.trim()) throw new BadName("A name can't start or end with a space.");
  const bad = /[<>:"/\\|?*\u0000-\u001f\u007f]/.exec(name)?.[0];
  if (bad) throw new BadName(/[\u0000-\u001f\u007f]/.test(bad) ? "A name can't contain hidden characters." : `A name can't contain ${bad}`);
  if (name.startsWith(".")) throw new BadName("A name can't start with a dot.");
  if (name.endsWith(".")) throw new BadName("A name can't end with a dot.");
  if (name.toLowerCase().endsWith(DOCUMENT_ENDING)) throw new BadName(`A name can't end with ${DOCUMENT_ENDING}`);
  if (WINDOWS_DEVICES.test(name)) throw new BadName(`Windows doesn't allow the name ${name}.`);
  // File names hold up to 255 bytes; some letters take two, emoji four.
  if (name.length > 120 || Buffer.byteLength(name) > 240) throw new BadName("That name is too long.");
  return name;
}

/** The nearest name that can be used, for names nobody typed, such as a file's. Short enough to add a number. */
export function usableName(input: string, otherwise: string): string {
  let name = input.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
  while (name.length > 110 || Buffer.byteLength(name) > 220) name = [...name].slice(0, -1).join("");
  name = name.replace(/^[\s.]+|[\s.]+$/g, "");
  if (!name) return otherwise;
  return WINDOWS_DEVICES.test(name) || name.toLowerCase().endsWith(DOCUMENT_ENDING) ? `${name} ${otherwise}` : name;
}

/** Equal for names that Windows can't tell apart. */
export const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
