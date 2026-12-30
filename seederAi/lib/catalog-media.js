const { cleanOverview, cleanTags } = require("./catalog-rules");

const ANIME_GENRE_ID = 16;
const ANIME_ORIGIN_COUNTRY = "JP";
const ANIME_LANGUAGE = "ja";
const MAX_CHARACTERS = 15;
const BOOK_ID_OFFSET = 100000000;

/**
 * Same rule as js/core/media.js getAnimeClassification, reduced to a boolean for seeding.
 * Anime = Animation genre (16) AND (origin country JP OR original language ja).
 */
function getAnimeClassification(details) {
    if (!details || typeof details !== "object") return false;

    const genres = Array.isArray(details.genres) ? details.genres : [];
    const genreIds = Array.isArray(details.genre_ids) ? details.genre_ids : [];
    const isAnimation =
        genres.some((genre) => Number(genre?.id) === ANIME_GENRE_ID) ||
        genreIds.some((id) => Number(id) === ANIME_GENRE_ID);

    if (!isAnimation) return false;

    const originCountries = Array.isArray(details.origin_country) ? details.origin_country : [];
    const hasLanguage =
        typeof details.original_language === "string" &&
        details.original_language.trim().length > 0;
    const hasOrigin = originCountries.length > 0;

    if (!hasLanguage && !hasOrigin) return false;

    return (
        originCountries.includes(ANIME_ORIGIN_COUNTRY) ||
        details.original_language === ANIME_LANGUAGE
    );
}

/**
 * Extracts up to 15 unique character names from a TMDB details payload.
 * Works with movie credits and TV aggregate_credits.
 */
function extractCharacterNames(mediaType, details) {
    const cast =
        mediaType === "tv"
            ? details?.aggregate_credits?.cast || details?.credits?.cast || []
            : details?.credits?.cast || [];

    if (!Array.isArray(cast)) return [];

    const seen = new Set();
    const names = [];

    for (const member of cast) {
        const raw =
            mediaType === "tv"
                ? (member?.roles?.[0]?.character ?? member?.character)
                : member?.character;
        const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
        const key = name.toLowerCase();

        if (!name || key === "none" || seen.has(key)) continue;

        seen.add(key);
        names.push(name);

        if (names.length >= MAX_CHARACTERS) break;
    }

    return names;
}

function extractCharacterString(mediaType, details) {
    return extractCharacterNames(mediaType, details).join(", ");
}

function extractKeywordNames(mediaType, details) {
    const list =
        mediaType === "tv" ? details?.keywords?.results || [] : details?.keywords?.keywords || [];

    if (!Array.isArray(list)) return [];

    return list.map((keyword) => keyword?.name || "");
}

/**
 * Builds the global_movies row fields for a TMDB movie or TV show.
 * Uses only English metadata (details fetched with language=en-US). When TMDB has no
 * English overview, overview is null.
 */
function buildTmdbCatalogFields(mediaType, details) {
    const genreNames = Array.isArray(details?.genres)
        ? details.genres.map((genre) => genre?.name || "")
        : [];
    const tags = cleanTags([...genreNames, ...extractKeywordNames(mediaType, details)]);
    const releaseDate = String(details?.release_date || details?.first_air_date || "");
    const yearMatch = /^(\d{4})/.exec(releaseDate);
    const rawTitle = details?.title || details?.name || "";
    const title = typeof rawTitle === "string" ? rawTitle.replace(/\s+/g, " ").trim() : "";
    const popularity = Number(details?.popularity);

    return {
        media_type: mediaType,
        title: title || null,
        release_year: yearMatch ? yearMatch[1] : null,
        popularity: Number.isFinite(popularity) ? popularity : 0,
        overview: cleanOverview(details?.overview),
        tags,
        characters: extractCharacterString(mediaType, details),
        is_anime: getAnimeClassification(details),
    };
}

function extractOpenLibraryDescription(work) {
    if (!work) return null;
    const description = work.description;
    const text = typeof description === "string" ? description : description?.value || "";
    return cleanOverview(text);
}

/**
 * "/works/OL12345W" -> 100012345 (the universal ID used by the site and Qdrant).
 */
function workKeyToUniversalId(key) {
    const match = /^\/?works\/OL(\d+)W\/?$/i.exec(String(key || "").trim());
    if (!match) return null;

    const number = Number.parseInt(match[1], 10);
    return Number.isFinite(number) ? number + BOOK_ID_OFFSET : null;
}

/**
 * 100012345 -> "/works/OL12345W"
 */
function universalIdToWorkKey(universalId) {
    const number = Number(universalId) - BOOK_ID_OFFSET;
    if (!Number.isFinite(number) || number <= 0) return null;

    return `/works/OL${number}W`;
}

/**
 * Builds the global_movies row fields for an OpenLibrary work.
 * searchDoc is an optional /search.json result (for first_publish_year).
 */
function buildBookCatalogFields(work, searchDoc = {}) {
    const subjectNames = Array.isArray(work?.subjects)
        ? work.subjects.map((subject) =>
              typeof subject === "string" ? subject : subject?.name || "",
          )
        : [];
    const tags = cleanTags(subjectNames);
    const searchYear = Number(searchDoc?.first_publish_year);
    const workYearMatch = /^(\d{4})/.exec(String(work?.first_publish_date || ""));
    const releaseYear =
        Number.isFinite(searchYear) && searchYear > 0
            ? String(searchYear)
            : workYearMatch
              ? workYearMatch[1]
              : null;
    const rawTitle = work?.title || searchDoc?.title || "";
    const title = typeof rawTitle === "string" ? rawTitle.replace(/\s+/g, " ").trim() : "";

    return {
        media_type: "book",
        title: title || null,
        release_year: releaseYear,
        popularity: 0,
        overview: extractOpenLibraryDescription(work),
        tags,
        characters: null,
        is_anime: false,
    };
}

module.exports = {
    ANIME_GENRE_ID,
    ANIME_ORIGIN_COUNTRY,
    ANIME_LANGUAGE,
    MAX_CHARACTERS,
    BOOK_ID_OFFSET,
    getAnimeClassification,
    extractCharacterNames,
    extractCharacterString,
    buildTmdbCatalogFields,
    extractOpenLibraryDescription,
    workKeyToUniversalId,
    universalIdToWorkKey,
    buildBookCatalogFields,
};
