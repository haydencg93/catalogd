// Theme preference: System, Light, or Dark.
// The choice is saved in localStorage and applied to <html data-theme="...">.
// js/core/theme-init.js performs the first apply before paint.

const STORAGE_KEY = "catalogd-theme";
const THEME_VALUES = ["system", "light", "dark"];
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set();
let memoryPreference = null;

function readPersistedPreference() {
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        return THEME_VALUES.includes(saved) ? saved : null;
    } catch {
        return null;
    }
}

function readStoredPreference() {
    return memoryPreference ?? readPersistedPreference() ?? "system";
}

function resolveTheme(preference) {
    if (preference === "system") {
        return darkQuery.matches ? "dark" : "light";
    }
    return preference;
}

function applyTheme() {
    const preference = readStoredPreference();
    const resolved = resolveTheme(preference);
    const root = document.documentElement;

    if (root.dataset.themePref !== preference) {
        root.dataset.themePref = preference;
    }
    if (root.dataset.theme !== resolved) {
        root.dataset.theme = resolved;
    }
    root.style.colorScheme = resolved;
}

export function getThemePreference() {
    return document.documentElement.dataset.themePref || readStoredPreference();
}

export function getResolvedTheme() {
    return document.documentElement.dataset.theme || resolveTheme(getThemePreference());
}

function emitThemeChange() {
    const detail = {
        preference: getThemePreference(),
        theme: getResolvedTheme(),
    };
    listeners.forEach((listener) => listener(detail));
    window.dispatchEvent(new CustomEvent("catalogd:themechange", { detail }));
}

export function setThemePreference(preference) {
    if (!THEME_VALUES.includes(preference)) return;
    try {
        window.localStorage.setItem(STORAGE_KEY, preference);
        memoryPreference = readPersistedPreference() === preference ? null : preference;
    } catch {
        // Storage can be blocked. Keep the choice in memory for this page.
        memoryPreference = preference;
    }
    applyTheme();
    emitThemeChange();
}

export function toggleTheme() {
    setThemePreference(getResolvedTheme() === "dark" ? "light" : "dark");
}

export function onThemeChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

// Wires any [data-theme-choice="system|light|dark"] buttons to the theme.
// Used by the Appearance card on the Settings page.
export function initThemeControls(root = document) {
    const buttons = Array.from(root.querySelectorAll("[data-theme-choice]"));
    if (buttons.length === 0) return;

    const sync = () => {
        const preference = getThemePreference();
        buttons.forEach((button) => {
            const selected = button.dataset.themeChoice === preference;
            button.setAttribute("aria-pressed", String(selected));
            button.classList.toggle("active", selected);
        });
    };

    buttons.forEach((button) => {
        button.addEventListener("click", () => {
            setThemePreference(button.dataset.themeChoice);
        });
    });

    sync();
    onThemeChange(sync);
}

function handleSystemChange() {
    if (readStoredPreference() !== "system") return;
    applyTheme();
    emitThemeChange();
}

if (typeof darkQuery.addEventListener === "function") {
    darkQuery.addEventListener("change", handleSystemChange);
} else if (typeof darkQuery.addListener === "function") {
    darkQuery.addListener(handleSystemChange);
}

window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    memoryPreference = null;
    applyTheme();
    emitThemeChange();
});
