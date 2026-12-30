import { describe, it, expect } from 'vitest';
import {
    getUniversalId,
    validateVibeInput,
    evaluateStreamingAvailability,
    getProfileStreamingServices,
    extractPickerTags,
    extractDescriptionWords,
    buildPickerOptions,
    togglePick,
    countPicks,
    buildRecommendationPayload,
    formatMatchedFeatures,
    sortRecommendationsBySimilarity,
    selectRecommendationsForDisplay,
    buildRecommendationSections,
    MAX_PICKS_PER_TITLE,
    SECTION_DISPLAY_LIMIT
} from '../../js/logic/recs-logic.js';

describe('ID Normalization', () => {
    it('standardizes OpenLibrary works keys into integers', () => {
        expect(getUniversalId('/works/OL27448W', 'book')).toBe(100027448);
        expect(getUniversalId('OL123W', 'book')).toBe(100000123);
    });

    it('passes TMDB IDs as integers', () => {
        expect(getUniversalId('550', 'movie')).toBe(550);
        expect(getUniversalId(1399, 'tv')).toBe(1399);
    });
});

describe('Vibe Input Validation', () => {
    const mockInputs = [
        { universalId: 1 }, { universalId: 2 }, { universalId: 3 },
        { universalId: 4 }, { universalId: 5 }
    ];

    it('rejects arrays that have reached the 5-item limit', () => {
        const res = validateVibeInput(mockInputs, { universalId: 6 });
        expect(res.valid).toBe(false);
        expect(res.error).toContain('up to 5 items');
    });

    it('rejects duplicate universal IDs', () => {
        const current = [{ universalId: 100 }];
        const res = validateVibeInput(current, { universalId: 100 });
        expect(res.valid).toBe(false);
    });

    it('approves valid, unique inputs under the limit', () => {
        const current = [{ universalId: 100 }];
        const res = validateVibeInput(current, { universalId: 200 });
        expect(res.valid).toBe(true);
    });
});

describe('Streaming Availability Math', () => {
    it('requires a saved provider match for free and ad-supported titles', () => {
        const providers = { free: [{ provider_id: 11 }], ads: [{ provider_id: 73 }] };
        expect(evaluateStreamingAvailability(providers, ['11'])).toBe(true);
        expect(evaluateStreamingAvailability(providers, ['73'])).toBe(true);
        expect(evaluateStreamingAvailability(providers, ['99'])).toBe(false);
        expect(evaluateStreamingAvailability(null, ['11'])).toBe(false);
    });

    it('approves media if user subscribes to the flatrate service', () => {
        const providers = { flatrate: [{ provider_id: 8 }] };
        expect(evaluateStreamingAvailability(providers, ['8', '15'])).toBe(true);
    });

    it('rejects media if user lacks the required subscription', () => {
        const providers = { flatrate: [{ provider_id: 8 }] };
        expect(evaluateStreamingAvailability(providers, ['15'])).toBe(false);
    });

    it('matches numeric profile provider IDs against provider data', () => {
        const providers = { flatrate: [{ provider_id: 8 }] };
        expect(evaluateStreamingAvailability(providers, [8])).toBe(true);
    });

    it('reads saved streaming IDs from the profile services object', () => {
        expect(getProfileStreamingServices({ services: { streaming: [8, ' 15 ', '', null] } })).toEqual([
            '8',
            '15'
        ]);
        expect(getProfileStreamingServices({ services: { streaming: '8' } })).toEqual([]);
        expect(getProfileStreamingServices(null)).toEqual([]);
    });
});

describe('Liked Pick Helpers', () => {
    it('splits, trims, dedupes, and caps tags', () => {
        expect(extractPickerTags(' Action, sci fi , action, , Drama ')).toEqual([
            'Action',
            'sci fi',
            'Drama'
        ]);

        const manyTags = Array.from({ length: 30 }, (_, index) => `tag ${index}`).join(',');
        expect(extractPickerTags(manyTags)).toHaveLength(25);
    });

    it('extracts meaningful unique words from the description window', () => {
        expect(extractDescriptionWords('A hero fights the dark and the hero wins.')).toEqual([
            'hero',
            'fights',
            'dark',
            'wins'
        ]);
        expect(extractDescriptionWords(null)).toEqual([]);
    });

    it('builds options without repeating words that are already tags', () => {
        const options = buildPickerOptions('Action, survival', 'Survival in a hostile world.');
        expect(options.tags).toEqual(['Action', 'survival']);
        expect(options.words).toEqual(['hostile', 'world']);
    });

    it('toggles a pick and enforces the per-title limit', () => {
        expect(togglePick([], 'Action')).toEqual(['Action']);
        expect(togglePick(['Action', 'Drama'], 'action')).toEqual(['Drama']);

        const full = Array.from({ length: MAX_PICKS_PER_TITLE }, (_, index) => `pick ${index}`);
        expect(togglePick(full, 'extra')).toEqual(full);
        expect(togglePick(full, 'pick 0')).toHaveLength(MAX_PICKS_PER_TITLE - 1);
    });

    it('counts picks across titles', () => {
        expect(countPicks({ 1: ['Action', 'hero'], 2: ['dark'] })).toBe(3);
        expect(countPicks({})).toBe(0);
    });

    it('builds a payload with mode and sanitized preferences', () => {
        const favorites = [
            { universalId: 93405, title: 'Squid Game' },
            { universalId: 66732, title: 'Stranger Things' }
        ];
        const picks = {
            93405: [' survival ', 'Action', 'action', ''],
            66732: Array.from({ length: 15 }, (_, index) => `word ${index}`)
        };

        const payload = buildRecommendationPayload(favorites, ['movie', 'tv'], 'each', picks);
        expect(payload.favoriteIds).toEqual([93405, 66732]);
        expect(payload.mode).toBe('each');
        expect(payload.preferences[String(93405)]).toEqual(['survival', 'Action']);
        expect(payload.preferences[String(66732)]).toHaveLength(MAX_PICKS_PER_TITLE);

        const emptyPayload = buildRecommendationPayload(favorites, ['movie'], 'unknown', {});
        expect(emptyPayload.mode).toBe('blend');
        expect(emptyPayload).not.toHaveProperty('preferences');
    });

    it('formats matched feature labels', () => {
        expect(formatMatchedFeatures(['Action', 'survival', 'hero', 'dark'])).toBe(
            'Action, survival, hero +1 more'
        );
        expect(formatMatchedFeatures([])).toBe('');
        expect(formatMatchedFeatures(null)).toBe('');
    });
});

describe('Recommendation Ordering', () => {
    it('sorts cards from highest to lowest raw similarity', () => {
        const recs = [
            { id: 'a', match_percentage: '64.2' },
            { id: 'b', match_percentage: '81.5' },
            { id: 'c', match_percentage: '72.0' },
            { id: 'd', match_percentage: '72.0' }
        ];

        const sorted = sortRecommendationsBySimilarity(recs);
        expect(sorted.map((rec) => rec.id)).toEqual(['b', 'c', 'd', 'a']);
        expect(recs.map((rec) => rec.id)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('puts missing, empty, or invalid scores at the end', () => {
        const sorted = sortRecommendationsBySimilarity([
            { id: 'missing' },
            { id: 'empty', match_percentage: '' },
            { id: 'low', match_percentage: '12.5' },
            { id: 'bad', match_percentage: 'not-a-number' },
            { id: 'null', match_percentage: null },
            { id: 'high', match_percentage: 90 }
        ]);

        expect(sorted.map((rec) => rec.id)).toEqual([
            'high',
            'low',
            'missing',
            'empty',
            'bad',
            'null'
        ]);
        expect(sortRecommendationsBySimilarity(null)).toEqual([]);
    });
});

describe('Recommendation Sections', () => {
    const favorites = [
        { universalId: 93405, title: 'Squid Game' },
        { universalId: 66732, title: 'Stranger Things' }
    ];

    it('keeps server sections in favorite order and keeps empty titles', () => {
        const sections = buildRecommendationSections(
            [],
            [
                {
                    source_id: 66732,
                    source_title: 'Stranger Things',
                    recommendations: [{ id: 'st1', match_percentage: '72.0' }]
                }
            ],
            'each',
            favorites
        );

        expect(sections.map((section) => section.sourceTitle)).toEqual([
            'Squid Game',
            'Stranger Things'
        ]);
        expect(sections[0].recs).toEqual([]);
        expect(sections[1].recs.map((rec) => rec.id)).toEqual(['st1']);
    });

    it('fills a missing favorite section from flat results', () => {
        const sections = buildRecommendationSections(
            [
                { id: 'sg1', source_id: 93405, source_title: 'Squid Game' },
                { id: 'st1', source_id: 66732, source_title: 'Stranger Things' }
            ],
            [
                {
                    source_id: 66732,
                    source_title: 'Stranger Things',
                    recommendations: [{ id: 'st1', match_percentage: '72.0' }]
                }
            ],
            'each',
            favorites
        );

        expect(sections.map((section) => section.recs.map((rec) => rec.id))).toEqual([
            ['sg1'],
            ['st1']
        ]);
    });

    it('groups older flat responses by source when sections are missing', () => {
        const sections = buildRecommendationSections(
            [
                { id: 'st1', source_id: 66732, source_title: 'Stranger Things' },
                { id: 'sg1', source_id: 93405, source_title: 'Squid Game' },
                { id: 'st2', source_title: 'Stranger Things' }
            ],
            null,
            'each',
            favorites
        );

        expect(sections.map((section) => section.recs.map((rec) => rec.id))).toEqual([
            ['sg1'],
            ['st1', 'st2']
        ]);
    });

    it('returns one unnamed list when older results have no source fields', () => {
        const sections = buildRecommendationSections(
            [{ id: 'a' }, { id: 'b' }],
            null,
            'each',
            favorites
        );

        expect(sections).toHaveLength(1);
        expect(sections[0].sourceTitle).toBe('');
        expect(sections[0].recs.map((rec) => rec.id)).toEqual(['a', 'b']);
    });

    it('returns empty sections for known favorites when no results exist', () => {
        const sections = buildRecommendationSections([], null, 'each', favorites);
        expect(sections.map((section) => section.recs)).toEqual([[], []]);
    });

    it('keeps blended results in one unnamed list', () => {
        const sections = buildRecommendationSections(
            [{ id: 'a' }, { id: 'b' }],
            null,
            'blend',
            favorites
        );

        expect(sections).toEqual([
            { sourceId: null, sourceTitle: '', recs: [{ id: 'a' }, { id: 'b' }] }
        ]);
    });
});

describe('Display Selection', () => {
    const makeRec = (id, score, matched = []) => ({
        id,
        match_percentage: String(score),
        matched_features: matched
    });

    it('shows the highest 12 Similarity cards when there are no picks', () => {
        const recs = Array.from({ length: 15 }, (_, index) =>
            makeRec(`r${index}`, 100 - index)
        );

        const selected = selectRecommendationsForDisplay(recs);
        expect(selected.map((rec) => rec.id)).toEqual(
            Array.from({ length: 12 }, (_, index) => `r${index}`)
        );
    });

    it('reserves up to 3 slots for the strongest pick matches and keeps Similarity order', () => {
        const recs = Array.from({ length: 15 }, (_, index) =>
            makeRec(`r${index}`, 100 - index)
        );
        recs[13].matched_features = ['Drama', 'hero', 'dark'];
        recs[14].matched_features = ['Drama', 'hero'];
        recs[12].matched_features = ['Drama'];

        const selected = selectRecommendationsForDisplay(recs);
        expect(selected).toHaveLength(12);
        expect(selected.map((rec) => rec.id)).toEqual([
            'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8',
            'r12', 'r13', 'r14'
        ]);
        const scores = selected.map((rec) => Number(rec.match_percentage));
        expect(scores).toEqual([...scores].sort((a, b) => b - a));
    });

    it('keeps a 6-card section limit with up to 3 pick slots', () => {
        const recs = Array.from({ length: 10 }, (_, index) =>
            makeRec(`r${index}`, 100 - index)
        );
        recs[7].matched_features = ['Drama', 'hero', 'dark'];
        recs[8].matched_features = ['Drama', 'hero'];
        recs[9].matched_features = ['Drama'];

        const selected = selectRecommendationsForDisplay(recs, SECTION_DISPLAY_LIMIT);
        expect(selected).toHaveLength(SECTION_DISPLAY_LIMIT);
        expect(selected.map((rec) => rec.id)).toEqual([
            'r0', 'r1', 'r2', 'r7', 'r8', 'r9'
        ]);
        const scores = selected.map((rec) => Number(rec.match_percentage));
        expect(scores).toEqual([...scores].sort((a, b) => b - a));
    });

    it('keeps the plain top 12 when the strongest pick matches are already inside it', () => {
        const recs = Array.from({ length: 15 }, (_, index) =>
            makeRec(`r${index}`, 100 - index)
        );
        recs[1].matched_features = ['Drama', 'hero', 'dark'];
        recs[2].matched_features = ['Drama', 'hero'];
        recs[3].matched_features = ['Drama'];

        const selected = selectRecommendationsForDisplay(recs);
        expect(selected.map((rec) => rec.id)).toEqual(
            Array.from({ length: 12 }, (_, index) => `r${index}`)
        );
    });
});
