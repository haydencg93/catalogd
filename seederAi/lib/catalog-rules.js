const CATALOG_MAX_TAGS = 25;
const CATALOG_OVERVIEW_MAX_WORDS = 110;

// Junk subjects that OpenLibrary adds to many records. They carry no taste signal.
const CATALOG_JUNK_TAGS = Object.freeze([
    "accessible book",
    "available in library",
    "books in library",
    "borrowable",
    "in library",
    "internet archive",
    "large type books",
    "lending library",
    "marc",
    "open library",
    "overdrive",
    "print disabled",
    "protected daisy",
    "reading level",
]);

const JUNK_TAG_SET = new Set(CATALOG_JUNK_TAGS);
const EMPTY_OVERVIEW_VALUES = new Set(["none", "no overview available", "no overview available."]);

function normalizeWhitespace(value) {
    return String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Turns a comma-separated tag string or an array of tags into clean raw tokens.
 */
function parseTagList(value) {
    if (Array.isArray(value)) {
        return value
            .map((item) => normalizeWhitespace(typeof item === "string" ? item : item?.name || ""))
            .filter(Boolean);
    }

    if (typeof value !== "string") return [];

    return value
        .split(",")
        .map((tag) => normalizeWhitespace(tag))
        .filter(Boolean);
}

/**
 * Cleans tags: trim, remove junk and empty values, de-duplicate (case-insensitive),
 * and keep at most CATALOG_MAX_TAGS in their original order.
 */
function cleanTagList(value) {
    const seen = new Set();
    const cleaned = [];

    for (const rawTag of parseTagList(value)) {
        const tag = normalizeWhitespace(rawTag);
        const key = tag.toLowerCase();

        if (!key || key === "none" || key === "null" || JUNK_TAG_SET.has(key) || seen.has(key)) {
            continue;
        }

        seen.add(key);
        cleaned.push(tag);

        if (cleaned.length >= CATALOG_MAX_TAGS) break;
    }

    return cleaned;
}

function cleanTags(value) {
    return cleanTagList(value).join(", ");
}

/**
 * Returns a clean, full overview or null when the text is empty or junk.
 */
function cleanOverview(value) {
    if (typeof value !== "string") return null;

    const text = normalizeWhitespace(value);

    if (!text || EMPTY_OVERVIEW_VALUES.has(text.toLowerCase())) return null;

    return text;
}

/**
 * Cuts an overview to the word limit that fits in the model input next to 25 tags.
 */
function trimOverviewForVector(value) {
    const text = cleanOverview(value);
    if (!text) return "";

    const words = text.split(" ");
    if (words.length <= CATALOG_OVERVIEW_MAX_WORDS) return text;

    return words.slice(0, CATALOG_OVERVIEW_MAX_WORDS).join(" ");
}

/**
 * Builds the only text that goes into the ML model: tags first, then a short English overview.
 * Characters and titles never go in. Returns "" when there are no usable tags.
 */
function buildCatalogVectorText({ tags, overview } = {}) {
    const tagText = cleanTags(tags);
    if (!tagText) return "";

    const overviewText = trimOverviewForVector(overview);
    return overviewText ? `${tagText}, ${overviewText}` : tagText;
}

module.exports = {
    CATALOG_MAX_TAGS,
    CATALOG_OVERVIEW_MAX_WORDS,
    CATALOG_JUNK_TAGS,
    parseTagList,
    cleanTagList,
    cleanTags,
    cleanOverview,
    trimOverviewForVector,
    buildCatalogVectorText,
};
