const OPEN_LIBRARY_SEARCH_URL = "https://openlibrary.org/search.json";
const OPEN_LIBRARY_BASE_URL = "https://openlibrary.org";
const OPEN_LIBRARY_DELAY_MS = 300;
const OPEN_LIBRARY_HEADERS = {
    accept: "application/json",
    "User-Agent": "CatalogdSeeder/1.0 (https://github.com/haydencg93/catalogd)",
};

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

let lastRequestAt = 0;

async function paceOpenLibrary() {
    const wait = OPEN_LIBRARY_DELAY_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
}

/**
 * Fetches OpenLibrary JSON with pacing and retries. A 404 returns { notFound: true }.
 * HTTP 200 responses with a "detail" message (for example "Search is temporarily
 * unavailable") and 429/5xx responses are retried.
 */
async function fetchOpenLibraryJson(url, { maxAttempts = 4 } = {}) {
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await paceOpenLibrary();

        let response;
        try {
            response = await fetch(url, {
                headers: OPEN_LIBRARY_HEADERS,
                signal: AbortSignal.timeout(30000),
            });
        } catch (error) {
            lastError = error;
            if (attempt === maxAttempts) break;
            await sleep(500 * attempt);
            continue;
        }

        if (response.status === 404) {
            await response.text().catch(() => "");
            return { notFound: true, data: null };
        }

        const text = await response.text().catch(() => "");
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = null;
        }

        if (response.ok && data && !data.detail) {
            return { notFound: false, data };
        }

        const retryable = response.ok || response.status === 429 || response.status >= 500;
        const detail =
            data?.detail && typeof data.detail === "string"
                ? `: ${data.detail}`
                : data?.detail
                  ? `: ${JSON.stringify(data.detail).slice(0, 200)}`
                  : "";

        lastError = new Error(
            `OpenLibrary request failed with ${response.status} for ${url}${detail}`,
        );

        if (!retryable || attempt === maxAttempts) break;
        await sleep(Math.min(5000, 500 * 2 ** (attempt - 1)));
    }

    throw lastError || new Error(`OpenLibrary request failed for ${url}`);
}

/**
 * Returns an OpenLibrary work JSON, or null when the work does not exist (404).
 */
async function fetchOpenLibraryWork(workKey) {
    const { notFound, data } = await fetchOpenLibraryJson(
        `${OPEN_LIBRARY_BASE_URL}${workKey}.json`,
    );

    if (notFound || !data) return null;
    if (data.error && !data.title) return null;

    return data;
}

module.exports = {
    OPEN_LIBRARY_SEARCH_URL,
    OPEN_LIBRARY_BASE_URL,
    OPEN_LIBRARY_DELAY_MS,
    OPEN_LIBRARY_HEADERS,
    fetchOpenLibraryJson,
    fetchOpenLibraryWork,
};
