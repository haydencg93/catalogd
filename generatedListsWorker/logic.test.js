const test = require("node:test");
const assert = require("node:assert/strict");

const {
    formatDateOnly,
    addYearsDateOnly,
    getLatestReleasedSeason,
    getUpcomingSeasons,
    getCandidateSeasons,
    getSeasonLastAirDate,
    getSeasonEpisodeCount,
    isAnimeShow,
    countsAsWatched,
    isSeasonLogFor,
    isEntireSeriesLog,
    hasCompletedSeasonViaEpisodes,
    evaluateFollowedShow,
    buildUserGeneratedItems,
} = require("./logic");

const TODAY = "2026-12-29";

function makeReleasedOnlySeasons() {
    return [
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
    ];
}

function makeShow(overrides = {}) {
    return {
        id: 100,
        name: "Test Show",
        poster_path: "/show.jpg",
        original_language: "en",
        origin_country: ["US"],
        genres: [{ id: 18, name: "Drama" }],
        seasons: [
            ...makeReleasedOnlySeasons(),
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

test("addYearsDateOnly adds a calendar year and clamps leap days", () => {
    assert.equal(addYearsDateOnly("2026-12-29", 1), "2027-12-29");
    assert.equal(addYearsDateOnly("2028-02-29", 1), "2029-02-28");
    assert.equal(addYearsDateOnly("not-a-date", 1), null);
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

test("getUpcomingSeasons keeps regular seasons that release on or after today within the next year", () => {
    const show = makeShow({
        seasons: [
            { season_number: 0, air_date: "2027-01-05", episode_count: 3 },
            { season_number: 1, air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, air_date: TODAY, episode_count: 8 },
            { season_number: 3, air_date: "2027-01-01", episode_count: 0 },
            { season_number: 4, air_date: "2027-12-29", episode_count: null },
            { season_number: 5, air_date: "2027-12-30", episode_count: 8 },
            { season_number: 6, air_date: null, episode_count: 8 },
        ],
    });

    assert.deepEqual(
        getUpcomingSeasons(show, TODAY).map((season) => season.season_number),
        [2, 3, 4],
    );
});

test("getCandidateSeasons returns one entry per season without duplicates", () => {
    const show = makeShow({
        seasons: [
            { season_number: 0, air_date: "2027-02-01", episode_count: 2 },
            { season_number: 1, air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, air_date: TODAY, episode_count: 8 },
            { season_number: 3, air_date: "2027-06-01", episode_count: 0 },
            { season_number: 4, air_date: "2027-12-29", episode_count: 0 },
            { season_number: 5, air_date: "2027-12-30", episode_count: 8 },
        ],
    });

    assert.deepEqual(
        getCandidateSeasons(show, TODAY).map((season) => season.season_number),
        [2, 3, 4],
    );

    const unairedShow = makeShow({
        seasons: [{ season_number: 1, air_date: "2027-03-01", episode_count: 0 }],
    });
    assert.deepEqual(
        getCandidateSeasons(unairedShow, TODAY).map((season) => season.season_number),
        [1],
    );

    const premiereDayWithoutEpisodeCount = makeShow({
        seasons: [
            { season_number: 1, air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, air_date: TODAY, episode_count: 0 },
        ],
    });
    assert.deepEqual(
        getCandidateSeasons(premiereDayWithoutEpisodeCount, TODAY).map(
            (season) => season.season_number,
        ),
        [1, 2],
    );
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

test("watched-date rules: logged season or series on/after the threshold excludes; earlier dates do not", () => {
    const seasonLog = { season_number: 2, log_level: "season", watched_on: "2025-07-20" };
    const oldSeasonLog = { season_number: 2, log_level: "season", watched_on: "2025-07-19" };
    const entireLog = { season_number: null, episode_number: null, watched_on: "2025-07-20" };
    const oldEntireLog = { log_level: "entire", watched_on: "2020-01-01" };
    const singleEpisodeLog = {
        season_number: 2,
        episode_number: 1,
        log_level: "episode",
        watched_on: "2025-07-20",
    };

    assert.equal(countsAsWatched(seasonLog, 2, "2025-07-20"), true);
    assert.equal(countsAsWatched(oldSeasonLog, 2, "2025-07-20"), false);
    assert.equal(countsAsWatched(entireLog, 2, "2025-07-20"), true);
    assert.equal(countsAsWatched(oldEntireLog, 2, "2025-07-20"), false);
    assert.equal(countsAsWatched(singleEpisodeLog, 2, "2025-07-20"), false);
});

test("getSeasonLastAirDate uses the last episode air date and falls back to season air date", () => {
    const season = { season_number: 2, air_date: "2025-06-01", episode_count: 3 };
    const details = {
        episodes: [
            { episode_number: 1, air_date: "2025-06-01" },
            { episode_number: 2, air_date: "2025-06-08" },
            { episode_number: 3, air_date: "2025-06-15" },
        ],
    };

    assert.equal(getSeasonLastAirDate(season, details), "2025-06-15");
    assert.equal(getSeasonLastAirDate(season, null), "2025-06-01");
    assert.equal(
        getSeasonLastAirDate(season, { episodes: [{ episode_number: 1, air_date: null }] }),
        "2025-06-01",
    );
    assert.equal(
        getSeasonLastAirDate(
            { season_number: 2, air_date: null },
            {
                episodes: [
                    { episode_number: 1, air_date: "2025-06-01" },
                    { episode_number: 2, air_date: "2025-06-08" },
                ],
            },
        ),
        "2025-06-08",
    );
});

test("getSeasonEpisodeCount uses episode_count first and falls back to the episode list", () => {
    assert.equal(
        getSeasonEpisodeCount({ episode_count: 8 }, { episodes: [{ episode_number: 1 }] }),
        8,
    );
    assert.equal(
        getSeasonEpisodeCount(
            { episode_count: 0 },
            {
                episodes: [{ episode_number: 1 }, { episode_number: 2 }, { episode_number: 0 }],
            },
        ),
        2,
    );
    assert.equal(getSeasonEpisodeCount({}, null), 0);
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

test("evaluateFollowedShow lists one entry for each unwatched season", () => {
    const fandom = makeFandom({ rank: 3 });
    const eligible = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        mediaLogs: [{ season_number: 1, log_level: "season", watched_on: "2024-01-01" }],
        episodeLogs: [],
        today: TODAY,
    });

    assert.equal(eligible.eligible, true);
    assert.deepEqual(
        eligible.entries.map((entry) => [
            entry.season_number,
            entry.season_name,
            entry.season_air_date,
            entry.image_url,
            entry.profile_rank,
        ]),
        [
            [2, "Season 2", "2025-06-01", "https://image.tmdb.org/t/p/w500/s2.jpg", 3],
            [3, "Season 3", "2027-01-01", "https://image.tmdb.org/t/p/w500/s3.jpg", 3],
        ],
    );
});

test("a season log removes a season only on or after the last episode air date", () => {
    const fandom = makeFandom({ rank: 3 });
    const seasonDetailsByNumber = {
        2: {
            episodes: [
                { episode_number: 1, air_date: "2025-06-01" },
                { episode_number: 8, air_date: "2025-07-20" },
            ],
        },
    };

    const watchedMidSeason = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        seasonDetailsByNumber,
        mediaLogs: [{ season_number: 2, log_level: "season", watched_on: "2025-07-01" }],
        today: TODAY,
    });
    assert.deepEqual(
        watchedMidSeason.entries.map((entry) => entry.season_number),
        [2, 3],
    );

    const watchedOnFinale = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        seasonDetailsByNumber,
        mediaLogs: [{ season_number: 2, log_level: "season", watched_on: "2025-07-20" }],
        today: TODAY,
    });
    assert.deepEqual(
        watchedOnFinale.entries.map((entry) => entry.season_number),
        [3],
    );
});

test("upcoming seasons stay when an entire-series log is older than their last episode", () => {
    const fandom = makeFandom({ rank: 3 });
    const seasonDetailsByNumber = {
        2: { episodes: [{ episode_number: 8, air_date: "2025-07-20" }] },
        3: {
            episodes: [
                { episode_number: 1, air_date: "2027-01-01" },
                { episode_number: 8, air_date: "2027-02-19" },
            ],
        },
    };

    const seriesLog = {
        log_level: "entire",
        season_number: null,
        episode_number: null,
        watched_on: "2025-08-01",
    };
    const afterSeriesLog = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        seasonDetailsByNumber,
        mediaLogs: [seriesLog],
        today: TODAY,
    });
    assert.deepEqual(
        afterSeriesLog.entries.map((entry) => entry.season_number),
        [3],
    );

    const earlySeasonLog = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        seasonDetailsByNumber,
        mediaLogs: [{ season_number: 3, log_level: "season", watched_on: "2027-02-01" }],
        today: TODAY,
    });
    assert.deepEqual(
        earlySeasonLog.entries.map((entry) => entry.season_number),
        [2, 3],
    );
});

test("evaluateFollowedShow reports watched or missing seasons", () => {
    const fandom = makeFandom({ rank: 3 });
    const watched = evaluateFollowedShow({
        fandom,
        showDetails: makeShow({ seasons: makeReleasedOnlySeasons() }),
        mediaLogs: [{ season_number: 2, log_level: "season", watched_on: "2025-06-02" }],
        episodeLogs: [],
        today: TODAY,
    });
    assert.equal(watched.eligible, false);
    assert.equal(watched.reason, "watched");
    assert.deepEqual(watched.entries, []);

    const noSeason = evaluateFollowedShow({
        fandom,
        showDetails: makeShow({
            seasons: [{ season_number: 0, air_date: "2020-01-01", episode_count: 2 }],
        }),
        today: TODAY,
    });
    assert.equal(noSeason.eligible, false);
    assert.equal(noSeason.reason, "no-candidate-season");
});

test("buildUserGeneratedItems keeps positions within TV and Anime TV sections", () => {
    const shows = {
        1: {
            ok: true,
            details: makeShow({
                id: 1,
                name: "TV One",
                seasons: makeReleasedOnlySeasons(),
            }),
        },
        2: {
            ok: true,
            details: makeShow({
                id: 2,
                name: "TV Two",
                seasons: makeReleasedOnlySeasons(),
            }),
        },
        3: {
            ok: true,
            details: makeShow({
                id: 3,
                name: "Anime One",
                seasons: makeReleasedOnlySeasons(),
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
                seasons: makeReleasedOnlySeasons(),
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

test("buildUserGeneratedItems lists one card per season and keeps a show's seasons together", () => {
    const shows = {
        1: { ok: true, details: makeShow({ id: 1, name: "Alpha Show" }) },
        2: {
            ok: true,
            details: makeShow({ id: 2, name: "Beta Show", seasons: makeReleasedOnlySeasons() }),
        },
    };
    const follows = [
        makeFandom({ media_id: "1", rank: 1 }),
        makeFandom({ media_id: "2", rank: 2 }),
    ];

    const result = buildUserGeneratedItems({
        followedShows: follows,
        showResults: new Map(Object.entries(shows)),
        today: TODAY,
    });

    assert.deepEqual(
        result.items.map((item) => [item.media_id, item.season_number, item.rank]),
        [
            ["1", 2, 1],
            ["1", 3, 2],
            ["2", 2, 3],
        ],
    );
});

test("buildUserGeneratedItems uses TMDB season details for the watched threshold", () => {
    const show = {
        ok: true,
        details: makeShow({ seasons: makeReleasedOnlySeasons() }),
        seasonDetails: new Map([
            [2, { episodes: [{ episode_number: 8, air_date: "2025-07-20" }] }],
        ]),
    };

    const result = buildUserGeneratedItems({
        followedShows: [makeFandom({ media_id: "100" })],
        showResults: new Map([["100", show]]),
        logsByMediaId: new Map([
            ["100", [{ season_number: 2, log_level: "season", watched_on: "2025-07-01" }]],
        ]),
        today: TODAY,
    });

    assert.deepEqual(
        result.items.map((item) => item.season_number),
        [2],
    );
});

test("a failed TMDB lookup keeps every existing season for a show and drops them after unfollow", () => {
    const existingItems = [2, 3].map((seasonNumber, index) => ({
        id: `item-${seasonNumber}`,
        media_id: "100",
        media_type: "tv",
        is_anime: false,
        media_title: "Test Show",
        image_url: "https://image.tmdb.org/t/p/w500/s.jpg",
        season_number: seasonNumber,
        season_name: `Season ${seasonNumber}`,
        season_air_date: seasonNumber === 2 ? "2025-06-01" : "2027-01-01",
        profile_rank: 1,
        rank: index + 1,
    }));

    const carried = buildUserGeneratedItems({
        followedShows: [makeFandom()],
        showResults: new Map([["100", { ok: false, error: "503" }]]),
        existingItems,
        today: TODAY,
    });

    assert.deepEqual(
        carried.items.map((item) => [item.media_id, item.season_number, item.rank]),
        [
            ["100", 2, 1],
            ["100", 3, 2],
        ],
    );
    assert.deepEqual(carried.unavailableShowIds, ["100"]);

    const noFollow = buildUserGeneratedItems({
        followedShows: [],
        showResults: new Map(),
        existingItems,
        today: TODAY,
    });

    assert.equal(noFollow.items.length, 0);
});
