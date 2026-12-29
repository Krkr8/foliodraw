/** The interface follows Excalidraw's light or dark setting, and the system's at first. */
export type Theme = "light" | "dark";

const KEY = "theme";

export function currentTheme(): Theme {
  const saved = localStorage.getItem(KEY);
  if (saved === "light" || saved === "dark") return saved;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme = currentTheme()) {
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
}

export function chooseTheme(theme: Theme) {
  if (theme === currentTheme()) return;
  localStorage.setItem(KEY, theme);
  applyTheme(theme);
}
