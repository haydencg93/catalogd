const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const DEFAULT_DELAY_MS = 120;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Small TMDB client with paced requests, retries on 429/5xx, and English metadata.
 * A 404 returns { notFound: true } so callers can skip deleted titles.
 */
function createTmdbClient({ token, delayMs = DEFAULT_DELAY_MS } = {}) {
    if (!token) {
        throw new Error(
            "Missing TMDB_TOKEN. Add it to misc/.env for local runs or to GitHub secrets for workflows.",
        );
    }

    let lastRequestAt = 0;

    async function waitForTurn() {
        const wait = delayMs - (Date.now() - lastRequestAt);
        if (wait > 0) await sleep(wait);
        lastRequestAt = Date.now();
    }

    async function requestJson(url, { maxAttempts = 4 } = {}) {
        let lastError = null;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            await waitForTurn();

            let response;
            try {
                response = await fetch(url, {
                    headers: {
                        accept: "application/json",
                        Authorization: `Bearer ${token}`,
                    },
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

            if (response.ok) {
                return { notFound: false, data: await response.json() };
            }

            const retryable = response.status === 429 || response.status >= 500;
            const bodyText = await response.text().catch(() => "");

            if (!retryable) {
                throw new Error(
                    `TMDB request failed with ${response.status} for ${url}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`,
                );
            }

            lastError = new Error(`TMDB request failed with ${response.status} for ${url}`);
            if (attempt === maxAttempts) break;

            const retryAfterSeconds = Number(response.headers.get("retry-after"));
            const waitMs =
                Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
                    ? Math.min(30000, retryAfterSeconds * 1000)
                    : Math.min(10000, 500 * 2 ** (attempt - 1));
            await sleep(waitMs);
        }

        throw lastError || new Error(`TMDB request failed for ${url}`);
    }

    /**
     * Movie: language=en-US, append keywords + credits.
     * TV: language=en-US, append keywords + aggregate_credits.
     * Returns null for a deleted title (404).
     */
    async function getCatalogDetails(mediaType, id) {
        if (!["movie", "tv"].includes(mediaType)) {
            throw new Error(`Unsupported TMDB media type: ${mediaType}`);
        }

        const append = mediaType === "tv" ? "keywords,aggregate_credits" : "keywords,credits";
        const url = `${TMDB_BASE_URL}/${mediaType}/${encodeURIComponent(id)}?language=en-US&append_to_response=${append}`;
        const result = await requestJson(url);

        if (result.notFound) return null;

        const data = result.data;
        if (!data || data.success === false || !data.id) return null;

        return data;
    }

    async function getCredits(mediaType, id) {
        if (!["movie", "tv"].includes(mediaType)) {
            throw new Error(`Unsupported TMDB media type: ${mediaType}`);
        }

        const endpoint = mediaType === "tv" ? "aggregate_credits" : "credits";
        const url = `${TMDB_BASE_URL}/${mediaType}/${encodeURIComponent(id)}/${endpoint}?language=en-US`;
        const result = await requestJson(url);

        if (result.notFound) return null;
        return result.data || null;
    }

    return { requestJson, getCatalogDetails, getCredits };
}

module.exports = { createTmdbClient, TMDB_BASE_URL, DEFAULT_DELAY_MS };
