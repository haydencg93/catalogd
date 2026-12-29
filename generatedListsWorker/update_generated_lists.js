const path = require("node:path");

require("dotenv").config({ path: path.resolve(__dirname, "../misc/.env") });

const { createClient } = require("@supabase/supabase-js");
if (!globalThis.WebSocket) {
    globalThis.WebSocket = require("ws");
}

const {
    LIST_DEFINITION,
    buildUserGeneratedItems,
    getReleasedSeasons,
    todayDateOnly,
} = require("./logic");

const PAGE_SIZE = 1000;
const WRITE_CHUNK_SIZE = 500;
const TMDB_CONCURRENCY = 4;
const TMDB_REQUEST_DELAY_MS = 80;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function chunkArray(items, size) {
    const chunks = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

function createSupabaseClient() {
    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
        throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
    }

    return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false },
    });
}

async function fetchAllRows(supabase, table, select, { orderColumn = "id", applyFilters } = {}) {
    const rows = [];

    for (let from = 0; ; from += PAGE_SIZE) {
        let query = supabase
            .from(table)
            .select(select)
            .order(orderColumn, { ascending: true })
            .range(from, from + PAGE_SIZE - 1);

        if (applyFilters) query = applyFilters(query);

        const { data, error } = await query;
        if (error) throw new Error(`Failed to read ${table}: ${error.message}`);

        rows.push(...(data || []));
        if (!data || data.length < PAGE_SIZE) break;
    }

    return rows;
}

async function fetchTmdbJson(url, tmdbToken) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(url, {
            headers: {
                Authorization: `Bearer ${tmdbToken}`,
                Accept: "application/json",
            },
        });

        if (response.ok) {
            const data = await response.json();
            if (data?.success !== false && data?.id) return data;
        }

        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt === 0) {
            await delay(500);
            continue;
        }

        throw new Error(`TMDB returned ${response.status}`);
    }
}

async function fetchShowDetails(mediaId, tmdbToken) {
    if (!/^[1-9]\d*$/.test(String(mediaId))) {
        throw new Error(`Invalid TMDB TV id: ${mediaId}`);
    }

    return fetchTmdbJson(
        `https://api.themoviedb.org/3/tv/${encodeURIComponent(mediaId)}?language=en-US`,
        tmdbToken,
    );
}

async function fetchSeasonDetails(mediaId, seasonNumber, tmdbToken) {
    if (!/^[1-9]\d*$/.test(String(mediaId))) {
        throw new Error(`Invalid TMDB TV id: ${mediaId}`);
    }

    const normalizedSeasonNumber = Number(seasonNumber);
    if (!Number.isInteger(normalizedSeasonNumber) || normalizedSeasonNumber <= 0) {
        throw new Error(`Invalid TMDB season number: ${seasonNumber}`);
    }

    return fetchTmdbJson(
        `https://api.themoviedb.org/3/tv/${encodeURIComponent(mediaId)}/season/${normalizedSeasonNumber}?language=en-US`,
        tmdbToken,
    );
}

// Season details are fetched for each released season so the worker knows
// when the last episode of that season aired and how many episodes have aired.
async function buildShowCache(mediaIds, tmdbToken, today = todayDateOnly()) {
    const showResults = new Map();
    const seasonLookupFailures = [];
    let nextIndex = 0;

    async function worker() {
        while (nextIndex < mediaIds.length) {
            const mediaId = mediaIds[nextIndex++];

            try {
                const details = await fetchShowDetails(mediaId, tmdbToken);
                const seasonDetails = new Map();

                for (const season of getReleasedSeasons(details, today)) {
                    const seasonNumber = Number(season.season_number);
                    try {
                        const data = await fetchSeasonDetails(mediaId, seasonNumber, tmdbToken);
                        seasonDetails.set(seasonNumber, data);
                    } catch (error) {
                        console.error(
                            `[TMDB] TV ${mediaId} season ${seasonNumber} failed: ${error.message}`,
                        );
                        seasonLookupFailures.push({ mediaId, seasonNumber });
                    }

                    await delay(TMDB_REQUEST_DELAY_MS);
                }

                showResults.set(mediaId, { ok: true, details, seasonDetails });
            } catch (error) {
                console.error(`[TMDB] TV ${mediaId} failed: ${error.message}`);
                showResults.set(mediaId, { ok: false, error: error.message });
            }

            await delay(TMDB_REQUEST_DELAY_MS);
        }
    }

    const workerCount = Math.min(TMDB_CONCURRENCY, mediaIds.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return { showResults, seasonLookupFailures };
}

function addToNestedList(map, outerKey, innerKey, value) {
    if (!map.has(outerKey)) map.set(outerKey, new Map());
    const inner = map.get(outerKey);
    if (!inner.has(innerKey)) inner.set(innerKey, []);
    inner.get(innerKey).push(value);
}

async function upsertLists(supabase, userIds, generatedAt) {
    const listIdByUser = new Map();
    const payload = userIds.map((userId) => ({
        user_id: userId,
        list_key: LIST_DEFINITION.key,
        name: LIST_DEFINITION.name,
        description: LIST_DEFINITION.description,
        is_public: false,
        generated_at: generatedAt,
    }));

    for (const chunk of chunkArray(payload, WRITE_CHUNK_SIZE)) {
        const { data, error } = await supabase
            .from("generated_lists")
            .upsert(chunk, { onConflict: "user_id,list_key" })
            .select("id, user_id");

        if (error) throw new Error(`Failed to upsert generated_lists: ${error.message}`);

        for (const row of data || []) {
            listIdByUser.set(row.user_id, row.id);
        }
    }

    return listIdByUser;
}

async function replaceUserItems(supabase, listId, desiredItems, existingItems) {
    const rows = desiredItems.map((item) => ({
        list_id: listId,
        media_id: item.media_id,
        media_type: "tv",
        is_anime: item.is_anime,
        media_title: item.media_title,
        image_url: item.image_url,
        season_number: item.season_number,
        season_name: item.season_name,
        season_air_date: item.season_air_date,
        is_returning: Boolean(item.is_returning),
        profile_rank: item.profile_rank,
        rank: item.rank,
    }));

    for (const chunk of chunkArray(rows, WRITE_CHUNK_SIZE)) {
        const { error } = await supabase
            .from("generated_list_items")
            .upsert(chunk, { onConflict: "list_id,media_id,media_type,season_number" });

        if (error) {
            throw new Error(`Failed to upsert items for list ${listId}: ${error.message}`);
        }
    }

    const itemKey = (item) => `${item.media_id}_${item.media_type}_${item.season_number}`;
    const desiredKeys = new Set(rows.map(itemKey));
    const staleIds = (existingItems || [])
        .filter((item) => !desiredKeys.has(itemKey(item)))
        .map((item) => item.id)
        .filter(Boolean);

    for (const chunk of chunkArray(staleIds, WRITE_CHUNK_SIZE)) {
        const { error } = await supabase.from("generated_list_items").delete().in("id", chunk);
        if (error) {
            throw new Error(`Failed to remove stale items for list ${listId}: ${error.message}`);
        }
    }
}

async function run() {
    const supabase = createSupabaseClient();
    const tmdbToken = process.env.TMDB_TOKEN;
    if (!tmdbToken) throw new Error("TMDB_TOKEN is required.");

    console.log("Checking data for generated lists...");

    const [
        profileRows,
        fandomRows,
        mediaLogRows,
        episodeLogRows,
        existingListRows,
        allExistingItemRows,
    ] = await Promise.all([
        fetchAllRows(supabase, "profiles", "id"),
        fetchAllRows(
            supabase,
            "user_fandoms",
            "id, user_id, media_id, media_type, title, image_url, is_anime, rank, created_at",
            { applyFilters: (query) => query.eq("media_type", "tv") },
        ),
        fetchAllRows(
            supabase,
            "media_logs",
            "id, user_id, media_id, media_type, season_number, episode_number, log_level, watched_on",
            { applyFilters: (query) => query.eq("media_type", "tv") },
        ),
        fetchAllRows(
            supabase,
            "episode_logs",
            "id, user_id, series_id, season_number, episode_number, watched_at",
        ),
        fetchAllRows(
            supabase,
            "generated_lists",
            "id, user_id, list_key, name, description, is_public, generated_at",
        ),
        fetchAllRows(
            supabase,
            "generated_list_items",
            "id, list_id, media_id, media_type, is_anime, media_title, image_url, season_number, season_name, season_air_date, is_returning, profile_rank, rank",
        ),
    ]);

    const followsByUser = new Map();
    for (const fandom of fandomRows) {
        if (!followsByUser.has(fandom.user_id)) followsByUser.set(fandom.user_id, []);
        followsByUser.get(fandom.user_id).push(fandom);
    }

    const logsByUser = new Map();
    for (const log of mediaLogRows) {
        addToNestedList(logsByUser, log.user_id, String(log.media_id), log);
    }

    const episodeLogsByUser = new Map();
    for (const log of episodeLogRows) {
        addToNestedList(episodeLogsByUser, log.user_id, String(log.series_id), log);
    }

    const existingListsByUser = new Map();
    for (const list of existingListRows) {
        if (list.list_key === LIST_DEFINITION.key) {
            existingListsByUser.set(list.user_id, list);
        }
    }

    const existingListIds = new Set(
        Array.from(existingListsByUser.values()).map((list) => list.id),
    );
    const existingItemsByList = new Map();
    for (const item of allExistingItemRows) {
        if (!existingListIds.has(item.list_id)) continue;
        if (!existingItemsByList.has(item.list_id)) existingItemsByList.set(item.list_id, []);
        existingItemsByList.get(item.list_id).push(item);
    }

    const userIds = Array.from(
        new Set([
            ...profileRows.map((row) => row.id),
            ...followsByUser.keys(),
            ...existingListsByUser.keys(),
        ]),
    ).sort();

    console.log(`Found ${userIds.length} user(s) and ${fandomRows.length} followed TV row(s).`);

    const uniqueMediaIds = Array.from(
        new Set(fandomRows.map((fandom) => String(fandom.media_id))),
    ).sort();
    console.log(`Refreshing TMDB details for ${uniqueMediaIds.length} show(s)...`);

    const today = todayDateOnly();
    const { showResults, seasonLookupFailures } = await buildShowCache(
        uniqueMediaIds,
        tmdbToken,
        today,
    );
    const failedShowIds = uniqueMediaIds.filter((mediaId) => !showResults.get(mediaId)?.ok);
    const failedLookupCount = failedShowIds.length + seasonLookupFailures.length;
    if (failedLookupCount > 0) {
        console.warn(
            `[TMDB] ${failedShowIds.length} of ${uniqueMediaIds.length} show lookup(s) and ${seasonLookupFailures.length} season lookup(s) failed; existing items are carried forward where possible.`,
        );
    }
    const generatedAt = new Date().toISOString();
    const listIdByUser = await upsertLists(supabase, userIds, generatedAt);

    let updatedUsers = 0;
    let failedUsers = 0;
    let totalItems = 0;

    for (const [index, userId] of userIds.entries()) {
        const listId = listIdByUser.get(userId);
        if (!listId) {
            failedUsers++;
            console.error(`[USER ${index + 1}/${userIds.length}] No list id for ${userId}`);
            continue;
        }

        try {
            const existingItems = existingItemsByList.get(listId) || [];
            const { items } = buildUserGeneratedItems({
                followedShows: followsByUser.get(userId) || [],
                showResults,
                logsByMediaId: logsByUser.get(userId) || new Map(),
                episodeLogsByMediaId: episodeLogsByUser.get(userId) || new Map(),
                existingItems,
                today,
            });

            await replaceUserItems(supabase, listId, items, existingItems);
            updatedUsers++;
            totalItems += items.length;

            if ((index + 1) % 25 === 0 || index === userIds.length - 1) {
                console.log(`[${index + 1}/${userIds.length}] processed users`);
            }
        } catch (error) {
            failedUsers++;
            console.error(`[USER ${index + 1}/${userIds.length}] failed: ${error.message}`);
        }
    }

    console.log(
        `Finished generated lists: ${updatedUsers} user(s) updated, ${totalItems} item(s), ${failedUsers} user failure(s), ${failedLookupCount} TMDB lookup failure(s).`,
    );

    if (failedUsers > 0 || failedLookupCount > 0) {
        process.exitCode = 1;
    }
}

if (require.main === module) {
    run().catch((error) => {
        console.error("[FATAL] Generated lists worker failed:", error);
        process.exitCode = 1;
    });
}

module.exports = { run, buildShowCache, fetchShowDetails, fetchSeasonDetails, replaceUserItems };
