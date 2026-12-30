# Catalogd

Catalogd is a unified, comprehensive media tracking platform designed to cure decision paralysis and consolidate your digital footprint. Instead of scattering your logs across Letterboxd (Movies), Goodreads (Books), Trakt (TV), and ListenBrainz (Music), Catalogd centralizes your consumption history into a single, interconnected ecosystem powered by machine learning, API integrations, and highly customizable curation tools.

## How to Navigate & Use Catalogd

Catalogd is designed to be as deep as you want it to be. Whether you are casually logging a weekend movie or meticulously tracking every chapter of a novel and generating AI-driven vibe boards, this guide will show you how to extract the maximum value from the platform safely and effectively.

### 1. Getting the Most Out of Catalogd

The platform thrives on data density. To get the most accurate AI recommendations ("For You") and the most visually appealing Statistics dashboard, you should strive to log consistently.

- **Rate Honestly:** Catalogd supports half-star ratings. Use the full spectrum (0.5 to 5.0). The recommendation engine heavily weights 4.0+ star ratings to determine your "Vibe."
- **Connect Your Services:** Navigate to your **Settings** and select the streaming services you actively subscribe to. This allows Catalogd to filter recommendations and the "Random Decider" so it only suggests media you can actually watch without renting or buying.
- **Consolidate Your History:** Use the advanced CSV import tools to bring in your historical data from Letterboxd, or import recent listens and top releases from ListenBrainz.

### 2. Feature Guide: Using the Ecosystem

Catalogd features a modular design where different media types unlock different capabilities.

#### Logging & Tracking

- **Movies & YouTube:** Logged as single entities. YouTube entries require you to manually input the runtime since the API cannot fetch it.
- **TV Shows:** You can log an _Entire Series_, a _Specific Season_, or a _Specific Episode_. **Warning:** Only "Entire Series" logs will count toward your overarching profile statistics (total shows watched). Use the Episode Tracker on a TV show's details page to check off episodes as you watch them.
- **Books:** You can log an _Entire Book_, a _Specific Chapter_, or a _Specific Page_. OpenLibrary page counts can occasionally be inaccurate; if you notice a discrepancy, toggle the "Manual page count" switch on the book's details page to override the official count.
- **Music:** Import recent listens or top releases from a public ListenBrainz account in settings, or manually log _Entire Albums_ and _Specific Tracks_. MusicBrainz supplies release metadata and the Cover Art Archive supplies artwork.

#### Curation & Lists

- **Tier Lists:** When creating a new list, toggle "Tiered List." This allows you to rank media into S, A, B, C, D, F, and NS (Not Sorted) categories with customizable hex colors for each tier row.
- **Custom Cards:** Can't find a niche YouTube video or an indie zine in the search engine? Click "+ Custom Card" inside any of your lists to upload your own image, title, and media type.
- **Collaborative Lists:** As a list owner, click "Collaborators" and type a friend's username to grant them edit access. They will be able to add, remove, and reorder items on your list.
- **Generated for You:** Your own Lists page has a private **Generated for You** tab after **Tier Lists**. Its first list, **New Seasons to Watch**, shows followed TV and anime seasons you have not watched yet: every released season after the latest season you have watched, any season that starts within the next year, and new episodes of a watched season that release within the next year. A show can appear once per season. A nightly worker builds these read-only lists from your profile follow ranks.

#### Discovery & Fandoms

- **Random Decider:** Accessible from the home page, this tool cures decision paralysis by randomly selecting a piece of media from your Watchlist, your Re-Watch Radar (highly-rated items you haven't seen in over a year), your AI-generated Taste Profile, or your lists.
- **Fandoms Hub:** Clicking the "Explore Fandom Wiki" button on a movie or tv show page merges TMDB cast data with Wikipedia plot summaries. Between the fandom and media page, you are able to follow movie and tv show fandom hubs, Official Collection (official lists the movie/tv show is a part of) pages, characters, people (actors, and crew members, authors, and musical artists) to have them pinned on your profile page.

### 3. Tips and Tricks

- **Custom Artwork Overrides:** Dislike the official movie poster or book cover? Click "Edit Art" on any details or fandom page. You can paste a direct URL to a custom image, which will permanently override the default artwork across your entire Catalogd experience.
- **Filler Episode Bypassing:** When viewing an Anime, Catalogd presents a filler list from AnimeFillerList.com if already scraped. Click "View Filler Episodes" to see a complete breakdown of Canon, Mixed, and Filler episodes so you know what to skip. If a filler list doesn't exist, you may request our scraper to find it or paste the direct URL to the AnimeFillerList.com link of the Anime you are wanting.
- **Advanced Search:** The Advanced Search isn't just for genres. You can search the proprietary Catalogd database for specific _fictional characters_ (e.g., "Luke Skywalker") or highly specific themes/tropes (e.g., "Cyberpunk", "Zombies") and cross-reference them against runtimes and streaming availability.
- **The ML Vibe Engine:** Your profile dynamically generates a "Vibe" box with background imagery matching your current top genre and theme. If you want to change your vibe, log a few highly-rated items in a different genre and click the refresh button on your Stats page.

### 4. Safety, Privacy, and Public Data

Catalogd is a social platform, meaning certain actions are broadcasted. It is highly recommended that you review your **Privacy Settings** to understand your digital footprint.

**What is PUBLIC by default:**

- Your display name, username, bio, and social media links.
- Your Diary (Media Logs), including your star ratings, dates watched, and written reviews.
    - Option to be private is coming soon.
- Your "Currently Watching/Reading" active, Paused, and Dropped statuses.
    - Option for private exists.
- Your public Lists, followed Fandoms, and tracked Characters.
    - Option for private exists.
- Your Favorites and overarching profile statistics.

**What is PRIVATE by default:**

- Your custom Tags. Only you can view your tag cloud and the logs associated with them.
    - Option to be public is coming soon.
- Lists toggled to "Private" during creation or editing.
- Your account email and password.

**Privacy Controls:**
If you prefer to use Catalogd as a solitary tracker, navigate to **Settings > Privacy**. Here, you can completely hide your Active Status, Paused/Dropped items, Followed Fandoms, and Tracked People from your public profile.

**Account Deletion:**
Located in the "Danger Zone" of your Settings, account deletion is permanent and immediate. It will wipe your authentication record, custom images, lists, and logs. It is highly recommended that you use the "Full Account Export" tool to download a `.zip` file of your CSV data before proceeding with deletion.

# Catalogd Architecture & Pipeline Documentation

This section provides a technical breakdown of Catalogd's background architecture. The application uses a hybrid architecture: the client interacts with Supabase and proxy endpoints for real-time browsing, while asynchronous Node.js background workers handle rate-sensitive operations, machine learning vector generation, screen-scraping, and transactional email queuing.

```
+---------------------------------------------------------------------------------------+
|                                    CLIENT BROWSER                                     |
|  Vanilla JS Modules • Web Components (<app-header>) • Client Auth Token • PapaParse   |
+-------------------+------------------------------+------------------------------------+
                    |                              |
       Direct Reads | & Upserts       API Proxy    | (CORS/Key Masking)
                    v                              v
+-----------------------------+        +-----------------------------------------------+
|      SUPABASE BACKEND       |        |             EXTERNAL API SERVICES             |
|  - PostgreSQL Tables        |        |  - TMDB API (Movies / TV / Cast / Providers)  |
|  - Auth & Admin API         |        |  - OpenLibrary API (Books / Authors)          |
|  - Edge Functions (Vectors) |        |  - MusicBrainz / ListenBrainz (Music)         |
|  - Queue Tables             |        |  - YouTube oEmbed API (Metadata)              |
+--------------+--------------+        +-----------------------------------------------+
               |
               | Scheduled Workers / Cron Queues
               v
+---------------------------------------------------------------------------------------+
|                              BACKGROUND WORKER SCRIPTS                                |
|  - process_emails.js   : SMTP Rate-Limit Throttler (2 invites/hr)                     |
|  - index.js/scraper    : Cheerio-based AnimeFillerList Scraper                        |
|  - fill_characters.js  : TMDB Batch Cast & Character Ingestion                        |
|  - generate_embeddings : Xenova Transformers -> 384-dim Vectors -> Qdrant DB          |
|  - seed_catalog.js     : TMDB/OpenLibrary Catalog Seeder -> Supabase                  |
|  - refresh_catalog.js  : Refresh Existing Catalog Rows to Current ML Rules            |
|  - update_stats.js     : Aggregation Worker (Actor/Director Tallies + Openverse)      |
|  - update_vibes.js     : Visual Vibe Resolver (Openverse OAuth2 + Keyword Overrides)  |
|  - update_generated_lists.js : Read-Only Generated Lists Worker (TMDB + Follows)      |
+---------------------------------------------------------------------------------------+

```

## 1. Asynchronous Background Workers

Because serverless frontends and third-party APIs enforce strict rate limits, Catalogd delegates batch and compute-heavy processes to background Node.js worker scripts.

### A. Transactional Email Queue Worker (`process_emails.js`)

- **Purpose**: Manages user signup invites without exceeding transactional SMTP quotas.

- **Mechanism**:

1. Connects to Supabase using `SUPABASE_SERVICE_ROLE_KEY` to access the admin API.

2. Queries the `email_managament` table for rows matching `action = 'invite_scheduled'` and `done = false`, ordered chronologically (`time_stamp_curr` ascending).

3. Limits processing to **2 rows per run** (`.limit(2)`) to respect hourly rate limits.

4. Triggers `supabase.auth.admin.inviteUserByEmail(targetEmail)`.

5. Updates the record with `done = true` and `success = true|false`.

```javascript
// Rate-limited batch processing from process_emails.js
const { data: pendingInvites, error: fetchError } = await supabase
    .from("email_managament")
    .select("*")
    .eq("action", "invite_scheduled")
    .eq("done", false)
    .order("time_stamp_curr", { ascending: true })
    .limit(2);
```

### B. Anime Filler Scraper Worker (`index.js` & `scraper.js`)

- **Purpose**: Populates the anime canon/mixed/filler episode database on demand.

- **Mechanism**:

1. Inspects CLI arguments (`process.argv[2]`) for single runs, or queries `filler_list_mgnt` for records where `notes IS NULL`.

2. The scraper (`scraper.js`) queries [https://www.animefillerlist.com/shows/](https://www.animefillerlist.com/shows/)${slug} using `axios` and parses the DOM using `cheerio`.

3. Uses a fallback cascade:

- Tries `manualSlug` if submitted by a user through the client modal.

- Tries the raw database slug.

- Tries the slugified variant via `slugify()`.

4. Extracts `.EpisodeList tr` elements, parsing columns: `td.Number`, `td.Title a`, and `td.Type span`.

5. Upserts the structured JSON array into `filler_list_mgnt.filler_content` and marks `notes = 'Successfully scraped'`.

```javascript
// Cheerio parsing from scraper.js
$("table.EpisodeList tr").each((i, el) => {
    const number = $(el).find("td.Number").text().trim();
    const title = $(el).find("td.Title a").text().trim();
    const type = $(el).find("td.Type span").text().trim();
    if (number && title) episodes.push({ number, title, type });
});
```

### C. Character Ingestion Worker (`fill_characters.js`)

- **Purpose**: Enriches Catalogd's internal database (`global_movies`) with cast character rosters to power the Advanced Search "Specific Characters" filter.

- **Mechanism**:

1. Queries `global_movies` in batches of 50 for movies/TV shows where `characters IS NULL`.

2. Queries TMDB endpoints directly using a Bearer token:

- TV Shows: `/3/tv/${id}/aggregate_credits`

- Movies: `/3/movie/${id}/credits`

3. Extracts up to 15 unique character names (`character` for movies, `roles[0].character` for TV) with the shared helper in `seederAi/lib/catalog-media.js`.

4. Updates the `characters` column in `global_movies`. When TMDB has no cast, it saves an empty string instead of `"None"` so the row is not selected again.

5. Uses the shared TMDB client (`seederAi/lib/tmdb-client.js`), which paces requests at 120ms and retries rate-limit or server errors. Characters are used only by the Advanced Search character filter; they are not part of the ML model or the Qdrant payload.

### D. ML Vector Embedding Pipeline (`generate_embeddings.js`)

- **Purpose**: Generates mathematical vector embeddings from catalog text, indexing them into Qdrant for the Recommendations page and Similar Titles.

- **Model**: `@huggingface/transformers` running `Xenova/all-MiniLM-L6-v2` locally (Q8 quantization, CPU, mean pooling, normalized 384-dimensional vectors).

- **Vector text recipe** (shared rules in `seederAi/lib/catalog-rules.js` and `js/logic/catalog-logic.js`):
    - Up to **25 English tags**, genres first (TMDB genres + keywords, or OpenLibrary subjects). Junk subjects (for example `"Accessible book"`, `"Protected DAISY"`, `"in library"`, `"Large type books"`) are dropped and duplicates are removed (case-insensitive).
    - Then the **English overview**, cut to 110 words so it fits next to the tags in the model input.
    - **No title and no characters.** Missing English overviews are skipped; `"None"` and `"No overview available."` never enter the text. Rows with no usable tags are marked embedded without a vector.

- **Mechanism**:

1. Queries `global_movies` for rows with `is_embedded = false` and `tags IS NOT NULL` in batches of 100.

2. Builds the vector text with `buildCatalogVectorText({ tags, overview })`.

3. Upserts points into the Qdrant collection **`movies_v2`** (384 dimensions, Cosine distance, payload index on `media_type`) with payload `title`, `overview`, `media_type`, `is_anime`, `popularity`, `release_year`. Characters are not stored in Qdrant; they stay in Supabase for Advanced Search.

4. Marks those rows `is_embedded = true` only after the batch upsert succeeds. Embedding is idempotent: rerunning upserts the same point IDs.

```javascript
const text = buildCatalogVectorText({ tags: movie.tags, overview: movie.overview });
const output = await generateEmbedding(text, { pooling: "mean", normalize: true });

await qdrant.upsert("movies_v2", {
    wait: true,
    points: [
        {
            id: movie.tmdb_id,
            vector: Array.from(output.data),
            payload: {
                title: movie.title,
                overview: movie.overview,
                media_type: movie.media_type,
                is_anime: movie.is_anime === true,
                popularity: movie.popularity,
                release_year: movie.release_year,
            },
        },
    ],
});
```

- **Catalog seed and refresh workers** (one-time, manual, resumable; see the [ML Embedding Rebuild & Catalog Seed Runbook](docs/actions/ml-embeddings.md)):
    - `seederAi/setup_qdrant.js` creates `movies_v2` and the `media_type` payload index, prints `--status`, and can delete the old collection after the swap.
    - `seederAi/refresh_catalog.js` refreshes existing `global_movies` rows from TMDB/OpenLibrary to the same rules (25 cleaned tags, English overview or null, up to 15 characters, `is_embedded = false`).
    - `seederAi/seed_catalog.js` fills four targets: movies 10,000 (80% vote count, 20% popularity, no anime), TV 10,000 (80% vote count, 20% popularity, no anime), anime 5,000 (movie + TV, 80% vote count, 20% popularity), and books 7,500 (80% reading log, 20% rating; English works, rating bucket needs at least 5 ratings). Per bucket, if more than 75% of the quota is already in Supabase, it keeps pulling deeper until new titles reach 50% of the quota. Progress is stored in the Supabase Storage bucket `catalog-seeder`.
    - GitHub Actions: manual `workflow_dispatch` workflows `refresh-catalog.yml` (Catalog Refresh Worker) and `seed-catalog.yml` (Catalog Seeder Worker) each accept `max_minutes` (default 120); the seeder also accepts `limit` (new titles per bucket for a test run, 0 = full quota). The Nightly ML Embedding Worker can also be started manually and resumes until no rows remain.
    - The Edge Function reads `movies_v2`. The old `movies` collection stays live until the swap.

### E. Analytics & Heavy Insights Worker (`update_stats.js`)

- **Purpose**: Offloads heavy client analytics from `stats.html`.

- **Mechanism**:

1. Queries `user_stats` where `needs_update = true`.

2. Fetches the target user's `media_logs` matching the specified `stat_depth` (all-time, year, season) and date period.

3. Interrogates external APIs to build distribution tallies:

- TMDB: Tallies actors from `credits.cast`, directors/executive producers from `credits.crew`, and genres/keywords.

- OpenLibrary: Parses `subjects` into theme tallies.

- MusicBrainz: Reads release-group tags to extract musical descriptors.

4. Extracts the top 3 items from each tally.

5. Resolves matching Openverse photography licenses for the top genre and theme.

6. Writes the structured object into `user_stats.heavy_stats` and resets `needs_update = false`.

### F. Vibe Generation Worker (`update_vibes.js`)

- **Purpose**: Generates licensed cover visuals representing a user's recent media taste profile.

- **Mechanism**:

1. Inspects `vibes_control` where `needs_update = true`.

2. Reads mapped tags (e.g., "Sci-Fi", "LGBT", "Coming of Age") and runs them through a translation dictionary (`vibe_overrides.json`) to convert media tags into photographic search terms (e.g., "lgbt" -> "rainbow flag"; "western" -> "desert").

3. Requests an OAuth2 client credentials token from the Openverse API ([https://api.openverse.org/v1/auth_tokens/token/](https://api.openverse.org/v1/auth_tokens/token/)).

4. Queries Openverse:

- Pass 1: Searches commercial photograph collections restricted to CC0 stock sources (`stocksnap`, `rawpixel`).

- Pass 2: Widens the search to the general Openverse pool if Pass 1 yields zero hits.

- Pass 3: Falls back to TMDB movie backdrops if Openverse returns rate limits or empty results.

5. Extracts license metadata, generating attribution text and license links (supporting CC0, PDM, CC BY, and CC BY-SA).

6. Updates `vibes_control` with image URLs and attribution objects.

### G. Generated Lists Worker (`update_generated_lists.js`)

- **Purpose**: Builds private, read-only generated lists for each user. The current generator is **New Seasons to Watch**.

- **Mechanism**:

1. Reads all `profiles`, followed TV/anime rows from `user_fandoms` (`media_type = 'tv'`), TV `media_logs`, `episode_logs`, and existing generated list rows.

2. Fetches each followed show from TMDB and finds its regular seasons. Specials are ignored. The list keeps every released season the user has not watched yet after the latest released season they have watched, every regular season whose first episode airs on or after today and within the next year, and every watched season with future episodes airing within the next year. Each kept season gets its own card.

3. Fetches TMDB season details for each released regular season to find the last aired episode's air date and the number of aired episodes. A season counts as watched when the user has logged that season or the entire series with a `watched_on` date on or after that last aired episode's air date. Episodes that have not aired yet are ignored, so a season with a mid-season break counts as watched once its aired part is logged, and it returns to the list when later episodes air. When TMDB does not list episode air dates, the season's own air date is used. A season in `episode_logs` also counts as watched when every aired episode is checked off. Upcoming seasons stay listed until they start airing. A watched season with future episodes airing within the next year stays listed as a returning season with the next episode's air date; the worker marks it with `is_returning = true`.

4. Ranks the remaining season cards inside **TV** and **Anime (TV)** sections with `user_fandoms.rank`, then upserts `generated_lists` and `generated_list_items` with the service role key. Each item is stored per user, show, and season.

5. Keeps the previous rows for a show when TMDB fails, so a temporary outage does not remove items.

Apply `supabase/migrations/20261229000000_create_generated_lists.sql` before the first worker run, `supabase/migrations/20261229010000_generated_list_items_per_season.sql` before the first run that stores one row per season, and `supabase/migrations/20261229020000_generated_list_items_returning.sql` before the first run that stores returning seasons. The workflow is `.github/workflows/update-generated-lists.yml` and runs nightly at `00:11 UTC`.

## 2. External API Reference

| Service               | Primary Endpoints Used                                                                                          | Authentication Method                       | Usage Context                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **TMDB**              | `/search/*`, `/discover/*`, `/{type}/{id}`, `/trending/*`, `/watch/providers`, `/aggregate_credits`             | Proxy Header / Bearer Token (`TMDB_TOKEN`)  | Core metadata, watch providers, credit listings, and cast                                                      |
| **OpenLibrary**       | `/search.json`, `/authors/{id}.json`, `/works/{id}.json`, `/trending/daily.json`                                | Public / Anonymous                          | Book metadata, page counts, author biographies, cover art                                                      |
| **MusicBrainz**       | `/ws/2/release`, `/ws/2/release-group`, `/ws/2/artist`                                                          | Public API through the proxy                | Album search, release dates, tracklists, artist/release tags                                                   |
| **Cover Art Archive** | `/release/{MBID}`                                                                                               | Public API                                  | Release cover artwork                                                                                          |
| **ListenBrainz**      | `/1/user/{name}/listens`, `/1/stats/user/{name}/releases`, `/1/popularity/top-release-groups-for-artist/{MBID}` | Public API                                  | Listen imports and music popularity                                                                            |
| **YouTube**           | [https://www.youtube.com/oembed](https://www.youtube.com/oembed)                                                | Public / Anonymous                          | Video title resolution, channel attribution, thumbnails                                                        |
| **TVMaze**            | `/shows/{id}/episodes`, `/lookup/shows`, `/shows/{id}/seasons`                                                  | Public / Anonymous                          | TV episode air dates, episode summaries, guest star lists                                                      |
| **Wikipedia**         | `/api/rest_v1/page/summary/*`, `/w/api.php?action=parse`                                                        | Public / Origin CORS                        | Character overviews, plot synopses, infobox summaries                                                          |
| **Wikidata**          | [https://query.wikidata.org/sparql](https://query.wikidata.org/sparql)                                          | Public SPARQL (`Accept: application/json`)  | Bridges TMDB/TVDB IDs to canonical Wikipedia article titles                                                    |
| **TheTVDB**           | `/v4/lists/{id}/extended`, `/v4/movies/{id}/extended`, `/v4/series/{id}/extended`                               | Proxy Header / API Token                    | Franchise sagas, universe groupings, collection lists                                                          |
| **Openverse**         | `/v1/auth_tokens/token/`, `/v1/images/`                                                                         | OAuth2 Bearer Token (`OPENVERSE_CLIENT_ID`) | Curated CC0 and Creative Commons background imagery for Vibes                                                  |
| **Qdrant**            | Collection `movies_v2` (`/collections/movies_v2/points`)                                                        | API Key (`QDRANT_API_KEY`)                  | Stores vector points and serves Edge Function vector search (old `movies` collection is deleted after cutover) |

### Music API deployment and database compatibility

The music provider migration does not use a Last.fm-specific database table. Album logs continue to use the shared `media_logs` table with `media_type = 'album'`; existing `artist|||album` media IDs are retained for compatibility with diary, list, and artwork records. Before applying any database migration, verify the live `media_logs` constraints and row-level security policies accept album log inserts.

The music endpoints run in `catalogd-proxy`. Deploy that Worker before publishing frontend changes, then verify the deployed build:

```powershell
cd catalogd-proxy
npm run deploy
```

`https://catalogd-proxy.haydencg93.workers.dev/api/health` should return `ok: true` and identify MusicBrainz and ListenBrainz. Deployment applies the configured MusicBrainz and TMDB Durable Object migrations. TMDB requests are paced through a shared limiter; successful provider results are cached and may be served stale for up to 24 hours during upstream outages or rate limits. No Last.fm API key is required for music metadata or public ListenBrainz imports.

# Catalogd Database & CI/CD Documentation

This final section outlines the structural foundation of Catalogd. It details the PostgreSQL database schema hosted on Supabase and the automated GitHub Actions workflows that orchestrate the background workers, ensuring the platform remains continuously updated, fast, and secure.

## 1. Database Schema Architecture

Catalogd relies on a heavily relational PostgreSQL database via Supabase to maintain data integrity across users, media logs, and background queues. The schema is categorized into four primary domains:

### Core User & Tracking Data

- **`profiles`**: The central user table, linked to Supabase Auth (`auth.users`), storing display names, bios, custom social links, and privacy preferences. It also houses JSONB payloads for customized favorites and streaming service selections.

- **`media_logs`**: The core diary table. It stores all user interactions (movies, TV, books, albums, YouTube) alongside ratings, textual notes, watch dates, and custom tags. It includes specific tracking columns like `current_page`, `chapter_number`, and `ep_count_in_season` to handle distinct media types gracefully.

- **`episode_logs`**: A highly granular tracking table specifically for checking off individual TV episodes, mapped by `series_id`, `season_number`, and `episode_number`.

- **`media_status`**: Tracks active consumption states using strict constraints: `active`, `completed`, `dropped`, or `paused`.

- **`user_watchlist`**: A lightweight table storing items flagged for future consumption.

### Social & Curation Ecosystem

- **`follows`**: Maps follower/following relationships between user `profiles`.

- **`media_lists`**: The parent table for custom collections. It contains flags for list configuration (`is_ranked`, `is_tiered`, `is_public`) and stores custom hex codes in the `tier_colors` JSONB column.

- **`list_items`**: Maps individual media items to a `list_id`. It handles sorting via the `rank` integer and categorizes tiered lists via the `tier_rank` string. It also supports fully custom items via the `is_custom` flag.

- **`list_collaborators`**: A junction table that links secondary users to a `list_id`, granting them edit permissions.

- **`generated_lists` & `generated_list_items`**: Store private, read-only generated lists and their ranked TV/anime items. Users can only select their own rows; the service role worker writes them. `generated_lists.is_public` is always `false`.

### Fandom & Personalization

- **`user_fandoms` & `user_characters`**: Stores the user's followed franchise collections and fictional characters/actors, complete with manual ranking integers.

- **`custom_imgs`**: Stores direct URLs for custom posters and backgrounds, keyed to a unique combination of `user_id`, `media_id`, and `media_type`.

- **`book_progress_preferences`**: Saves individual user preferences (like manual page count overrides) for specific books.

### Background Worker Queues

- **`global_movies`**: A cached registry of TMDB and OpenLibrary items used by the machine learning pipeline. `tags`, `overview`, `title`, `media_type`, and `is_anime` feed Qdrant vectors and payloads; `is_embedded` tracks writes to the `movies_v2` collection. `characters` is used only by the Advanced Search character filter, not by the ML model.

- **`user_stats` & `vibes_control`**: Queue tables for heavy background processing. When a user requests updated analytics or vibe artwork, the `needs_update` boolean is flagged, alerting the background workers to process the row.

- **`filler_list_mgnt`**: Tracks anime titles and their scraped canon/filler status.

- **`email_managament`**: A rate-limiting queue that safely manages transactional email invites to prevent SMTP threshold breaches.

## 2. GitHub Actions & CI/CD Pipelines

To keep the frontend serverless and snappy, all backend scripts (detailed in Part 2) are executed on strict schedules using GitHub Actions. These workflows provision an `ubuntu-latest` runner, configure Node.js (v22 or v20), install specific dependencies, and inject the necessary API secrets.

### Scheduled Nightly Workers

Catalogd performs its heavy lifting starting at midnight UTC (`0 0 * * *`) via standard cron jobs:

- **Nightly ML Embedding Worker (`nightly-embed.yml`):** Targets the `seederAi` directory. It sequentially executes `fill_characters.js` to enrich Advanced Search character data, followed immediately by `generate_embeddings.js` to compute vector points and push them to the `movies_v2` Qdrant collection. It can be started manually and resumes until all pending rows are embedded.

- **Nightly Vibe Updater (`nightly-vibes.yml`):** Targets the `vibes` directory, running `update_vibes.js` to query the Openverse API and map new background art for users whose tastes have changed.

- **Nightly User Stats Queue (`update-stats.yml`):** Targets the `statsWorker` directory, running `update_stats.js` to aggregate heavy analytical data (like top actors and directors) for user profiles.

- **Nightly Generated Lists Worker (`update-generated-lists.yml`):** Targets the `generatedListsWorker` directory, running `update_generated_lists.js` at `00:11 UTC` to rebuild each user's private, read-only generated lists from followed TV/anime shows and their watch history.

- **Anime Filler Scraper (`scrape-anime.yml`):** Targets the `animeFillerListApi` directory, running `index.js` to scrape new episode data. Notably, this workflow also features a `workflow_dispatch` trigger, allowing administrators to manually trigger a scrape for a specific anime by providing an `anime_name` input directly from the GitHub UI.

### Manual ML Rebuild Workers

These workflows have `workflow_dispatch` only (no schedule, no push trigger). Each accepts a `max_minutes` input (default 120), saves its state in the Supabase Storage bucket `catalog-seeder`, and resumes on the next run.

- **Catalog Refresh Worker (`refresh-catalog.yml`):** Runs `seederAi/refresh_catalog.js` to refresh existing `global_movies` rows to the current ML text rules (25 cleaned tags, English overview or null, up to 15 characters, `is_embedded = false`).

- **Catalog Seeder Worker (`seed-catalog.yml`):** Runs `seederAi/seed_catalog.js` to add the top movies, TV shows, anime, and books to Supabase. Run it again until all bucket targets are met.

See [docs/actions/ml-embeddings.md](docs/actions/ml-embeddings.md) for the full rebuild and cutover steps, including the `movies_v2` swap and Edge Function deploy.

### Hourly Queues

- **Hourly Email Queue Worker (`hourly-emails.yml`):** Runs at the 19th minute of every hour (`19 * * * *`). It targets the `emailWorker` directory and runs `process_emails.js`. By running hourly, it safely clears the invite backlog without tripping Supabase's strict 2-emails-per-hour SMTP limit.

### Continuous Deployment (Beta Sync)

- **Sync Test Branch to Beta (`sync-beta.yml`):** This workflow automates Catalogd's beta deployment process. It is triggered whenever code is pushed to the `test` branch.

- **Mechanism:** It checks out the `test` branch, then clones a separate, remote repository named `catalogd-beta` using a secure Personal Access Token (`BETA_TOKEN`).

- **Sanitization:** Because the beta repository acts as a pure frontend host (e.g., via GitHub Pages), the workflow uses `rsync` and `rm -rf` to aggressively strip out all backend worker directories (`animeFillerListApi`, `emailWorker`, `seederAi`, `statsWorker`, `vibes`) and their associated workflow `.yml` files.

- **Deployment:** It commits the clean, sanitized codebase and pushes it to the `main` branch of the `catalogd-beta` repository, automating and creating a GitHub Pages environment for the testing of Catalogd before being merged into the main branch of `catalogd`.

## 3. Developer Environment Setup

If you wish to fork or contribute to Catalogd, you must configure a robust environment of API keys. The background workers rely on a `.env` file (typically stored in a `misc/` directory) or GitHub Repository Secrets.

**Required Secrets:**

- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: Required for admin-level database overrides.

- `TMDB_TOKEN`: A Bearer token for accessing The Movie Database endpoints.

- `QDRANT_URL` and `QDRANT_API_KEY`: Required for the machine learning vector database.

- `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET`: Required for the OAuth2 client credentials grant to fetch commercial-free imagery.

To run the workers locally, simply navigate to their respective directories, run `npm install`, and execute them via `node <filename>.js` to process your local or remote queues.
