import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { QdrantClient } from "npm:@qdrant/js-client-rest";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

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
    const qdrantPoints = await qdrant.retrieve('movies', {
        ids: favoriteIds,
        with_vector: true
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
    const selectedTypes = new Set<string>();

    for (const type of desiredOutputs) {
        if (type === 'anime') {
            selectedTypes.add('movie');
            selectedTypes.add('tv');
        } else {
            selectedTypes.add(type);
        }
    }

    const typeConditions = Array.from(selectedTypes).map(type => ({
        key: "media_type",
        match: { value: type }
    }));

    const includesAnime = desiredOutputs.includes('anime');
    const includesAll = desiredOutputs.includes('all');

    const searchResults = await qdrant.query('movies', {
        query: targetVector,
        // Anime is a subset of movie/tv, so retrieve extra candidates when it
        // is requested before filtering by payload.
        limit: includesAnime ? 300 : 100,
        filter: {
            should: typeConditions,
            must_not: [
                {
                    has_id: favoriteIds
                }
            ]
        },
        with_payload: true
    });

    const pointsArray = (searchResults.points || []).filter(res => {
        const isAnime = res.payload?.is_anime === true;
        const mediaType = res.payload?.media_type;

        // Anime is a view over movie/tv. Confirmed anime belongs only to the
        // Anime output; Movie/TV outputs exclude it.
        if (isAnime) return includesAnime;

        return includesAll || desiredOutputs.includes(mediaType);
    }).slice(0, 100);
    const finalRecs = pointsArray.map(res => ({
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