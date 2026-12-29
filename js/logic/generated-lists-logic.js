// Keep these definitions in sync with generatedListsWorker/logic.js.
export const GENERATED_LIST_DEFINITIONS = Object.freeze({
    "new-seasons": Object.freeze({
        key: "new-seasons",
        name: "New Seasons to Watch",
        description:
            "TV and anime shows you follow with seasons you have not watched yet, or new episodes releasing in the next year. Updates automatically.",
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

export function getLocalDateOnly(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function formatReleaseDate(dateOnly) {
    const date = new Date(`${dateOnly}T00:00:00`);
    if (Number.isNaN(date.getTime())) return dateOnly;
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// Released seasons use the season name. Upcoming seasons add the release date,
// and returning seasons say "returns" instead of "premieres".
export function formatGeneratedSeasonSubtext(item, today = getLocalDateOnly()) {
    const fallback = item?.season_number ? `Season ${item.season_number}` : "New season";
    const seasonName = item?.season_name || fallback;
    const airDate = /^(\d{4}-\d{2}-\d{2})/.exec(String(item?.season_air_date || "").trim())?.[1];

    if (!airDate || !today || airDate <= today) return seasonName;

    const releaseLabel = item?.is_returning === true ? "returns" : "premieres";
    return `${seasonName} - ${releaseLabel} ${formatReleaseDate(airDate)}`;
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

        const mediaDiff = String(a?.media_id || "").localeCompare(String(b?.media_id || ""));
        if (mediaDiff !== 0) return mediaDiff;

        const seasonA = Number(a?.season_number);
        const seasonB = Number(b?.season_number);
        const safeSeasonA = Number.isFinite(seasonA) ? seasonA : 0;
        const safeSeasonB = Number.isFinite(seasonB) ? seasonB : 0;
        return safeSeasonA - safeSeasonB;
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
