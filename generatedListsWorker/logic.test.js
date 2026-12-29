const test = require("node:test");
const assert = require("node:assert/strict");

const {
    formatDateOnly,
    getLatestReleasedSeason,
    isAnimeShow,
    countsAsWatched,
    isSeasonLogFor,
    isEntireSeriesLog,
    hasCompletedSeasonViaEpisodes,
    evaluateFollowedShow,
    buildUserGeneratedItems,
} = require("./logic");

const TODAY = "2026-12-29";

function makeShow(overrides = {}) {
    return {
        id: 100,
        name: "Test Show",
        poster_path: "/show.jpg",
        original_language: "en",
        origin_country: ["US"],
        genres: [{ id: 18, name: "Drama" }],
        seasons: [
            {
                season_number: 1,
                name: "Season 1",
                air_date: "2020-01-01",
                episode_count: 10,
                poster_path: "/s1.jpg",
            },
            {
                season_number: 2,
                name: "Season 2",
                air_date: "2025-06-01",
                episode_count: 8,
                poster_path: "/s2.jpg",
            },
            {
                season_number: 0,
                name: "Specials",
                air_date: "2019-01-01",
                episode_count: 3,
                poster_path: "/s0.jpg",
            },
            {
                season_number: 3,
                name: "Season 3",
                air_date: "2027-01-01",
                episode_count: 8,
                poster_path: "/s3.jpg",
            },
        ],
        ...overrides,
    };
}

function makeFandom(overrides = {}) {
    return {
        user_id: "user-1",
        media_id: "100",
        media_type: "tv",
        title: "Test Show",
        image_url: null,
        is_anime: false,
        rank: 1,
        created_at: "2024-01-01T00:00:00Z",
        ...overrides,
    };
}

test("formatDateOnly accepts dates and timestamps", () => {
    assert.equal(formatDateOnly("2025-06-01"), "2025-06-01");
    assert.equal(formatDateOnly("2025-06-01T23:10:00+00:00"), "2025-06-01");
    assert.equal(formatDateOnly(""), null);
    assert.equal(formatDateOnly("not-a-date"), null);
});

test("getLatestReleasedSeason ignores specials, future seasons, and empty seasons", () => {
    const show = makeShow({
        seasons: [
            { season_number: 0, name: "Specials", air_date: "2020-01-01", episode_count: 2 },
            { season_number: 1, name: "Season 1", air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, name: "Season 2", air_date: TODAY, episode_count: 8 },
            { season_number: 3, name: "Season 3", air_date: "2027-01-01", episode_count: 8 },
            { season_number: 4, name: "Season 4", air_date: "2025-01-01", episode_count: 0 },
        ],
    });

    const season = getLatestReleasedSeason(show, TODAY);
    assert.equal(season.season_number, 2);
});

test("isAnimeShow uses the same animation plus Japanese origin rule as the app", () => {
    assert.equal(isAnimeShow(makeShow()), false);
    assert.equal(
        isAnimeShow(
            makeShow({
                genres: [{ id: 16, name: "Animation" }],
                origin_country: ["JP"],
                original_language: "ja",
            }),
        ),
        true,
    );
    assert.equal(
        isAnimeShow(
            makeShow({
                genres: [{ id: 16, name: "Animation" }],
                origin_country: ["US"],
                original_language: "en",
            }),
        ),
        false,
    );
});

test("identifies entire-series and season logs", () => {
    assert.equal(isEntireSeriesLog({ log_level: "entire" }), true);
    assert.equal(isEntireSeriesLog({ log_level: "item", season_number: null }), true);
    assert.equal(isEntireSeriesLog({ log_level: "season", season_number: 2 }), false);
    assert.equal(isSeasonLogFor({ log_level: "season", season_number: 2 }, 2), true);
    assert.equal(
        isSeasonLogFor({ log_level: "episode", season_number: 2, episode_number: 1 }, 2),
        false,
    );
    assert.equal(isSeasonLogFor({ log_level: "episode", season_number: 2 }, 2), false);
    assert.equal(isSeasonLogFor({ log_level: "entire", season_number: 2 }, 2), false);
    assert.equal(isSeasonLogFor({ log_level: "item", season_number: 2 }, 2), true);
});

test("watched-date rules: logged season or series on/after release excludes; earlier dates do not", () => {
    const seasonLog = { season_number: 2, log_level: "season", watched_on: "2025-06-02" };
    const oldSeasonLog = { season_number: 2, log_level: "season", watched_on: "2025-05-31" };
    const entireLog = { season_number: null, episode_number: null, watched_on: "2025-06-01" };
    const oldEntireLog = { log_level: "entire", watched_on: "2020-01-01" };
    const singleEpisodeLog = {
        season_number: 2,
        episode_number: 1,
        log_level: "episode",
        watched_on: "2025-06-02",
    };

    assert.equal(countsAsWatched(seasonLog, 2, "2025-06-01"), true);
    assert.equal(countsAsWatched(oldSeasonLog, 2, "2025-06-01"), false);
    assert.equal(countsAsWatched(entireLog, 2, "2025-06-01"), true);
    assert.equal(countsAsWatched(oldEntireLog, 2, "2025-06-01"), false);
    assert.equal(countsAsWatched(singleEpisodeLog, 2, "2025-06-01"), false);
});

test("date logged is not used when watched_on is missing", () => {
    const log = {
        season_number: 2,
        log_level: "season",
        watched_on: null,
        created_at: "2026-01-01T00:00:00Z",
    };

    assert.equal(countsAsWatched(log, 2, "2025-06-01"), false);
});

test("completed episode tracker season counts, partial tracker season does not", () => {
    const allEpisodes = [1, 2, 3, 4].map((episode_number) => ({
        season_number: 2,
        episode_number,
        watched_at: "2025-07-01T12:00:00Z",
    }));

    assert.equal(hasCompletedSeasonViaEpisodes(allEpisodes, 2, "2025-06-01", 4), true);
    assert.equal(hasCompletedSeasonViaEpisodes(allEpisodes.slice(0, 3), 2, "2025-06-01", 4), false);
    assert.equal(hasCompletedSeasonViaEpisodes(allEpisodes, 2, "2025-06-01", 5), false);
});

test("evaluateFollowedShow returns eligibility and season details", () => {
    const fandom = makeFandom({ rank: 3 });
    const eligible = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        mediaLogs: [{ season_number: 1, log_level: "season", watched_on: "2024-01-01" }],
        episodeLogs: [],
        today: TODAY,
    });

    assert.equal(eligible.eligible, true);
    assert.equal(eligible.entry.season_number, 2);
    assert.equal(eligible.entry.season_name, "Season 2");
    assert.equal(eligible.entry.image_url, "https://image.tmdb.org/t/p/w500/s2.jpg");
    assert.equal(eligible.entry.profile_rank, 3);

    const watched = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        mediaLogs: [{ season_number: 2, log_level: "season", watched_on: "2025-06-02" }],
        episodeLogs: [],
        today: TODAY,
    });

    assert.equal(watched.eligible, false);
    assert.equal(watched.reason, "watched");
});

test("buildUserGeneratedItems keeps positions within TV and Anime TV sections", () => {
    const shows = {
        1: {
            ok: true,
            details: makeShow({ id: 1, name: "TV One" }),
        },
        2: {
            ok: true,
            details: makeShow({ id: 2, name: "TV Two" }),
        },
        3: {
            ok: true,
            details: makeShow({
                id: 3,
                name: "Anime One",
                genres: [{ id: 16 }],
                origin_country: ["JP"],
                original_language: "ja",
            }),
        },
        4: {
            ok: true,
            details: makeShow({
                id: 4,
                name: "Anime Two",
                genres: [{ id: 16 }],
                origin_country: ["JP"],
                original_language: "ja",
            }),
        },
    };

    const follows = [
        makeFandom({ media_id: "2", rank: 1, created_at: "2025-01-01T00:00:00Z", is_anime: false }),
        makeFandom({ media_id: "1", rank: 5, created_at: "2025-01-01T00:00:00Z", is_anime: false }),
        makeFandom({ media_id: "4", rank: 2, is_anime: true }),
        makeFandom({ media_id: "3", rank: 1, is_anime: true }),
    ];

    const result = buildUserGeneratedItems({
        followedShows: follows,
        showResults: new Map(Object.entries(shows)),
        today: TODAY,
    });

    assert.deepEqual(
        result.items.map((item) => [item.media_id, item.rank, item.is_anime]),
        [
            ["2", 1, false],
            ["1", 2, false],
            ["3", 1, true],
            ["4", 2, true],
        ],
    );
});

test("a failed TMDB lookup keeps an existing item and drops it after unfollow", () => {
    const fandom = makeFandom();
    const existingItem = {
        media_id: "100",
        media_type: "tv",
        is_anime: false,
        media_title: "Test Show",
        image_url: "https://image.tmdb.org/t/p/w500/s2.jpg",
        season_number: 2,
        season_name: "Season 2",
        season_air_date: "2025-06-01",
        profile_rank: 1,
        rank: 1,
    };

    const carried = buildUserGeneratedItems({
        followedShows: [fandom],
        showResults: new Map([["100", { ok: false, error: "503" }]]),
        existingItems: [existingItem],
        today: TODAY,
    });

    assert.equal(carried.items.length, 1);
    assert.equal(carried.items[0].season_name, "Season 2");
    assert.deepEqual(carried.unavailableShowIds, ["100"]);

    const noFollow = buildUserGeneratedItems({
        followedShows: [],
        showResults: new Map(),
        existingItems: [existingItem],
        today: TODAY,
    });

    assert.equal(noFollow.items.length, 0);
});
