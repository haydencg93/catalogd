const test = require("node:test");
const assert = require("node:assert/strict");

const {
    formatDateOnly,
    addYearsDateOnly,
    getReleasedSeasons,
    getUpcomingSeasons,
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

test("getReleasedSeasons returns every released regular season and ignores specials, future seasons, and empty seasons", () => {
    const show = makeShow({
        seasons: [
            { season_number: 0, name: "Specials", air_date: "2020-01-01", episode_count: 2 },
            { season_number: 1, name: "Season 1", air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, name: "Season 2", air_date: TODAY, episode_count: 8 },
            { season_number: 3, name: "Season 3", air_date: "2027-01-01", episode_count: 8 },
            { season_number: 4, name: "Season 4", air_date: "2025-01-01", episode_count: 0 },
            {
                season_number: 1,
                name: "Season 1 duplicate",
                air_date: "2020-01-01",
                episode_count: 10,
            },
            { season_number: 5, name: "Season 5", air_date: "2024-01-01" },
        ],
    });

    assert.deepEqual(
        getReleasedSeasons(show, TODAY).map((season) => season.season_number),
        [1, 2, 5],
    );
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

test("today's premiere without an episode count is upcoming, not released", () => {
    const show = makeShow({
        seasons: [
            { season_number: 1, air_date: "2020-01-01", episode_count: 10 },
            { season_number: 2, air_date: TODAY, episode_count: 0 },
        ],
    });

    assert.deepEqual(
        getReleasedSeasons(show, TODAY).map((season) => season.season_number),
        [1],
    );
    assert.deepEqual(
        getUpcomingSeasons(show, TODAY).map((season) => season.season_number),
        [2],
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

test("getSeasonLastAirDate uses the last aired episode date and ignores future episodes", () => {
    const season = { season_number: 2, air_date: "2025-06-01", episode_count: 3 };
    const details = {
        episodes: [
            { episode_number: 1, air_date: "2025-06-01" },
            { episode_number: 2, air_date: "2025-06-08" },
            { episode_number: 3, air_date: "2025-06-15" },
        ],
    };

    assert.equal(getSeasonLastAirDate(season, details, TODAY), "2025-06-15");
    assert.equal(getSeasonLastAirDate(season, null, TODAY), "2025-06-01");
    assert.equal(
        getSeasonLastAirDate(season, { episodes: [{ episode_number: 1, air_date: null }] }, TODAY),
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
            TODAY,
        ),
        "2025-06-08",
    );

    const splitSeason = { season_number: 3, air_date: "2025-10-12", episode_count: 13 };
    const splitDetails = {
        episodes: [
            { episode_number: 12, air_date: "2025-12-28" },
            { episode_number: 13, air_date: "2027-01-09" },
        ],
    };
    assert.equal(getSeasonLastAirDate(splitSeason, splitDetails, TODAY), "2025-12-28");
    assert.equal(getSeasonLastAirDate(splitSeason, splitDetails, "2027-01-09"), "2027-01-09");
    assert.equal(
        getSeasonLastAirDate(
            splitSeason,
            { episodes: [{ episode_number: 1, air_date: "2027-02-01" }] },
            TODAY,
        ),
        "2027-02-01",
    );
});

test("getSeasonEpisodeCount counts aired episodes and falls back when dates are missing", () => {
    const splitSeason = { season_number: 3, air_date: "2025-10-12", episode_count: 13 };
    const splitDetails = {
        episodes: [
            { episode_number: 12, air_date: "2025-12-28" },
            { episode_number: 13, air_date: "2027-01-09" },
        ],
    };

    assert.equal(getSeasonEpisodeCount(splitSeason, splitDetails, TODAY), 1);
    assert.equal(getSeasonEpisodeCount(splitSeason, splitDetails, "2027-01-09"), 2);
    assert.equal(
        getSeasonEpisodeCount(
            { episode_count: 8 },
            { episodes: [{ episode_number: 1, air_date: "2027-02-01" }] },
            TODAY,
        ),
        0,
    );
    assert.equal(
        getSeasonEpisodeCount({ episode_count: 8 }, { episodes: [{ episode_number: 1 }] }, TODAY),
        8,
    );
    assert.equal(
        getSeasonEpisodeCount(
            { episode_count: 0 },
            {
                episodes: [{ episode_number: 1 }, { episode_number: 2 }, { episode_number: 0 }],
            },
            TODAY,
        ),
        2,
    );
    assert.equal(getSeasonEpisodeCount({}, null, TODAY), 0);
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
    assert.equal(
        hasCompletedSeasonViaEpisodes(allEpisodes, 2, "2025-06-01", 4, [1, 2, 3, 4]),
        true,
    );
    assert.equal(hasCompletedSeasonViaEpisodes(allEpisodes, 2, "2025-06-01", 4, [1, 2, 3]), false);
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

    const seasonOneLog = { season_number: 1, log_level: "season", watched_on: "2024-01-01" };
    const watchedMidSeason = evaluateFollowedShow({
        fandom,
        showDetails: makeShow(),
        seasonDetailsByNumber,
        mediaLogs: [
            seasonOneLog,
            { season_number: 2, log_level: "season", watched_on: "2025-07-01" },
        ],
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
        mediaLogs: [
            seasonOneLog,
            { season_number: 2, log_level: "season", watched_on: "2025-07-20" },
        ],
        today: TODAY,
    });
    assert.deepEqual(
        watchedOnFinale.entries.map((entry) => entry.season_number),
        [3],
    );
});

test("upcoming seasons stay listed even with an early season log", () => {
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
        mediaLogs: [
            { season_number: 1, log_level: "season", watched_on: "2024-01-01" },
            { season_number: 2, log_level: "season", watched_on: "2025-08-01" },
            { season_number: 3, log_level: "season", watched_on: "2027-02-01" },
        ],
        today: TODAY,
    });
    assert.deepEqual(
        earlySeasonLog.entries.map((entry) => entry.season_number),
        [3],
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

test("a logged split season returns with its next episode date until new episodes air", () => {
    const fandom = makeFandom({ media_id: "63926", rank: 2 });
    const showDetails = {
        id: 63926,
        name: "One-Punch Man",
        seasons: [
            { season_number: 1, name: "Season 1", air_date: "2015-10-05", episode_count: 12 },
            { season_number: 2, name: "Season 2", air_date: "2019-04-10", episode_count: 12 },
            { season_number: 3, name: "Season 3", air_date: "2025-10-12", episode_count: 13 },
        ],
    };
    const seasonDetailsByNumber = {
        3: {
            episodes: [
                { episode_number: 1, air_date: "2025-10-12" },
                { episode_number: 12, air_date: "2025-12-28" },
                { episode_number: 13, air_date: "2027-01-09" },
            ],
        },
    };
    const mediaLogs = [
        { season_number: 2, log_level: "item", watched_on: "2026-01-13" },
        { season_number: 3, log_level: "item", watched_on: "2026-02-22" },
        { log_level: "entire", watched_on: "2026-02-22" },
    ];

    const beforePart2 = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber,
        mediaLogs,
        today: "2026-12-29",
    });
    assert.equal(beforePart2.eligible, true);
    assert.deepEqual(
        beforePart2.entries.map((entry) => [
            entry.season_number,
            entry.season_air_date,
            entry.is_returning,
        ]),
        [[3, "2027-01-09", true]],
    );

    const duringPart2 = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber,
        mediaLogs,
        today: "2027-01-10",
    });
    assert.equal(duringPart2.eligible, true);
    assert.deepEqual(
        duringPart2.entries.map((entry) => [
            entry.season_number,
            entry.season_air_date,
            entry.is_returning,
        ]),
        [[3, "2025-10-12", false]],
    );

    const farFutureEpisode = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber: {
            3: {
                episodes: [
                    { episode_number: 12, air_date: "2025-12-28" },
                    { episode_number: 13, air_date: "2028-01-09" },
                ],
            },
        },
        mediaLogs,
        today: "2026-12-29",
    });
    assert.equal(farFutureEpisode.eligible, false);
    assert.equal(farFutureEpisode.reason, "watched");
});

test("episode tracker completion for a split season counts only aired episodes", () => {
    const fandom = makeFandom({ media_id: "63926", rank: 2 });
    const showDetails = {
        id: 63926,
        name: "One-Punch Man",
        seasons: [
            { season_number: 3, name: "Season 3", air_date: "2025-10-12", episode_count: 13 },
        ],
    };
    const airedDate = (episodeNumber) =>
        new Date(Date.UTC(2025, 9, 12 + (episodeNumber - 1) * 7)).toISOString().slice(0, 10);
    const episodes = Array.from({ length: 12 }, (_, index) => ({
        episode_number: index + 1,
        air_date: airedDate(index + 1),
    }));
    episodes.push({ episode_number: 13, air_date: "2027-01-09" });
    const seasonDetailsByNumber = { 3: { episodes } };

    const completeLogs = episodes.slice(0, 12).map((episode) => ({
        season_number: 3,
        episode_number: episode.episode_number,
        watched_at: "2026-02-01T12:00:00Z",
    }));
    const complete = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber,
        episodeLogs: completeLogs,
        today: "2026-12-29",
    });
    assert.equal(complete.eligible, true);
    assert.deepEqual(
        complete.entries.map((entry) => [
            entry.season_number,
            entry.season_air_date,
            entry.is_returning,
        ]),
        [[3, "2027-01-09", true]],
    );

    const partial = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber,
        episodeLogs: completeLogs.slice(0, 11),
        today: "2026-12-29",
    });
    assert.equal(partial.eligible, true);
    assert.deepEqual(
        partial.entries.map((entry) => [
            entry.season_number,
            entry.season_air_date,
            entry.is_returning,
        ]),
        [[3, "2025-10-12", false]],
    );

    const checkedFutureEpisode = evaluateFollowedShow({
        fandom,
        showDetails,
        seasonDetailsByNumber,
        episodeLogs: [
            ...completeLogs.slice(0, 11),
            { season_number: 3, episode_number: 13, watched_at: "2026-02-01T12:00:00Z" },
        ],
        today: "2026-12-29",
    });
    assert.deepEqual(
        checkedFutureEpisode.entries.map((entry) => [
            entry.season_number,
            entry.season_air_date,
            entry.is_returning,
        ]),
        [[3, "2025-10-12", false]],
    );
});

test("every unwatched released season after the latest watched season is listed", () => {
    const fandom = makeFandom({ media_id: "124364", rank: 5 });
    const showDetails = {
        id: 124364,
        name: "FROM",
        seasons: [
            { season_number: 1, name: "Season 1", air_date: "2022-02-20", episode_count: 10 },
            { season_number: 2, name: "Season 2", air_date: "2023-04-23", episode_count: 10 },
            { season_number: 3, name: "Season 3", air_date: "2024-09-22", episode_count: 10 },
            { season_number: 4, name: "Season 4", air_date: "2026-04-19", episode_count: 10 },
            { season_number: 5, name: "Season 5", air_date: null, episode_count: 0 },
        ],
    };
    const mediaLogs = [
        { season_number: 1, log_level: "season", watched_on: "2026-12-25" },
        { season_number: 2, log_level: "season", watched_on: "2026-12-27" },
    ];

    const result = evaluateFollowedShow({ fandom, showDetails, mediaLogs, today: TODAY });

    assert.equal(result.eligible, true);
    assert.deepEqual(
        result.entries.map((entry) => [entry.season_number, entry.season_name]),
        [
            [3, "Season 3"],
            [4, "Season 4"],
        ],
    );
});

test("earlier unwatched seasons before the latest watched season are not listed", () => {
    const fandom = makeFandom({ media_id: "119051", rank: 8 });
    const showDetails = {
        id: 119051,
        name: "Wednesday",
        seasons: [
            { season_number: 1, name: "Season 1", air_date: "2022-11-23", episode_count: 8 },
            { season_number: 2, name: "Season 2", air_date: "2025-08-06", episode_count: 8 },
        ],
    };

    const result = evaluateFollowedShow({
        fandom,
        showDetails,
        mediaLogs: [{ season_number: 2, log_level: "item", watched_on: "2026-01-17" }],
        today: TODAY,
    });

    assert.equal(result.eligible, false);
    assert.equal(result.reason, "watched");
});

test("an unaired show and a premiere without an episode count stay listed", () => {
    const unaired = evaluateFollowedShow({
        fandom: makeFandom({ media_id: "200" }),
        showDetails: makeShow({
            id: 200,
            name: "New Show",
            seasons: [{ season_number: 1, air_date: "2027-03-01", episode_count: 0 }],
        }),
        today: TODAY,
    });
    assert.deepEqual(
        unaired.entries.map((entry) => entry.season_number),
        [1],
    );

    const premiereDay = evaluateFollowedShow({
        fandom: makeFandom(),
        showDetails: makeShow({
            seasons: [
                { season_number: 1, name: "Season 1", air_date: "2020-01-01", episode_count: 10 },
                { season_number: 2, name: "Season 2", air_date: TODAY, episode_count: 0 },
            ],
        }),
        mediaLogs: [{ season_number: 1, log_level: "season", watched_on: "2024-01-01" }],
        today: TODAY,
    });
    assert.deepEqual(
        premiereDay.entries.map((entry) => entry.season_number),
        [2],
    );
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
    const seasonOneWatched = [{ season_number: 1, log_level: "season", watched_on: "2024-01-01" }];
    const logsByMediaId = new Map([
        ["1", seasonOneWatched],
        ["2", seasonOneWatched],
        ["3", seasonOneWatched],
        ["4", seasonOneWatched],
    ]);

    const result = buildUserGeneratedItems({
        followedShows: follows,
        showResults: new Map(Object.entries(shows)),
        logsByMediaId,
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
            ["1", 1, 1],
            ["1", 2, 2],
            ["1", 3, 3],
            ["2", 1, 4],
            ["2", 2, 5],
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
    const seasonOneLog = { season_number: 1, log_level: "season", watched_on: "2024-01-01" };

    const midSeason = buildUserGeneratedItems({
        followedShows: [makeFandom({ media_id: "100" })],
        showResults: new Map([["100", show]]),
        logsByMediaId: new Map([
            [
                "100",
                [seasonOneLog, { season_number: 2, log_level: "season", watched_on: "2025-07-01" }],
            ],
        ]),
        today: TODAY,
    });
    assert.deepEqual(
        midSeason.items.map((item) => item.season_number),
        [2],
    );

    const onFinale = buildUserGeneratedItems({
        followedShows: [makeFandom({ media_id: "100" })],
        showResults: new Map([["100", show]]),
        logsByMediaId: new Map([
            [
                "100",
                [seasonOneLog, { season_number: 2, log_level: "season", watched_on: "2025-07-20" }],
            ],
        ]),
        today: TODAY,
    });
    assert.deepEqual(onFinale.items, []);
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
