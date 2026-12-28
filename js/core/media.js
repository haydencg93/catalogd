// ==================================================
// OPEN LIBRARY UTILITIES
// ==================================================

export function normalizeOpenLibraryId(mediaId) {
    let value = decodeURIComponent(String(mediaId || "")).trim();

    if (!value) return "";

    try {
        if (value.startsWith("http://") || value.startsWith("https://")) {
            value = new URL(value).pathname;
        }
    } catch {
        return "";
    }

    if (/^OL\d+[A-Z]$/i.test(value)) {
        return `/works/${value}`;
    }

    if (/^\/?(works|books)\/OL\d+[A-Z]$/i.test(value)) {
        return value.startsWith("/") ? value : `/${value}`;
    }

    return value.startsWith("/") ? value : `/${value}`;
}

// ==================================================
// MEDIA CATEGORIES
// ==================================================

export const MEDIA_CATEGORIES = Object.freeze(["movie", "tv", "anime", "book", "album", "youtube"]);

export const MEDIA_CATEGORY_LABELS = Object.freeze({
    movie: "Movies",
    tv: "TV Shows",
    anime: "Anime",
    book: "Books",
    album: "Music Albums",
    youtube: "YouTube Videos",
});

export const MEDIA_FILTER_LABELS = Object.freeze({
    all: "All Media",
    ...MEDIA_CATEGORY_LABELS,
});

// These subtype identifiers are ONLY used for badges.

export const MEDIA_BADGE_LABELS = Object.freeze({
    movie: "Movie",
    tv: "TV",
    anime: "Anime",
    "anime-movie": "Anime (M)",
    "anime-tv": "Anime (TV)",
    book: "Book",
    album: "Album",
    youtube: "YouTube",
    game: "Video Game",
    art: "Art",
});

// ==================================================
// ANIME CLASSIFICATION
// ==================================================

export const ANIME_GENRE_ID = 16;

export const ANIME_ORIGIN_COUNTRY = "JP";

export const ANIME_LANGUAGE = "ja";

/**
 * true  = confirmed anime
 * false = confirmed non-anime
 * null  = insufficient metadata
 */
export function getAnimeClassification(item) {
    if (!item || typeof item !== "object") {
        return null;
    }

    const type = getStorageMediaType(item);

    if (
        [
            "book",
            "album",
            "youtube",
            "game",
            "art",
            "person",
            "author",
            "user",
            "collection",
        ].includes(type)
    ) {
        return false;
    }

    if (typeof item.is_anime === "boolean") {
        return item.is_anime;
    }

    const genres = Array.isArray(item.genres) ? item.genres : null;

    const genreIds = Array.isArray(item.genre_ids) ? item.genre_ids : null;

    if (!genres && !genreIds) {
        return null;
    }

    const isAnimation =
        (genres || []).some((genre) => Number(genre?.id) === ANIME_GENRE_ID) ||
        (genreIds || []).some((id) => Number(id) === ANIME_GENRE_ID);

    if (!isAnimation) {
        return false;
    }

    const originCountries = Array.isArray(item.origin_country) ? item.origin_country : [];

    const hasLanguage =
        typeof item.original_language === "string" && item.original_language.trim().length > 0;

    const hasOrigin = originCountries.length > 0;

    if (!hasLanguage && !hasOrigin) {
        return null;
    }

    return originCountries.includes(ANIME_ORIGIN_COUNTRY) || item.original_language === ANIME_LANGUAGE;
}

// ==================================================
// TMDB ANIME CLASSIFICATION LOOKUP
// ==================================================
const animeLookupCache = new Map();
const ANIME_STORAGE_PREFIX = "catalogd:anime-classification:v1:";
const ANIME_STORAGE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Keep confirmed results across pages so old rows do not trigger a new TMDB lookup every time.
function readStoredAnimeClassification(key) {
    try {
        const raw = globalThis.localStorage?.getItem(`${ANIME_STORAGE_PREFIX}${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
            typeof parsed?.value !== "boolean" ||
            typeof parsed?.savedAt !== "number" ||
            Date.now() - parsed.savedAt > ANIME_STORAGE_TTL_MS
        ) {
            globalThis.localStorage?.removeItem(`${ANIME_STORAGE_PREFIX}${key}`);
            return null;
        }
        return parsed.value;
    } catch {
        return null;
    }
}

function storeAnimeClassification(key, value) {
    try {
        globalThis.localStorage?.setItem(
            `${ANIME_STORAGE_PREFIX}${key}`,
            JSON.stringify({ value, savedAt: Date.now() }),
        );
    } catch {
        // Storage may be blocked or full. The in-memory cache still works.
    }
}

async function fetchAnimeClassification(proxyUrl, mediaType, mediaId) {
    const maxAttempts = 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            const response = await fetch(
                `${proxyUrl}/api/tmdb/${mediaType}/${encodeURIComponent(mediaId)}`,
            );

            if (!response.ok) {
                const retryable = response.status === 429 || response.status >= 500;
                if (retryable && attempt < maxAttempts - 1) {
                    await new Promise((resolve) => setTimeout(resolve, 250));
                    continue;
                }
                return null;
            }

            const data = await response.json();

            if (data.success === false) return null;

            return getAnimeClassification({
                ...data,
                media_type: mediaType,
            });
        } catch (error) {
            if (attempt < maxAttempts - 1) {
                await new Promise((resolve) => setTimeout(resolve, 250));
                continue;
            }
            console.warn("Anime classification failed:", mediaType, mediaId, error);
            return null;
        }
    }

    return null;
}

export async function resolveAnimeClassification(proxyUrl, mediaType, mediaId) {
    if (!["movie", "tv"].includes(mediaType)) {
        return false;
    }

    if (!/^[1-9]\d*$/.test(String(mediaId))) {
        return null;
    }

    const key = `${proxyUrl}_${mediaType}_${mediaId}`;

    if (animeLookupCache.has(key)) {
        return animeLookupCache.get(key);
    }

    const stored = readStoredAnimeClassification(key);
    if (stored !== null) {
        animeLookupCache.set(key, Promise.resolve(stored));
        return stored;
    }

    const pending = fetchAnimeClassification(proxyUrl, mediaType, mediaId).then((result) => {
        // Allow unsuccessful lookups to be retried.
        if (result === null) {
            animeLookupCache.delete(key);
        } else {
            storeAnimeClassification(key, result);
        }
        return result;
    });

    animeLookupCache.set(key, pending);
    return pending;
}

export async function classifyTMDBItems(items, proxyUrl, fallbackType = "") {
    const output = [];
    const batchSize = 8;

    for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);

        const classified = await Promise.all(
            batch.map(async (item) => {
                const mediaType = item.media_type || fallbackType || item.type;

                if (!["movie", "tv"].includes(mediaType)) {
                    return item;
                }

                let classification = getAnimeClassification({
                    ...item,
                    media_type: mediaType,
                });

                const isAnimation =
                    (item.genre_ids || []).some((id) => Number(id) === ANIME_GENRE_ID) ||
                    (item.genres || []).some((genre) => Number(genre.id) === ANIME_GENRE_ID);

                // Search results may omit origin-country data.
                if (
                    classification === null ||
                    (typeof item.is_anime !== "boolean" &&
                        classification === false &&
                        isAnimation &&
                        !Array.isArray(item.origin_country))
                ) {
                    classification = await resolveAnimeClassification(
                        proxyUrl,
                        mediaType,
                        item.media_id ?? item.id,
                    );
                }

                return {
                    ...item,
                    media_type: mediaType,
                    is_anime: classification,
                };
            }),
        );

        output.push(...classified);
    }

    return output;
}

/**
 * Boolean helper for existing Picker functionality.
 */
export function isAnime(item) {
    return getAnimeClassification(item) === true;
}

// ==================================================
// STORAGE TYPE AND MEDIA CATEGORY
// ==================================================

/**
 * The original storage/API type.
 * Anime titles remain movie or tv internally.
 */
export function getStorageMediaType(item) {
    if (typeof item === "string") {
        return item;
    }

    return item?.media_type || item?.type || "";
}

/**
 * The actual user-facing media category.
 * Both forms of anime return 'anime'.
 */
export function getMediaCategory(item) {
    const type = getStorageMediaType(item);

    if (["movie", "tv"].includes(type)) {
        const classification = getAnimeClassification(item);

        if (classification === true) {
            return "anime";
        }

        if (classification === null) {
            return null;
        }
    }

    return type;
}

// ==================================================
// BADGE DISPLAY TYPE
// ==================================================

/**
 * ONLY use this function to determine badge labels
 * and badge CSS classes.
 *
 * Do not use it for filtering, storage,
 * recommendations or favorites categories.
 */
export function getDisplayMediaType(item) {
    const type = getStorageMediaType(item);

    if (["movie", "tv"].includes(type) && getAnimeClassification(item) === true) {
        return `anime-${type}`;
    }

    // Preserve the original media badge when
    // Anime classification is unavailable.
    return type;
}

// ==================================================
// MEDIA FILTERING
// ==================================================

export function matchesMediaFilter(item, filter = "all", { includeAnimeInBaseTypes = false } = {}) {
    if (!item) return false;

    if (!filter || filter === "all") {
        return true;
    }

    // Only actual media categories are valid filters.
    if (!MEDIA_CATEGORIES.includes(filter)) {
        return false;
    }

    const type = getStorageMediaType(item);

    if (includeAnimeInBaseTypes && ["movie", "tv"].includes(filter)) {
        return type === filter;
    }

    return getMediaCategory(item) === filter;
}

export function filterMediaItems(items, filter = "all", options = {}) {
    if (!Array.isArray(items)) {
        return [];
    }

    return items.filter((item) => matchesMediaFilter(item, filter, options));
}

// ==================================================
// SUPABASE FILTERING
// ==================================================

export function applyMediaFilter(query, filter = "all", { includeAnimeInBaseTypes = false } = {}) {
    switch (filter) {
        case "all":
        case "":
            return query;

        case "anime":
            return query.in("media_type", ["movie", "tv"]).eq("is_anime", true);

        case "movie":
        case "tv":
            query = query.eq("media_type", filter);

            if (!includeAnimeInBaseTypes) {
                query = query.eq("is_anime", false);
            }

            return query;

        default:
            if (!MEDIA_CATEGORIES.includes(filter)) {
                throw new Error(`Unsupported media filter: ${filter}`);
            }

            return query.eq("media_type", filter);
    }
}

// ==================================================
// MEDIA BADGES
// ==================================================

export function getMediaBadgeLabel(item) {
    const displayType = getDisplayMediaType(item);

    return MEDIA_BADGE_LABELS[displayType] || "Media";
}

export function getMediaBadgeClass(item) {
    const displayType = getDisplayMediaType(item);

    if (!Object.prototype.hasOwnProperty.call(MEDIA_BADGE_LABELS, displayType)) {
        return "badge";
    }

    return `badge badge-${displayType}`;
}

export function renderMediaBadge(item) {
    return `<span class="${getMediaBadgeClass(item)}">${getMediaBadgeLabel(item)}</span>`;
}

// ==================================================
// FAVORITES
// ==================================================

export const MAX_FAVORITES_PER_CATEGORY = 5;

export function createEmptyFavorites() {
    const favorites = Object.fromEntries(MEDIA_CATEGORIES.map((category) => [category, []]));

    favorites.all = [];

    return favorites;
}

export function buildTopAllFavorites(favorites) {
    return MEDIA_CATEGORIES.map((category) => favorites?.[category]?.[0]).filter(Boolean);
}

export function normalizeFavorites(favorites) {
    const normalized = createEmptyFavorites();

    for (const category of MEDIA_CATEGORIES) {
        normalized[category] = Array.isArray(favorites?.[category]) ? [...favorites[category]] : [];
    }

    // Remove confirmed anime from regular favorites.
    // classifyFavorites() handles moving confirmed legacy anime into Anime.

    normalized.movie = normalized.movie.filter((item) => getAnimeClassification(item) !== true);

    normalized.tv = normalized.tv.filter((item) => getAnimeClassification(item) !== true);

    normalized.all = buildTopAllFavorites(normalized);

    return normalized;
}

export async function classifyFavorites(favorites, proxyUrl) {
    const normalized = normalizeFavorites(favorites);

    const classifyBucket = async (items) => {
        const needsLookup = items.some(
            (item) =>
                ["movie", "tv"].includes(getStorageMediaType(item)) &&
                typeof item.is_anime !== "boolean",
        );

        if (!needsLookup) return items;

        return classifyTMDBItems(
            items.map((item) => {
                const type = getStorageMediaType(item);

                return ["movie", "tv"].includes(type)
                    ? { ...item, media_type: type }
                    : item;
            }),
            proxyUrl,
        );
    };

    const movieItems = await classifyBucket(normalized.movie);
    const tvItems = await classifyBucket(normalized.tv);
    const animeItems = await classifyBucket(normalized.anime);
    const next = createEmptyFavorites();
    next.book = normalized.book;
    next.album = normalized.album;
    next.youtube = normalized.youtube;

    [...movieItems, ...tvItems, ...animeItems].forEach((item) => {
        const storageType = getStorageMediaType(item);
        const classification = getAnimeClassification(item);

        if (classification === true) {
            next.anime.push({ ...item, is_anime: true });
        } else if (["movie", "tv"].includes(storageType)) {
            next[storageType].push(item);
        } else if (storageType && storageType !== "anime") {
            next[storageType]?.push(item);
        } else {
            next.anime.push(item);
        }
    });

    next.all = buildTopAllFavorites(next);

    return next;
}
