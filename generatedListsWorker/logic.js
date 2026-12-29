const LIST_DEFINITION = Object.freeze({
    key: "new-seasons",
    name: "New Seasons to Watch",
    description:
        "TV and anime shows you follow with a new season you have not watched yet. Updates automatically.",
});

const ANIME_GENRE_ID = 16;
const ANIME_LANGUAGE = "ja";
const ANIME_ORIGIN_COUNTRY = "JP";

function formatDateOnly(value) {
    if (!value) return null;

    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        return value.toISOString().slice(0, 10);
    }

    const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
    return match ? match[1] : null;
}

function todayDateOnly(now = new Date()) {
    return formatDateOnly(now);
}

function getLookupValue(lookup, key) {
    if (!lookup) return undefined;
    if (lookup instanceof Map) {
        return lookup.get(String(key)) ?? lookup.get(key);
    }
    return lookup[String(key)] ?? lookup[key];
}

function normalizeProfileRank(value) {
    if (value === null || value === undefined || value === "") return null;
    const rank = Number(value);
    return Number.isFinite(rank) ? rank : null;
}

function getProfileRankSortValue(rank) {
    const normalized = normalizeProfileRank(rank);
    return normalized ?? 0;
}

function isAnimeShow(showDetails) {
    const genres = Array.isArray(showDetails?.genres) ? showDetails.genres : [];
    const genreIds = Array.isArray(showDetails?.genre_ids) ? showDetails.genre_ids : [];
    const isAnimation =
        genres.some((genre) => Number(genre?.id) === ANIME_GENRE_ID) ||
        genreIds.some((id) => Number(id) === ANIME_GENRE_ID);

    if (!isAnimation) return false;

    const originCountries = Array.isArray(showDetails?.origin_country)
        ? showDetails.origin_country
        : [];

    return (
        originCountries.includes(ANIME_ORIGIN_COUNTRY) ||
        showDetails?.original_language === ANIME_LANGUAGE
    );
}

function getLatestReleasedSeason(showDetails, today) {
    const seasons = Array.isArray(showDetails?.seasons) ? showDetails.seasons : [];
    const releasedSeasons = seasons.filter((season) => {
        const seasonNumber = Number(season?.season_number);
        const airDate = formatDateOnly(season?.air_date);
        const episodeCount = Number(season?.episode_count);

        if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) return false;
        if (!airDate || !today || airDate > today) return false;
        if (season.episode_count !== undefined && season.episode_count !== null) {
            return Number.isFinite(episodeCount) && episodeCount > 0;
        }
        return true;
    });

    if (releasedSeasons.length === 0) return null;

    return releasedSeasons.reduce((latest, season) =>
        Number(season.season_number) > Number(latest.season_number) ? season : latest,
    );
}

// A log without a season or episode is the app's "Entire Series" log.
function isEntireSeriesLog(log) {
    if (log?.log_level === "season" || log?.log_level === "episode") return false;
    return !log?.season_number && !log?.episode_number;
}

function isSeasonLogFor(log, seasonNumber) {
    if (!log?.season_number || log?.log_level === "entire" || log?.log_level === "episode") {
        return false;
    }
    return Number(log.season_number) === Number(seasonNumber) && !log.episode_number;
}

function countsAsWatched(log, targetSeasonNumber, seasonAirDate) {
    const watchedOn = formatDateOnly(log?.watched_on);
    if (!watchedOn || !seasonAirDate) return false;
    if (watchedOn < seasonAirDate) return false;

    return isEntireSeriesLog(log) || isSeasonLogFor(log, targetSeasonNumber);
}

function hasCompletedSeasonViaEpisodes(
    episodeLogs,
    targetSeasonNumber,
    seasonAirDate,
    episodeCount,
) {
    const totalEpisodes = Number(episodeCount);
    if (!Array.isArray(episodeLogs) || episodeLogs.length === 0) return false;
    if (!Number.isInteger(totalEpisodes) || totalEpisodes <= 0) return false;
    if (!seasonAirDate) return false;

    const watchedEpisodes = new Set();

    for (const log of episodeLogs) {
        if (Number(log?.season_number) !== Number(targetSeasonNumber)) continue;

        const watchedOn = formatDateOnly(log?.watched_at);
        if (!watchedOn || watchedOn < seasonAirDate) continue;

        const episodeNumber = Number(log.episode_number);
        if (Number.isFinite(episodeNumber) && episodeNumber > 0) {
            watchedEpisodes.add(episodeNumber);
        }
    }

    return watchedEpisodes.size >= totalEpisodes;
}

function evaluateFollowedShow({ fandom, showDetails, mediaLogs = [], episodeLogs = [], today }) {
    const targetSeason = getLatestReleasedSeason(showDetails, today);
    if (!targetSeason) {
        return { eligible: false, reason: "no-released-season" };
    }

    const targetSeasonNumber = Number(targetSeason.season_number);
    const seasonAirDate = formatDateOnly(targetSeason.air_date);
    const showLogs = (mediaLogs || []).filter(
        (log) => !log?.media_id || String(log.media_id) === String(fandom.media_id),
    );

    const seasonWatched = showLogs.some((log) =>
        countsAsWatched(log, targetSeasonNumber, seasonAirDate),
    );
    const episodesWatched = hasCompletedSeasonViaEpisodes(
        episodeLogs,
        targetSeasonNumber,
        seasonAirDate,
        targetSeason.episode_count,
    );

    if (seasonWatched || episodesWatched) {
        return { eligible: false, reason: "watched" };
    }

    const mediaId = String(fandom.media_id);
    const isAnime =
        typeof fandom.is_anime === "boolean" ? fandom.is_anime : isAnimeShow(showDetails);
    const posterPath = targetSeason.poster_path || showDetails?.poster_path || null;
    const imageUrl = posterPath
        ? `https://image.tmdb.org/t/p/w500${posterPath}`
        : fandom.image_url || null;

    return {
        eligible: true,
        entry: {
            media_id: mediaId,
            media_type: "tv",
            is_anime: isAnime,
            media_title: showDetails?.name || fandom.title || `TV Show ${mediaId}`,
            image_url: imageUrl,
            season_number: targetSeasonNumber,
            season_name: targetSeason.name || `Season ${targetSeasonNumber}`,
            season_air_date: seasonAirDate,
            profile_rank: normalizeProfileRank(fandom.rank),
            _sort_created_at: fandom.created_at || null,
        },
    };
}

function dedupeFollows(followedShows) {
    const sorted = [...(followedShows || [])].sort((a, b) => {
        const rankDiff = getProfileRankSortValue(a.rank) - getProfileRankSortValue(b.rank);
        if (rankDiff !== 0) return rankDiff;

        const createdDiff =
            new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
        if (createdDiff !== 0) return createdDiff;

        return String(a.media_id).localeCompare(String(b.media_id));
    });

    const seen = new Set();
    return sorted.filter((fandom) => {
        const mediaId = String(fandom.media_id);
        if (seen.has(mediaId)) return false;
        seen.add(mediaId);
        return true;
    });
}

function carryForwardEntry(previousItem, fandom) {
    return {
        media_id: String(previousItem.media_id),
        media_type: "tv",
        is_anime:
            typeof previousItem.is_anime === "boolean"
                ? previousItem.is_anime
                : Boolean(fandom?.is_anime),
        media_title: previousItem.media_title || fandom?.title || "Unknown",
        image_url: previousItem.image_url || fandom?.image_url || null,
        season_number: Number(previousItem.season_number),
        season_name:
            previousItem.season_name || `Season ${Number(previousItem.season_number) || 1}`,
        season_air_date: formatDateOnly(previousItem.season_air_date),
        profile_rank: normalizeProfileRank(fandom?.rank ?? previousItem.profile_rank),
        _sort_created_at: fandom?.created_at || null,
    };
}

function rankEntries(entries) {
    const sections = [
        entries.filter((entry) => !entry.is_anime),
        entries.filter((entry) => entry.is_anime),
    ];

    const rankedItems = [];

    sections.forEach((sectionEntries) => {
        const sorted = [...sectionEntries].sort((a, b) => {
            const rankDiff =
                getProfileRankSortValue(a.profile_rank) - getProfileRankSortValue(b.profile_rank);
            if (rankDiff !== 0) return rankDiff;

            const createdDiff =
                new Date(b._sort_created_at || 0).getTime() -
                new Date(a._sort_created_at || 0).getTime();
            if (createdDiff !== 0) return createdDiff;

            const titleDiff = String(a.media_title || "").localeCompare(
                String(b.media_title || ""),
            );
            if (titleDiff !== 0) return titleDiff;

            return String(a.media_id).localeCompare(String(b.media_id));
        });

        sorted.forEach((entry, index) => {
            rankedItems.push({
                list_id: entry.list_id,
                media_id: entry.media_id,
                media_type: "tv",
                is_anime: Boolean(entry.is_anime),
                media_title: entry.media_title,
                image_url: entry.image_url,
                season_number: entry.season_number,
                season_name: entry.season_name,
                season_air_date: entry.season_air_date,
                profile_rank: entry.profile_rank,
                rank: index + 1,
            });
        });
    });

    return rankedItems;
}

/**
 * Builds one user's read-only generated list items.
 * A failed TMDB lookup keeps the previous row for that followed show, so a
 * temporary upstream outage does not drop items from the list.
 */
function buildUserGeneratedItems({
    followedShows = [],
    showResults = new Map(),
    logsByMediaId = new Map(),
    episodeLogsByMediaId = new Map(),
    existingItems = [],
    today = todayDateOnly(),
}) {
    const dedupedFollows = dedupeFollows(followedShows);
    const unavailableShowIds = new Set();
    const candidates = [];

    for (const fandom of dedupedFollows) {
        const mediaId = String(fandom.media_id);
        const showResult = getLookupValue(showResults, mediaId);

        if (!showResult?.ok) {
            unavailableShowIds.add(mediaId);
            const previousItem = (existingItems || []).find(
                (item) => String(item.media_id) === mediaId,
            );
            if (previousItem) {
                candidates.push(carryForwardEntry(previousItem, fandom));
            }
            continue;
        }

        const result = evaluateFollowedShow({
            fandom,
            showDetails: showResult.details,
            mediaLogs: getLookupValue(logsByMediaId, mediaId) || [],
            episodeLogs: getLookupValue(episodeLogsByMediaId, mediaId) || [],
            today,
        });

        if (result.eligible) {
            candidates.push(result.entry);
        }
    }

    return {
        items: rankEntries(candidates),
        unavailableShowIds: Array.from(unavailableShowIds),
    };
}

module.exports = {
    LIST_DEFINITION,
    formatDateOnly,
    todayDateOnly,
    getLatestReleasedSeason,
    isAnimeShow,
    isEntireSeriesLog,
    isSeasonLogFor,
    countsAsWatched,
    hasCompletedSeasonViaEpisodes,
    evaluateFollowedShow,
    buildUserGeneratedItems,
};
