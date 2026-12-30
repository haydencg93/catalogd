# Catalogd: ML Recommendations Page Documentation

The ML Recommendations page functions as a personalized "Taste Engine." Users manually build a cluster of preferred media, optionally pick tags and description words they liked, and get mathematically calculated recommendations. It uses Catalogd's Vector Search engine through Supabase Edge Functions.

## Core Technologies & Ecosystem

The recommendation pipeline integrates several tools to translate user input into actionable outputs:

* **Supabase Edge Functions:** House the core ML logic (`/functions/v1/get-recommendations`). They search the Qdrant collection `movies_v2` with one of two modes: `each` (one search per favorite) or `blend` (a weighted average of the favorite vectors). Vectors are built from up to 25 English tags plus a short English overview (no title, no characters). Catalog metadata stays in Supabase `global_movies`.
* **Qdrant:** Stores the 384-dimensional vectors in the `movies_v2` collection and returns the nearest matches with raw cosine similarity scores. The old `movies` collection stays live only until the rebuild cutover.
* **TMDB & OpenLibrary APIs:** Drive the live search bar so users can find and select their "Vibe Inputs." They are also queried after calculation to retrieve `watch/providers` and posters for the results.
* **Vanilla JS Debouncing:** Protects the search APIs from rate-limiting during rapid user typing.

## Constructing the Vibe (Inputs)

Users begin by searching for media they enjoy using the `#rec-search-input` field.

1. **Live Search:** Typing triggers a debounced `setupLiveSearch()` function. It sends three concurrent `Promise.all` requests to TMDB (Movies), TMDB (TV), and OpenLibrary (Books).
2. **Dropdown Rendering:** Results are sliced to show a maximum of 3 items per category and appended to `#rec-search-results`.
3. **State Management:** Clicking an item adds it to the `favoriteInputs` array. `addVibeInput()` limits the array to 5 items and drops duplicates through a calculated `universalId`.
4. **UI Updates:** Selected items render as `.vibe-tag` pills in `#active-inputs-container`. The tuning controls appear below them.

## Shaping the Search

With one or more favorite titles added, users can shape the search before generating results.

### Search Style

When two or more favorites are selected, a segmented control chooses the search style:

* **From each title (`mode: "each"`):** The Edge Function runs one nearest-neighbor search per favorite and returns one candidate pool for each favorite. The page shows one section for each favorite, in input order, with the heading `Closest to <title>`. A section with no available matches shows a short note instead of cards.
* **Blended (`mode: "blend"`):** The Edge Function builds one shared query from a weighted average of all favorite vectors. Picks add weight to their title (`weight = 1 + pick count`).

With one favorite, the page sends `blend` because both modes give the same result.

### Liked Picks

The **Choose what you liked** button opens a translucent sheet with one card for each favorite title. Each card lists:

* **Tags** from the title's `tags` field (up to 25 tags).
* **Description words** from the first 110 words of the title's `overview`, with common stopwords removed (up to 30 word chips).

Each title accepts up to **12 picks** in total, counted across tags and words. The picker shows `N/12 picked` and disables unselected chips at the limit. Selecting a chip again removes it. **Clear all picks** removes every pick. Changes apply immediately; **Done**, the scrim, or Escape closes the sheet. The sheet keeps keyboard focus inside, locks page scroll, and honors reduced motion, reduced transparency, and higher contrast settings.

Picks are stored in `preferences`, keyed by each favorite's `universalId`. The server rejects requests with more than 5 favorite IDs, limits each title to 12 picks, collapses spaces, drops empty or overlong values, removes case-insensitive duplicates, and ignores preference keys for titles that are not in the request.

## How Picks Shape Results

Catalog vectors are precomputed, so picks do not create new embeddings. They change results in two transparent ways:

1. **Vector weighting (blend mode):** Each favorite contributes to the shared query vector with weight `1 + its pick count`. Without picks, all favorites have equal weight.
2. **Pick-match selection (both modes):** For the top 100 raw candidates per output category, the Edge Function loads `tags` and `overview` from `global_movies`. A pick matches when it equals one of the candidate's comma-separated tags (case-insensitive) or appears as a whole word or phrase in its overview. In `each` mode, only that favorite's picks can match its own results. In `blend` mode, all picks can match the shared results.

In `each` mode, each title section shows up to **6** available cards from that title's own pool. Each section reserves up to **3 slots** for that title's strongest pick matches (most matched picks, then highest raw Similarity). It fills the remaining slots with the highest raw Similarity cards, then sorts all visible cards in the section from highest to lowest raw Similarity. Picks for one title never match cards in another title's section. With no picks, each section shows the 6 highest available Similarity cards.

In `blend` mode, the page shows up to **12** available cards from the shared pool. It reserves up to **3 slots** for the strongest pick matches, fills the remaining slots with the highest raw Similarity cards, then sorts all visible cards from highest to lowest raw Similarity. With no picks, the page shows the 12 highest available Similarity cards.

The Edge Function returns up to 100 merged candidates in `recommendations`, sorted by raw Similarity from highest to lowest: the 88 highest raw candidates plus, when picks exist, up to 12 pick-matched candidates from outside that raw group. In `each` mode, the response also includes `sections` with one pool per favorite: up to 30 candidates from that favorite's own search. The pool starts with the 18 highest raw candidates, adds up to 12 pick-matched candidates from outside that group when picks exist, then fills any remaining slots with the next highest raw candidates. In `blend` mode, picks also change the weighted query vector, so raw similarity values can change as well. The displayed `Similarity: X%` is always the raw cosine score multiplied by 100, with one decimal place. It is never recentered, boosted, or adjusted, and matching cards show `Matched picks: ...` so users can see which words or tags matched.

## Configuring Outputs & Execution

Before generating results, users check the target media types (Movies, TV Shows, Anime, Books) and can keep the "Only show matches on my Streaming Services" constraint.

Clicking **Generate Recommendations** locks the button and sends a `POST` request to the Supabase Edge Function.

* **Payload:** `{ favoriteIds, desiredOutputs, mode?, preferences? }`. `mode` is `each` or `blend`; `preferences` is an optional object of `{ [favoriteId]: string[] }`.
* **Edge Function Response:** `recommendations` is an array of up to 100 media objects sorted by raw Similarity from highest to lowest, with `id`, `title`, `media_type`, `is_anime`, `overview`, `match_percentage` (raw cosine × 100), `source_id` and `source_title`, and `matched_features` for cards that matched picks. In `each` mode, the response also has `sections`: one object per favorite in input order with `source_id`, `source_title`, and its own `recommendations` array (up to 30 candidates, sorted by raw Similarity). The page uses these sections to draw each title's results separately.

## Intelligent Rendering & Provider Filtering

`renderRecommendations()` renders the results in descending Similarity order inside each section. In `each` mode it renders one `.rec-section` for each favorite with a `Closest to <title>` heading. In `blend` mode it renders one unnamed section with a single `.rec-cards-grid`. If the streaming filter is on, it validates availability before adding each card:

1. **Provider Checking:** The script fetches the TMDB payload with `append_to_response=watch/providers` and reads `flatrate`, `free`, and `ads`. Each listed provider ID is checked against the user's saved streaming services. A title is available only when it lists at least one provider the user has saved; titles on other services are skipped. If the provider check fails, the movie or TV card is hidden while the filter is on.
2. **Loading the User's Services:** On page load, `initRecs()` gets the signed-in user from `initializeAuth()` and reads `profiles.services.streaming` for that user. The saved provider IDs become `userStreamingServices`. If the filter is checked but no services are saved (or the user is signed out), the page shows all matches and sets a warning that explains how to add services.
3. **Intersection Analysis:** It checks for an intersection with `userStreamingServices`. Items only on other services are skipped.
4. **Selection & Ordering:** In `each` mode, each section checks availability in Similarity order until 6 cards are available, then checks that title's strongest pick-match candidates as needed. In `blend` mode, the page checks availability in Similarity order until 12 cards are available, then checks the strongest pick-match candidates as needed. Both modes then select cards with up to 3 slots reserved for the strongest pick matches and draw them in descending Similarity order.
5. **Result Layout:** Sections use `.rec-section`, an optional `.rec-section-title` heading, and `.rec-cards-grid`. Cards use `.rec-horizontal-card` with a poster, media badge, raw `Similarity: X%` score, title, matched pick names, and a 130-character overview. A section with no available matches shows `.rec-section-note`. If picks were used but none of the visible cards matched them, the status line suggests trying other picks or Blended mode.

## Responsive CSS Architecture

The page uses CSS Grid for the builder and results grid.

* **The Engine Builder:** On desktop, `.engine-builder` uses two equal columns for inputs and outputs. Below 820px it stacks into one column.
* **Tuning Controls:** The search style switch uses a pill-shaped segmented control. The picker opens as a centered glass sheet on desktop and a bottom sheet on narrow screens, with 44px touch targets on coarse pointers.
* **Motion & Materials:** The sheet enters and exits along the same path with a short ease-out transition. Reduced-motion users get no transform animation, reduced-transparency users get solid surfaces, and higher-contrast users get stronger borders and text contrast.
* **Horizontal Result Cards:** On small screens, the poster shrinks from 120px to 88px so text stays readable.
