/** Makes spellings that people treat as equal the same: case, accents, Arabic letter forms and vowel marks. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}|\u0640/gu, "") // accents, Arabic vowel marks and stretching
    .replace(/\u0671/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();
}

/** Items whose path has every word of the text; the best name matches come first. */
export function search<T extends { name: string; path: string }>(items: readonly T[], text: string): T[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  const rank = (item: T) => {
    const [name, path] = [fold(item.name), fold(item.path)];
    if (!words.every((word) => path.includes(word))) return -1;
    if (name.startsWith(words[0]!)) return 0;
    if (name.includes(` ${words[0]}`)) return 1;
    return name.includes(words[0]!) ? 2 : 3;
  };
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .filter((found) => found.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((found) => found.item);
}
