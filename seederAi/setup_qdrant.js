const path = require("node:path");
const { QdrantClient } = require("@qdrant/js-client-rest");
const { createClient } = require("@supabase/supabase-js");

const config = require("../config/config.json");
require("dotenv").config({ path: path.join(__dirname, "../misc/.env") });

const COLLECTION = "movies_v2";
const LEGACY_COLLECTION = "movies";
const VECTOR_SIZE = 384;

function printHelp() {
    console.log(`Catalogd Qdrant setup

Usage:
  node setup_qdrant.js
      Create "${COLLECTION}" (384 dims, Cosine) if missing, verify it,
      and create the "media_type" keyword payload index.

  node setup_qdrant.js --status
      Show Qdrant point counts for "${LEGACY_COLLECTION}" and "${COLLECTION}",
      plus global_movies row counts from Supabase.

  node setup_qdrant.js --delete <collection> --confirm
      Delete a Qdrant collection. Refuses to delete "${COLLECTION}".
      Use this for the old "${LEGACY_COLLECTION}" collection after cutover.

  node setup_qdrant.js --help

Environment (misc/.env for local runs or GitHub secrets):
  QDRANT_URL, QDRANT_API_KEY
  SUPABASE_SERVICE_ROLE_KEY (needed for --status)
`);
}

function parseArgs(argv) {
    const args = { help: false, status: false, deleteName: null, confirm: false, unknown: [] };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--help" || arg === "-h") {
            args.help = true;
        } else if (arg === "--status") {
            args.status = true;
        } else if (arg === "--confirm") {
            args.confirm = true;
        } else if (arg === "--delete") {
            const next = argv[i + 1];
            if (!next || next.startsWith("--")) {
                args.unknown.push("--delete needs a collection name");
            } else {
                args.deleteName = next;
                i++;
            }
        } else {
            args.unknown.push(arg);
        }
    }

    return args;
}

function getErrorStatus(error) {
    return error?.status ?? error?.response?.status ?? error?.cause?.status ?? null;
}

function isMissingCollectionError(error) {
    const status = getErrorStatus(error);
    const message = String(error?.message || "");
    return (
        status === 404 ||
        /404|not found|does not exist|doesn't exist|No collection with/i.test(message)
    );
}

function createQdrant() {
    if (!process.env.QDRANT_URL || !process.env.QDRANT_API_KEY) {
        throw new Error("Missing QDRANT_URL or QDRANT_API_KEY in misc/.env.");
    }

    return new QdrantClient({
        url: process.env.QDRANT_URL,
        apiKey: process.env.QDRANT_API_KEY,
    });
}

async function getCollectionInfo(qdrant, name) {
    try {
        return await qdrant.getCollection(name);
    } catch (error) {
        if (isMissingCollectionError(error)) return null;
        throw error;
    }
}

async function getPointCount(qdrant, name) {
    try {
        const result = await qdrant.count(name, { exact: true });
        return result?.count ?? null;
    } catch (error) {
        if (isMissingCollectionError(error)) return null;
        throw error;
    }
}

async function ensureCollection() {
    const qdrant = createQdrant();
    let info = await getCollectionInfo(qdrant, COLLECTION);

    if (!info) {
        await qdrant.createCollection(COLLECTION, {
            vectors: { size: VECTOR_SIZE, distance: "Cosine" },
        });
        console.log(`[S] Created Qdrant collection "${COLLECTION}" (${VECTOR_SIZE} dims, Cosine).`);
        info = await qdrant.getCollection(COLLECTION);
    } else {
        console.log(`[I] Qdrant collection "${COLLECTION}" already exists.`);
    }

    const vectors = info?.config?.params?.vectors;
    const vectorSize = vectors?.size;
    const distance = String(vectors?.distance || "").toLowerCase();

    if (vectorSize !== VECTOR_SIZE || distance !== "cosine") {
        throw new Error(
            `Collection "${COLLECTION}" has size=${vectorSize}, distance=${vectors?.distance}. Expected size=${VECTOR_SIZE}, distance=Cosine.`,
        );
    }

    try {
        await qdrant.createPayloadIndex(COLLECTION, {
            field_name: "media_type",
            field_schema: "keyword",
            wait: true,
        });
        console.log("[S] Payload index ready: media_type (keyword).");
    } catch (error) {
        const status = getErrorStatus(error);
        if (status === 409 || /already exists/i.test(String(error?.message || ""))) {
            console.log("[I] Payload index already exists: media_type (keyword).");
        } else {
            throw error;
        }
    }

    console.log("\nNext steps:");
    console.log("  1. Run seederAi/sql/reset_embeddings.sql in the Supabase SQL Editor.");
    console.log("  2. Run the Catalog Refresh Worker until it finishes.");
    console.log("  3. Run the Catalog Seeder Worker until all targets are met.");
    console.log("  4. Run the Nightly ML Embedding Worker until it reports 0 remaining.");
    console.log("  5. Deploy the get-recommendations Edge Function.");
    console.log(
        `  6. After verifying, delete the old collection: node setup_qdrant.js --delete ${LEGACY_COLLECTION} --confirm`,
    );
}

async function showStatus() {
    const qdrant = createQdrant();
    const legacyCount = await getPointCount(qdrant, LEGACY_COLLECTION);
    const newCount = await getPointCount(qdrant, COLLECTION);

    console.log(
        `[I] Qdrant "${LEGACY_COLLECTION}" points: ${legacyCount ?? "(collection missing)"}`,
    );
    console.log(`[I] Qdrant "${COLLECTION}" points: ${newCount ?? "(collection missing)"}`);

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
        console.warn("[W] SUPABASE_SERVICE_ROLE_KEY is missing; skipping global_movies counts.");
        return;
    }

    const supabase = createClient(config.supabase_url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
    });

    const { count: totalCount, error: totalError } = await supabase
        .from("global_movies")
        .select("tmdb_id", { count: "exact", head: true });
    if (totalError) throw new Error(`Supabase count failed: ${totalError.message}`);

    const { count: pendingCount, error: pendingError } = await supabase
        .from("global_movies")
        .select("tmdb_id", { count: "exact", head: true })
        .eq("is_embedded", false);
    if (pendingError) throw new Error(`Supabase pending count failed: ${pendingError.message}`);

    console.log(`[I] Supabase global_movies rows: ${totalCount}`);
    console.log(`[I] Supabase rows with is_embedded = false: ${pendingCount}`);

    if (typeof newCount === "number" && typeof totalCount === "number") {
        const difference = totalCount - newCount;
        if (difference === 0) {
            console.log(`[S] "${COLLECTION}" matches global_movies row count.`);
        } else {
            console.log(
                `[W] "${COLLECTION}" is ${difference > 0 ? `${difference} below` : `${-difference} above`} the global_movies row count.`,
            );
        }
    }
}

async function deleteCollection(name, confirmed) {
    if (name === COLLECTION) {
        throw new Error(`Refusing to delete the active collection "${COLLECTION}".`);
    }

    if (!confirmed) {
        throw new Error(
            `Deleting "${name}" needs --confirm. Example: node setup_qdrant.js --delete ${name} --confirm`,
        );
    }

    const qdrant = createQdrant();
    const info = await getCollectionInfo(qdrant, name);
    if (!info) {
        console.log(`[I] Qdrant collection "${name}" does not exist. Nothing to delete.`);
        return;
    }

    await qdrant.deleteCollection(name);
    console.log(`[S] Deleted Qdrant collection "${name}".`);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));

    if (args.help) {
        printHelp();
        return;
    }

    if (args.unknown.length > 0) {
        console.error(`[E] Unknown arguments: ${args.unknown.join(" ")}`);
        printHelp();
        process.exitCode = 1;
        return;
    }

    if (args.deleteName) {
        await deleteCollection(args.deleteName, args.confirm);
        return;
    }

    if (args.status) {
        await showStatus();
        return;
    }

    await ensureCollection();
}

main().catch((error) => {
    console.error("[E] Setup failed:", error.message);
    process.exitCode = 1;
});
