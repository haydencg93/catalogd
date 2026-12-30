const STATE_BUCKET = "catalog-seeder";

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

/**
 * Stores small JSON progress files in Supabase Storage so local runs and GitHub
 * Actions runs resume from the same place. No database table is needed.
 */
function createSeedStateStore(supabase, { bucket = STATE_BUCKET } = {}) {
    let bucketReady = false;

    async function ensureBucket() {
        if (bucketReady) return;

        const { data: buckets, error: listError } = await supabase.storage.listBuckets();
        if (listError) {
            throw new Error(`Could not list Supabase Storage buckets: ${listError.message}`);
        }

        if (!(buckets || []).some((item) => item.name === bucket)) {
            const { error: createError } = await supabase.storage.createBucket(bucket, {
                public: false,
            });
            if (createError && !/already exists/i.test(createError.message || "")) {
                throw new Error(
                    `Could not create Supabase Storage bucket "${bucket}": ${createError.message}`,
                );
            }
        }

        bucketReady = true;
    }

    async function load(fileName, defaults) {
        await ensureBucket();

        const { data, error } = await supabase.storage.from(bucket).download(fileName);

        if (error) {
            const status = Number(error.statusCode || error.status || 0);
            const message = String(error.message || "");
            if (status === 404 || /not found/i.test(message)) {
                return clone(defaults);
            }
            throw new Error(`Could not read state file "${bucket}/${fileName}": ${message}`);
        }

        if (!data) return clone(defaults);

        const text = await data.text();
        if (!text.trim()) return clone(defaults);

        return { ...clone(defaults), ...JSON.parse(text) };
    }

    async function save(fileName, state) {
        await ensureBucket();

        const body = JSON.stringify(state);
        const { error } = await supabase.storage
            .from(bucket)
            .upload(fileName, new Blob([body], { type: "application/json" }), {
                upsert: true,
                contentType: "application/json",
            });

        if (error) {
            throw new Error(`Could not save state file "${bucket}/${fileName}": ${error.message}`);
        }
    }

    return { load, save, bucket };
}

module.exports = { createSeedStateStore, STATE_BUCKET };
