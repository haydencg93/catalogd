import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { QdrantClient } from "npm:@qdrant/js-client-rest";

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MAX_RECOMMENDATIONS = 100;
const SECTION_POOL_SIZE = 30;
const MAX_FAVORITES = 5;
const BASE_CANDIDATE_LIMIT = 100;
const ANIME_CANDIDATE_LIMIT = 3000;
const MIN_VISUAL_RESULTS = 12;
const SUPPORTED_OUTPUTS = ['movie', 'tv', 'book'] as const;
const QDRANT_COLLECTION = 'movies_v2';
const VECTOR_LENGTH = 384;
const MAX_PICKS_PER_TITLE = 12;
const MAX_FEATURE_LENGTH = 80;
const FEATURE_POOL_PER_CATEGORY = 100;
const PICK_MATCH_POOL_SIZE = 12;
const METADATA_CHUNK_SIZE = 100;

interface MovieMetadata {
    tags: string;
    overview: string;
}

interface SearchJob {
    grouped: Map<string, any[]>;
    sourceId: any;
    sourceTitle: string | null;
    features: string[];
}

interface RankedCandidate {
    point: any;
    rawScore: number;
    sourceId: any;
    sourceTitle: string | null;
    matchedFeatures: string[];
}

interface FeatureMatcher {
    feature: string;
    normalized: string;
    overviewPattern: RegExp;
}

function sanitizeMode(rawMode: any): 'blend' | 'each' {
    return rawMode === 'each' ? 'each' : 'blend';
}

function sanitizePreferences(
    rawPreferences: any,
    allowedKeys?: Set<string>,
): Map<string, string[]> {
    const preferences = new Map<string, string[]>();

    if (!rawPreferences || typeof rawPreferences !== 'object' || Array.isArray(rawPreferences)) {
        return preferences;
    }

    for (const [rawKey, rawList] of Object.entries(rawPreferences)) {
        if (!Array.isArray(rawList)) continue;

        const key = String(rawKey).trim();
        if (!key || (allowedKeys && !allowedKeys.has(key))) continue;

        const seen = new Set<string>();
        const picks: string[] = [];

        for (const rawPick of rawList) {
            if (typeof rawPick !== 'string') continue;

            const pick = rawPick.trim().replace(/\s+/g, ' ');
            if (!pick || pick.length > MAX_FEATURE_LENGTH) continue;

            const normalized = pick.toLowerCase();
            if (seen.has(normalized)) continue;

            seen.add(normalized);
            picks.push(pick);

            if (picks.length >= MAX_PICKS_PER_TITLE) break;
        }

        if (picks.length > 0) {
            preferences.set(key, picks);
        }
    }

    return preferences;
}

function collectUniqueFeatures(featureLists: string[][]): string[] {
    const seen = new Set<string>();
    const features: string[] = [];

    for (const list of featureLists) {
        for (const feature of list) {
            const normalized = feature.toLowerCase();
            if (seen.has(normalized)) continue;

            seen.add(normalized);
            features.push(feature);
        }
    }

    return features;
}

function hasValidVector(point: any): boolean {
    return Boolean(point?.vector) && point.vector.length === VECTOR_LENGTH;
}

function calculateWeightedAverageVector(
    weightedPoints: Array<{ point: any; weight: number }>,
    vectorLength: number,
): number[] {
    const targetVector = new Array(vectorLength).fill(0);
    let totalWeight = 0;

    for (const { point, weight } of weightedPoints) {
        if (point?.vector?.length === vectorLength) {
            const safeWeight = Number.isFinite(weight) && weight > 0 ? weight : 1;
            totalWeight += safeWeight;

            for (let i = 0; i < vectorLength; i++) {
                targetVector[i] += point.vector[i] * safeWeight;
            }
        }
    }

    if (totalWeight === 0) {
        throw new Error('Could not extract valid mathematical vectors for the selected items.');
    }

    for (let i = 0; i < vectorLength; i++) {
        targetVector[i] = targetVector[i] / totalWeight;
    }

    return targetVector;
}

function formatErrorMessage(error: any): string {
    if (error?.data) {
        return `Qdrant Error: ${JSON.stringify(error.data)}`;
    }
    if (error?.cause) {
        return `Error: ${error.message} - Cause: ${error.cause}`;
    }
    return error?.message || String(error);
}

function getRawScore(point: any): number {
    const score = Number(point?.score);
    return Number.isFinite(score) ? score : 0;
}

function compareRawPointsDesc(a: any, b: any): number {
    return getRawScore(b) - getRawScore(a);
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFeatureMatchers(features: string[]): FeatureMatcher[] {
    const matchers: FeatureMatcher[] = [];

    for (const feature of features) {
        if (typeof feature !== 'string') continue;

        const normalized = feature.trim().replace(/\s+/g, ' ').toLowerCase();
        if (!normalized) continue;

        const phrasePattern = normalized.split(' ').map(escapeRegExp).join('\\s+');

        matchers.push({
            feature,
            normalized,
            overviewPattern: new RegExp(`(^|[^a-z0-9])${phrasePattern}([^a-z0-9]|$)`, 'i'),
        });
    }

    return matchers;
}

function getMatchedFeatures(
    metadata: MovieMetadata | null | undefined,
    matchers: FeatureMatcher[],
): string[] {
    if (!metadata || matchers.length === 0) return [];

    const tagSet = new Set(
        metadata.tags
            .split(',')
            .map((tag) => tag.trim().replace(/\s+/g, ' ').toLowerCase())
            .filter(Boolean),
    );
    const overview = metadata.overview || '';
    const matched: string[] = [];

    for (const matcher of matchers) {
        if (tagSet.has(matcher.normalized) || matcher.overviewPattern.test(overview)) {
            matched.push(matcher.feature);
        }
    }

    return matched;
}

async function loadMetadataForCandidates(
    ids: any[],
    cache: Map<string, MovieMetadata | null>,
): Promise<void> {
    const pending = new Map<string, any>();

    for (const id of ids) {
        const key = String(id);
        if (!cache.has(key) && !pending.has(key)) {
            pending.set(key, id);
        }
    }

    if (pending.size === 0) return;

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
        console.error('[get-recommendations] Missing Supabase environment for feature metadata.');
        for (const key of pending.keys()) cache.set(key, null);
        return;
    }

    const baseUrl = supabaseUrl.replace(/\/+$/, '');
    const entries = Array.from(pending.entries());

    for (let start = 0; start < entries.length; start += METADATA_CHUNK_SIZE) {
        const chunk = entries.slice(start, start + METADATA_CHUNK_SIZE);

        try {
            const idFilter = chunk
                .map(([, rawId]) => encodeURIComponent(String(rawId)))
                .join(',');
            const url =
                `${baseUrl}/rest/v1/global_movies?select=tmdb_id,tags,overview&tmdb_id=in.(${idFilter})`;

            const response = await fetch(url, {
                headers: {
                    apikey: serviceRoleKey,
                    Authorization: `Bearer ${serviceRoleKey}`,
                    Accept: 'application/json',
                },
            });

            if (!response.ok) {
                throw new Error(`Metadata request failed with status ${response.status}`);
            }

            const rows = await response.json();
            const rowsByKey = new Map<string, MovieMetadata>();

            if (Array.isArray(rows)) {
                for (const row of rows) {
                    if (!row || row.tmdb_id === undefined || row.tmdb_id === null) continue;

                    const tags = Array.isArray(row.tags)
                        ? row.tags.join(', ')
                        : typeof row.tags === 'string'
                            ? row.tags
                            : '';
                    const overview = typeof row.overview === 'string' ? row.overview : '';

                    rowsByKey.set(String(row.tmdb_id), { tags, overview });
                }
            }

            for (const [key] of chunk) {
                cache.set(key, rowsByKey.get(key) || null);
            }
        } catch (error: any) {
            console.error(
                '[get-recommendations] Failed to load feature metadata:',
                formatErrorMessage(error),
            );
            for (const [key] of chunk) {
                cache.set(key, null);
            }
        }
    }
}

function collectFeatureLookupIds(jobs: SearchJob[]): any[] {
    const ids = new Map<string, any>();

    for (const job of jobs) {
        if (job.features.length === 0) continue;

        for (const points of job.grouped.values()) {
            const topPoints = [...points]
                .sort(compareRawPointsDesc)
                .slice(0, FEATURE_POOL_PER_CATEGORY);

            for (const point of topPoints) {
                const key = String(point.id);
                if (!ids.has(key)) ids.set(key, point.id);
            }
        }
    }

    return Array.from(ids.values());
}

function buildRankedGroups(
    job: SearchJob,
    metadataCache: Map<string, MovieMetadata | null>,
): Map<string, RankedCandidate[]> {
    const matchers = buildFeatureMatchers(job.features);
    const rankedGroups = new Map<string, RankedCandidate[]>();

    for (const [category, rawPoints] of job.grouped.entries()) {
        const sortedPoints = [...rawPoints].sort(compareRawPointsDesc);
        const boostedIds = new Set<string>();

        if (matchers.length > 0) {
            for (const point of sortedPoints.slice(0, FEATURE_POOL_PER_CATEGORY)) {
                boostedIds.add(String(point.id));
            }
        }

        const candidates: RankedCandidate[] = sortedPoints.map((point) => {
            const rawScore = getRawScore(point);
            const matchedFeatures = boostedIds.has(String(point.id))
                ? getMatchedFeatures(metadataCache.get(String(point.id)), matchers)
                : [];

            return {
                point,
                rawScore,
                sourceId: job.sourceId,
                sourceTitle: job.sourceTitle,
                matchedFeatures,
            };
        });

        rankedGroups.set(category, candidates);
    }

    return rankedGroups;
}

function isBetterDuplicate(candidate: RankedCandidate, existing: RankedCandidate): boolean {
    if (candidate.rawScore !== existing.rawScore) {
        return candidate.rawScore > existing.rawScore;
    }
    return candidate.matchedFeatures.length > existing.matchedFeatures.length;
}

function compareByRawScoreDesc(a: RankedCandidate, b: RankedCandidate): number {
    if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
    if (b.matchedFeatures.length !== a.matchedFeatures.length) {
        return b.matchedFeatures.length - a.matchedFeatures.length;
    }
    return String(a.point.id).localeCompare(String(b.point.id));
}

function selectCandidatePool(
    jobs: Array<{ rankedGroups: Map<string, RankedCandidate[]> }>,
    maxResults: number,
): RankedCandidate[] {
    const byId = new Map<string, RankedCandidate>();

    for (const job of jobs) {
        for (const candidates of job.rankedGroups.values()) {
            for (const candidate of candidates) {
                const key = String(candidate.point.id);
                const existing = byId.get(key);
                if (!existing || isBetterDuplicate(candidate, existing)) {
                    byId.set(key, candidate);
                }
            }
        }
    }

    const all = Array.from(byId.values()).sort(compareByRawScoreDesc);
    if (all.length === 0) return [];

    const rawGuaranteed = Math.max(0, maxResults - PICK_MATCH_POOL_SIZE);
    const selected = all.slice(0, rawGuaranteed);
    const selectedIds = new Set(selected.map((candidate) => String(candidate.point.id)));

    const pickMatches = all
        .filter(
            (candidate) =>
                candidate.matchedFeatures.length > 0 &&
                !selectedIds.has(String(candidate.point.id)),
        )
        .sort((a, b) => {
            if (b.matchedFeatures.length !== a.matchedFeatures.length) {
                return b.matchedFeatures.length - a.matchedFeatures.length;
            }
            return compareByRawScoreDesc(a, b);
        })
        .slice(0, PICK_MATCH_POOL_SIZE);

    for (const candidate of pickMatches) {
        selected.push(candidate);
        selectedIds.add(String(candidate.point.id));
    }

    for (const candidate of all) {
        if (selected.length >= maxResults) break;
        const key = String(candidate.point.id);
        if (selectedIds.has(key)) continue;
        selected.push(candidate);
        selectedIds.add(key);
    }

    return selected.sort(compareByRawScoreDesc);
}

function formatRecommendation(candidate: RankedCandidate) {
    const res = candidate.point;

    return {
        id: res.id,
        title: res.payload?.title || 'Unknown Title',
        media_type: res.payload?.media_type || 'movie',
        is_anime: res.payload?.is_anime === true,
        overview: res.payload?.overview || 'No overview available.',
        match_percentage: (candidate.rawScore * 100).toFixed(1),
        source_id: candidate.sourceId,
        source_title: candidate.sourceTitle,
        matched_features: candidate.matchedFeatures,
    };
}

serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const body = await req.json();
        const favoriteIds = body?.favoriteIds;
        const desiredOutputs = body?.desiredOutputs;

        if (
            !Array.isArray(favoriteIds) ||
            favoriteIds.length === 0 ||
            !Array.isArray(desiredOutputs)
        ) {
            throw new Error('Missing required inputs.');
        }

        if (favoriteIds.length > MAX_FAVORITES) {
            throw new Error(`You can only select up to ${MAX_FAVORITES} favorite titles.`);
        }

        const mode = sanitizeMode(body?.mode);
        const allowedPreferenceKeys = new Set(
            favoriteIds.map((favoriteId: any) => String(favoriteId).trim()),
        );
        const preferences = sanitizePreferences(body?.preferences, allowedPreferenceKeys);

        const qdrant = new QdrantClient({
            url: Deno.env.get('QDRANT_URL'),
            apiKey: Deno.env.get('QDRANT_API_KEY'),
        });

        // 1. Fetch Vectors from Qdrant
        const qdrantPoints = await qdrant.retrieve(QDRANT_COLLECTION, {
            ids: favoriteIds,
            with_vector: true,
            with_payload: ['title', 'is_anime'],
        });

        if (!qdrantPoints || qdrantPoints.length === 0) {
            throw new Error(
                'None of the selected items exist in your AI Taste Graph yet. Try picking a more popular item!',
            );
        }

        const pointsById = new Map<string, any>();
        for (const point of qdrantPoints) {
            if (point && point.id !== undefined && point.id !== null) {
                pointsById.set(String(point.id), point);
            }
        }

        const favorites: Array<{ point: any; picks: string[] }> = [];
        const seenFavoriteIds = new Set<string>();

        for (const favoriteId of favoriteIds) {
            const key = String(favoriteId);
            if (seenFavoriteIds.has(key)) continue;

            const point = pointsById.get(key);
            if (!point) continue;

            seenFavoriteIds.add(key);
            favorites.push({ point, picks: preferences.get(key) || [] });
        }

        if (favorites.length === 0) {
            throw new Error(
                'None of the selected items exist in your AI Taste Graph yet. Try picking a more popular item!',
            );
        }

        // 2. Filter candidates by requested output.
        // Keep Qdrant filtering to indexed media_type values. The is_anime flag is
        // evaluated after retrieval so old points without the flag stay readable
        // and no extra Qdrant payload index is required.
        const requestedCategories = new Set<string>();
        const selectedTypes = new Set<string>();

        for (const type of desiredOutputs) {
            if (type === 'anime') {
                requestedCategories.add('anime');
                selectedTypes.add('movie');
                selectedTypes.add('tv');
            } else if (type === 'all') {
                ['movie', 'tv', 'book', 'anime'].forEach((category) =>
                    requestedCategories.add(category)
                );
                SUPPORTED_OUTPUTS.forEach((category) => selectedTypes.add(category));
            } else if (SUPPORTED_OUTPUTS.includes(type)) {
                requestedCategories.add(type);
                selectedTypes.add(type);
            }
        }

        if (requestedCategories.size === 0 || selectedTypes.size === 0) {
            throw new Error('No valid output types were requested.');
        }

        const typeConditions = Array.from(selectedTypes).map((type) => ({
            key: 'media_type',
            match: { value: type },
        }));

        const includesAnime = requestedCategories.has('anime');
        const hasAnimeFavorite = favorites.some(
            ({ point }) => point.payload?.is_anime === true,
        );
        // Anime favorites sit in the anime cluster, so their nearest movie/TV
        // neighbors are almost all anime. Movie/TV outputs exclude anime, so a
        // 100-candidate pool can leave only one or two results. Search wider when
        // an anime favorite is used and movie/TV output is requested.
        const candidateLimit = includesAnime ||
            (hasAnimeFavorite && (selectedTypes.has('movie') || selectedTypes.has('tv')))
            ? ANIME_CANDIDATE_LIMIT
            : Math.max(BASE_CANDIDATE_LIMIT, requestedCategories.size * BASE_CANDIDATE_LIMIT);

        const searchFilter = {
            should: typeConditions,
            must_not: [
                {
                    has_id: favoriteIds,
                },
            ],
        };

        const queryCandidates = (vector: number[], limit: number) =>
            qdrant.query(QDRANT_COLLECTION, {
                query: vector,
                limit,
                filter: searchFilter,
                with_payload: ['title', 'media_type', 'is_anime', 'overview'],
            });

        // Group by output so a strong movie/TV cluster cannot crowd out anime.
        // Anime is a view over movie/tv. Confirmed anime belongs only to the
        // Anime output; Movie/TV outputs exclude it.
        const groupResults = (points: any[]) => {
            const groups = new Map<string, any[]>();

            for (const result of points) {
                const category = result.payload?.is_anime === true
                    ? 'anime'
                    : result.payload?.media_type;

                if (!category || !requestedCategories.has(category)) continue;

                if (!groups.has(category)) groups.set(category, []);
                groups.get(category)!.push(result);
            }

            return groups;
        };

        // Some animated non-anime favorites also sit near the anime cluster.
        // If a requested movie/TV output cannot fill one result page, retry with
        // the wider pool. This fixes the same sparse-result case without relying
        // only on the favorite's is_anime flag.
        const hasSparseVisualOutput = (grouped: Map<string, any[]>) =>
            ['movie', 'tv'].some((category) =>
                requestedCategories.has(category) &&
                (grouped.get(category)?.length || 0) < MIN_VISUAL_RESULTS
            );

        const searchByVector = async (vector: number[]) => {
            let searchResults = await queryCandidates(vector, candidateLimit);
            let grouped = groupResults(searchResults.points || []);

            if (hasSparseVisualOutput(grouped) && candidateLimit < ANIME_CANDIDATE_LIMIT) {
                searchResults = await queryCandidates(vector, ANIME_CANDIDATE_LIMIT);
                grouped = groupResults(searchResults.points || []);
            }

            return grouped;
        };

        // 3. Build one search job per mode.
        const searchJobs: SearchJob[] = [];

        if (mode === 'blend') {
            const weightedPoints = favorites.map(({ point, picks }) => ({
                point,
                weight: 1 + picks.length,
            }));
            const targetVector = calculateWeightedAverageVector(weightedPoints, VECTOR_LENGTH);
            const grouped = await searchByVector(targetVector);
            const allFeatures = collectUniqueFeatures(favorites.map(({ picks }) => picks));

            searchJobs.push({
                grouped,
                sourceId: null,
                sourceTitle: null,
                features: allFeatures,
            });
        } else {
            const queryableFavorites = favorites.filter(({ point }) => hasValidVector(point));

            if (queryableFavorites.length === 0) {
                throw new Error(
                    'Could not extract valid mathematical vectors for the selected items.',
                );
            }

            const groupedResults = await Promise.all(
                queryableFavorites.map(async (favorite) => ({
                    favorite,
                    grouped: await searchByVector(favorite.point.vector),
                })),
            );

            for (const { favorite, grouped } of groupedResults) {
                searchJobs.push({
                    grouped,
                    sourceId: favorite.point.id,
                    sourceTitle: favorite.point.payload?.title || 'Unknown Title',
                    features: favorite.picks,
                });
            }
        }

        // 4. Load metadata once for the pick-match pools, then rank each search.
        const lookupIds = collectFeatureLookupIds(searchJobs);
        const metadataCache = new Map<string, MovieMetadata | null>();

        if (lookupIds.length > 0) {
            await loadMetadataForCandidates(lookupIds, metadataCache);
        }

        const rankedJobs = searchJobs.map((job) => ({
            ...job,
            rankedGroups: buildRankedGroups(job, metadataCache),
        }));

        const selected = selectCandidatePool(rankedJobs, MAX_RECOMMENDATIONS);
        const finalRecs = selected.map(formatRecommendation);

        // In each mode, return one candidate pool per favorite title so every
        // title can get its own section of results, even when another title
        // has higher raw similarity scores.
        const sections = mode === 'each'
            ? rankedJobs.map((job) => ({
                source_id: job.sourceId,
                source_title: job.sourceTitle,
                recommendations: selectCandidatePool([job], SECTION_POOL_SIZE).map(
                    formatRecommendation,
                ),
            }))
            : null;

        const responseBody: Record<string, unknown> = { recommendations: finalRecs };
        if (sections) responseBody.sections = sections;

        return new Response(JSON.stringify(responseBody), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 200,
        });
    } catch (error: any) {
        const errorMsg = formatErrorMessage(error);

        return new Response(JSON.stringify({ error: errorMsg }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400,
        });
    }
});
