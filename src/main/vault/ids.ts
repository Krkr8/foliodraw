/** Names every object has, such as "constructor", would be found where nothing is. */
export const isId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,128}$/.test(id) && !(id in {});

/** Ids become file names, so they may not hold anything a path could. */
export function checkId(id: string): string {
  if (!isId(id)) throw new Error("That isn't a valid id");
  return id;
}
