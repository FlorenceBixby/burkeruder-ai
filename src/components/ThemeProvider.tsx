import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

type Theme = "light" | "dark";
const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({
  theme: "light",
  toggle: () => {},
});

// The visitor's saved choice. Read as an outside value, so the first render still matches the
// built page. Kept here as well for browsers that block localStorage.
let chosen: Theme | null = null;
let unsaved = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function savedTheme(): Theme {
  if (chosen) return chosen;
  try {
    return localStorage.getItem("theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function saveTheme(theme: Theme) {
  chosen = theme;
  try { localStorage.setItem("theme", theme); } catch { unsaved = true; } // lasts until the page is closed
  listeners.forEach((listener) => listener());
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useSyncExternalStore(subscribe, savedTheme, (): Theme => "light");

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    // A page change resets the attribute, and the page's own script can't restore a choice that
    // couldn't be saved.
    const restore = () => { if (unsaved) document.documentElement.setAttribute("data-theme", theme); };
    document.addEventListener("astro:after-swap", restore);
    return () => document.removeEventListener("astro:after-swap", restore);
  }, [theme]);

  const toggle = () => saveTheme(theme === "light" ? "dark" : "light");

  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
