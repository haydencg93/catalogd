const { createClient } = require("@supabase/supabase-js");
const path = require("node:path");
const WebSocket = require("ws");

// Load configuration and environment variables
const config = require("../config/config.json");
require("dotenv").config({ path: path.join(__dirname, "../misc/.env") });

const { extractCharacterString } = require("./lib/catalog-media");
const { createTmdbClient } = require("./lib/tmdb-client");

const BATCH_SIZE = 50;

const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) {
    console.error("[E] Missing SUPABASE_SERVICE_ROLE_KEY in misc/.env.");
    process.exit(1);
}

// Initialize Supabase Client
const supabase = createClient(config.supabase_url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket },
});

async function fillMissingCharacters() {
    console.log("[I] Starting TMDB Character Fetcher...");

    const tmdb = createTmdbClient({ token: process.env.TMDB_TOKEN });
    let totalUpdated = 0;

    while (true) {
        // 1. Fetch a batch of 50 items that were never checked for characters
        console.log("[I] Fetching next batch of 50 items from Supabase...");
        const { data: mediaItems, error: fetchError } = await supabase
            .from("global_movies")
            .select("tmdb_id, title, media_type")
            .is("characters", null)
            .in("media_type", ["movie", "tv"]) // Books don't use TMDB
            .order("tmdb_id", { ascending: true })
            .limit(BATCH_SIZE);

        if (fetchError) {
            console.error("[E] Supabase Fetch Error:", fetchError.message);
            process.exitCode = 1;
            return;
        }

        if (!mediaItems || mediaItems.length === 0) {
            console.log("\n[S] SUCCESS! No more missing characters found.");
            console.log(`[I] Total rows updated: ${totalUpdated}`);
            return;
        }

        let batchUpdated = 0;

        for (const item of mediaItems) {
            // Characters are used only by Advanced Search. They never enter the ML vector.
            let characterString = "";
            let canSave = true;

            try {
                const credits = await tmdb.getCredits(item.media_type, item.tmdb_id);
                if (credits) {
                    characterString = extractCharacterString(
                        item.media_type,
                        item.media_type === "tv" ? { aggregate_credits: credits } : { credits },
                    );
                }
            } catch (tmdbErr) {
                // Transient failure: leave the row NULL so a later run retries it.
                console.error(`[E] TMDB Fetch Error for ${item.title}:`, tmdbErr.message);
                canSave = false;
            }

            if (!canSave) continue;

            // Save '' when there is no cast, so the row is never selected again.
            const { error: updateError } = await supabase
                .from("global_movies")
                .update({ characters: characterString })
                .eq("tmdb_id", item.tmdb_id);

            if (updateError) {
                console.error(
                    `[E] Failed to save characters for ${item.title}:`,
                    updateError.message,
                );
                continue;
            }

            totalUpdated++;
            batchUpdated++;
            const preview = characterString ? `${characterString.substring(0, 40)}...` : "(none)";
            console.log(`[S] (${totalUpdated}) Updated ${item.title}: ${preview}`);
        }

        if (batchUpdated === 0) {
            console.warn(
                "[W] No rows were updated in this batch. Stopping so the next run can retry.",
            );
            process.exitCode = 1;
            return;
        }
    }
}

fillMissingCharacters().catch((error) => {
    console.error("[E] Fatal character filler error:", error.message);
    process.exitCode = 1;
});
