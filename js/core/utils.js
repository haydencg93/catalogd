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

const sectionLoaderState = new WeakMap();

// Show a loader while a section refreshes, then reveal it again when ready.
// If a newer refresh starts first, only the newest refresh reveals the section.
// Images load in the background so they never hold up the content.
export async function withSectionLoader({ loader, hide = [], message = "Loading...", task }) {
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
        return await task(isCurrent);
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
