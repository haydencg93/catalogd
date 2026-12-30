# ML Embedding Rebuild & Catalog Seed Runbook

This runbook rebuilds the ML vectors in a new Qdrant collection (`movies_v2`) without redoing Supabase. Users, logs, lists, favorites, and the `global_movies` rows stay in place. Only `is_embedded` is reset. **No database schema changes are needed.** The SQL file is a plain script for the Supabase SQL Editor, not a migration.

## What changes

- **Vector text:** up to 25 English tags (junk subjects removed, duplicates dropped, genres first) followed by the English overview cut to 110 words. No title and no characters.
- **Qdrant collection:** new collection `movies_v2` (384 dimensions, Cosine). The old `movies` collection stays live until the swap, so the Recommendations page keeps working during the rebuild.
- **Characters:** removed from Qdrant vectors and payloads. They stay in Supabase `global_movies.characters`, which powers the Advanced Search character filter only.
- **Existing rows:** refreshed once from TMDB/OpenLibrary to the same rules (25 cleaned tags, English overview or null, up to 15 characters).
- **Edge Function:** `get-recommendations` now reads `movies_v2`. Deploy it only after the new collection is fully built.

## Catalog targets

| Bucket key         | Category           | Ranking                 | Quota | Floor                | Top-up floor (new titles) |
| ------------------ | ------------------ | ----------------------- | ----: | -------------------- | ------------------------: |
| `anime_votes`      | Anime (movie + TV) | TMDB vote count         | 4,000 | `vote_count >= 1`    |                     2,000 |
| `anime_popularity` | Anime (movie + TV) | TMDB popularity         | 1,000 | `vote_count >= 1`    |                       500 |
| `movie_votes`      | Movies (no anime)  | TMDB vote count         | 8,000 | `vote_count >= 100`  |                     4,000 |
| `movie_popularity` | Movies (no anime)  | TMDB popularity         | 2,000 | `vote_count >= 50`   |                     1,000 |
| `tv_votes`         | TV (no anime)      | TMDB vote count         | 8,000 | `vote_count >= 10`   |                     4,000 |
| `tv_popularity`    | TV (no anime)      | TMDB popularity         | 2,000 | `vote_count >= 10`   |                     1,000 |
| `book_readinglog`  | Books (English)    | OpenLibrary reading log | 6,000 | —                    |                     3,000 |
| `book_rating`      | Books (English)    | OpenLibrary rating      | 1,500 | `ratings_count >= 5` |                       750 |

Total target: 32,500 titles (25,000 movie/TV/anime + 7,500 books).

**Why the TV and anime floors are lower:** TMDB only has about 4,500 TV shows with 100+ votes (about 3,900 non-anime) and about 7,200 with 50+ votes. It only has about 1,800 anime with 50+ votes and about 4,300 with 10+ votes. The agreed 10,000 TV and 5,000 anime targets therefore need lower vote floors. Sorting is still by vote count or popularity, so the top titles come first. Movies keep `vote_count >= 100` (vote list) and `>= 50` (popularity list), and there are over 20,000 movie candidates above 100 votes.

**Duplicate / top-up rule (per bucket):**

- Existing Supabase titles count toward the quota. The quota is the number of eligible candidates, existing plus new.
- A duplicate is a title already in Supabase, or one already picked by another bucket in this seed.
- If duplicates are more than 75% of the quota, the script keeps pulling deeper in that bucket until new titles reach 50% of the quota. Example: 8,000 movie-vote candidates with 6,500 duplicates (81.25%) give 1,500 new titles, so the script pulls deeper until new titles reach 4,000.
- If a ranking runs out (or reaches the TMDB discover limit), the bucket stops and logs a warning. The seeder goes past TMDB's 500-page limit with vote-count segments (vote lists) and year-band merges (popularity lists).
- Books use English works only (`language:eng`) and a union of broad OpenLibrary subject queries (fiction, nonfiction, biography, history, science, and more), because OpenLibrary rejects language-only searches. Reading-log results are merged by reading-log count. Rating results are merged by rank across subjects (top pick of each subject, then the second pick, and so on), because OpenLibrary's rating sort uses a weighted score that the results do not expose. Books without usable tags or titles are skipped. English metadata only: TMDB is called with `language=en-US`; when TMDB has no English overview the overview is skipped (stored as null).

## Progress, resume, and schedules

- Both scripts are idempotent and resumable. Progress lives in a small JSON file in the Supabase Storage bucket `catalog-seeder` (created automatically by the service role on first use; no table is added).
- The seeder and refresh workflows are **manual only** (`Run workflow`). They have no schedule and no push trigger.
- Each manual workflow takes a `max_minutes` input (default 120). When time runs out, the script saves its state and exits cleanly. Run it again until it reports completion. You do not need to keep your local computer on.
- The nightly embedding workflow can also be started manually. Run it again until no rows remain pending.
- GitHub only shows a `Run workflow` button for workflows that exist on the **default branch (`main`)**. Merge or push this branch first, then pick the branch to run from if needed. Local runs work from any branch.

## Before you start

- GitHub repository secrets already used by the ML workers: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TMDB_TOKEN`, `QDRANT_URL`, `QDRANT_API_KEY`.
- For local runs: `misc/.env` with those values, then install dependencies once:

```bash
cd seederAi
npm ci
cd ..
```

- The Supabase CLI is linked to project `hgkonnveazfdqnwlfncp` (`Catalogd`).

## Cutover steps

### 1. Create the new Qdrant collection

```bash
node seederAi/setup_qdrant.js
```

This creates `movies_v2` (384 dimensions, Cosine) and the `media_type` payload index. It is safe to run again. The old `movies` collection is not touched.

### 2. Reset embedding flags

Open the Supabase Dashboard → SQL Editor and run the contents of [`seederAi/sql/reset_embeddings.sql`](../../seederAi/sql/reset_embeddings.sql):

```sql
UPDATE public.global_movies SET is_embedded = false;
```

No schema changes. No rows are deleted.

### 3. Refresh existing rows

- **GitHub Actions:** Actions → **Catalog Refresh Worker** → Run workflow (`max_minutes` 120). Repeat until the log says the refresh is complete.
- **Local:** `node seederAi/refresh_catalog.js --max-minutes=120`

This refreshes every existing `global_movies` row once from TMDB (movies/TV) or OpenLibrary (books) and sets the new tags, English overview, characters, `is_anime`, and `is_embedded = false`. Rows where TMDB or OpenLibrary has no usable tags keep their cleaned existing tags and are still rewritten with `is_embedded = false`. Rows not found at the source get cleaned existing fields and `is_embedded = false`.

### 4. Seed the new catalog

- **GitHub Actions:** Actions → **Catalog Seeder Worker** → Run workflow (`max_minutes` 120, `limit` 0 for the full seed). Repeat until the log says all targets are met.
- **Local:** `node seederAi/seed_catalog.js --max-minutes=120`
- To run a single bucket locally: `node seederAi/seed_catalog.js --bucket=movie_votes --max-minutes=60`
- **Small test run (about 500 titles):** `node seederAi/seed_catalog.js --limit=63 --max-minutes=60` (or set the workflow `limit` input to `63`). Each bucket stops after adding 63 new titles, so the 8 buckets add up to about 504 new titles in total. Existing titles count toward the full quota but not toward this limit. The buckets stay open, and these rows stay in Supabase and count toward the full quota. For about 85 new titles from each bucket, use `--limit=85` (up to about 680 rows). After the test, run again without `--limit` to continue the full seed.

Buckets run in this order: `anime_votes`, `anime_popularity`, `movie_votes`, `movie_popularity`, `tv_votes`, `tv_popularity`, `book_readinglog`, `book_rating`. Running anime first lets the movie/TV buckets skip anime candidates without extra TMDB calls.

Each new row is inserted only after all fields are fetched, with `is_embedded = false` in the same write. An interrupted run leaves no half rows.

### 5. Embed everything into `movies_v2`

- **GitHub Actions:** Actions → **Nightly ML Embedding Worker** → Run workflow. Repeat until the log reports no rows left to embed.
- **Local:** `node seederAi/generate_embeddings.js`

Only rows with `is_embedded = false` are processed. Each batch is upserted into `movies_v2` first, then marked embedded.

Check the counts:

```bash
node seederAi/setup_qdrant.js --status
```

The pending (`is_embedded = false`) count should be 0. The `movies_v2` point count should match the `global_movies` row count minus rows without usable tags (those rows are marked embedded without a vector). The live site still uses the old `movies` collection during this step.

### 6. Deploy the Edge Function

The repository function now points to `movies_v2` (`QDRANT_COLLECTION` in `supabase/functions/get-recommendations/index.ts`).

```bash
supabase functions deploy get-recommendations
```

The project is already linked, so no project ref is needed. If prompted or on a fresh machine, run `supabase link --project-ref hgkonnveazfdqnwlfncp` first. You can also paste the file into Supabase Dashboard → Edge Functions → `get-recommendations`.

Do not deploy before step 5 finishes; the new function reads `movies_v2`.

Test: open the Recommendations page, generate results for a few favorites (movie, TV, anime, book), and open a Details page to check Similar Titles.

### 7. Delete the old collection (only after verification)

Leave the old `movies` collection in place until the new recommendations look right. Then delete it with either:

```bash
node seederAi/setup_qdrant.js --delete movies --confirm
```

or the Qdrant Dashboard. The setup script refuses to delete `movies_v2`.

## Rollback

- **Before step 6:** the live site uses the old `movies` collection and nothing changes for users.
- **After step 6, before step 7:** redeploy the previous Edge Function code (change `QDRANT_COLLECTION` back to `'movies'` and run `supabase functions deploy get-recommendations`, or use the Dashboard's previous version).
- **After step 7:** rolling back needs a new vector build. Do not delete `movies` until you are satisfied with the new results.

## Quick reference

| Task                               | Command / workflow                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| Create `movies_v2`                 | `node seederAi/setup_qdrant.js`                                                      |
| Show collection and queue counts   | `node seederAi/setup_qdrant.js --status`                                             |
| Reset flags                        | Run `seederAi/sql/reset_embeddings.sql` in Supabase SQL Editor                       |
| Refresh existing rows              | **Catalog Refresh Worker** or `node seederAi/refresh_catalog.js --max-minutes=120`   |
| Seed new titles                    | **Catalog Seeder Worker** or `node seederAi/seed_catalog.js --max-minutes=120`       |
| Small test seed (about 500 titles) | `node seederAi/seed_catalog.js --limit=63 --max-minutes=60` or workflow `limit` = 63 |
| Embed pending rows                 | **Nightly ML Embedding Worker** or `node seederAi/generate_embeddings.js`            |
| Deploy Edge Function               | `supabase functions deploy get-recommendations`                                      |
| Delete old collection after swap   | `node seederAi/setup_qdrant.js --delete movies --confirm`                            |

## Notes

- Movie and TV share the `tmdb_id` key. An ID that exists as both is skipped (existing collision guard).
- The seed workflow uses the TMDB token directly (paced at 120ms) and paced OpenLibrary requests; the existing nightly worker uses the same shared helpers.
- Space estimate: 32,500 rows of text add roughly 65 MB plus indexes to Supabase (well within 500 MB), and 32,500 vectors add roughly 50 MB plus payload to Qdrant (well within the Free cluster).
