// Keep these definitions in sync with generatedListsWorker/logic.js.
export const GENERATED_LIST_DEFINITIONS = Object.freeze({
    "new-seasons": Object.freeze({
        key: "new-seasons",
        name: "New Seasons to Watch",
        description:
            "TV and anime shows you follow with a new season you have not watched yet. Updates automatically.",
    }),
});

export const GENERATED_LIST_SECTIONS = Object.freeze([
    Object.freeze({
        key: "tv",
        label: "TV",
        isAnime: false,
        colorVar: "--tv-tag",
    }),
    Object.freeze({
        key: "anime-tv",
        label: "Anime (TV)",
        isAnime: true,
        colorVar: "--anime-tag",
    }),
]);

export function getGeneratedListDefinition(key) {
    return Object.prototype.hasOwnProperty.call(GENERATED_LIST_DEFINITIONS, key)
        ? GENERATED_LIST_DEFINITIONS[key]
        : null;
}

export function getGeneratedListItems(list) {
    return Array.isArray(list?.generated_list_items) ? list.generated_list_items : [];
}

export function getGeneratedListCount(list) {
    return getGeneratedListItems(list).length;
}

export function sortGeneratedItems(items = []) {
    const sectionOrder = (item) => (item?.is_anime === true ? 1 : 0);

    return [...items].sort((a, b) => {
        const sectionDiff = sectionOrder(a) - sectionOrder(b);
        if (sectionDiff !== 0) return sectionDiff;

        const rankA = Number(a?.rank);
        const rankB = Number(b?.rank);
        const safeRankA = Number.isFinite(rankA) && rankA > 0 ? rankA : 999999;
        const safeRankB = Number.isFinite(rankB) && rankB > 0 ? rankB : 999999;
        if (safeRankA !== safeRankB) return safeRankA - safeRankB;

        const titleDiff = String(a?.media_title || "").localeCompare(String(b?.media_title || ""));
        if (titleDiff !== 0) return titleDiff;

        return String(a?.media_id || "").localeCompare(String(b?.media_id || ""));
    });
}

export function groupGeneratedItems(items = []) {
    const sortedItems = sortGeneratedItems(items);

    return GENERATED_LIST_SECTIONS.map((section) => ({
        ...section,
        items: sortedItems.filter((item) => Boolean(item?.is_anime) === section.isAnime),
    }));
}

export function getGeneratedPreviewItems(list, limit = 3) {
    return sortGeneratedItems(getGeneratedListItems(list)).slice(0, Math.max(0, limit));
}
