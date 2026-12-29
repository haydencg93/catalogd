const LIST_DEFINITION = Object.freeze({
    key: "new-seasons",
    name: "New Seasons to Watch",
    description:
        "TV and anime shows you follow with seasons you have not watched yet, or new episodes releasing in the next year. Updates automatically.",
});

const ANIME_GENRE_ID = 16;
const ANIME_LANGUAGE = "ja";
const ANIME_ORIGIN_COUNTRY = "JP";
const UPCOMING_WINDOW_YEARS = 1;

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

function addYearsDateOnly(value, years) {
    const normalized = formatDateOnly(value);
    if (!normalized) return null;

    const [year, month, day] = normalized.split("-").map(Number);
    const targetYear = year + years;
    const targetMonth = month - 1;
    const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(day, lastDayOfTargetMonth);
    return formatDateOnly(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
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

function getSeasonNumber(season) {
    const seasonNumber = Number(season?.season_number);
    return Number.isInteger(seasonNumber) && seasonNumber > 0 ? seasonNumber : null;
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

// Every regular season whose first episode has already released and that has episodes.
function getReleasedSeasons(showDetails, today) {
    const normalizedToday = formatDateOnly(today);
    if (!normalizedToday) return [];

    const seasons = Array.isArray(showDetails?.seasons) ? showDetails.seasons : [];
    const seenSeasonNumbers = new Set();
    const releasedSeasons = [];

    for (const season of seasons) {
        const seasonNumber = getSeasonNumber(season);
        const airDate = formatDateOnly(season?.air_date);
        const episodeCount = Number(season?.episode_count);

        if (!seasonNumber || seenSeasonNumbers.has(seasonNumber)) continue;
        if (!airDate || airDate > normalizedToday) continue;
        if (season.episode_count !== undefined && season.episode_count !== null) {
            if (!Number.isFinite(episodeCount) || episodeCount <= 0) continue;
        }

        seenSeasonNumbers.add(seasonNumber);
        releasedSeasons.push(season);
    }

    return releasedSeasons.sort((a, b) => getSeasonNumber(a) - getSeasonNumber(b));
}

// Regular seasons whose first episode releases on or after today and within the next year.
function getUpcomingSeasons(showDetails, today) {
    const normalizedToday = formatDateOnly(today);
    const windowEnd = addYearsDateOnly(normalizedToday, UPCOMING_WINDOW_YEARS);
    const seasons = Array.isArray(showDetails?.seasons) ? showDetails.seasons : [];
    if (!normalizedToday || !windowEnd) return [];

    const seenSeasonNumbers = new Set();
    const upcomingSeasons = [];

    for (const season of seasons) {
        const seasonNumber = getSeasonNumber(season);
        const airDate = formatDateOnly(season?.air_date);
        if (!seasonNumber || !airDate) continue;
        if (seenSeasonNumbers.has(seasonNumber)) continue;
        if (airDate < normalizedToday || airDate > windowEnd) continue;

        seenSeasonNumbers.add(seasonNumber);
        upcomingSeasons.push(season);
    }

    return upcomingSeasons.sort((a, b) => getSeasonNumber(a) - getSeasonNumber(b));
}

function getSeasonEpisodes(seasonDetails) {
    return Array.isArray(seasonDetails?.episodes) ? seasonDetails.episodes : [];
}

function getNumberedSeasonEpisodes(seasonDetails) {
    return getSeasonEpisodes(seasonDetails).filter((episode) => {
        const episodeNumber = Number(episode?.episode_number);
        return Number.isFinite(episodeNumber) && episodeNumber > 0;
    });
}

// Numbered episodes with an air date, one per episode number, sorted by air date.
// Episodes before the season air date are ignored.
function getDatedSeasonEpisodes(season, seasonDetails) {
    const seasonAirDate = formatDateOnly(season?.air_date);
    const seenEpisodeNumbers = new Set();
    const datedEpisodes = [];

    for (const episode of getNumberedSeasonEpisodes(seasonDetails)) {
        const airDate = formatDateOnly(episode?.air_date);
        if (!airDate) continue;
        if (seasonAirDate && airDate < seasonAirDate) continue;

        const episodeNumber = Number(episode.episode_number);
        if (seenEpisodeNumbers.has(episodeNumber)) continue;
        seenEpisodeNumbers.add(episodeNumber);
        datedEpisodes.push({ episodeNumber, airDate });
    }

    return datedEpisodes.sort((a, b) => a.airDate.localeCompare(b.airDate));
}

function getAiredSeasonEpisodes(season, seasonDetails, today) {
    const normalizedToday = formatDateOnly(today);
    return getDatedSeasonEpisodes(season, seasonDetails).filter(
        (episode) => !normalizedToday || episode.airDate <= normalizedToday,
    );
}

// Release date of the last episode that has aired on or before `today`.
// Episodes that have not aired yet are ignored, so a season with a mid-season
// break counts the part that has already aired. Falls back to the season air date
// when TMDB does not list episode air dates. When TMDB only lists future episode
// air dates, the latest listed date is returned so the season stays unwatched.
function getSeasonLastAirDate(season, seasonDetails, today = todayDateOnly()) {
    const seasonAirDate = formatDateOnly(season?.air_date);
    const datedEpisodes = getDatedSeasonEpisodes(season, seasonDetails);
    const airedEpisodes = getAiredSeasonEpisodes(season, seasonDetails, today);
    const episodesToUse = airedEpisodes.length > 0 ? airedEpisodes : datedEpisodes;
    const lastEpisode = episodesToUse[episodesToUse.length - 1];

    return lastEpisode?.airDate || seasonAirDate;
}

// Number of episodes that have aired on or before `today`. Uses the episode air
// dates from TMDB season details when they exist, so future episodes in a split
// season do not block season completion. Falls back to the season episode count,
// then to the number of listed episodes, when no air dates are available.
function getSeasonEpisodeCount(season, seasonDetails, today = todayDateOnly()) {
    const datedEpisodes = getDatedSeasonEpisodes(season, seasonDetails);
    if (datedEpisodes.length > 0) {
        return getAiredSeasonEpisodes(season, seasonDetails, today).length;
    }

    const seasonEpisodeCount = Number(season?.episode_count);
    if (Number.isFinite(seasonEpisodeCount) && seasonEpisodeCount > 0) {
        return seasonEpisodeCount;
    }

    return getNumberedSeasonEpisodes(seasonDetails).length;
}

// Episode numbers of a season that have aired on or before `today`.
// Returns null when TMDB does not list episode air dates, so callers fall back
// to the episode count.
function getAiredEpisodeNumbers(season, seasonDetails, today = todayDateOnly()) {
    const datedEpisodes = getDatedSeasonEpisodes(season, seasonDetails);
    if (datedEpisodes.length === 0) return null;

    return new Set(
        getAiredSeasonEpisodes(season, seasonDetails, today).map(
            (episode) => episode.episodeNumber,
        ),
    );
}

// First episode of a season that airs after `today` and within `windowEnd`.
function getNextEpisodeAirDate(season, seasonDetails, today, windowEnd) {
    const normalizedToday = formatDateOnly(today);
    const normalizedWindowEnd = formatDateOnly(windowEnd);
    if (!normalizedToday) return null;

    for (const episode of getDatedSeasonEpisodes(season, seasonDetails)) {
        if (episode.airDate <= normalizedToday) continue;
        if (normalizedWindowEnd && episode.airDate > normalizedWindowEnd) return null;
        return episode.airDate;
    }

    return null;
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

// A season counts as watched only when the log date is on or after `watchedThresholdDate`.
// For season and entire-series logs the threshold is the last aired episode's air date.
function countsAsWatched(log, targetSeasonNumber, watchedThresholdDate) {
    const watchedOn = formatDateOnly(log?.watched_on);
    if (!watchedOn || !watchedThresholdDate) return false;
    if (watchedOn < watchedThresholdDate) return false;

    return isEntireSeriesLog(log) || isSeasonLogFor(log, targetSeasonNumber);
}

function hasCompletedSeasonViaEpisodes(
    episodeLogs,
    targetSeasonNumber,
    seasonAirDate,
    episodeCount,
    airedEpisodeNumbers = null,
) {
    const totalEpisodes = Number(episodeCount);
    if (!Array.isArray(episodeLogs) || episodeLogs.length === 0) return false;
    if (!Number.isInteger(totalEpisodes) || totalEpisodes <= 0) return false;
    if (!seasonAirDate) return false;

    let airedNumbers = null;
    if (airedEpisodeNumbers instanceof Set) {
        airedNumbers = airedEpisodeNumbers;
    } else if (Array.isArray(airedEpisodeNumbers)) {
        airedNumbers = new Set(airedEpisodeNumbers.map(Number));
    }

    const watchedEpisodes = new Set();

    for (const log of episodeLogs) {
        if (Number(log?.season_number) !== Number(targetSeasonNumber)) continue;

        const watchedOn = formatDateOnly(log?.watched_at);
        if (!watchedOn || watchedOn < seasonAirDate) continue;

        const episodeNumber = Number(log.episode_number);
        if (!Number.isFinite(episodeNumber) || episodeNumber <= 0) continue;
        if (airedNumbers && !airedNumbers.has(episodeNumber)) continue;

        watchedEpisodes.add(episodeNumber);
    }

    return watchedEpisodes.size >= totalEpisodes;
}

function buildSeasonEntry({
    fandom,
    showDetails,
    season,
    isAnime,
    mediaId,
    isReturning = false,
    seasonAirDate,
}) {
    const seasonNumber = getSeasonNumber(season);
    const posterPath = season.poster_path || showDetails?.poster_path || null;
    const imageUrl = posterPath
        ? `https://image.tmdb.org/t/p/w500${posterPath}`
        : fandom.image_url || null;

    return {
        media_id: mediaId,
        media_type: "tv",
        is_anime: isAnime,
        media_title: showDetails?.name || fandom.title || `TV Show ${mediaId}`,
        image_url: imageUrl,
        season_number: seasonNumber,
        season_name: season.name || `Season ${seasonNumber}`,
        season_air_date: formatDateOnly(seasonAirDate ?? season.air_date),
        is_returning: Boolean(isReturning),
        profile_rank: normalizeProfileRank(fandom.rank),
        _sort_created_at: fandom.created_at || null,
    };
}

// Returns one entry for each released season the user has not watched yet after
// the latest released season they have watched, plus every regular season that
// starts within the next year. A watched season with future episodes within the
// next year stays listed as a returning season with the next episode air date.
// `seasonDetailsByNumber` holds TMDB season details keyed by season number.
function evaluateFollowedShow({
    fandom,
    showDetails,
    seasonDetailsByNumber = [],
    mediaLogs = [],
    episodeLogs = [],
    today = todayDateOnly(),
}) {
    const normalizedToday = formatDateOnly(today) || todayDateOnly();
    const windowEnd = addYearsDateOnly(normalizedToday, UPCOMING_WINDOW_YEARS);
    const releasedSeasons = getReleasedSeasons(showDetails, normalizedToday);
    const upcomingSeasons = getUpcomingSeasons(showDetails, normalizedToday);

    if (releasedSeasons.length === 0 && upcomingSeasons.length === 0) {
        return { eligible: false, entries: [], reason: "no-candidate-season" };
    }

    const mediaId = String(fandom.media_id);
    const showLogs = (mediaLogs || []).filter(
        (log) => !log?.media_id || String(log.media_id) === mediaId,
    );
    const isAnime =
        typeof fandom.is_anime === "boolean" ? fandom.is_anime : isAnimeShow(showDetails);

    const releasedSeasonNumbers = new Set();
    const unwatchedReleasedSeasons = [];
    const returningEntries = [];
    let lastWatchedSeasonNumber = 0;

    for (const season of releasedSeasons) {
        const seasonNumber = getSeasonNumber(season);
        const seasonAirDate = formatDateOnly(season.air_date);
        const seasonDetails = getLookupValue(seasonDetailsByNumber, seasonNumber) || null;
        const watchedThreshold = getSeasonLastAirDate(season, seasonDetails, normalizedToday);

        const seasonWatched = showLogs.some((log) =>
            countsAsWatched(log, seasonNumber, watchedThreshold),
        );
        const episodesWatched = hasCompletedSeasonViaEpisodes(
            episodeLogs,
            seasonNumber,
            seasonAirDate,
            getSeasonEpisodeCount(season, seasonDetails, normalizedToday),
            getAiredEpisodeNumbers(season, seasonDetails, normalizedToday),
        );

        releasedSeasonNumbers.add(seasonNumber);
        if (seasonWatched || episodesWatched) {
            lastWatchedSeasonNumber = Math.max(lastWatchedSeasonNumber, seasonNumber);
            const nextEpisodeAirDate = getNextEpisodeAirDate(
                season,
                seasonDetails,
                normalizedToday,
                windowEnd,
            );
            if (nextEpisodeAirDate) {
                returningEntries.push(
                    buildSeasonEntry({
                        fandom,
                        showDetails,
                        season,
                        isAnime,
                        mediaId,
                        isReturning: true,
                        seasonAirDate: nextEpisodeAirDate,
                    }),
                );
            }
        } else {
            unwatchedReleasedSeasons.push(season);
        }
    }

    const entries = [...returningEntries];

    for (const season of unwatchedReleasedSeasons) {
        const seasonNumber = getSeasonNumber(season);
        if (seasonNumber <= lastWatchedSeasonNumber) continue;
        entries.push(buildSeasonEntry({ fandom, showDetails, season, isAnime, mediaId }));
    }

    for (const season of upcomingSeasons) {
        const seasonNumber = getSeasonNumber(season);
        if (releasedSeasonNumbers.has(seasonNumber)) continue;
        entries.push(buildSeasonEntry({ fandom, showDetails, season, isAnime, mediaId }));
    }

    entries.sort((a, b) => a.season_number - b.season_number);

    if (entries.length === 0) {
        return { eligible: false, entries: [], reason: "watched" };
    }

    return { eligible: true, entries };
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
        is_returning: Boolean(previousItem.is_returning),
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

            const mediaDiff = String(a.media_id).localeCompare(String(b.media_id));
            if (mediaDiff !== 0) return mediaDiff;

            return Number(a.season_number) - Number(b.season_number);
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
                is_returning: Boolean(entry.is_returning),
                profile_rank: entry.profile_rank,
                rank: index + 1,
            });
        });
    });

    return rankedItems;
}

/**
 * Builds one user's read-only generated list items.
 * A show can have one item per unwatched season.
 * A failed TMDB lookup keeps the previous rows for that followed show, so a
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
            const previousItems = (existingItems || []).filter(
                (item) => String(item.media_id) === mediaId,
            );
            for (const previousItem of previousItems) {
                candidates.push(carryForwardEntry(previousItem, fandom));
            }
            continue;
        }

        const result = evaluateFollowedShow({
            fandom,
            showDetails: showResult.details,
            seasonDetailsByNumber: showResult.seasonDetails ?? [],
            mediaLogs: getLookupValue(logsByMediaId, mediaId) || [],
            episodeLogs: getLookupValue(episodeLogsByMediaId, mediaId) || [],
            today,
        });

        if (result.eligible) {
            candidates.push(...result.entries);
        }
    }

    return {
        items: rankEntries(candidates),
        unavailableShowIds: Array.from(unavailableShowIds),
    };
}

module.exports = {
    LIST_DEFINITION,
    UPCOMING_WINDOW_YEARS,
    formatDateOnly,
    todayDateOnly,
    addYearsDateOnly,
    getReleasedSeasons,
    getUpcomingSeasons,
    getSeasonLastAirDate,
    getSeasonEpisodeCount,
    isAnimeShow,
    isEntireSeriesLog,
    isSeasonLogFor,
    countsAsWatched,
    hasCompletedSeasonViaEpisodes,
    evaluateFollowedShow,
    buildUserGeneratedItems,
};
