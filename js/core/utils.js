export function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

export function slugify(name) {
    return name
        .toLowerCase()
        // Step 1: Normalize special characters (ū -> u, ō -> o, etc.)
        .normalize('NFD') 
        .replace(/[\u0300-\u036f]/g, '') 
        // Step 2: Remove "the", "of", "on"
        .replace(/\b(the|of|on)\b/g, '')
        // Step 3: Remove remaining special characters and format dashes
        .replace(/[^a-z0-9 ]/g, '')
        .trim()
        .replace(/\s+/g, '-');
}

// Wait for images inside a container to load before revealing page content.
export function waitForImages(root, timeoutMs = 5000) {
    if (!root) return Promise.resolve();

    const images = Array.from(root.querySelectorAll("img"));

    return Promise.all(
        images.map((img) => {
            if (!img.getAttribute("src")) return Promise.resolve();

            img.loading = "eager";

            if (img.complete) return Promise.resolve();

            return new Promise((resolve) => {
                const finish = () => {
                    clearTimeout(timer);
                    img.removeEventListener("load", finish);
                    img.removeEventListener("error", finish);
                    resolve();
                };
                const timer = setTimeout(finish, timeoutMs);
                img.addEventListener("load", finish, { once: true });
                img.addEventListener("error", finish, { once: true });
            });
        }),
    );
}

const sectionLoaderState = new WeakMap();

// Show a loader while a section refreshes, then reveal it again when ready.
// If a newer refresh starts first, only the newest refresh reveals the section.
export async function withSectionLoader({
    loader,
    hide = [],
    roots = [],
    message = "Loading...",
    task,
    timeoutMs = 5000,
}) {
    if (!loader) {
        return task(() => true);
    }

    const state = sectionLoaderState.get(loader) || {
        token: 0,
        originalDisplays: new Map(),
    };
    sectionLoaderState.set(loader, state);

    const token = ++state.token;
    const isCurrent = () => state.token === token;
    const targets = hide.filter(Boolean);

    targets.forEach((element) => {
        if (!state.originalDisplays.has(element)) {
            state.originalDisplays.set(element, element.style.display);
        }
        element.style.display = "none";
    });

    loader.start(message);

    try {
        const result = await task(isCurrent);

        if (isCurrent()) {
            for (const root of roots.filter(Boolean)) {
                await waitForImages(root, timeoutMs);
            }
        }

        return result;
    } finally {
        if (isCurrent()) {
            loader.stop();
            for (const [element, display] of state.originalDisplays.entries()) {
                element.style.display = display;
            }
            state.originalDisplays.clear();
        }
    }
}

// This check allows the file to work in both Node and the Browser
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { slugify };
}