import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { QdrantClient } from "npm:@qdrant/js-client-rest";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MAX_RECOMMENDATIONS = 100;
const BASE_CANDIDATE_LIMIT = 100;
const ANIME_CANDIDATE_LIMIT = 3000;
const MIN_VISUAL_RESULTS = 12;
const SUPPORTED_OUTPUTS = ['movie', 'tv', 'book'] as const;
const QDRANT_COLLECTION = 'movies_v2';

// Extract math complexity out of the main block
function calculateAverageVector(qdrantPoints: any[], vectorLength: number): number[] {
    const targetVector = new Array(vectorLength).fill(0);
    let hasValidVector = false;

    for (const point of qdrantPoints) {
        if (point.vector?.length === vectorLength) {
            hasValidVector = true;
            for (let i = 0; i < vectorLength; i++) {
                targetVector[i] += point.vector[i];
            }
        }
    }

    if (!hasValidVector) {
        throw new Error("Could not extract valid mathematical vectors for the selected items.");
    }

    for (let i = 0; i < vectorLength; i++) {
        targetVector[i] = targetVector[i] / qdrantPoints.length;
    }

    return targetVector;
}

// Extract error formatting logic
function formatErrorMessage(error: any): string {
    if (error.data) {
        return `Qdrant Error: ${JSON.stringify(error.data)}`;
    }
    if (error.cause) {
        return `Error: ${error.message} - Cause: ${error.cause}`;
    }
    return error.message;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { favoriteIds, desiredOutputs } = await req.json();

    if (!favoriteIds || favoriteIds.length === 0 || !desiredOutputs) {
        throw new Error("Missing required inputs.");
    }

    const qdrant = new QdrantClient({
        url: Deno.env.get('QDRANT_URL'),
        apiKey: Deno.env.get('QDRANT_API_KEY'),
    });

    // 1. Fetch Vectors from Qdrant
    const qdrantPoints = await qdrant.retrieve(QDRANT_COLLECTION, {
        ids: favoriteIds,
        with_vector: true,
        with_payload: ['is_anime']
    });

    if (!qdrantPoints || qdrantPoints.length === 0) {
        throw new Error("None of the selected items exist in your AI Taste Graph yet. Try picking a more popular item!");
    }

    // 2. Create Target Vibe with Safety Checks (Uses Helper)
    const targetVector = calculateAverageVector(qdrantPoints, 384);

    // 3. Filter candidates by requested output.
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
            ['movie', 'tv', 'book', 'anime'].forEach((category) => requestedCategories.add(category));
            SUPPORTED_OUTPUTS.forEach((category) => selectedTypes.add(category));
        } else if (SUPPORTED_OUTPUTS.includes(type)) {
            requestedCategories.add(type);
            selectedTypes.add(type);
        }
    }

    if (requestedCategories.size === 0 || selectedTypes.size === 0) {
        throw new Error("No valid output types were requested.");
    }

    const typeConditions = Array.from(selectedTypes).map(type => ({
        key: "media_type",
        match: { value: type }
    }));

    const includesAnime = requestedCategories.has('anime');
    const hasAnimeFavorite = qdrantPoints.some(
        (point) => point.payload?.is_anime === true
    );
    // Anime favorites sit in the anime cluster, so their nearest movie/TV
    // neighbors are almost all anime. Movie/TV outputs exclude anime, so a
    // 100-candidate pool can leave only one or two results. Search wider when
    // an anime favorite is used and movie/TV output is requested.
    const candidateLimit = includesAnime ||
        (hasAnimeFavorite && (selectedTypes.has('movie') || selectedTypes.has('tv')))
        ? ANIME_CANDIDATE_LIMIT
        : Math.max(BASE_CANDIDATE_LIMIT, requestedCategories.size * BASE_CANDIDATE_LIMIT);

    const queryCandidates = (limit: number) => qdrant.query(QDRANT_COLLECTION, {
        query: targetVector,
        limit,
        filter: {
            should: typeConditions,
            must_not: [
                {
                    has_id: favoriteIds
                }
            ]
        },
        with_payload: ['title', 'media_type', 'is_anime', 'overview']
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

    let searchResults = await queryCandidates(candidateLimit);
    let grouped = groupResults(searchResults.points || []);

    // Some animated non-anime favorites also sit near the anime cluster.
    // If a requested movie/TV output cannot fill one result page, retry with
    // the wider pool. This fixes the same sparse-result case without relying
    // only on the favorite's is_anime flag.
    const hasSparseVisualOutput = ['movie', 'tv'].some((category) =>
        requestedCategories.has(category) &&
        (grouped.get(category)?.length || 0) < MIN_VISUAL_RESULTS
    );

    if (hasSparseVisualOutput && candidateLimit < ANIME_CANDIDATE_LIMIT) {
        searchResults = await queryCandidates(ANIME_CANDIDATE_LIMIT);
        grouped = groupResults(searchResults.points || []);
    }

    // Start with the strongest output and take one result from each output per
    // round. This keeps every requested type visible in the first page.
    const buckets = [...grouped.values()]
        .filter((bucket) => bucket.length > 0)
        .sort((a, b) => (b[0].score || 0) - (a[0].score || 0));

    const selectedPoints: any[] = [];

    for (let index = 0; selectedPoints.length < MAX_RECOMMENDATIONS; index++) {
        let added = false;

        for (const bucket of buckets) {
            if (index >= bucket.length) continue;

            selectedPoints.push(bucket[index]);
            added = true;

            if (selectedPoints.length >= MAX_RECOMMENDATIONS) break;
        }

        if (!added) break;
    }

    const finalRecs = selectedPoints.map(res => ({
        id: res.id,
        title: res.payload?.title || "Unknown Title",
        media_type: res.payload?.media_type || "movie",
        is_anime: res.payload?.is_anime === true,
        overview: res.payload?.overview || "No overview available.",
        match_percentage: (res.score * 100).toFixed(1)
    }));

    return new Response(JSON.stringify({ recommendations: finalRecs }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error: any) {
    // 5. Deep Error Extraction (Uses Helper)
    const errorMsg = formatErrorMessage(error);
    
    return new Response(JSON.stringify({ error: errorMsg }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});