import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";

const releaseId = "11111111-1111-4111-8111-111111111111";
const releaseGroupId = "22222222-2222-4222-8222-222222222222";
let mockTime = 0;

async function requestWithMockedFetch(path, mockFetch) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  globalThis.fetch = mockFetch;
  Date.now = () => (mockTime += 1000);
  try {
    return await worker.fetch(new Request(`https://proxy.test${path}`), {});
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
}

function coverResponse() {
  return Response.json({
    images: [
      {
        front: true,
        image: "https://images.test/large.jpg",
        thumbnails: {
          250: "https://images.test/small.jpg",
          500: "https://images.test/medium.jpg",
          large: "https://images.test/large.jpg",
        },
      },
    ],
  });
}

test("proxy health endpoint identifies the MusicBrainz and ListenBrainz build", async () => {
  const response = await requestWithMockedFetch("/api/health", async () => {
    throw new Error("Health check must not call an upstream provider");
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "catalogd-proxy",
    musicCatalog: "musicbrainz",
    listeningHistory: "listenbrainz",
  });
});

test("TMDB metadata requests are cached and concurrent duplicates are coalesced", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const entries = new Map();
  let upstreamCalls = 0;
  globalThis.caches = {
    default: {
      async match(request) {
        return entries.get(request.url)?.clone() || null;
      },
      async put(request, response) {
        entries.set(request.url, response.clone());
      },
    },
  };
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Response.json({ id: 614939 });
  };

  try {
    const request = () =>
      worker.fetch(
        new Request("https://proxy.test/api/tmdb/movie/614939?append_to_response=keywords"),
        { TMDB_TOKEN: "test-token" },
      );
    const [first, second] = await Promise.all([request(), request()]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await first.json(), { id: 614939 });
    assert.deepEqual(await second.json(), { id: 614939 });

    const cached = await request();
    assert.equal(cached.status, 200);
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) {
      delete globalThis.caches;
    } else {
      globalThis.caches = originalCaches;
    }
  }
});

test("TMDB serves stale cached data when retries end in rate limiting", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalCaches = globalThis.caches;
  let now = originalNow();
  let upstreamCalls = 0;
  const entries = new Map();
  Date.now = () => now;
  globalThis.caches = {
    default: {
      async match(request) {
        return entries.get(request.url)?.clone() || null;
      },
      async put(request, response) {
        entries.set(request.url, response.clone());
      },
    },
  };
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return upstreamCalls === 1
      ? Response.json({ id: 614939, title: "Cached movie" })
      : Response.json({ status_message: "Rate limited" }, { status: 429 });
  };

  try {
    const request = () =>
      worker.fetch(
        new Request("https://proxy.test/api/tmdb/movie/614939"),
        { TMDB_TOKEN: "test-token" },
      );
    const first = await request();
    assert.equal(first.status, 200);

    now += 60 * 60 * 1000 + 1000;
    const stale = await request();
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get("X-Catalogd-Cache"), "STALE");
    assert.deepEqual(await stale.json(), { id: 614939, title: "Cached movie" });
    assert.equal(upstreamCalls, 4);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalCaches === undefined) {
      delete globalThis.caches;
    } else {
      globalThis.caches = originalCaches;
    }
  }
});

test("music routes serve stale cached data when a provider is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalCaches = globalThis.caches;
  let now = originalNow();
  let providerAvailable = true;
  const entries = new Map();
  Date.now = () => now;
  globalThis.caches = {
    default: {
      async match(request) {
        return entries.get(request.url)?.clone() || null;
      },
      async put(request, response) {
        entries.set(request.url, response.clone());
      },
    },
  };
  globalThis.fetch = async () =>
    providerAvailable
      ? Response.json({ payload: { listens: [] } })
      : new Response("Provider unavailable", { status: 503 });

  try {
    const request = () =>
      worker.fetch(
        new Request("https://proxy.test/api/listenbrainz?method=getRecentListens&user=listener"),
        {},
      );
    const first = await request();
    assert.equal(first.status, 200);

    now += 301 * 1000;
    providerAvailable = false;
    const stale = await request();
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get("X-Catalogd-Cache"), "STALE");
    assert.deepEqual(await stale.json(), { listens: [] });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalCaches === undefined) {
      delete globalThis.caches;
    } else {
      globalThis.caches = originalCaches;
    }
  }
});

test("music provider failures return CORS-enabled JSON errors", async () => {
  const response = await requestWithMockedFetch(
    "/api/music?method=getAlbum&artist=Artist&album=Example",
    async () => new Response("Upstream unavailable", { status: 503 }),
  );

  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await response.json(), {
    error: "MusicBrainz returned 503: Upstream unavailable",
    message: "MusicBrainz returned 503: Upstream unavailable",
  });
});

test("MusicBrainz album search includes Cover Art Archive images", async () => {
  const response = await requestWithMockedFetch(
    "/api/music?method=searchAlbums&album=Example",
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "coverartarchive.org") return coverResponse();
      assert.equal(url.pathname, "/ws/2/release/");
      return Response.json({
        releases: [
          {
            id: releaseId,
            title: "Example",
            "artist-credit": [{ name: "Artist" }],
          },
        ],
      });
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.albums[0].name, "Example");
  assert.equal(data.albums[0].artist, "Artist");
  assert.equal(data.albums[0].image[3]["#text"], "https://images.test/large.jpg");
});

test("MusicBrainz album lookup returns tracks and release tags", async () => {
  const response = await requestWithMockedFetch(
    "/api/music?method=getAlbum&artist=Artist&album=Example",
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "coverartarchive.org") return coverResponse();
      if (url.pathname === "/ws/2/release/") {
        return Response.json({ releases: [{ id: releaseId }] });
      }
      if (url.pathname === `/ws/2/release/${releaseId}`) {
        return Response.json({
          id: releaseId,
          title: "Example",
          date: "2020",
          "artist-credit": [{ name: "Artist" }],
          "release-group": { id: releaseGroupId },
          media: [{ tracks: [{ title: "Track", length: 180000 }] }],
          tags: [{ name: "rock", count: 3 }],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.album.wiki.published, "2020");
  assert.deepEqual(data.album.tracks.track, [{ name: "Track", duration: 180 }]);
  assert.equal(data.album.tags.tag[0].name, "rock");
});

test("album detail falls back to release-group artwork when a release has no cover", async () => {
  const requestedArtwork = [];
  const response = await requestWithMockedFetch(
    "/api/music?method=getAlbum&artist=Artist&album=Example",
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "coverartarchive.org") {
        requestedArtwork.push(url.pathname);
        return url.pathname === `/release/${releaseId}`
          ? new Response(null, { status: 404 })
          : coverResponse();
      }
      if (url.pathname === "/ws/2/release/") {
        return Response.json({ releases: [{ id: releaseId }] });
      }
      if (url.pathname === `/ws/2/release/${releaseId}`) {
        return Response.json({
          id: releaseId,
          title: "Example",
          "artist-credit": [{ name: "Artist" }],
          "release-group": { id: releaseGroupId },
          tags: [{ name: "rock", count: 1 }],
          media: [],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(requestedArtwork, [
    `/release/${releaseId}`,
    `/release-group/${releaseGroupId}`,
  ]);
  assert.equal(data.album.image[3]["#text"], "https://images.test/large.jpg");
});

test("trending album artwork uses the Cover Art Archive release-group endpoint", async () => {
  const response = await requestWithMockedFetch(
    "/api/music?method=getTrendingAlbums&tag=pop&limit=1",
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "coverartarchive.org") {
        assert.equal(url.pathname, `/release-group/${releaseGroupId}`);
        return coverResponse();
      }
      assert.equal(url.pathname, "/ws/2/release-group/");
      return Response.json({
        "release-groups": [
          {
            id: releaseGroupId,
            title: "Example",
            "artist-credit": [{ name: "Artist" }],
          },
        ],
      });
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.albums[0].image[3]["#text"], "https://images.test/large.jpg");
});

test("popular albums use ListenBrainz CAA image IDs without extra lookups", async () => {
  const artistId = "33333333-3333-4333-8333-333333333333";
  const response = await requestWithMockedFetch(
    `/api/music?method=getPopularArtistAlbums&artist=Artist&artistId=${artistId}&limit=1`,
    async (input) => {
      const url = new URL(input);
      assert.equal(url.hostname, "api.listenbrainz.org");
      assert.equal(url.pathname, `/1/popularity/top-release-groups-for-artist/${artistId}`);
      return Response.json([
        {
          artist: { name: "Artist" },
          release_group: {
            name: "Example",
            caa_release_mbid: releaseId,
            caa_id: "987654321",
          },
          release_group_mbid: releaseGroupId,
          total_listen_count: 42,
        },
      ]);
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.albums[0].name, "Example");
  assert.equal(data.albums[0].playcount, "42");
  assert.equal(
    data.albums[0].image[3]["#text"],
    `https://coverartarchive.org/release/${releaseId}/987654321-500.jpg`,
  );
});

test("popular albums fall back to MusicBrainz when ListenBrainz requires authentication", async () => {
  const artistId = "33333333-3333-4333-8333-333333333333";
  const response = await requestWithMockedFetch(
    `/api/music?method=getPopularArtistAlbums&artist=Artist&artistId=${artistId}&limit=1`,
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "api.listenbrainz.org") {
        return Response.json({ error: "Authentication required" }, { status: 401 });
      }
      if (url.hostname === "coverartarchive.org") {
        assert.equal(url.pathname, `/release-group/${releaseGroupId}`);
        return coverResponse();
      }
      assert.equal(url.hostname, "musicbrainz.org");
      assert.equal(url.pathname, "/ws/2/release-group/");
      assert.equal(
        url.searchParams.get("query"),
        `arid:${artistId}`,
      );
      return Response.json({
        "release-groups": [
          {
            id: releaseGroupId,
            title: "Example",
            "artist-credit": [{ name: "Artist" }],
          },
        ],
      });
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.albums[0].name, "Example");
  assert.equal(data.albums[0].artist.name, "Artist");
  assert.equal(data.albums[0].image[3]["#text"], "https://images.test/large.jpg");
});

test("ListenBrainz recent listens are normalized for the importer", async () => {
  const response = await requestWithMockedFetch(
    "/api/listenbrainz?method=getRecentListens&user=listener&limit=1",
    async (input) => {
      const url = new URL(input);
      if (url.hostname === "coverartarchive.org") return coverResponse();
      assert.equal(url.hostname, "api.listenbrainz.org");
      return Response.json({
        payload: {
          listens: [
            {
              track_metadata: {
                track_name: "Track",
                artist_name: "Artist",
                release_name: "Example",
                additional_info: { release_mbid: releaseId },
              },
            },
          ],
        },
      });
    },
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(
    {
      track: data.listens[0].track,
      artist: data.listens[0].artist,
      release: data.listens[0].release,
    },
    { track: "Track", artist: "Artist", release: "Example" },
  );
});
