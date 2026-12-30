export const MAX_PICKS_PER_TITLE = 12;
export const PICK_MATCH_SLOTS = 3;
export const DISPLAY_LIMIT = 12;
export const SECTION_DISPLAY_LIMIT = 6;
export const PICKER_TAG_LIMIT = 25;
export const DESCRIPTION_WORD_LIMIT = 110;
export const MAX_DESCRIPTION_WORD_OPTIONS = 30;
export const MAX_FEATURE_LENGTH = 80;
export const SEARCH_MODE_EACH = "each";
export const SEARCH_MODE_BLEND = "blend";

const STOPWORDS = new Set(
    `a about above across after afterwards again against all almost alone along already also
    although always am among amongst amount an and another any anybody anyhow anyone anything
    anyway anywhere are around as at back be became because become becomes becoming been before
    beforehand behind being below beside besides between beyond bill both bottom but by call can
    cannot cant co computer con could couldnt cry de describe detail did didnt do does doesnt
    doing done down due during each eg eight either eleven else elsewhere empty enough etc even
    ever every everyone everything everywhere except few fifteen fifty fill find fire first five
    for former formerly forty found four from front full further get give go had has hasnt have
    he hence her here hereafter hereby herein hereupon hers herself him himself his how however
    hundred i ie if in inc indeed interest into is it its itself keep last latter latterly least
    less ltd made many may me meanwhile might mill mine more moreover most mostly move much must
    my myself name namely neither never nevertheless next nine no nobody none noone nor not
    nothing now nowhere of off often on once one only onto or other others otherwise our ours
    ourselves out over own part per perhaps please put rather re same see seem seemed seeming
    seems serious several she should show side since sincere six sixty so some somehow someone
    something sometime sometimes somewhere still such system take ten than that the their them
    themselves then thence there thereafter thereby therefore therein thereupon these they thick
    thin third this those though three through throughout thru thus to together too top toward
    towards twelve twenty two un under until up upon us very via was we well were what whatever
    when whence whenever where whereafter whereas whereby wherein whereupon wherever whether
    which while whither who whoever whole whom whose why will with within without would yet you
    your yours yourself yourselves`.split(/\s+/),
);

export function getUniversalId(id, type) {
    if (type === "movie" || type === "tv") {
        return parseInt(id);
    }
    if (type === "book") {
        return parseInt(String(id).replace(/\D/g, ""), 10) + 100000000;
    }
    return id;
}

export function validateVibeInput(currentInputs, newItem) {
    if (currentInputs.length >= 5) {
        return { valid: false, error: "You can only add up to 5 items to define your vibe." };
    }

    const isDuplicate = currentInputs.some((f) => f.universalId === newItem.universalId);
    if (isDuplicate) {
        return { valid: false, error: null }; // Silent drop for duplicates
    }

    return { valid: true };
}

export function getProfileStreamingServices(profile) {
    const streaming = profile?.services?.streaming;
    if (!Array.isArray(streaming)) return [];

    const seen = new Set();
    const ids = [];

    for (const rawId of streaming) {
        if (rawId === null || rawId === undefined) continue;
        const id = String(rawId).trim();
        if (!id || seen.has(id)) continue;

        seen.add(id);
        ids.push(id);
    }

    return ids;
}

export function evaluateStreamingAvailability(providers, userStreamingServices) {
    if (!providers) return false;

    const providerIds = [];
    for (const kind of ["flatrate", "free", "ads"]) {
        if (!Array.isArray(providers[kind])) continue;
        providerIds.push(...providers[kind].map((p) => String(p?.provider_id)));
    }

    const userServices = new Set(
        (Array.isArray(userStreamingServices) ? userStreamingServices : []).map((id) =>
            String(id),
        ),
    );

    return providerIds.some((id) => userServices.has(id));
}

export function normalizePick(feature) {
    return String(feature ?? "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase();
}

export function extractPickerTags(tags) {
    const raw = Array.isArray(tags) ? tags.join(",") : String(tags ?? "");
    const seen = new Set();
    const result = [];

    for (const part of raw.split(",")) {
        const tag = part.trim().replace(/\s+/g, " ");
        if (!tag || tag.length > MAX_FEATURE_LENGTH) continue;

        const key = tag.toLowerCase();
        if (seen.has(key)) continue;

        seen.add(key);
        result.push(tag);

        if (result.length >= PICKER_TAG_LIMIT) break;
    }

    return result;
}

export function extractDescriptionWords(overview) {
    if (!overview || typeof overview !== "string") return [];

    const plainText = overview.replace(/<[^>]*>/g, " ");
    const rawWords = plainText.match(/[A-Za-z][A-Za-z'’-]*/g) || [];
    const seen = new Set();
    const words = [];

    for (const raw of rawWords.slice(0, DESCRIPTION_WORD_LIMIT)) {
        const word = raw
            .toLowerCase()
            .replace(/[’]/g, "'")
            .replace(/'s$/, "")
            .replace(/^'+|'+$/g, "");

        if (word.length < 3) continue;
        if (!/^[a-z][a-z'-]*$/.test(word)) continue;
        if (STOPWORDS.has(word)) continue;
        if (seen.has(word)) continue;

        seen.add(word);
        words.push(word);
    }

    return words;
}

export function buildPickerOptions(tags, overview) {
    const tagOptions = extractPickerTags(tags);
    const tagKeys = new Set(tagOptions.map(normalizePick));
    const wordOptions = extractDescriptionWords(overview)
        .filter((word) => !tagKeys.has(normalizePick(word)))
        .slice(0, MAX_DESCRIPTION_WORD_OPTIONS);

    return { tags: tagOptions, words: wordOptions };
}

export function sanitizePickList(picks, limit = MAX_PICKS_PER_TITLE) {
    if (!Array.isArray(picks)) return [];

    const seen = new Set();
    const result = [];

    for (const rawPick of picks) {
        if (typeof rawPick !== "string") continue;

        const pick = rawPick.trim().replace(/\s+/g, " ");
        if (!pick || pick.length > MAX_FEATURE_LENGTH) continue;

        const key = pick.toLowerCase();
        if (seen.has(key)) continue;

        seen.add(key);
        result.push(pick);

        if (result.length >= limit) break;
    }

    return result;
}

export function togglePick(currentPicks, feature, limit = MAX_PICKS_PER_TITLE) {
    const current = sanitizePickList(currentPicks, limit);
    const key = normalizePick(feature);
    if (!key) return current;

    if (current.some((pick) => normalizePick(pick) === key)) {
        return current.filter((pick) => normalizePick(pick) !== key);
    }

    if (current.length >= limit) return current;

    const pick = String(feature).trim().replace(/\s+/g, " ");
    return [...current, pick];
}

export function countPicks(picksByFavorite) {
    if (!picksByFavorite || typeof picksByFavorite !== "object") return 0;

    return Object.values(picksByFavorite).reduce(
        (total, picks) => total + (Array.isArray(picks) ? picks.length : 0),
        0,
    );
}

export function buildRecommendationPayload(favoriteInputs, desiredOutputs, mode, picksByFavorite) {
    const favorites = Array.isArray(favoriteInputs) ? favoriteInputs : [];
    const outputs = Array.isArray(desiredOutputs) ? desiredOutputs : [];
    const allPicks =
        picksByFavorite && typeof picksByFavorite === "object" ? picksByFavorite : {};

    const favoriteIds = [];
    const preferences = {};

    for (const favorite of favorites) {
        const id = favorite?.universalId;
        if (id === undefined || id === null) continue;

        favoriteIds.push(id);

        const picks = sanitizePickList(allPicks[String(id)]);
        if (picks.length > 0) preferences[String(id)] = picks;
    }

    const payload = {
        favoriteIds,
        desiredOutputs: outputs,
        mode: mode === SEARCH_MODE_EACH ? SEARCH_MODE_EACH : SEARCH_MODE_BLEND,
    };

    if (Object.keys(preferences).length > 0) {
        payload.preferences = preferences;
    }

    return payload;
}

export function sortRecommendationsBySimilarity(recs) {
    if (!Array.isArray(recs)) return [];

    return recs
        .map((rec, index) => {
            const rawScore = rec?.match_percentage;
            const hasScore =
                rawScore !== null &&
                rawScore !== undefined &&
                String(rawScore).trim() !== "";
            const parsedScore = hasScore ? Number(rawScore) : NaN;
            return {
                rec,
                index,
                score: Number.isFinite(parsedScore) ? parsedScore : -Infinity,
            };
        })
        .sort((a, b) => {
            if (a.score === b.score) return a.index - b.index;
            return b.score > a.score ? 1 : -1;
        })
        .map((entry) => entry.rec);
}

function matchedFeatureCount(rec) {
    return Array.isArray(rec?.matched_features) ? rec.matched_features.length : 0;
}

export function selectRecommendationsForDisplay(
    recs,
    limit = 12,
    pickSlots = PICK_MATCH_SLOTS,
) {
    const sorted = sortRecommendationsBySimilarity(recs);
    const safeLimit = Math.max(0, Math.floor(Number(limit)) || 0);
    if (safeLimit === 0) return [];
    if (sorted.length <= safeLimit) return sorted;

    const selected = [];
    const selectedSet = new Set();
    const take = (rec) => {
        if (selected.length >= safeLimit || selectedSet.has(rec)) return;
        selected.push(rec);
        selectedSet.add(rec);
    };

    const slots = Math.max(0, Math.min(Math.floor(Number(pickSlots)) || 0, safeLimit));
    const matches = sorted
        .filter((rec) => matchedFeatureCount(rec) > 0)
        .sort((a, b) => matchedFeatureCount(b) - matchedFeatureCount(a));

    for (const rec of matches) {
        if (selected.length >= slots) break;
        take(rec);
    }
    for (const rec of sorted) {
        if (selected.length >= safeLimit) break;
        take(rec);
    }

    return sortRecommendationsBySimilarity(selected);
}

function normalizeRecList(recs) {
    return Array.isArray(recs)
        ? recs.filter((rec) => rec !== null && typeof rec === "object")
        : [];
}

function normalizeSourceId(rawId) {
    if (rawId === null || rawId === undefined) return null;
    const id = String(rawId).trim();
    return id || null;
}

function normalizeTitle(title) {
    return typeof title === "string" ? title.trim() : "";
}

function titleKey(title) {
    return normalizeTitle(title).toLowerCase();
}

export function buildRecommendationSections(recs, serverSections, mode, favorites) {
    const flatRecs = normalizeRecList(recs);
    const favoritesInfo = (Array.isArray(favorites) ? favorites : [])
        .map((favorite) => ({
            id: normalizeSourceId(favorite?.universalId ?? favorite?.id),
            title: normalizeTitle(favorite?.title),
        }))
        .filter((favorite) => favorite.id || favorite.title);

    if (mode !== SEARCH_MODE_EACH) {
        return flatRecs.length > 0
            ? [{ sourceId: null, sourceTitle: "", recs: flatRecs }]
            : [];
    }

    const normalizedServerSections = Array.isArray(serverSections)
        ? serverSections
              .filter((section) => section !== null && typeof section === "object")
              .map((section) => ({
                  sourceId: normalizeSourceId(section.source_id ?? section.sourceId),
                  sourceTitle: normalizeTitle(section.source_title ?? section.sourceTitle),
                  recs: normalizeRecList(section.recommendations ?? section.recs),
              }))
        : [];

    const recBelongsToFavorite = (rec, favorite) => {
        const recSourceId = normalizeSourceId(rec.source_id ?? rec.sourceId);
        const recSourceTitle = normalizeTitle(rec.source_title ?? rec.sourceTitle);

        if (favorite.id && recSourceId) return recSourceId === favorite.id;
        return Boolean(favorite.title) && titleKey(recSourceTitle) === titleKey(favorite.title);
    };

    if (normalizedServerSections.length > 0) {
        const used = new Set();
        const result = [];

        for (const favorite of favoritesInfo) {
            let index = favorite.id
                ? normalizedServerSections.findIndex(
                      (section, sectionIndex) =>
                          !used.has(sectionIndex) && section.sourceId === favorite.id,
                  )
                : -1;

            if (index === -1 && favorite.title) {
                index = normalizedServerSections.findIndex(
                    (section, sectionIndex) =>
                        !used.has(sectionIndex) &&
                        titleKey(section.sourceTitle) === titleKey(favorite.title),
                );
            }

            if (index >= 0) {
                used.add(index);
                const section = normalizedServerSections[index];
                result.push({
                    sourceId: favorite.id || section.sourceId,
                    sourceTitle: favorite.title || section.sourceTitle,
                    recs: section.recs,
                });
            } else {
                // An older or partial server response may omit a favorite's
                // section while the flat pool still has cards for that title.
                result.push({
                    sourceId: favorite.id,
                    sourceTitle: favorite.title,
                    recs: flatRecs.filter((rec) => recBelongsToFavorite(rec, favorite)),
                });
            }
        }

        normalizedServerSections.forEach((section, index) => {
            if (!used.has(index)) result.push(section);
        });

        return result;
    }

    const hasSourceInfo = flatRecs.some(
        (rec) =>
            normalizeSourceId(rec.source_id ?? rec.sourceId) !== null ||
            normalizeTitle(rec.source_title ?? rec.sourceTitle) !== "",
    );

    if (!hasSourceInfo) {
        return flatRecs.length > 0
            ? [{ sourceId: null, sourceTitle: "", recs: flatRecs }]
            : favoritesInfo.map((favorite) => ({
                  sourceId: favorite.id,
                  sourceTitle: favorite.title,
                  recs: [],
              }));
    }

    const result = favoritesInfo.map((favorite) => ({
        sourceId: favorite.id,
        sourceTitle: favorite.title,
        recs: [],
    }));
    const unmatched = new Map();

    for (const rec of flatRecs) {
        const target = favoritesInfo.findIndex((favorite) =>
            recBelongsToFavorite(rec, favorite),
        );

        if (target >= 0) {
            result[target].recs.push(rec);
            continue;
        }

        const recSourceId = normalizeSourceId(rec.source_id ?? rec.sourceId);
        const recSourceTitle = normalizeTitle(rec.source_title ?? rec.sourceTitle);
        const key = recSourceId || titleKey(recSourceTitle) || "__unmatched__";
        if (!unmatched.has(key)) {
            unmatched.set(key, {
                sourceId: recSourceId,
                sourceTitle: recSourceTitle,
                recs: [],
            });
        }
        unmatched.get(key).recs.push(rec);
    }

    if (result.length === 0) return Array.from(unmatched.values());
    return [...result, ...Array.from(unmatched.values())];
}

export function formatMatchedFeatures(features, limit = 3) {
    if (!Array.isArray(features)) return "";

    const cleaned = features
        .filter((feature) => typeof feature === "string" && feature.trim())
        .map((feature) => feature.trim());
    if (cleaned.length === 0) return "";

    const shown = cleaned.slice(0, limit);
    const remaining = cleaned.length - shown.length;
    return remaining > 0 ? `${shown.join(", ")} +${remaining} more` : shown.join(", ");
}
