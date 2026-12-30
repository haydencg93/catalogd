#!/usr/bin/env node
/**
 * One-time, resumable catalog seeder for the ML recommendations catalog.
 *
 * Targets:
 * - Movies (no anime): 8,000 by TMDB vote count + 2,000 by TMDB popularity.
 * - TV (no anime): 8,000 by TMDB vote count + 2,000 by TMDB popularity.
 * - Anime (movie + TV): 4,000 by TMDB vote count + 1,000 by TMDB popularity.
 * - Books (English): 6,000 by OpenLibrary reading log + 1,500 by OpenLibrary rating.
 *
 * Duplicate rule (per bucket): existing Supabase titles count toward the quota. If
 * duplicates are more than 75% of the quota, the bucket keeps pulling deeper until new
 * titles reach 50% of the quota.
 *
 * Each new row is inserted only after all fields are fetched, with is_embedded = false.
 * Progress is saved in the Supabase Storage bucket "catalog-seeder"
 * (seed-catalog-state.json), so local runs and GitHub Actions runs resume from the same
 * place. No database schema changes are needed.
 *
 * Usage:
 *   node seed_catalog.js
 *   node seed_catalog.js --max-minutes=120
 *   node seed_catalog.js --bucket=movie_votes --max-minutes=60
 *   node seed_catalog.js --limit=63 --max-minutes=30
 *   node seed_catalog.js --help
 */

const path = require("node:path");

const { createClient } = require("@supabase/supabase-js");
const dotenv = require("dotenv");
const WebSocket = require("ws");
const config = require("../config/config.json");
const { buildBookCatalogFields, buildTmdbCatalogFields } = require("./lib/catalog-media");
const { createTmdbClient } = require("./lib/tmdb-client");
const { createSeedStateStore } = require("./lib/seed-state");
const {
    SEED_BUCKETS,
    createBucketCandidateStream,
    fetchOpenLibraryWork,
} = require("./lib/rankings");

const STATE_FILE = "seed-catalog-state.json";
const DEFAULT_STATE = { version: 1, buckets: {} };
const DEFAULT_MAX_MINUTES = 120;
const SAVE_EVERY_HANDLED = 100;
const TIME_MARGIN_MS = 5000;
const CATALOG_PAGE_SIZE = 1000;

function printUsage() {
    console.log(`Usage: node seed_catalog.js [options]

Seeds the ML catalog buckets into global_movies (is_embedded = false). Progress is
stored in the Supabase Storage bucket "catalog-seeder" as ${STATE_FILE}.

Options:
  --max-minutes=N   Stop cleanly after N minutes and resume later (default: ${DEFAULT_MAX_MINUTES}, 0 = no limit)
  --limit=N         Test run: stop each bucket after N new titles are added (default: 0 = no limit).
                    Buckets stay open and saved progress counts toward the full seed.
  --bucket=<key>    Run only one bucket
  --help            Show this help

Buckets (run order):
${SEED_BUCKETS.map(
    (bucket) =>
        `  ${bucket.key.padEnd(18)} ${bucket.label} (quota ${bucket.quota}, floor ${bucket.voteFloor ?? bucket.minRatings ?? 0})`,
).join("\n")}`);
}

function parseNumberArg(value) {
    const text = String(value ?? "").trim();
    return text === "" ? NaN : Number(text);
}

function parseArgs(argv) {
    const options = { maxMinutes: DEFAULT_MAX_MINUTES, limit: 0, bucketKey: null, help: false };

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];

        if (arg === "--help" || arg === "-h") {
            options.help = true;
            continue;
        }

        if (arg.startsWith("--max-minutes=")) {
            options.maxMinutes = parseNumberArg(arg.slice("--max-minutes=".length));
        } else if (arg === "--max-minutes") {
            options.maxMinutes = parseNumberArg(argv[++index]);
        } else if (arg.startsWith("--limit=")) {
            options.limit = parseNumberArg(arg.slice("--limit=".length));
        } else if (arg === "--limit") {
            options.limit = parseNumberArg(argv[++index]);
        } else if (arg.startsWith("--bucket=")) {
            options.bucketKey = arg.slice("--bucket=".length).trim();
        } else if (arg === "--bucket") {
            options.bucketKey = String(argv[++index] ?? "").trim();
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    if (!Number.isFinite(options.maxMinutes) || options.maxMinutes < 0) {
        throw new Error("--max-minutes must be a number of 0 or more.");
    }

    if (!Number.isInteger(options.limit) || options.limit < 0) {
        throw new Error("--limit must be a whole number of 0 or more.");
    }

    if (options.bucketKey !== null && options.bucketKey.length === 0) {
        throw new Error("--bucket needs a bucket key.");
    }

    return options;
}

function loadRuntimeState(savedState) {
    const buckets = {};

    for (const bucket of SEED_BUCKETS) {
        const saved = savedState?.buckets?.[bucket.key] || {};

        buckets[bucket.key] = {
            handled: new Set(
                Array.isArray(saved.handled)
                    ? saved.handled.map(Number).filter(Number.isFinite)
                    : [],
            ),
            accounted: Number(saved.accounted) || 0,
            duplicates: Number(saved.duplicates) || 0,
            newAdded: Number(saved.newAdded) || 0,
            skipped: Number(saved.skipped) || 0,
            topUp: saved.topUp === true,
            done: saved.done === true,
            exhausted: saved.exhausted === true,
        };
    }

    return buckets;
}

function serializeState(buckets) {
    const serialized = {};

    for (const bucket of SEED_BUCKETS) {
        const state = buckets[bucket.key];
        serialized[bucket.key] = {
            handled: Array.from(state.handled),
            accounted: state.accounted,
            duplicates: state.duplicates,
            newAdded: state.newAdded,
            skipped: state.skipped,
            topUp: state.topUp,
            done: state.done,
            exhausted: state.exhausted,
        };
    }

    return { version: 1, buckets: serialized };
}

async function loadCatalogMap(supabase) {
    const map = new Map();
    let from = 0;

    while (true) {
        const { data, error } = await supabase
            .from("global_movies")
            .select("tmdb_id, media_type, is_anime")
            .order("tmdb_id", { ascending: true })
            .range(from, from + CATALOG_PAGE_SIZE - 1);

        if (error) {
            throw new Error(`Could not load global_movies: ${error.message}`);
        }

        if (!data || data.length === 0) break;

        for (const row of data) {
            map.set(Number(row.tmdb_id), {
                media_type: String(row.media_type || "").toLowerCase(),
                is_anime: row.is_anime === true,
            });
        }

        if (data.length < CATALOG_PAGE_SIZE) break;
        from += CATALOG_PAGE_SIZE;
    }

    return map;
}

async function insertCatalogRow(supabase, row) {
    const { data, error } = await supabase
        .from("global_movies")
        .upsert(row, { onConflict: "tmdb_id", ignoreDuplicates: true })
        .select("tmdb_id");

    if (error) {
        throw new Error(`Supabase upsert failed for tmdb_id ${row.tmdb_id}: ${error.message}`);
    }

    return Array.isArray(data) && data.length > 0 ? "inserted" : "duplicate";
}

function isExistingEligible(bucket, existing) {
    if (bucket.kind === "openlibrary") return existing.media_type === "book";

    if (bucket.anime) {
        return (
            (existing.media_type === "movie" || existing.media_type === "tv") &&
            existing.is_anime === true
        );
    }

    return existing.media_type === bucket.mediaType && existing.is_anime !== true;
}

function logBucketProgress(bucket, state) {
    console.log(
        `[I] [${bucket.key}] accounted ${state.accounted}/${bucket.quota} (new ${state.newAdded}, duplicates ${state.duplicates}${state.topUp ? ", top-up" : ""}), skipped ${state.skipped}.`,
    );
}

function applyTopUpRule(bucket, state) {
    if (state.done) return;

    if (!state.topUp && state.accounted >= bucket.quota) {
        if (state.duplicates > 0.75 * bucket.quota) {
            state.topUp = true;
            console.log(
                `[I] [${bucket.key}] Duplicates ${state.duplicates}/${bucket.quota} are above 75%. Pulling deeper until new titles reach ${Math.ceil(0.5 * bucket.quota)}.`,
            );
        } else {
            state.done = true;
        }
    }

    if (state.topUp && state.newAdded >= 0.5 * bucket.quota) {
        state.done = true;
    }
}

async function processBucket(bucket, ctx) {
    const state = ctx.buckets[bucket.key];
    const prefix = `[${bucket.key}]`;

    if (state.done) {
        console.log(
            `${prefix} Already complete: accounted ${state.accounted}/${bucket.quota}, new ${state.newAdded}, duplicates ${state.duplicates}, skipped ${state.skipped}.`,
        );
        return;
    }

    console.log(
        `${prefix} Starting "${bucket.label}": quota ${bucket.quota}, accounted ${state.accounted}, new ${state.newAdded}, duplicates ${state.duplicates}${state.topUp ? ", top-up active" : ""}.`,
    );

    const stream = createBucketCandidateStream(bucket, { tmdb: ctx.tmdb });
    let handledSinceLog = 0;
    let addedThisRun = 0;
    let stopped = false;
    let limitReached = false;

    const markHandled = (id) => {
        state.handled.add(id);
        ctx.markDirty();
    };

    const skipCandidate = (id, reason) => {
        markHandled(id);
        state.skipped += 1;

        if (state.skipped % 100 === 1) {
            console.log(
                `${prefix} Skipped ${state.skipped} ineligible/empty candidates so far (last: ${reason}).`,
            );
        }
    };

    const countCandidate = (id, isDuplicate) => {
        state.accounted += 1;
        if (isDuplicate) {
            state.duplicates += 1;
        } else {
            state.newAdded += 1;
            addedThisRun += 1;
        }

        markHandled(id);
        applyTopUpRule(bucket, state);

        handledSinceLog += 1;
        if (handledSinceLog >= 25) {
            handledSinceLog = 0;
            logBucketProgress(bucket, state);
        }
    };

    for await (const candidate of stream) {
        if (ctx.shouldStop()) {
            stopped = true;
            break;
        }

        const id = Number(candidate.id);
        if (!Number.isFinite(id)) continue;
        if (state.handled.has(id)) continue;

        const existing = ctx.catalogMap.get(id);

        if (existing) {
            if (!isExistingEligible(bucket, existing)) {
                skipCandidate(id, "already in catalog with another type/classification");
            } else {
                countCandidate(id, true);
            }
        } else if (bucket.kind === "openlibrary") {
            const work = await fetchOpenLibraryWork(candidate.key);

            if (!work) {
                skipCandidate(id, "OpenLibrary work not found");
            } else {
                const fields = buildBookCatalogFields(work, candidate.searchDoc || {});

                if (!fields.title || !fields.tags) {
                    skipCandidate(id, "book has no usable title or tags");
                } else {
                    const result = await insertCatalogRow(ctx.supabase, {
                        tmdb_id: id,
                        ...fields,
                        is_embedded: false,
                    });

                    ctx.catalogMap.set(id, { media_type: "book", is_anime: false });
                    countCandidate(id, result === "duplicate");
                }
            }
        } else {
            const details = await ctx.tmdb.getCatalogDetails(candidate.mediaType, id);

            if (!details) {
                skipCandidate(id, `not found on TMDB (${candidate.mediaType} ${id})`);
            } else {
                const fields = buildTmdbCatalogFields(candidate.mediaType, details);
                const eligible = bucket.anime
                    ? fields.is_anime === true
                    : fields.is_anime === false;

                if (!eligible) {
                    skipCandidate(id, `classified as ${fields.is_anime ? "anime" : "non-anime"}`);
                } else if (!fields.title || !fields.tags) {
                    skipCandidate(id, "TMDB title has no usable title or tags");
                } else {
                    const result = await insertCatalogRow(ctx.supabase, {
                        tmdb_id: id,
                        ...fields,
                        is_embedded: false,
                    });

                    ctx.catalogMap.set(id, {
                        media_type: candidate.mediaType,
                        is_anime: fields.is_anime,
                    });
                    countCandidate(id, result === "duplicate");
                }
            }
        }

        await ctx.maybePersist();

        if (state.done) break;

        if (ctx.runLimit > 0 && addedThisRun >= ctx.runLimit) {
            limitReached = true;
            break;
        }
    }

    if (state.done) {
        logBucketProgress(bucket, state);
        console.log(
            `${prefix} Done: accounted ${state.accounted}/${bucket.quota}, new ${state.newAdded}, duplicates ${state.duplicates}, skipped ${state.skipped}${state.exhausted ? ", exhausted" : ""}.`,
        );
    } else if (limitReached) {
        logBucketProgress(bucket, state);
        console.log(
            `${prefix} Test-run limit reached: ${addedThisRun} new titles added this run. Progress saved; the bucket stays open for the full seed.`,
        );
    } else if (stopped) {
        logBucketProgress(bucket, state);
        console.log(`${prefix} Paused by time limit or signal. Progress saved.`);
    } else {
        state.done = true;
        state.exhausted = true;
        logBucketProgress(bucket, state);
        console.log(
            `${prefix} [W] Ranking ended before the target was met. Marked done with exhausted = true.`,
        );
    }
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

    const selectedBuckets = options.bucketKey
        ? SEED_BUCKETS.filter((bucket) => bucket.key === options.bucketKey)
        : SEED_BUCKETS;

    if (selectedBuckets.length === 0) {
        console.error(`[E] Unknown bucket "${options.bucketKey}".`);
        console.error(`[I] Valid buckets: ${SEED_BUCKETS.map((bucket) => bucket.key).join(", ")}`);
        process.exitCode = 1;
        return;
    }

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
        console.error("[E] Missing SUPABASE_SERVICE_ROLE_KEY in misc/.env or GitHub secrets.");
        process.exitCode = 1;
        return;
    }

    let tmdb;
    try {
        tmdb = createTmdbClient({ token: process.env.TMDB_TOKEN });
    } catch (error) {
        console.error(`[E] ${error.message}`);
        process.exitCode = 1;
        return;
    }

    const supabase = createClient(config.supabase_url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: { transport: WebSocket },
    });
    const store = createSeedStateStore(supabase);

    let buckets;
    let catalogMap;

    try {
        const savedState = await store.load(STATE_FILE, DEFAULT_STATE);
        buckets = loadRuntimeState(savedState);

        console.log("[I] Loading the existing global_movies catalog map...");
        catalogMap = await loadCatalogMap(supabase);
        console.log(`[I] Loaded ${catalogMap.size} existing catalog rows.`);
    } catch (error) {
        console.error(`[E] Seeder setup failed: ${error.message}`);
        process.exitCode = 1;
        return;
    }

    const startedAt = Date.now();
    const deadline =
        options.maxMinutes > 0
            ? startedAt + options.maxMinutes * 60 * 1000 - TIME_MARGIN_MS
            : Infinity;

    let stopRequested = false;
    const requestStop = (signal) => {
        if (!stopRequested) {
            console.log(`\n[W] ${signal} received. Saving progress after the current candidate...`);
        }
        stopRequested = true;
    };
    process.on("SIGINT", () => requestStop("SIGINT"));
    process.on("SIGTERM", () => requestStop("SIGTERM"));

    let dirtyHandled = 0;

    async function persist() {
        await store.save(STATE_FILE, serializeState(buckets));
        dirtyHandled = 0;
    }

    const ctx = {
        supabase,
        tmdb,
        catalogMap,
        buckets,
        runLimit: options.limit,
        markDirty() {
            dirtyHandled += 1;
        },
        async maybePersist() {
            if (dirtyHandled >= SAVE_EVERY_HANDLED) await persist();
        },
        shouldStop() {
            return stopRequested || Date.now() >= deadline;
        },
    };

    try {
        for (const bucket of selectedBuckets) {
            if (ctx.shouldStop()) break;

            await processBucket(bucket, ctx);
            await persist();
        }

        await persist();
    } catch (error) {
        console.error(`[E] Seeder stopped: ${error.message}`);
        try {
            await persist();
        } catch (saveError) {
            console.error(`[E] Could not save progress: ${saveError.message}`);
        }
        process.exitCode = 1;
        return;
    }

    console.log("\nSummary:");
    for (const bucket of SEED_BUCKETS) {
        const state = buckets[bucket.key];
        console.log(
            `  ${bucket.key.padEnd(18)} accounted ${state.accounted}/${bucket.quota}, new ${state.newAdded}, duplicates ${state.duplicates}, skipped ${state.skipped}${state.topUp ? ", top-up" : ""}${state.done ? " [done]" : ""}${state.exhausted ? " [exhausted]" : ""}`,
        );
    }

    const allDone = SEED_BUCKETS.every((bucket) => buckets[bucket.key].done);
    if (allDone) {
        console.log("\n[S] All catalog targets are met.");
    } else if (options.limit > 0) {
        console.log(
            `\n[I] Test-run limit was ${options.limit} new titles per bucket. Run again without --limit to continue the full seed.`,
        );
    } else {
        console.log("\n[I] Some buckets are not done yet. Run the workflow again to continue.");
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error("[E] Seeder failed:", error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    parseArgs,
    loadRuntimeState,
    serializeState,
    isExistingEligible,
    applyTopUpRule,
    processBucket,
};
