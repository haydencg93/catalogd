// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import {
    normalizeOpenLibraryId,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel,
    classifyTMDBItems,
} from "./core/media.js";
import {
    shuffleArray,
    getActionLabel,
    evaluatePickerProviderConstraints,
} from "./logic/picker-logic.js";

// Load configuration and initialize Supabase client
let PROXY_URL = "";
let supabaseClient = null;
let configData = null;

// Global vars
let userStreamingProviderIds = [];
let currentUser = null;
let currentWinnerMediaId = null;
let currentWinnerIsAnime = null;

const FALLBACK_IMG =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='500' height='750'/%3E";

// UI Elements
const mediaTypeSelect = document.getElementById("media-type-select");
const sourceSelect = document.getElementById("source-select");
const listSelectGroup = document.getElementById("list-select-group");
const specificListSelect = document.getElementById("specific-list-select");
const servicesCheck = document.getElementById("services-filter-check");
const rollBtn = document.getElementById("roll-btn");
const loader = document.getElementById("loader");
const pageLoader = document.getElementById("picker-page-loader");
const pageContent = document.getElementById("picker-content");
const errorMsg = document.getElementById("error-message");
const resultContainer = document.getElementById("result-container");

// Result Elements
const winPoster = document.getElementById("winner-poster");
const winTitle = document.getElementById("winner-title");
const winBadge = document.getElementById("winner-badge");
const winYear = document.getElementById("winner-year");
const winGenres = document.getElementById("winner-genres");
const winProviders = document.getElementById("winner-providers");
const winDescription = document.getElementById("winner-description");
const rerollBtn = document.getElementById("reroll-btn");
const watchBtn = document.getElementById("watch-btn");
const detailsBtn = document.getElementById("details-btn");

winPoster.addEventListener("error", () => winPoster.classList.add("is-missing"));

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initPicker() {
    try {
        configData = await loadConfig();
        PROXY_URL = configData.proxy_url;
        supabaseClient = await getSupabaseClient();

        await setupHeaderAndUser();
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute("aria-busy", "false");

        // Listeners
        sourceSelect.addEventListener("change", handleSourceChange);
        mediaTypeSelect.addEventListener("change", handleMediaTypeChange);
        rollBtn.addEventListener("click", () => pickRandom());
        rerollBtn.addEventListener("click", () => pickRandom());
        watchBtn.addEventListener("click", markAsWatching);
        detailsBtn.addEventListener("click", () => {
            const detailsType = mediaTypeSelect.value === "anime" ? "tv" : mediaTypeSelect.value;
            window.location.href = `details.html?id=${encodeURIComponent(currentWinnerMediaId)}&type=${detailsType}`;
        });
    } catch (err) {
        console.error("Initialization Error:", err);
        pageLoader.showMessage("Unable to set up the decider. Refresh the page to try again.");
    }
}

async function setupHeaderAndUser() {
    await customElements.whenDefined("app-header");
    const header = document.querySelector("app-header");
    currentUser = header ? await header.initializeAuth(supabaseClient) : null;

    if (!currentUser) return;

    // Fetch streaming services
    const { data: profile } = await supabaseClient
        .from("profiles")
        .select("services")
        .eq("id", currentUser.id)
        .single();

    if (profile?.services?.streaming) {
        userStreamingProviderIds = profile.services.streaming.map(String);
    }
}

// ----------------------------------------
// UI Event Controllers
// ----------------------------------------
function handleMediaTypeChange() {
    const tasteOption = sourceSelect.querySelector('option[value="taste"]');
    const supportsTasteProfile = ["movie", "tv", "anime"].includes(mediaTypeSelect.value);
    tasteOption.hidden = !supportsTasteProfile;
    if (!supportsTasteProfile && sourceSelect.value === "taste") sourceSelect.value = "watchlist";
    handleSourceChange();
}

// Logic to show/hide the specific lists dropdown
async function handleSourceChange() {
    if (sourceSelect.value === "list") {
        if (!currentUser) {
            alert("You must be signed in to pick from your lists.");
            sourceSelect.value = "taste";
            return;
        }
        listSelectGroup.style.display = "block";
        const selectedType = mediaTypeSelect.value;
        const type = selectedType === "anime" ? "tv" : selectedType;
        const typeLabel =
            selectedType === "anime"
                ? "anime"
                : { movie: "movies", tv: "TV shows", book: "books", album: "albums" }[
                      selectedType
                  ] || `${selectedType}s`;
        specificListSelect.innerHTML = "<option>Loading lists...</option>";

        // Fetch all lists the user owns or collaborates on
        const { data: owned } = await supabaseClient
            .from("media_lists")
            .select("id, name")
            .eq("user_id", currentUser.id);
        const { data: collabs } = await supabaseClient
            .from("list_collaborators")
            .select("list_id, media_lists(id, name)")
            .eq("user_id", currentUser.id);

        const listMap = new Map();
        (owned || []).forEach((l) => listMap.set(l.id, l));
        (collabs || []).forEach((c) => {
            if (c.media_lists) listMap.set(c.media_lists.id, c.media_lists);
        });

        const allLists = Array.from(listMap.values());

        if (allLists.length === 0) {
            specificListSelect.innerHTML = '<option value="">No lists found.</option>';
            return;
        }

        // Only show lists that actually contain the selected media type
        const listIds = allLists.map((l) => l.id);
        let validItemsQuery = supabaseClient
            .from("list_items")
            .select("list_id, media_id, media_type, is_anime")
            .in("list_id", listIds)
            .eq("media_type", type);
        if (selectedType === "anime") {
            // Include legacy rows that have not saved is_anime yet.
            validItemsQuery = validItemsQuery.or("is_anime.eq.true,is_anime.is.null");
        }
        const { data: validItems } = await validItemsQuery;

        let listItems = validItems || [];
        if (selectedType === "anime" && listItems.length > 0) {
            // Confirm legacy rows through the API before reporting these lists.
            listItems = await classifyTMDBItems(listItems, PROXY_URL);
            listItems = listItems.filter((item) => item.is_anime === true);
        }

        const validListIds = new Set(listItems.map((i) => i.list_id));
        const filteredLists = allLists.filter((l) => validListIds.has(l.id));

        if (filteredLists.length === 0) {
            specificListSelect.innerHTML = `<option value="">No lists contain ${escapeHtml(typeLabel)}.</option>`;
        } else {
            specificListSelect.innerHTML = filteredLists
                .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.name)}</option>`)
                .join("");
        }
    } else {
        listSelectGroup.style.display = "none";
    }
}

// ----------------------------------------
// Core Business Logic
// ----------------------------------------
async function pickRandom() {
    if (!currentUser && sourceSelect.value !== "taste") {
        alert("Please sign in to use personalized decider options.");
        return;
    }

    errorMsg.style.display = "none";
    resultContainer.style.display = "none";
    loader.start("Consulting the oracle...");

    const selectedType = mediaTypeSelect.value;
    const type = selectedType === "anime" ? "tv" : selectedType;
    const typeLabel =
        selectedType === "anime"
            ? "anime"
            : { movie: "movies", tv: "TV shows", book: "books", album: "albums" }[selectedType] ||
              `${selectedType}s`;
    const source = sourceSelect.value;
    const requireServices = servicesCheck.checked;

    // Reset watch button state
    watchBtn.textContent = getActionLabel(selectedType);
    watchBtn.classList.remove("active");

    try {
        let poolIds = [];

        if (source === "taste") {
            poolIds = await getTastePool(selectedType);
        } else if (source === "watchlist") {
            let query = supabaseClient
                .from("user_watchlist")
                .select("media_id")
                .eq("user_id", currentUser.id)
                .eq("media_type", type);
            if (selectedType === "anime") {
                query = query.or("is_anime.eq.true,is_anime.is.null");
            }
            const { data } = await query;
            poolIds = (data || []).map((d) => d.media_id);
        } else if (source === "list") {
            const listId = specificListSelect.value;
            if (!listId) throw new Error("Please select a valid list.");
            let query = supabaseClient
                .from("list_items")
                .select("media_id")
                .eq("list_id", listId)
                .eq("media_type", type);
            if (selectedType === "anime") {
                query = query.or("is_anime.eq.true,is_anime.is.null");
            }
            const { data } = await query;
            poolIds = (data || []).map((d) => d.media_id);
        } else if (source === "rewatch") {
            poolIds = await getRewatchPool(type);
        }

        if (poolIds.length === 0) {
            throw new Error(`We couldn't find enough ${typeLabel} in that category to pick from.`);
        }

        // Shuffle the pool to ensure true randomness
        poolIds = shuffleArray([...new Set(poolIds)]);

        let winner = null;
        let winnerProviders = [];

        // Sequentially check items until we find one that meets the provider constraints
        for (const id of poolIds) {
            const details = await fetchMediaDetails(selectedType, id);

            if (!details || !details.id) continue;

            const providersData = details["watch/providers"]?.results?.US || {};

            // USE EXTRACTED LOGIC
            const { isAvailable, availableProvidersList } = evaluatePickerProviderConstraints(
                type,
                requireServices,
                userStreamingProviderIds,
                providersData,
            );

            if (isAvailable) {
                winner = details;
                // Deduplicate providers by ID
                const pMap = new Map();
                availableProvidersList.forEach((p) => pMap.set(p.provider_id, p));
                winnerProviders = Array.from(pMap.values()).slice(0, 5); // Only show top 5
                break; // Found a winner
            }
        }

        if (!winner) {
            throw new Error(
                `No ${typeLabel} in that category are available on free services or your preferred streaming services.`,
            );
        }

        renderWinner(winner, selectedType, winnerProviders);
    } catch (err) {
        errorMsg.textContent = err.message;
        errorMsg.style.display = "block";
    } finally {
        loader.stop();
    }
}

// ----------------------------------------
// Data Fetching (Network)
// ----------------------------------------
async function fetchTrendingPoolIds(type, tmdbType) {
    const res = await fetch(`${PROXY_URL}/api/tmdb/trending/${tmdbType}/week`).then((r) =>
        r.json(),
    );
    const results = (res.results || []).map((item) => ({ ...item, media_type: tmdbType }));

    if (type !== "anime") {
        return results.map((item) => String(item.id));
    }

    const classified = await classifyTMDBItems(results, PROXY_URL);
    return classified
        .filter((item) => getAnimeClassification(item) === true)
        .map((item) => String(item.id));
}

// Replicates the "For You" API logic, but asks for more pages to build a pool of ~50
async function getTastePool(type) {
    const storageType = type === "anime" ? "tv" : type;
    const tmdbType = type === "anime" ? "tv" : type;
    if (!currentUser) {
        // Fallback for non-logged in users: just grab trending
        return fetchTrendingPoolIds(type, tmdbType);
    }

    let highlyRatedQuery = supabaseClient
        .from("media_logs")
        .select("media_id, rating")
        .eq("user_id", currentUser.id)
        .eq("media_type", storageType)
        .gte("rating", 4)
        .order("rating", { ascending: false })
        .limit(20);
    if (type === "anime") {
        // Include legacy logs that have not saved is_anime yet.
        highlyRatedQuery = highlyRatedQuery.or("is_anime.eq.true,is_anime.is.null");
    }
    const { data: highlyRated } = await highlyRatedQuery;

    if (!highlyRated || highlyRated.length === 0) {
        // Fallback: Trending
        return fetchTrendingPoolIds(type, tmdbType);
    }

    const genreCounts = {};
    const analyzedItems = await Promise.all(
        highlyRated.map((item) =>
            fetch(`${PROXY_URL}/api/tmdb/${tmdbType}/${item.media_id}`)
                .then((r) => r.json())
                .catch(() => null),
        ),
    );

    analyzedItems.forEach((res, index) => {
        if (!res) return;
        const weight = highlyRated[index].rating === 5 ? 2 : 1;
        (res.genres || []).forEach((g) => {
            genreCounts[g.id] = (genreCounts[g.id] || 0) + weight;
        });
    });

    const topGenres = Object.keys(genreCounts)
        .sort((a, b) => genreCounts[b] - genreCounts[a])
        .slice(0, 3);

    // Fetch 3 pages of discover results based on top genres to build a big pool
    const pool = [];
    const genreStr = topGenres.join("|");
    for (let i = 1; i <= 3; i++) {
        const animeFilter = type === "anime" ? "&with_genres=16&with_origin_country=JP" : "";
        const genreFilter = type === "anime" ? "" : `&with_genres=${genreStr}`;
        const discoverUrl = `${PROXY_URL}/api/tmdb/discover/${tmdbType}?language=en-US&sort_by=popularity.desc&watch_region=US${genreFilter}${animeFilter}&page=${i}`;
        const pageData = await fetch(discoverUrl)
            .then((r) => r.json())
            .catch(() => ({}));
        if (pageData.results) pool.push(...pageData.results.map((item) => String(item.id)));
    }
    return pool;
}

// Replicates the Re-watch logic from Profile page (>1 year ago, rating >= 4)
async function getRewatchPool(type) {
    const { data: logs } = await supabaseClient
        .from("media_logs")
        .select("*")
        .eq("user_id", currentUser.id)
        .eq("media_type", type)
        .gte("rating", 4);

    if (!logs || logs.length === 0) return [];

    const now = new Date();
    const oneYearMs = 365 * 24 * 60 * 60 * 1000;

    const latestLogs = {};
    logs.forEach((log) => {
        const logDate = new Date(log.watched_on || log.created_at);
        if (!latestLogs[log.media_id] || logDate > latestLogs[log.media_id].date) {
            latestLogs[log.media_id] = { ...log, date: logDate };
        }
    });

    const validIds = [];
    Object.values(latestLogs).forEach((log) => {
        if (now - log.date > oneYearMs) validIds.push(String(log.media_id));
    });

    return validIds;
}

async function fetchMediaDetails(type, id) {
    if (type === "book") {
        const response = await fetch(`https://openlibrary.org${normalizeOpenLibraryId(id)}.json`);
        const item = await response.json();
        if (!item.title) return null;
        return {
            ...item,
            id,
            overview:
                typeof item.description === "string" ? item.description : item.description?.value,
            poster_path: item.covers?.[0]
                ? `https://covers.openlibrary.org/b/id/${item.covers[0]}-L.jpg`
                : null,
            release_date: item.first_publish_date,
        };
    }

    if (type === "album") {
        const [artist, album] = decodeURIComponent(id).split("|||");
        const response = await fetch(
            `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}`,
        );
        const result = await response.json();
        if (!result.album || result.error) return null;
        const albumData = result.album;
        return {
            id,
            title: albumData.name,
            overview:
                albumData.wiki?.summary?.split("<a href")[0].trim() || "No description available.",
            poster_path: albumData.image?.[3]?.["#text"],
            artist: albumData.artist,
        };
    }

    const tmdbType = type === "anime" ? "tv" : type;
    const details = await fetch(
        `${PROXY_URL}/api/tmdb/${tmdbType}/${id}?append_to_response=watch/providers`,
    )
        .then((r) => r.json())
        .catch(() => null);
    if (
        type === "anime" &&
        details &&
        getAnimeClassification({ ...details, media_type: tmdbType }) !== true
    ) {
        return null;
    }
    return details;
}

// ----------------------------------------
// DOM Mutators
// ----------------------------------------
function renderWinner(item, type, providers) {
    currentWinnerMediaId = String(item.id);

    const title = item.title || item.name || "Selected title";
    winTitle.textContent = title;

    // Picker stores anime as TV. Keep the TMDB storage type for the badge
    // and the status row, and use the shared classification for the label.
    const storageType = type === "anime" ? "tv" : type;
    const classification = ["movie", "tv"].includes(storageType)
        ? getAnimeClassification({ ...item, media_type: storageType })
        : false;

    currentWinnerIsAnime = classification === true;

    if (winBadge) {
        winBadge.className = getMediaBadgeClass({
            media_type: storageType,
            is_anime: classification,
        });
        winBadge.textContent = getMediaBadgeLabel({
            media_type: storageType,
            is_anime: classification,
        });
        winBadge.style.display = "inline-block";
    }

    winYear.textContent = (item.release_date || item.first_air_date || "").split("-")[0];
    winPoster.classList.remove("is-missing");
    winPoster.src = item.poster_path?.startsWith("http")
        ? item.poster_path
        : item.poster_path
          ? `https://image.tmdb.org/t/p/w500${item.poster_path}`
          : FALLBACK_IMG;
    winPoster.alt = `${title} poster`;
    winDescription.textContent = item.overview || "No description available.";

    // Top 3 Genres
    const genres = (item.genres || [])
        .slice(0, 3)
        .map((g) => `<span class="genre-pill">${escapeHtml(g.name)}</span>`)
        .join("");
    winGenres.innerHTML = genres;

    if (providers.length > 0) {
        winProviders.innerHTML = providers
            .map(
                (p) => `
            <img src="https://image.tmdb.org/t/p/original${escapeHtml(p.logo_path)}" title="${escapeHtml(p.provider_name)}" alt="${escapeHtml(p.provider_name)}" class="provider-logo">
        `,
            )
            .join("");
        winProviders.parentElement.style.display = "block";
    } else if (["book", "album"].includes(type)) {
        winProviders.textContent = "Not applicable";
        winProviders.parentElement.style.display = "block";
    } else {
        winProviders.parentElement.style.display = "none";
    }

    resultContainer.style.display = "flex";
}

async function markAsWatching() {
    if (!currentUser || !currentWinnerMediaId) return;

    const type = mediaTypeSelect.value === "anime" ? "tv" : mediaTypeSelect.value;

    const { error } = await supabaseClient.from("media_status").upsert(
        {
            user_id: currentUser.id,
            media_id: currentWinnerMediaId,
            media_type: type,
            is_anime: currentWinnerIsAnime,
            media_title: winTitle.textContent,
            status: "active",
            image_url: winPoster.src,
            updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,media_id,media_type" },
    );

    if (!error) {
        watchBtn.textContent = "Added!";
        watchBtn.classList.add("active");

        // Cleanup watchlist
        await supabaseClient
            .from("user_watchlist")
            .delete()
            .eq("user_id", currentUser.id)
            .eq("media_id", currentWinnerMediaId);
    } else {
        alert("Error saving status.");
    }
}

// ----------------------------------------
// Global Window Listeners
// ----------------------------------------
// The shared header owns the profile menu and sign out.
initPicker();
