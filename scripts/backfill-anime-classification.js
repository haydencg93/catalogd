#!/usr/bin/env node
/**
 * Backfill missing is_anime values for TMDB movie and TV rows.
 *
 * This script is safe by default: it only reports what it would change.
 * Pass --apply to write changes to Supabase.
 *
 * Usage:
 *   node scripts/backfill-anime-classification.js
 *   node scripts/backfill-anime-classification.js --apply
 *   node scripts/backfill-anime-classification.js --tables=media_logs,user_watchlist --limit=100
 *
 * Optional flags:
 *   --apply             Write the confirmed true/false values to Supabase.
 *   --tables=a,b        Only process the listed tables.
 *   --limit=N           Stop after checking N rows across all tables.
 *   --delay=MS          Delay between API batches (default: 80).
 *
 * The script uses TMDB_TOKEN when set, otherwise it uses the public proxy
 * from config/config.json. It requires SUPABASE_SERVICE_ROLE_KEY in misc/.env.
 *
 * Rows in global_movies that change are marked is_embedded = false so the
 * embedding worker can refresh their Qdrant payloads. Run that worker after
 * applying changes if global_movies was updated.
 */

const path = require("node:path");

require("dotenv").config({ path: path.resolve(__dirname, "../misc/.env") });

const { createClient } = require("@supabase/supabase-js");
const config = require("../config/config.json");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const tablesArg = args.find((arg) => arg.startsWith("--tables="));
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const delayArg = args.find((arg) => arg.startsWith("--delay="));

const delayMs = Math.max(0, Number.parseInt(delayArg?.split("=")[1] ?? "80", 10) || 0);
const rowLimit = limitArg ? Math.max(1, Number.parseInt(limitArg.split("=")[1], 10) || 0) : 0;
const selectedTables = tablesArg
    ? new Set(
          tablesArg
              .split("=")[1]
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
      )
    : null;

const TABLE_CONFIGS = [
    {
        table: "media_logs",
        keyColumn: "id",
        mediaIdColumn: "media_id",
        mediaTypeColumn: "media_type",
    },
    {
        table: "media_status",
        keyColumn: "id",
        mediaIdColumn: "media_id",
        mediaTypeColumn: "media_type",
    },
    {
        table: "user_watchlist",
        keyColumn: "id",
        mediaIdColumn: "media_id",
        mediaTypeColumn: "media_type",
    },
    {
        table: "list_items",
        keyColumn: "id",
        mediaIdColumn: "media_id",
        mediaTypeColumn: "media_type",
    },
    {
        table: "user_fandoms",
        keyColumn: "id",
        mediaIdColumn: "media_id",
        mediaTypeColumn: "media_type",
    },
    {
        table: "global_movies",
        keyColumn: "tmdb_id",
        mediaIdColumn: "tmdb_id",
        mediaTypeColumn: "media_type",
        resetEmbedded: true,
    },
];

const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) {
    console.error("Missing SUPABASE_SERVICE_ROLE_KEY in misc/.env.");
    process.exit(1);
}

const supabase = createClient(config.supabase_url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
});

const tmdbToken = process.env.TMDB_TOKEN;
const proxyUrl = config.proxy_url;

function classifyTmdbDetails(data) {
    if (!data || !Array.isArray(data.genres)) return null;

    const isAnimation = data.genres.some((genre) => Number(genre?.id) === 16);
    if (!isAnimation) return false;

    const originCountries = Array.isArray(data.origin_country) ? data.origin_country : [];
    const hasOrigin = originCountries.length > 0;
    const hasLanguage =
        typeof data.original_language === "string" &&
        data.original_language.trim().length > 0;

    if (!hasOrigin && !hasLanguage) return null;

    return originCountries.includes("JP") || data.original_language === "ja";
}

async function fetchTmdbClassification(mediaType, mediaId, cache) {
    const numericId = String(mediaId);
    if (!/^[1-9]\d*$/.test(numericId)) return null;

    const key = `${mediaType}_${numericId}`;
    if (cache.has(key)) return cache.get(key);

    const request = (async () => {
        const attempts = 2;

        for (let attempt = 0; attempt < attempts; attempt++) {
            try {
                const url = tmdbToken
                    ? `https://api.themoviedb.org/3/${mediaType}/${numericId}`
                    : `${proxyUrl}/api/tmdb/${mediaType}/${encodeURIComponent(numericId)}`;
                const headers = tmdbToken
                    ? { Authorization: `Bearer ${tmdbToken}`, accept: "application/json" }
                    : { accept: "application/json" };

                const response = await fetch(url, { headers });
                if (!response.ok) {
                    const retryable = response.status === 429 || response.status >= 500;
                    if (retryable && attempt < attempts - 1) {
                        await new Promise((resolve) => setTimeout(resolve, 500));
                        continue;
                    }
                    return null;
                }

                const data = await response.json();
                if (!data || data.success === false) return null;
                return classifyTmdbDetails(data);
            } catch (error) {
                if (attempt < attempts - 1) {
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    continue;
                }
                console.warn(`Lookup failed for ${mediaType} ${numericId}: ${error.message}`);
                return null;
            }
        }

        return null;
    })();

    cache.set(key, request);
    return request;
}

async function runTable(tableConfig, sharedCache, state) {
    const {
        table,
        keyColumn,
        mediaIdColumn,
        mediaTypeColumn,
        resetEmbedded = false,
    } = tableConfig;
    const batchSize = 50;
    let lastKey = null;
    let tableCount = 0;
    const summary = { trueCount: 0, falseCount: 0, unresolved: 0, failedWrites: 0 };

    console.log(
        `\n[${table}] ${apply ? "Updating" : "Checking (dry run)"} rows with media_type movie/tv and is_anime IS NULL...`,
    );

    while (true) {
        if (rowLimit && state.processed >= rowLimit) break;

        let query = supabase
            .from(table)
            .select(`${keyColumn}, ${mediaIdColumn}, ${mediaTypeColumn}`)
            .is("is_anime", null)
            .in(mediaTypeColumn, ["movie", "tv"])
            .order(keyColumn, { ascending: true })
            .limit(batchSize);

        if (lastKey !== null) {
            query = query.gt(keyColumn, lastKey);
        }

        const { data: rows, error } = await query;
        if (error) {
            console.error(`[${table}] Query failed: ${error.message}`);
            return summary;
        }
        if (!rows || rows.length === 0) break;

        lastKey = rows[rows.length - 1][keyColumn];

        const checkedRows = [];
        const chunkSize = 8;

        for (let i = 0; i < rows.length; i += chunkSize) {
            if (rowLimit && state.processed >= rowLimit) break;

            const chunk = rows.slice(i, i + chunkSize);
            const chunkResults = await Promise.all(
                chunk.map(async (row) => {
                    const mediaId = row[mediaIdColumn];
                    const mediaType = row[mediaTypeColumn];
                    const value = await fetchTmdbClassification(mediaType, mediaId, sharedCache);
                    return { row, value };
                }),
            );

            for (const result of chunkResults) {
                checkedRows.push(result);
                state.processed += 1;
                tableCount += 1;
                if (result.value === true) summary.trueCount += 1;
                else if (result.value === false) summary.falseCount += 1;
                else summary.unresolved += 1;
                if (rowLimit && state.processed >= rowLimit) break;
            }

            if (delayMs && i + chunkSize < rows.length) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
            }
        }

        if (apply) {
            for (const value of [true, false]) {
                const keys = checkedRows
                    .filter((result) => result.value === value)
                    .map((result) => result.row[keyColumn]);
                if (keys.length === 0) continue;

                const payload = { is_anime: value };
                if (resetEmbedded) payload.is_embedded = false;

                const { error: updateError } = await supabase
                    .from(table)
                    .update(payload)
                    .in(keyColumn, keys);

                if (updateError) {
                    console.error(`[${table}] Update failed: ${updateError.message}`);
                    summary.failedWrites += keys.length;
                }
            }
        }

        if (rows.length < batchSize) break;
    }

    console.log(
        `[${table}] Checked ${tableCount}: ${summary.trueCount} anime, ${summary.falseCount} non-anime, ${summary.unresolved} unresolved` +
            (apply && summary.failedWrites ? `, ${summary.failedWrites} failed writes` : ""),
    );

    return summary;
}

async function main() {
    console.log(
        apply
            ? "Mode: APPLY (Supabase rows will be updated)"
            : "Mode: DRY RUN (no rows will be updated; pass --apply to write)",
    );

    if (!tmdbToken) {
        console.log(`TMDB source: public proxy (${proxyUrl})`);
    } else {
        console.log("TMDB source: TMDB API token from environment");
    }

    const tables = TABLE_CONFIGS.filter(
        (tableConfig) => !selectedTables || selectedTables.has(tableConfig.table),
    );

    if (selectedTables) {
        const known = new Set(TABLE_CONFIGS.map((tableConfig) => tableConfig.table));
        for (const name of selectedTables) {
            if (!known.has(name)) console.warn(`Ignoring unknown table: ${name}`);
        }
    }

    const sharedCache = new Map();
    const state = { processed: 0 };
    const totals = { trueCount: 0, falseCount: 0, unresolved: 0, failedWrites: 0 };

    for (const tableConfig of tables) {
        if (rowLimit && state.processed >= rowLimit) break;
        const summary = await runTable(tableConfig, sharedCache, state);
        totals.trueCount += summary.trueCount;
        totals.falseCount += summary.falseCount;
        totals.unresolved += summary.unresolved;
        totals.failedWrites += summary.failedWrites;
    }

    console.log(
        `\nDone. Checked ${state.processed} rows: ${totals.trueCount} anime, ${totals.falseCount} non-anime, ${totals.unresolved} unresolved.`,
    );
    if (!apply) {
        console.log("No changes were written. Re-run with --apply to save these results.");
    }
    if (apply && totals.failedWrites > 0) {
        process.exitCode = 1;
    }
}

main().catch((error) => {
    console.error("Backfill failed:", error);
    process.exit(1);
});
