// Define CORS headers to allow your frontend to access this worker
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // Change "*" to your frontend URL in production (e.g., "https://my-app.vercel.app")
  "Access-Control-Allow-Methods": "GET,HEAD,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

class UpstreamError extends Error {
  constructor(provider, status, message, retryAfter = "") {
    super(`${provider} returned ${status}${message ? `: ${message}` : ""}`);
    this.name = "UpstreamError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const MUSICBRAINZ_USER_AGENT = "Catalogd/1.0 (https://github.com/haydencg93/catalogd)";
const CACHE_TIME_HEADER = "X-Catalogd-Cached-At";
const CACHE_STATUS_HEADER = "X-Catalogd-Cache";
const STALE_CACHE_SECONDS = 86400;
const TMDB_REQUEST_INTERVAL_MS = 100;
let lastMusicBrainzRequestAt = 0;
let musicBrainzQueue = Promise.resolve();
let lastTMDBRequestAt = 0;
let tmdbQueue = Promise.resolve();
const tmdbInFlight = new Map();

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function cacheAgeSeconds(response) {
  const cachedAt = Number(response?.headers.get(CACHE_TIME_HEADER));
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return Infinity;
  return Math.max(0, (Date.now() - cachedAt) / 1000);
}

function cachedResponse(response, maxAge, age, status = "HIT") {
  const headers = new Headers(response.headers);
  const remaining = status === "STALE" ? 60 : Math.max(0, Math.floor(maxAge - age));
  headers.set("Cache-Control", `public, max-age=${remaining}`);
  headers.set(CACHE_STATUS_HEADER, status);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function readCache(cache, key) {
  if (!cache) return null;
  try {
    return await cache.match(key);
  } catch (error) {
    console.warn("Proxy cache read failed; requesting upstream.", error);
    return null;
  }
}

async function writeCache(cache, key, response) {
  if (!cache) return;
  try {
    await cache.put(key, response);
  } catch (error) {
    console.warn("Proxy cache write failed; returning upstream response.", error);
  }
}

async function fetchTMDB(targetUrl, env) {
  const upstreamRequest = new Request(targetUrl, {
    headers: {
      Authorization: `Bearer ${env.TMDB_TOKEN}`,
      Accept: "application/json",
    },
  });

  if (env.TMDB_LIMITER) {
    const id = env.TMDB_LIMITER.idFromName("tmdb-api");
    return env.TMDB_LIMITER.get(id).fetch(upstreamRequest);
  }

  const request = tmdbQueue.then(async () => {
    const wait = Math.max(0, TMDB_REQUEST_INTERVAL_MS - (Date.now() - lastTMDBRequestAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastTMDBRequestAt = Date.now();
    return fetch(upstreamRequest);
  });
  tmdbQueue = request.then(() => undefined, () => undefined);
  return request;
}

async function fetchTMDBWithRetry(targetUrl, env) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetchTMDB(targetUrl, env);
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 2) return response;

    const retryAfter = Number(response.headers.get("Retry-After"));
    if (retryAfter > 3) return response;
    const delay =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 250 * (attempt + 1);
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

async function fetchCachedTMDB(targetUrl, env) {
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(targetUrl, { method: "GET" });
  const cached = await readCache(cache, cacheKey);
  const cachedAge = cacheAgeSeconds(cached);
  const maxAge = new URL(targetUrl).pathname.includes("/trending/") ? 300 : 3600;
  const staleAvailable = cached && cachedAge <= maxAge + STALE_CACHE_SECONDS;
  if (cached && cachedAge <= maxAge) {
    return cachedResponse(cached, maxAge, cachedAge);
  }

  const existing = tmdbInFlight.get(targetUrl);
  if (existing) return (await existing).clone();

  const requestPromise = (async () => {
    let response;
    try {
      response = await fetchTMDBWithRetry(targetUrl, env);
    } catch (error) {
      if (staleAvailable) {
        console.warn(`TMDB request failed; serving cached response: ${targetUrl}`, error);
        return cachedResponse(cached, maxAge, cachedAge, "STALE");
      }
      throw error;
    }

    if (!response.ok && staleAvailable && (response.status === 429 || response.status >= 500)) {
      console.warn(`TMDB returned ${response.status}; serving cached response: ${targetUrl}`);
      return cachedResponse(cached, maxAge, cachedAge, "STALE");
    }

    const body = await response.text();
    const headers = new Headers(corsHeaders);
    const contentType = response.headers.get("Content-Type");
    const retryAfter = response.headers.get("Retry-After");

    if (contentType) headers.set("Content-Type", contentType);
    if (retryAfter) headers.set("Retry-After", retryAfter);

    if (response.ok) {
      headers.set("Cache-Control", `public, max-age=${maxAge + STALE_CACHE_SECONDS}`);
      headers.set(CACHE_TIME_HEADER, String(Date.now()));
      headers.set(CACHE_STATUS_HEADER, "MISS");
      await writeCache(
        cache,
        cacheKey,
        new Response(body, {
          status: response.status,
          headers,
        }),
      );
    }

    headers.set("Cache-Control", response.ok ? `public, max-age=${maxAge}` : "no-store");
    return new Response(body, {
      status: response.status,
      headers,
    });
  })();

  tmdbInFlight.set(targetUrl, requestPromise);
  try {
    return (await requestPromise).clone();
  } finally {
    if (tmdbInFlight.get(targetUrl) === requestPromise) {
      tmdbInFlight.delete(targetUrl);
    }
  }
}

function musicBrainzFetch(url, env) {
  if (env.MUSICBRAINZ_LIMITER) {
    const id = env.MUSICBRAINZ_LIMITER.idFromName("musicbrainz-api");
    return env.MUSICBRAINZ_LIMITER.get(id).fetch(url);
  }

  const request = musicBrainzQueue.then(async () => {
    const wait = Math.max(0, 1000 - (Date.now() - lastMusicBrainzRequestAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastMusicBrainzRequestAt = Date.now();
    return fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": MUSICBRAINZ_USER_AGENT,
      },
    });
  });
  musicBrainzQueue = request.then(() => undefined, () => undefined);
  return request;
}

async function getMusicBrainzJson(url, env) {
  const response = await musicBrainzFetch(url, env);
  if (!response.ok) {
    throw new UpstreamError(
      "MusicBrainz",
      response.status,
      await response.text(),
      response.headers.get("Retry-After") || "",
    );
  }
  return response.json();
}

function normalizeCoverArtImage(front) {
  const thumbnails = front.thumbnails || {};
  const secureUrl = (value) => value?.replace(/^http:/, "https:") || "";
  const large = secureUrl(thumbnails.large || front.image);
  const medium = secureUrl(thumbnails["250"] || thumbnails["500"] || large);
  return [
    { size: "small", "#text": secureUrl(thumbnails["250"]) || medium },
    { size: "medium", "#text": medium },
    { size: "large", "#text": secureUrl(thumbnails["500"]) || large },
    { size: "extralarge", "#text": large },
  ];
}

function getCoverArtById(releaseId, coverArtId) {
  if (!releaseId || !coverArtId) return [];

  const imageBase = `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}/${encodeURIComponent(coverArtId)}`;
  return [
    { size: "small", "#text": `${imageBase}-250.jpg` },
    { size: "medium", "#text": `${imageBase}-500.jpg` },
    { size: "large", "#text": `${imageBase}-500.jpg` },
    { size: "extralarge", "#text": `${imageBase}-500.jpg` },
  ];
}

async function getCoverArt(releaseId, releaseGroupId) {
  const lookups = [];
  if (releaseId) lookups.push(`release/${releaseId}`);
  if (releaseGroupId) lookups.push(`release-group/${releaseGroupId}`);

  for (const lookup of lookups) {
    const response = await fetch(`https://coverartarchive.org/${lookup}`, {
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) continue;
    if (response.status === 503) {
      console.warn(`Cover Art Archive rate-limited artwork lookup: ${lookup}`);
      continue;
    }
    if (!response.ok) {
      throw new UpstreamError("Cover Art Archive", response.status, "", response.headers.get("Retry-After") || "");
    }

    const data = await response.json();
    const front = data.images?.find((image) => image.front) || data.images?.[0];
    if (front) return normalizeCoverArtImage(front);
  }

  return [];
}

function musicBrainzArtistCredit(release) {
  return (
    release["artist-credit"]
      ?.map((credit) =>
        typeof credit === "string"
          ? credit
          : `${credit.name || credit.artist?.name || ""}${credit.joinphrase || ""}`,
      )
      .filter(Boolean)
      .join("") || "Unknown Artist"
  );
}

function musicBrainzSearchUrl(entity, query, limit = 10) {
  const params = new URLSearchParams({
    query,
    fmt: "json",
    limit: String(limit),
  });
  return `https://musicbrainz.org/ws/2/${entity}/?${params}`;
}

function escapeMusicBrainzValue(value) {
  return String(value).replace(/[\\"]/g, "\\$&");
}

function getTagList(tags = []) {
  return tags.map((tag) => ({ name: tag.name, count: tag.count || 0 }));
}

async function searchMusicAlbums(query, env) {
  const data = await getMusicBrainzJson(
    musicBrainzSearchUrl("release", `release:"${escapeMusicBrainzValue(query)}"`, 20),
    env,
  );
  const releases = await Promise.all(
    (data.releases || []).map(async (release) => ({
      name: release.title,
      artist: musicBrainzArtistCredit(release),
      mbid: release.id,
      date: release.date || "",
      image: await getCoverArt(release.id, release["release-group"]?.id),
    })),
  );
  return { albums: releases };
}

async function getMusicAlbum(artistName, albumName, env) {
  const search = await getMusicBrainzJson(
    musicBrainzSearchUrl(
      "release",
      `release:"${escapeMusicBrainzValue(albumName)}" AND artist:"${escapeMusicBrainzValue(artistName)}"`,
      5,
    ),
    env,
  );
  const match = search.releases?.[0];
  if (!match) return { error: 6, message: "No matching MusicBrainz release found." };

  const release = await getMusicBrainzJson(
    `https://musicbrainz.org/ws/2/release/${match.id}?fmt=json&inc=recordings+artist-credits+tags`,
    env,
  );
  const tracks = (release.media || []).flatMap((medium) =>
    (medium.tracks || []).map((track) => ({
      name: track.title || track.recording?.title || "Unknown Track",
      duration: Math.round((track.length || track.recording?.length || 0) / 1000),
    })),
  );
  const releaseGroup = release["release-group"];
  let tags = getTagList(release.tags || []);
  if (!tags.length && releaseGroup?.id) {
    const group = await getMusicBrainzJson(
      `https://musicbrainz.org/ws/2/release-group/${releaseGroup.id}?fmt=json&inc=tags`,
      env,
    );
    tags = getTagList(group.tags || []);
  }

  return {
    album: {
      name: release.title,
      artist: musicBrainzArtistCredit(release),
      mbid: release.id,
      date: release.date || "",
      wiki: { published: release.date || "", summary: "" },
      image: await getCoverArt(release.id, releaseGroup?.id),
      tags: { tag: tags },
      tracks: { track: tracks },
    },
  };
}

async function getMusicArtist(artistName, env) {
  const search = await getMusicBrainzJson(
    musicBrainzSearchUrl("artist", `artist:"${escapeMusicBrainzValue(artistName)}"`, 5),
    env,
  );
  const match = search.artists?.[0];
  if (!match) return { error: 6, message: "No matching MusicBrainz artist found." };
  const artist = await getMusicBrainzJson(
    `https://musicbrainz.org/ws/2/artist/${match.id}?fmt=json&inc=tags`,
    env,
  );
  return {
    artist: {
      name: artist.name,
      mbid: artist.id,
      bio: { summary: "" },
      tags: { tag: getTagList(artist.tags || []) },
    },
  };
}

async function getPopularArtistAlbums(artistName, artistId, limit, env) {
  let artist;
  if (artistId) {
    artist = { id: artistId, name: artistName };
  } else {
    const search = await getMusicBrainzJson(
      musicBrainzSearchUrl("artist", `artist:"${escapeMusicBrainzValue(artistName)}"`, 5),
      env,
    );
    artist = search.artists?.[0];
  }
  if (!artist) return { albums: [] };

  const response = await fetch(
    `https://api.listenbrainz.org/1/popularity/top-release-groups-for-artist/${encodeURIComponent(artist.id)}`,
    { headers: { "User-Agent": MUSICBRAINZ_USER_AGENT } },
  );
  if (response.status === 401 || response.status === 403) {
    console.warn("ListenBrainz popular-release endpoint requires authorization; using MusicBrainz discography.");
    const data = await getMusicBrainzJson(
      musicBrainzSearchUrl("release-group", `arid:${artist.id}`, limit),
      env,
    );
    const releases = (data["release-groups"] || []).slice(0, limit);
    const albums = await mapWithConcurrency(releases, 3, async (release) => ({
      name: release.title,
      artist: { name: musicBrainzArtistCredit(release) || artist.name },
      playcount: "",
      image: await getCoverArt(null, release.id),
    }));
    return { albums };
  }
  if (!response.ok) {
    throw new UpstreamError(
      "ListenBrainz",
      response.status,
      await response.text(),
      response.headers.get("Retry-After") || "",
    );
  }
  const popular = await response.json();
  const albums = await Promise.all(
    popular.slice(0, limit).map(async (item) => {
      const release = item.release_group || item.release;
      const releaseId = release?.caa_release_mbid || item.caa_release_mbid;
      const imageFromId = getCoverArtById(releaseId, release?.caa_id || item.caa_id);
      return {
        name: release?.name || "",
        artist: { name: item.artist?.name || artist.name },
        playcount: String(item.total_listen_count || ""),
        image:
          imageFromId.length > 0
            ? imageFromId
            : await getCoverArt(null, item.release_group_mbid || release?.mbid || release?.id),
      };
    }),
  );
  return { albums };
}

async function mapWithConcurrency(items, concurrency, callback) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await callback(items[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function getTrendingAlbums(tag, limit, env) {
  const data = await getMusicBrainzJson(
    musicBrainzSearchUrl("release-group", `tag:"${escapeMusicBrainzValue(tag)}" AND primarytype:album`, limit),
    env,
  );
  const albums = await Promise.all(
    (data["release-groups"] || []).map(async (release) => ({
      name: release.title,
      artist: { name: musicBrainzArtistCredit(release) },
      image: await getCoverArt(null, release.id),
    })),
  );
  return { albums };
}

async function getUserTopAlbums(username, limit) {
  const response = await fetch(
    `https://api.listenbrainz.org/1/stats/user/${encodeURIComponent(username)}/releases?count=${limit}&range=all_time`,
    { headers: { "User-Agent": MUSICBRAINZ_USER_AGENT } },
  );
  if (response.status === 204) return { releases: [] };
  if (!response.ok) {
    throw new UpstreamError(
      "ListenBrainz",
      response.status,
      await response.text(),
      response.headers.get("Retry-After") || "",
    );
  }
  const data = await response.json();
  const albums = await Promise.all(
    (data.payload?.releases || []).map(async (release) => ({
      name: release.release_name,
      artist: release.artist_name,
      playcount: String(release.listen_count || ""),
      image: await getCoverArt(
        release.release_mbid,
        release.release_group_mbid || release.release_group?.mbid,
      ),
    })),
  );
  return { releases: albums };
}

async function getUserRecentTracks(username, limit) {
  const response = await fetch(
    `https://api.listenbrainz.org/1/user/${encodeURIComponent(username)}/listens?count=${limit}`,
    { headers: { "User-Agent": MUSICBRAINZ_USER_AGENT } },
  );
  if (!response.ok) {
    throw new UpstreamError(
      "ListenBrainz",
      response.status,
      await response.text(),
      response.headers.get("Retry-After") || "",
    );
  }
  const data = await response.json();
  const tracks = await Promise.all(
    (data.payload?.listens || []).map(async (listen) => {
      const metadata = listen.track_metadata || {};
      const additional = metadata.additional_info || {};
      const releaseId = additional.release_mbid || additional.caa_release_mbid || "";
      return {
        track: metadata.track_name || "",
        artist: metadata.artist_name || "",
        release: metadata.release_name || "",
        image: await getCoverArt(
          releaseId,
          additional.release_group_mbid || additional.release_group_id,
        ),
      };
    }),
  );
  return { listens: tracks };
}

async function handleMusicRequest(url, env) {
  const method = url.searchParams.get("method");
  const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 10, 50));
  if (method === "searchAlbums") return searchMusicAlbums(url.searchParams.get("album") || "", env);
  if (method === "getAlbum") {
    return getMusicAlbum(
      url.searchParams.get("artist") || "",
      url.searchParams.get("album") || "",
      env,
    );
  }
  if (method === "getArtist") return getMusicArtist(url.searchParams.get("artist") || "", env);
  if (method === "getPopularArtistAlbums") {
    return getPopularArtistAlbums(
      url.searchParams.get("artist") || "",
      url.searchParams.get("artistId") || "",
      limit,
      env,
    );
  }
  if (method === "getTrendingAlbums") {
    return getTrendingAlbums(url.searchParams.get("tag") || "pop", limit, env);
  }
  if (method === "getAlbumTags") {
    const album = await getMusicAlbum(
      url.searchParams.get("artist") || "",
      url.searchParams.get("album") || "",
      env,
    );
    return { tags: album.album?.tags?.tag || [] };
  }
  throw new Error(`Unsupported music method: ${method || "(missing)"}`);
}

async function handleListenBrainzRequest(url) {
  const method = url.searchParams.get("method");
  const username = url.searchParams.get("user") || "";
  const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 10, 1000));
  if (method === "getTopReleases") return getUserTopAlbums(username, limit);
  if (method === "getRecentListens") return getUserRecentTracks(username, limit);
  throw new Error(`Unsupported ListenBrainz method: ${method || "(missing)"}`);
}

async function cachedJson(request, handler, maxAge) {
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(request.url, { method: "GET" });
  const cached = await readCache(cache, cacheKey);
  const cachedAge = cacheAgeSeconds(cached);
  const staleAvailable = cached && cachedAge <= maxAge + STALE_CACHE_SECONDS;
  if (cached && cachedAge <= maxAge) {
    return cachedResponse(cached, maxAge, cachedAge);
  }

  try {
    const data = await handler();
    const response = jsonResponse(data);
    if (data?.error) return response;

    response.headers.set(CACHE_TIME_HEADER, String(Date.now()));
    response.headers.set(CACHE_STATUS_HEADER, "MISS");
    response.headers.set("Cache-Control", `public, max-age=${maxAge}`);
    const storedHeaders = new Headers(response.headers);
    storedHeaders.set("Cache-Control", `public, max-age=${maxAge + STALE_CACHE_SECONDS}`);
    await writeCache(
      cache,
      cacheKey,
      new Response(response.clone().body, {
        status: response.status,
        headers: storedHeaders,
      }),
    );
    return response;
  } catch (error) {
    if (staleAvailable) {
      console.warn("Music provider unavailable; serving cached response.", error);
      return cachedResponse(cached, maxAge, cachedAge, "STALE");
    }
    throw error;
  }
}

// Both limiters reserve request START times. The upstream calls then run on their
// own, so a slow response never holds back the next request from starting.
export class MusicBrainzRateLimiter {
  constructor(state) {
    this.state = state;
    this.queue = Promise.resolve();
  }

  fetch(url) {
    const slotOpens = this.queue.then(async () => {
      const lastRequestAt = (await this.state.storage.get("lastRequestAt")) || 0;
      const wait = Math.max(0, 1000 - (Date.now() - lastRequestAt));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));

      await this.state.storage.put("lastRequestAt", Date.now());
    });
    this.queue = slotOpens.catch(() => undefined);
    return slotOpens.then(() =>
      fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": MUSICBRAINZ_USER_AGENT,
        },
      }),
    );
  }
}

export class TMDBRateLimiter {
  constructor(state) {
    this.state = state;
    this.queue = Promise.resolve();
  }

  fetch(request) {
    const slotOpens = this.queue.then(async () => {
      const lastRequestAt = (await this.state.storage.get("lastRequestAt")) || 0;
      const wait = Math.max(0, TMDB_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));

      await this.state.storage.put("lastRequestAt", Date.now());
    });
    this.queue = slotOpens.catch(() => undefined);
    return slotOpens.then(() => fetch(request));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Handle CORS Preflight Requests (Crucial for GitHub Pages)
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        }
      });
    }

    // Standard CORS headers attached to all successful responses
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json"
    };

    try {
      // ----------------------------------------
      // TMDB ROUTE
      // ----------------------------------------
      if (path.startsWith("/api/tmdb/")) {
        const targetPath = path.replace("/api/tmdb/", "");
        const targetUrl = `https://api.themoviedb.org/3/${targetPath}${url.search}`;
        return await fetchCachedTMDB(targetUrl, env);
      }

      if (path === "/api/music") {
        return await cachedJson(request, () => handleMusicRequest(url, env), 21600);
      }

      if (path === "/api/listenbrainz") {
        return await cachedJson(request, () => handleListenBrainzRequest(url), 300);
      }

      if (path === "/api/health") {
        return jsonResponse({
          ok: true,
          service: "catalogd-proxy",
          musicCatalog: "musicbrainz",
          listeningHistory: "listenbrainz",
        });
      }

      // ----------------------------------------
      // TVDB ROUTE (2-Step Authentication)
      // ----------------------------------------
      if (path.startsWith("/api/tvdb/")) {
        // Only include the PIN in the payload if it exists
        const loginPayload = { apikey: env.TVDB_KEY };
        if (env.TVDB_PIN && env.TVDB_PIN.trim() !== "") {
          loginPayload.pin = env.TVDB_PIN;
        }

        const loginResp = await fetch("https://api4.thetvdb.com/v4/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(loginPayload)
        });
        
        // If login fails, extract the exact error from TVDB and throw it
        if (!loginResp.ok) {
          const errorDetails = await loginResp.text();
          throw new Error(`TVDB API Rejected Login: ${loginResp.status} - ${errorDetails}`);
        }
        
        const loginData = await loginResp.json();
        const tvdbToken = loginData.data.token;

        const targetPath = path.replace("/api/tvdb/", "");
        const targetUrl = `https://api4.thetvdb.com/v4/${targetPath}${url.search}`;

        const response = await fetch(targetUrl, {
          headers: {
            "Authorization": `Bearer ${tvdbToken}`,
            "Accept": "application/json"
          }
        });
        
        const data = await response.json();
        return new Response(JSON.stringify(data), { headers: corsHeaders, status: response.status });
      }

      // ----------------------------------------
      // FALLBACK (If path doesn't match above)
      // ----------------------------------------
      return new Response(JSON.stringify({ error: "Endpoint not found" }), { 
        status: 404, 
        headers: corsHeaders 
      });

    } catch (error) {
      const status =
        error instanceof UpstreamError
          ? error.status === 429
            ? 429
            : 503
          : 500;
      const response = jsonResponse(
        { error: error.message, message: error.message },
        status,
      );
      if (error instanceof UpstreamError && error.retryAfter) {
        response.headers.set("Retry-After", error.retryAfter);
      }
      return response;
    }
  }
};