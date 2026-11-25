export type ThemeChoice = "system" | "light" | "dark";

export function getTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem("ngfm.theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

/** Applies the theme to <html> (CSS tokens follow) and the browser chrome colour; "system" follows the device. */
export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  const light = choice === "light" || (choice === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", light ? "#f4f7f8" : "#0b1720"));
  try {
    if (choice === "system") localStorage.removeItem("ngfm.theme");
    else localStorage.setItem("ngfm.theme", choice);
  } catch {
    /* fine */
  }
}
