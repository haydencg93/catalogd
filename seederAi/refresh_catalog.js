#!/usr/bin/env node
/**
 * Refresh existing global_movies rows so every row follows the new catalog rules.
 *
 * - Movies/TV: TMDB details with language=en-US (tags up to 25, English overview or null,
 *   top 15 characters for Advanced Search, is_anime).
 * - Books: OpenLibrary work JSON (subjects up to 25, description, no characters).
 * - Any other media type: local tag/overview/characters cleanup only.
 *
 * Every refreshed row gets is_embedded = false so generate_embeddings.js writes it to
 * the movies_v2 Qdrant collection. Progress is saved in Supabase Storage bucket
 * "catalog-seeder" (refresh-catalog-state.json), so local runs and GitHub Actions
 * runs resume from the same row. No database schema changes are needed.
 *
 * Usage:
 *   node refresh_catalog.js
 *   node refresh_catalog.js --max-minutes=90
 *   node refresh_catalog.js --restart
 *   node refresh_catalog.js --help
 */

const path = require("node:path");

const { createClient } = require("@supabase/supabase-js");
const dotenv = require("dotenv");
const WebSocket = require("ws");
const config = require("../config/config.json");
const { cleanOverview, cleanTags } = require("./lib/catalog-rules");
const {
    buildBookCatalogFields,
    buildTmdbCatalogFields,
    universalIdToWorkKey,
} = require("./lib/catalog-media");
const { createTmdbClient } = require("./lib/tmdb-client");
const { createSeedStateStore } = require("./lib/seed-state");
const { fetchOpenLibraryWork } = require("./lib/openlibrary-client");

const STATE_FILE = "refresh-catalog-state.json";
const DEFAULT_STATE = {
    version: 1,
    lastId: 0,
    processed: 0,
    updated: 0,
    skipped: 0,
    done: false,
};
const DEFAULT_MAX_MINUTES = 120;
const SAVE_EVERY_ROWS = 10;
const TIME_MARGIN_MS = 2000;
const PAGE_SIZE = 50;

function printUsage() {
    console.log(`Usage: node refresh_catalog.js [options]

Refreshes existing global_movies rows from TMDB (movies/TV) and OpenLibrary (books)
to the current catalog rules, then marks them is_embedded = false for re-embedding.

Options:
  --max-minutes=N   Stop cleanly after N minutes and resume later (default: ${DEFAULT_MAX_MINUTES}, 0 = no limit)
  --restart         Ignore saved progress and start again from the first row
  --help            Show this help

Progress is stored in the Supabase Storage bucket "catalog-seeder" as
${STATE_FILE}. Run seederAi/sql/reset_embeddings.sql before this script so every row
is embedded again afterwards.`);
}

function parseMaxMinutes(value) {
    const text = String(value ?? "").trim();
    return text === "" ? NaN : Number(text);
}

function parseArgs(argv) {
    const options = {
        maxMinutes: DEFAULT_MAX_MINUTES,
        restart: false,
        help: false,
    };

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];

        if (arg === "--help" || arg === "-h") {
            options.help = true;
            continue;
        }

        if (arg === "--restart") {
            options.restart = true;
            continue;
        }

        if (arg.startsWith("--max-minutes=")) {
            options.maxMinutes = parseMaxMinutes(arg.slice("--max-minutes=".length));
        } else if (arg === "--max-minutes") {
            options.maxMinutes = parseMaxMinutes(argv[++index]);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }

        if (!Number.isFinite(options.maxMinutes) || options.maxMinutes < 0) {
            throw new Error("--max-minutes must be a number of 0 or more.");
        }
    }

    return options;
}

function rowLabel(row) {
    return `${row.media_type || "unknown"} ${row.tmdb_id}${row.title ? ` (${row.title})` : ""}`;
}

function cleanExistingCharacters(value) {
    return typeof value === "string" && value.trim().toLowerCase() === "none" ? "" : value;
}

async function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`[E] ${error.message}`);
        printUsage();
        process.exitCode = 1;
        return;
    }

    if (options.help) {
        printUsage();
        return;
    }

    dotenv.config({ path: path.resolve(__dirname, "../misc/.env") });

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
        console.error("[E] Missing SUPABASE_SERVICE_ROLE_KEY in misc/.env or GitHub secrets.");
        process.exitCode = 1;
        return;
    }

    const supabase = createClient(config.supabase_url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: { transport: WebSocket },
    });
    const store = createSeedStateStore(supabase);

    let state = options.restart
        ? { ...DEFAULT_STATE }
        : await store.load(STATE_FILE, DEFAULT_STATE);

    if (state.done && !options.restart) {
        console.log(
            `[S] Refresh is already complete (${state.processed} rows processed: ${state.updated} updated, ${state.skipped} skipped). Use --restart to run it again.`,
        );
        return;
    }

    if (options.restart) {
        console.log("[I] Restarting from the first global_movies row (--restart).");
    }

    let tmdb;
    try {
        tmdb = createTmdbClient({ token: process.env.TMDB_TOKEN });
    } catch (error) {
        console.error(`[E] ${error.message}`);
        process.exitCode = 1;
        return;
    }

    const startedAt = Date.now();
    const deadline =
        options.maxMinutes > 0
            ? startedAt + options.maxMinutes * 60 * 1000 - TIME_MARGIN_MS
            : Infinity;
    const timeUp = () => Date.now() >= deadline;

    let stopRequested = false;
    const requestStop = (signal) => {
        if (!stopRequested) {
            console.log(`\n[W] ${signal} received. Saving progress after the current row...`);
        }
        stopRequested = true;
    };
    process.on("SIGINT", () => requestStop("SIGINT"));
    process.on("SIGTERM", () => requestStop("SIGTERM"));

    let rowsSinceSave = 0;

    async function saveState() {
        await store.save(STATE_FILE, state);
        rowsSinceSave = 0;
    }

    function advance(row) {
        state.lastId = Number(row.id);
        state.processed += 1;
        rowsSinceSave += 1;
    }

    async function updateRow(row, payload, filterByMediaType) {
        let query = supabase.from("global_movies").update(payload).eq("tmdb_id", row.tmdb_id);
        if (filterByMediaType) {
            query = query.eq("media_type", row.media_type);
        }

        const { error } = await query;
        if (error) {
            throw new Error(`Supabase update failed for ${rowLabel(row)}: ${error.message}`);
        }
    }

    async function processRow(row) {
        const mediaType = String(row.media_type || "")
            .trim()
            .toLowerCase();

        if (mediaType === "movie" || mediaType === "tv") {
            const tmdbId = Number(row.tmdb_id);
            if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
                state.skipped += 1;
                advance(row);
                return;
            }

            const details = await tmdb.getCatalogDetails(mediaType, tmdbId);
            if (!details) {
                console.log(`[W] ${rowLabel(row)}: not found on TMDB. Cleaned existing fields.`);
                await updateRow(
                    row,
                    {
                        tags: cleanTags(row.tags),
                        overview: cleanOverview(row.overview),
                        characters: cleanExistingCharacters(row.characters),
                        is_embedded: false,
                    },
                    true,
                );
                state.skipped += 1;
                advance(row);
                return;
            }

            const fields = buildTmdbCatalogFields(mediaType, details);
            if (!fields.tags) {
                console.log(
                    `[W] ${rowLabel(row)}: TMDB has no usable tags. Kept cleaned existing tags.`,
                );
            }

            await updateRow(
                row,
                {
                    title: fields.title || row.title,
                    release_year: fields.release_year || row.release_year,
                    popularity: fields.popularity,
                    overview: fields.overview,
                    tags: fields.tags || cleanTags(row.tags),
                    characters: fields.characters,
                    is_anime: fields.is_anime,
                    is_embedded: false,
                },
                true,
            );
            state.updated += 1;
            advance(row);
            return;
        }

        if (mediaType === "book") {
            const workKey = universalIdToWorkKey(row.tmdb_id);
            const work = workKey ? await fetchOpenLibraryWork(workKey) : null;

            if (!work) {
                console.log(
                    `[W] ${rowLabel(row)}: ${workKey ? "not found on OpenLibrary" : "invalid OpenLibrary ID"}. Cleaned existing fields.`,
                );
                await updateRow(
                    row,
                    {
                        tags: cleanTags(row.tags),
                        overview: cleanOverview(row.overview),
                        characters: null,
                        is_embedded: false,
                    },
                    true,
                );
                state.skipped += 1;
                advance(row);
                return;
            }

            const fields = buildBookCatalogFields(work, {});
            if (!fields.tags) {
                console.log(
                    `[W] ${rowLabel(row)}: OpenLibrary has no usable subjects. Kept cleaned existing tags.`,
                );
            }

            await updateRow(
                row,
                {
                    title: fields.title || row.title,
                    release_year: fields.release_year || row.release_year,
                    overview: fields.overview,
                    tags: fields.tags || cleanTags(row.tags),
                    characters: null,
                    is_anime: false,
                    is_embedded: false,
                },
                true,
            );
            state.updated += 1;
            advance(row);
            return;
        }

        await updateRow(
            row,
            {
                tags: cleanTags(row.tags),
                overview: cleanOverview(row.overview),
                characters: cleanExistingCharacters(row.characters),
                is_embedded: false,
            },
            false,
        );
        state.updated += 1;
        advance(row);
    }

    console.log(
        `[I] Catalog refresh starting at row id > ${state.lastId} (processed: ${state.processed}, updated: ${state.updated}, skipped: ${state.skipped}).`,
    );

    let reachedEnd = false;

    try {
        await saveState();

        while (!stopRequested && !timeUp()) {
            const { data: rows, error } = await supabase
                .from("global_movies")
                .select(
                    "id, tmdb_id, title, media_type, release_year, popularity, overview, tags, characters, is_anime",
                )
                .gt("id", state.lastId)
                .order("id", { ascending: true })
                .limit(PAGE_SIZE);

            if (error) {
                throw new Error(`Could not read global_movies: ${error.message}`);
            }

            if (!rows || rows.length === 0) {
                reachedEnd = true;
                break;
            }

            let stoppedEarly = false;

            for (const row of rows) {
                if (stopRequested || timeUp()) {
                    stoppedEarly = true;
                    break;
                }

                await processRow(row);

                if (rowsSinceSave >= SAVE_EVERY_ROWS) {
                    await saveState();
                }

                if (state.processed % 25 === 0) {
                    console.log(
                        `[I] Processed ${state.processed} rows (last id ${state.lastId}): ${state.updated} updated, ${state.skipped} skipped.`,
                    );
                }
            }

            if (stoppedEarly) break;
        }

        if (reachedEnd) {
            state.done = true;
        }

        await saveState();
    } catch (error) {
        console.error(`[E] Catalog refresh stopped: ${error.message}`);
        try {
            await saveState();
        } catch (saveError) {
            console.error(`[E] Could not save progress: ${saveError.message}`);
        }
        process.exitCode = 1;
        return;
    }

    if (state.done) {
        console.log(
            `\n[S] Refresh complete. Processed ${state.processed} rows: ${state.updated} updated, ${state.skipped} skipped.`,
        );
        console.log(
            "[I] Every refreshed row has is_embedded = false. Run generate_embeddings.js (Nightly ML Embedding Worker) to write them to movies_v2.",
        );
    } else {
        console.log(
            `\n[I] Refresh paused at row id ${state.lastId}. Processed ${state.processed} rows so far: ${state.updated} updated, ${state.skipped} skipped.`,
        );
        console.log("[I] Run this workflow again to continue from the saved row.");
    }
}

main().catch((error) => {
    console.error("[E] Refresh failed:", error.message);
    process.exitCode = 1;
});
