export type Preferences = { wide: boolean; shortcuts: boolean };
const key = "lattice:preferences";

export function readPreferences(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "{}");
    return { wide: value?.wide === true, shortcuts: value?.shortcuts !== false };
  } catch {
    return { wide: false, shortcuts: true };
  }
}

export function storePreferences(value: Preferences) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* The current window can still use the in-memory preferences. */ }
}
