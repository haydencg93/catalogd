-- Catalogd ML rebuild: reset embedding flags.
--
-- No schema changes are needed for the movies_v2 rebuild. Run this file once in the
-- Supabase SQL Editor before the refresh/seed/embed steps. Every row in
-- public.global_movies is marked as not embedded so the embedding worker writes a
-- fresh vector into the new Qdrant collection (movies_v2). No rows are deleted.

UPDATE public.global_movies
SET is_embedded = false;

-- Verification queries (optional; run them separately):

-- Count rows per media type and anime flag.
-- SELECT media_type, is_anime, count(*) AS rows
-- FROM public.global_movies
-- GROUP BY media_type, is_anime
-- ORDER BY media_type, is_anime;

-- Confirm the reset (embedded should be 0 right after the UPDATE).
-- SELECT count(*) FILTER (WHERE is_embedded) AS embedded, count(*) AS total
-- FROM public.global_movies;

-- Check progress after the embedding worker runs.
-- SELECT count(*) FILTER (WHERE is_embedded = false) AS pending, count(*) AS total
-- FROM public.global_movies;
