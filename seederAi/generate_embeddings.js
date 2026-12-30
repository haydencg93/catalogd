const { createClient } = require("@supabase/supabase-js");
const { QdrantClient } = require("@qdrant/js-client-rest");
const path = require("node:path");
const WebSocket = require("ws");

const config = require("../config/config.json");
require("dotenv").config({ path: path.join(__dirname, "../misc/.env") });

const { buildCatalogVectorText } = require("./lib/catalog-rules");

const COLLECTION = "movies_v2";
const BATCH_SIZE = 100;

const supabase = createClient(config.supabase_url, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket },
});

const qdrant = new QdrantClient({
    url: process.env.QDRANT_URL,
    apiKey: process.env.QDRANT_API_KEY,
});

async function ensureCollectionExists() {
    try {
        await qdrant.getCollection(COLLECTION);
    } catch (error) {
        const status = error?.status ?? error?.response?.status;
        const message = String(error?.message || "");
        if (status === 404 || /404|not found|does not exist|doesn't exist/i.test(message)) {
            throw new Error(
                `Qdrant collection "${COLLECTION}" does not exist. Run "node setup_qdrant.js" first.`,
            );
        }
        throw error;
    }
}

async function markEmbedded(ids) {
    if (ids.length === 0) return true;

    const { error: updateError } = await supabase
        .from("global_movies")
        .update({ is_embedded: true })
        .in("tmdb_id", ids);

    if (updateError) {
        console.error(`[E] DB Update Error for ${ids.length} rows:`, updateError.message);
        return false;
    }

    return true;
}

async function runUnifiedPipeline() {
    console.log("[I] Initializing Unified Vector Search Pipeline...");

    await ensureCollectionExists();

    const { pipeline: transformersPipeline, env } = await import("@huggingface/transformers");

    env.remoteHost = "https://huggingface.co";

    const generateEmbedding = await transformersPipeline(
        "feature-extraction",
        "Xenova/all-MiniLM-L6-v2",
        {
            dtype: "q8",
            device: "cpu",
        },
    );
    console.log("[S] Local ML Model loaded.");

    let totalEmbedded = 0;
    let totalSkipped = 0;

    while (true) {
        const { data: movies, error: fetchError } = await supabase
            .from("global_movies")
            .select(
                "tmdb_id, title, tags, overview, media_type, is_anime, popularity, release_year",
            )
            .eq("is_embedded", false)
            .order("tmdb_id", { ascending: true })
            .limit(BATCH_SIZE);

        if (fetchError) {
            console.error("[E] Error fetching from Supabase:", fetchError.message);
            process.exitCode = 1;
            return;
        }

        if (!movies || movies.length === 0) {
            console.log("\n[S] SUCCESS! All queued items are embedded in Qdrant.");
            console.log(`[I] Embedded this session: ${totalEmbedded}`);
            console.log(`[I] Skipped (no usable tags): ${totalSkipped}`);
            return;
        }

        console.log(`\n[I] Processing batch of ${movies.length} items for "${COLLECTION}"...`);

        const points = [];
        const embeddedIds = [];
        const skippedIds = [];

        for (const movie of movies) {
            // Tags first, then a short English overview. No title, no characters.
            const mathInputString = buildCatalogVectorText({
                tags: movie.tags,
                overview: movie.overview,
            });

            if (!mathInputString) {
                skippedIds.push(movie.tmdb_id);
                console.log(`[W] No usable tags; marking without a vector: ${movie.title}`);
                continue;
            }

            try {
                const output = await generateEmbedding(mathInputString, {
                    pooling: "mean",
                    normalize: true,
                });

                points.push({
                    id: movie.tmdb_id,
                    vector: Array.from(output.data),
                    payload: {
                        title: movie.title,
                        overview: movie.overview,
                        media_type: movie.media_type,
                        is_anime: movie.is_anime === true,
                        popularity: movie.popularity,
                        release_year: movie.release_year,
                    },
                });
                embeddedIds.push(movie.tmdb_id);
            } catch (err) {
                console.error(`[E] Pipeline Error on ${movie.title}:`, err.message);
            }
        }

        if (points.length > 0) {
            try {
                await qdrant.upsert(COLLECTION, {
                    wait: true,
                    points,
                });
            } catch (err) {
                console.error(`[E] Qdrant upsert failed for ${points.length} points:`, err.message);
                embeddedIds.length = 0;
            }
        }

        const embeddedMarked = await markEmbedded(embeddedIds);
        const skippedMarked = await markEmbedded(skippedIds);

        if (embeddedMarked) {
            totalEmbedded += embeddedIds.length;
        } else {
            embeddedIds.length = 0;
        }

        if (skippedMarked) {
            totalSkipped += skippedIds.length;
        } else {
            skippedIds.length = 0;
        }

        if (embeddedIds.length > 0) {
            console.log(
                `[S] Synced ${embeddedIds.length} points to "${COLLECTION}" (session total: ${totalEmbedded}).`,
            );
        }

        if (embeddedIds.length + skippedIds.length === 0) {
            console.error(
                "[E] No rows made progress in this batch (embedding, Qdrant, or Supabase update failed). Stopping so the next run can retry.",
            );
            process.exitCode = 1;
            return;
        }
    }
}

runUnifiedPipeline().catch((error) => {
    console.error("[E] Fatal embedding error:", error.message);
    process.exitCode = 1;
});
