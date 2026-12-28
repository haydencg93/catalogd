// Applies the saved theme before the page paints, so there is no flash.
// Load this with a plain <script> in the <head>, before the stylesheets.
(() => {
    const STORAGE_KEY = "catalogd-theme";
    let preference = "system";

    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved === "light" || saved === "dark" || saved === "system") {
            preference = saved;
        }
    } catch {
        // Storage can be blocked. Keep the system default.
    }

    const darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const resolved =
        preference === "system" ? (darkQuery && darkQuery.matches ? "dark" : "light") : preference;
    const root = document.documentElement;

    root.dataset.themePref = preference;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
})();
