const test = require("node:test");
const assert = require("node:assert/strict");

const { replaceUserItems } = require("./update_generated_lists");

function createStubSupabase() {
    const calls = { upserts: [], deletes: [] };

    const client = {
        from(table) {
            assert.equal(table, "generated_list_items");
            return {
                upsert(rows, options) {
                    calls.upserts.push({ rows, options });
                    return Promise.resolve({ error: null });
                },
                delete() {
                    return {
                        in(column, ids) {
                            calls.deletes.push({ column, ids });
                            return Promise.resolve({ error: null });
                        },
                    };
                },
            };
        },
    };

    return { client, calls };
}

function makeDesiredItem(overrides = {}) {
    return {
        media_id: "100",
        media_type: "tv",
        is_anime: false,
        media_title: "Test Show",
        image_url: null,
        season_number: 2,
        season_name: "Season 2",
        season_air_date: "2025-06-01",
        profile_rank: 1,
        rank: 1,
        ...overrides,
    };
}

test("replaceUserItems upserts per season and deletes only stale seasons", async () => {
    const { client, calls } = createStubSupabase();
    const desiredItems = [
        makeDesiredItem({ season_number: 2, rank: 1 }),
        makeDesiredItem({
            season_number: 3,
            season_name: "Season 3",
            rank: 2,
            is_returning: true,
        }),
    ];
    const existingItems = [
        { id: "item-2", media_id: "100", media_type: "tv", season_number: 2 },
        { id: "item-1", media_id: "100", media_type: "tv", season_number: 1 },
        { id: "item-9", media_id: "200", media_type: "tv", season_number: 1 },
    ];

    await replaceUserItems(client, "list-1", desiredItems, existingItems);

    assert.equal(calls.upserts.length, 1);
    assert.equal(calls.upserts[0].options.onConflict, "list_id,media_id,media_type,season_number");
    assert.deepEqual(
        calls.upserts[0].rows.map((row) => [row.list_id, row.media_id, row.season_number]),
        [
            ["list-1", "100", 2],
            ["list-1", "100", 3],
        ],
    );
    assert.deepEqual(
        calls.upserts[0].rows.map((row) => row.is_returning),
        [false, true],
    );
    assert.deepEqual(calls.deletes, [{ column: "id", ids: ["item-1", "item-9"] }]);
});

test("replaceUserItems deletes nothing when every existing season is still desired", async () => {
    const { client, calls } = createStubSupabase();
    const desiredItems = [
        makeDesiredItem({ season_number: 2, rank: 1 }),
        makeDesiredItem({ season_number: 3, season_name: "Season 3", rank: 2 }),
    ];
    const existingItems = [
        { id: "item-2", media_id: "100", media_type: "tv", season_number: 2 },
        { id: "item-3", media_id: "100", media_type: "tv", season_number: 3 },
    ];

    await replaceUserItems(client, "list-1", desiredItems, existingItems);

    assert.equal(calls.upserts.length, 1);
    assert.deepEqual(calls.deletes, []);
});

test("replaceUserItems throws when the upsert fails", async () => {
    const client = {
        from() {
            return {
                upsert() {
                    return Promise.resolve({ error: { message: "constraint missing" } });
                },
            };
        },
    };

    await assert.rejects(
        replaceUserItems(client, "list-1", [makeDesiredItem()], []),
        /Failed to upsert items for list list-1: constraint missing/,
    );
});
