const { TMDB_BASE_URL } = require("./tmdb-client");
const { workKeyToUniversalId } = require("./catalog-media");
const {
    OPEN_LIBRARY_SEARCH_URL,
    fetchOpenLibraryJson,
    fetchOpenLibraryWork,
} = require("./openlibrary-client");

const TMDB_PAGE_SIZE = 20;
const TMDB_MAX_PAGE = 500;
const MAX_VOTE_SEGMENTS = 50;

const OPEN_LIBRARY_PAGE_SIZE = 100;
const OPEN_LIBRARY_MAX_PAGE = 500;
const OPEN_LIBRARY_FIELDS =
    "key,title,first_publish_year,ratings_count,ratings_average,readinglog_count,already_read_count,want_to_read_count,edition_count";

// OpenLibrary rejects language-only searches ("Search is temporarily unavailable"), so
// English books are gathered from a union of broad subject queries. Reading-log lists are
// merged by readinglog_count. Rating lists are merged round-robin by rank (first pick of
// each subject, then the second, and so on) because OpenLibrary's sort=rating uses a
// weighted score that search results do not expose.
const BOOK_SUBJECTS = [
    "fiction",
    "nonfiction",
    "biography",
    "autobiography",
    "history",
    "science",
    "philosophy",
    "psychology",
    "business",
    "poetry",
    "drama",
    "fantasy",
    "romance",
    "mystery",
    "thriller",
    "horror",
    "adventure",
    "classics",
    "comics",
    "religion",
    "politics",
    "economics",
    "health",
    "cooking",
    "travel",
    "art",
    "music",
    "technology",
    "education",
    "reference",
    "juvenile",
    "suspense",
];

// TMDB anime = Animation genre (16) AND (original language ja OR origin country JP), which is
// the same rule as js/core/media.js. Each filter is a separate stream; the bucket merges them.
const ANIME_FILTERS = [
    { with_genres: "16", with_original_language: "ja" },
    { with_genres: "16", with_origin_country: "JP" },
];

// The vote floors are lower for TV and anime because TMDB does not have enough titles above
// the movie floors: only ~4.5k TV shows have 100+ votes and only ~1.8k anime have 50+ votes.
// Sorting is still by vote count or popularity, so the most voted/popular titles come first.
const SEED_BUCKETS = [
    {
        key: "anime_votes",
        label: "Anime (movie + TV) by vote count",
        kind: "tmdb",
        anime: true,
        sort: "votes",
        quota: 4000,
        voteFloor: 1,
    },
    {
        key: "anime_popularity",
        label: "Anime (movie + TV) by popularity",
        kind: "tmdb",
        anime: true,
        sort: "popularity",
        quota: 1000,
        voteFloor: 1,
    },
    {
        key: "movie_votes",
        label: "Movies by vote count",
        kind: "tmdb",
        anime: false,
        mediaType: "movie",
        sort: "votes",
        quota: 8000,
        voteFloor: 100,
    },
    {
        key: "movie_popularity",
        label: "Movies by popularity",
        kind: "tmdb",
        anime: false,
        mediaType: "movie",
        sort: "popularity",
        quota: 2000,
        voteFloor: 50,
    },
    {
        key: "tv_votes",
        label: "TV by vote count",
        kind: "tmdb",
        anime: false,
        mediaType: "tv",
        sort: "votes",
        quota: 8000,
        voteFloor: 10,
    },
    {
        key: "tv_popularity",
        label: "TV by popularity",
        kind: "tmdb",
        anime: false,
        mediaType: "tv",
        sort: "popularity",
        quota: 2000,
        voteFloor: 10,
    },
    {
        key: "book_readinglog",
        label: "Books by reading log",
        kind: "openlibrary",
        sort: "readinglog",
        quota: 6000,
        minRatings: 0,
    },
    {
        key: "book_rating",
        label: "Books by rating",
        kind: "openlibrary",
        sort: "rating",
        quota: 1500,
        minRatings: 5,
    },
];

/**
 * Ranked candidates are ordered by keyValue (high to low), then by id (low to high).
 * Positive means a comes before b.
 */
function compareRanked(a, b) {
    return a.keyValue - b.keyValue || b.id - a.id;
}

class MaxHeap {
    constructor(compare) {
        this.items = [];
        this.compare = compare;
    }

    get size() {
        return this.items.length;
    }

    push(value) {
        const items = this.items;
        items.push(value);
        let index = items.length - 1;

        while (index > 0) {
            const parent = (index - 1) >> 1;
            if (this.compare(items[index], items[parent]) <= 0) break;
            [items[index], items[parent]] = [items[parent], items[index]];
            index = parent;
        }
    }

    pop() {
        const items = this.items;
        if (items.length === 0) return undefined;

        const top = items[0];
        const last = items.pop();

        if (items.length > 0) {
            items[0] = last;
            let index = 0;

            while (true) {
                const left = index * 2 + 1;
                const right = left + 1;
                let best = index;

                if (left < items.length && this.compare(items[left], items[best]) > 0) best = left;
                if (right < items.length && this.compare(items[right], items[best]) > 0)
                    best = right;
                if (best === index) break;

                [items[index], items[best]] = [items[best], items[index]];
                index = best;
            }
        }

        return top;
    }
}

/**
 * Merges async iterators whose items have { keyValue, id } into one ranked iterator.
 * Each stream must already be sorted by compareRanked.
 */
async function* mergeRankedStreams(streams) {
    const heap = new MaxHeap((a, b) => compareRanked(a.item, b.item));

    for (const stream of streams) {
        const iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (!first.done) heap.push({ iterator, item: first.value });
    }

    while (heap.size > 0) {
        const top = heap.pop();
        yield top.item;

        const next = await top.iterator.next();
        if (!next.done) heap.push({ iterator: top.iterator, item: next.value });
    }
}

/**
 * Merges streams that are each ranked in their own order but have no shared numeric key.
 * It yields rank 1 from every stream, then rank 2 from every stream, and so on. Use it for
 * OpenLibrary sort=rating, whose weighted score is not exposed in search results.
 */
async function* mergeRoundRobinStreams(streams) {
    const active = streams.map((stream) => stream[Symbol.asyncIterator]());

    while (active.length > 0) {
        for (let index = 0; index < active.length;) {
            const next = await active[index].next();

            if (next.done) {
                active.splice(index, 1);
                continue;
            }

            yield next.value;
            index += 1;
        }
    }
}

async function* dedupeStream(stream, getId = (item) => item.id) {
    const seen = new Set();

    for await (const item of stream) {
        const id = getId(item);
        if (id == null || seen.has(id)) continue;
        seen.add(id);
        yield item;
    }
}

// ---------------------------------------------------------------------------
// TMDB discover streams
// ---------------------------------------------------------------------------

function buildDiscoverParams({ sort, voteFloor, animeFilter = null }) {
    const params = new URLSearchParams();
    params.set("include_adult", "false");
    params.set("language", "en-US");
    params.set("sort_by", `${sort === "votes" ? "vote_count" : "popularity"}.desc`);
    params.set("vote_count.gte", String(voteFloor));

    if (animeFilter) {
        for (const [key, value] of Object.entries(animeFilter)) params.set(key, value);
    }

    return params;
}

async function fetchDiscoverPage({ tmdb, mediaType, baseParams, page }) {
    const params = new URLSearchParams(baseParams);
    params.set("page", String(page));

    const url = `${TMDB_BASE_URL}/discover/${mediaType}?${params.toString()}`;
    const { data, notFound } = await tmdb.requestJson(url);

    if (notFound) return { results: [], totalPages: 0 };
    if (!data || data.success === false) {
        throw new Error(
            `TMDB discover failed for ${mediaType}: ${data?.status_message || "empty response"}`,
        );
    }

    return {
        results: Array.isArray(data.results) ? data.results : [],
        totalPages: Number(data.total_pages) || 0,
    };
}

function parseDiscoverItem(raw, sort, mediaType) {
    const id = Number(raw?.id);
    if (!Number.isFinite(id) || id <= 0) return null;

    const keyValue = Number(sort === "votes" ? raw.vote_count : raw.popularity);

    return {
        id,
        mediaType,
        keyValue: Number.isFinite(keyValue) ? keyValue : 0,
    };
}

/**
 * Paged discover stream for one media type and filter set, sorted by vote_count or popularity.
 * When TMDB's 500-page cap is reached, it continues deeper:
 * - vote lists: vote_count.lte segments (same order, ties skipped).
 * - popularity lists: year-band streams merged by popularity.
 */
async function* createTmdbDiscoverStream({ tmdb, mediaType, sort, voteFloor, animeFilter = null }) {
    const baseParams = buildDiscoverParams({ sort, voteFloor, animeFilter });
    const seenIds = new Set();
    let reachedCap = false;
    let lastPrimaryKeyValue = null;

    for (let page = 1; page <= TMDB_MAX_PAGE; page++) {
        const { results, totalPages } = await fetchDiscoverPage({
            tmdb,
            mediaType,
            baseParams,
            page,
        });

        if (results.length === 0) break;

        for (const raw of results) {
            const item = parseDiscoverItem(raw, sort, mediaType);
            if (!item || seenIds.has(item.id)) continue;

            seenIds.add(item.id);
            yield item;
            lastPrimaryKeyValue = item.keyValue;
        }

        if (results.length < TMDB_PAGE_SIZE) break;
        if (totalPages > 0 && page >= totalPages) break;

        if (page === TMDB_MAX_PAGE) reachedCap = totalPages > TMDB_MAX_PAGE;
    }

    if (!reachedCap) return;

    if (sort === "votes") {
        yield* voteDeepStream({
            tmdb,
            mediaType,
            baseParams,
            seenIds,
            startUpper: lastPrimaryKeyValue,
        });
    } else {
        yield* popularityDeepStream({ tmdb, mediaType, baseParams, seenIds });
    }
}

async function* voteDeepStream({ tmdb, mediaType, baseParams, seenIds, startUpper }) {
    let upper = startUpper;
    let segments = 0;

    while (Number.isFinite(upper) && segments < MAX_VOTE_SEGMENTS) {
        segments += 1;

        const segmentParams = new URLSearchParams(baseParams);
        segmentParams.set("vote_count.lte", String(upper));

        let lowest = null;
        let sawNew = false;

        for (let page = 1; page <= TMDB_MAX_PAGE; page++) {
            const { results, totalPages } = await fetchDiscoverPage({
                tmdb,
                mediaType,
                baseParams: segmentParams,
                page,
            });

            if (results.length === 0) break;

            for (const raw of results) {
                const item = parseDiscoverItem(raw, "votes", mediaType);
                if (!item) continue;

                lowest = item.keyValue;
                if (seenIds.has(item.id)) continue;

                seenIds.add(item.id);
                sawNew = true;
                yield item;
            }

            if (results.length < TMDB_PAGE_SIZE) break;
            if (totalPages > 0 && page >= totalPages) break;
        }

        // No new titles, or the boundary value did not move (too many ties): stop safely.
        if (!sawNew || lowest === null || lowest >= upper) return;

        upper = lowest;
    }
}

async function* createDiscoverPageStream({ tmdb, mediaType, baseParams, sort }) {
    for (let page = 1; page <= TMDB_MAX_PAGE; page++) {
        const { results, totalPages } = await fetchDiscoverPage({
            tmdb,
            mediaType,
            baseParams,
            page,
        });

        if (results.length === 0) break;

        for (const raw of results) {
            const item = parseDiscoverItem(raw, sort, mediaType);
            if (item) yield item;
        }

        if (results.length < TMDB_PAGE_SIZE) break;
        if (totalPages > 0 && page >= totalPages) break;
    }
}

async function* popularityDeepStream({ tmdb, mediaType, baseParams, seenIds }) {
    const endYear = new Date().getFullYear() + 1;
    const startYear = mediaType === "movie" ? 1870 : 1900;
    const dateField = mediaType === "movie" ? "primary_release_date" : "first_air_date";
    const streams = [];

    for (let year = startYear; year <= endYear; year++) {
        const bandParams = new URLSearchParams(baseParams);
        bandParams.set(`${dateField}.gte`, `${year}-01-01`);
        bandParams.set(`${dateField}.lte`, `${year}-12-31`);

        streams.push(
            createDiscoverPageStream({
                tmdb,
                mediaType,
                baseParams: bandParams,
                sort: "popularity",
            }),
        );
    }

    for await (const item of mergeRankedStreams(streams)) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        yield item;
    }
}

function createTmdbBucketStream(bucket, { tmdb }) {
    if (!bucket.anime) {
        return createTmdbDiscoverStream({
            tmdb,
            mediaType: bucket.mediaType,
            sort: bucket.sort,
            voteFloor: bucket.voteFloor,
        });
    }

    const streams = [];
    for (const mediaType of ["movie", "tv"]) {
        for (const animeFilter of ANIME_FILTERS) {
            streams.push(
                createTmdbDiscoverStream({
                    tmdb,
                    mediaType,
                    sort: bucket.sort,
                    voteFloor: bucket.voteFloor,
                    animeFilter,
                }),
            );
        }
    }

    // Dedupe by numeric ID because a movie and a TV show with the same TMDB ID share one row.
    return dedupeStream(mergeRankedStreams(streams));
}

// ---------------------------------------------------------------------------
// OpenLibrary streams
// ---------------------------------------------------------------------------

async function* createOpenLibrarySubjectStream({ subject, sort, minRatings }) {
    const queryParts = [`subject:${subject}`, "language:eng"];
    if (minRatings > 0) queryParts.push(`ratings_count:[${minRatings} TO 100000000]`);
    const query = queryParts.join(" ");

    for (let page = 1; page <= OPEN_LIBRARY_MAX_PAGE; page++) {
        const params = new URLSearchParams({
            q: query,
            sort,
            limit: String(OPEN_LIBRARY_PAGE_SIZE),
            page: String(page),
            fields: OPEN_LIBRARY_FIELDS,
        });

        const { data } = await fetchOpenLibraryJson(
            `${OPEN_LIBRARY_SEARCH_URL}?${params.toString()}`,
        );
        const docs = Array.isArray(data?.docs) ? data.docs : [];

        for (const doc of docs) yield doc;

        const numFound = Number(data?.numFound) || 0;
        if (docs.length === 0 || page * OPEN_LIBRARY_PAGE_SIZE >= numFound) break;
    }
}

async function* mapOpenLibraryDocs(stream, bucket) {
    for await (const doc of stream) {
        const rawKey = String(doc?.key || "").trim();
        const workKey = rawKey.startsWith("/") ? rawKey : `/${rawKey}`;
        const id = workKeyToUniversalId(workKey);
        if (id == null) continue;

        const ratingsCount = Number(doc?.ratings_count) || 0;
        if (bucket.minRatings > 0 && ratingsCount < bucket.minRatings) continue;

        const keyValue =
            bucket.sort === "rating"
                ? Number(doc?.ratings_average) || 0
                : Number(doc?.readinglog_count) || 0;

        yield { id, key: workKey, searchDoc: doc, keyValue };
    }
}

function createOpenLibraryBucketStream(bucket) {
    const streams = BOOK_SUBJECTS.map((subject) =>
        mapOpenLibraryDocs(
            createOpenLibrarySubjectStream({
                subject,
                sort: bucket.sort,
                minRatings: bucket.minRatings || 0,
            }),
            bucket,
        ),
    );

    // sort=readinglog is ordered by readinglog_count, so a heap merge is valid. sort=rating
    // is ordered by an OpenLibrary weighted score (not ratings_average), so those subject
    // lists are merged by rank position instead.
    const merged =
        bucket.sort === "rating" ? mergeRoundRobinStreams(streams) : mergeRankedStreams(streams);

    return dedupeStream(merged);
}

/**
 * Returns an async iterator of ranked candidates for a bucket.
 * TMDB items: { id, mediaType, keyValue }.
 * OpenLibrary items: { id, key, searchDoc, keyValue }.
 */
function createBucketCandidateStream(bucket, { tmdb }) {
    if (bucket.kind === "openlibrary") return createOpenLibraryBucketStream(bucket);
    return createTmdbBucketStream(bucket, { tmdb });
}

module.exports = {
    SEED_BUCKETS,
    BOOK_SUBJECTS,
    ANIME_FILTERS,
    MaxHeap,
    compareRanked,
    mergeRankedStreams,
    mergeRoundRobinStreams,
    dedupeStream,
    createTmdbDiscoverStream,
    createOpenLibrarySubjectStream,
    fetchOpenLibraryWork,
    createBucketCandidateStream,
};
