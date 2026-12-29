/** Ids become file names, so they may not hold anything a path could. */
export function checkId(id: string): string {
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) throw new Error("That isn't a valid id");
  return id;
}
