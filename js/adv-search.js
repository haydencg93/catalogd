// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { debounce } from "./core/utils.js";
import {
    deduplicateResults,
    applyTextFilter,
    checkYearLocally,
    checkLanguage,
    checkProviders,
    buildDiscoverUrls,
} from "./logic/adv-search-logic.js";
import {
    classifyTMDBItems,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel,
} from "./core/media.js";

// Load configuration and initialize Supabase client
let PROXY_URL = "";
let supabaseClient = null;
let configData = null;

// Global Data & Pagination
let allProviders = [];
let currentPage = 1;

const TRANSPARENT_POSTER =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='500' height='750'/%3E";

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function showResultsMessage(text) {
    resultsGrid.innerHTML = `<p class="results-message">${escapeHtml(text)}</p>`;
}

function scrollToResults() {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resultsGrid.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
}

function markPosterMissing(imgEl) {
    imgEl.src = TRANSPARENT_POSTER;
    imgEl.closest(".poster-wrapper")?.classList.add("is-missing");
}

// Active Selections
const activeTypes = new Set(["movie"]); // Default to movie
const activeAnimeFormats = new Set(["movie", "tv"]);
const activeMovieDurations = new Set();
const activeTvDurations = new Set();
const activeProviders = new Set();
const activeKeywords = new Map();
const activeCoreGenres = new Set();
let allCoreGenres = [];
const activeLanguages = new Set();
const languageIsoMap = {}; // Maps 'English' -> 'en'

// Elements
const durationSection = document.getElementById("duration-section");
const movieDurationWrapper = document.getElementById("movie-duration-wrapper");
const tvDurationWrapper = document.getElementById("tv-duration-wrapper");
const providersContainer = document.getElementById("providers-container");
const genreSearchInput = document.getElementById("genre-search");
const genresSearchResults = document.getElementById("genres-search-results");
const genresSelectedContainer = document.getElementById("genres-selected-container");
const findBtn = document.getElementById("find-matches-btn");
const loadMoreBtn = document.getElementById("load-more-btn");
const resultsGrid = document.getElementById("results-grid");
const loader = document.getElementById("adv-search-loader");
const pageLoader = document.getElementById("adv-search-page-loader");
const pageContent = document.getElementById("adv-search-content");
const animeFormatSection = document.getElementById("anime-format-section");
const animeFormatContainer = document.getElementById("anime-format-container");

// ----------------------------------------
// Initizalization
// ----------------------------------------
async function initAdvSearch() {
    try {
        configData = await loadConfig();

        PROXY_URL = configData.proxy_url;
        supabaseClient = await getSupabaseClient();

        // Initialize the AppHeader Web Component so it catches the auth state
        await customElements.whenDefined("app-header");
        const header = document.querySelector("app-header");
        let currentUser = null;
        if (header) {
            currentUser = await header.initializeAuth(supabaseClient);
        }

        await fetchTopProviders();
        await fetchCoreGenres();
        await fetchLanguages();

        // Load and apply the user's saved preferences
        if (currentUser) {
            await loadUserPreferences(currentUser);
        }

        genreSearchInput.addEventListener(
            "input",
            debounce((e) => {
                const query = e.target.value.trim();

                if (query === "") {
                    genresSearchResults.style.display = "none";
                    return;
                }

                fetchKeywordResults(query);
            }, 300),
        );

        // Search Execution Listeners
        findBtn.addEventListener("click", () => executeSearch(false));
        loadMoreBtn.addEventListener("click", () => executeSearch(true));

        animeFormatContainer?.addEventListener("click", (e) => {
            const button = e.target.closest("[data-anime-format]");
            if (!button) return;

            const format = button.dataset.animeFormat;
            if (activeAnimeFormats.has(format)) {
                activeAnimeFormats.delete(format);
            } else {
                activeAnimeFormats.add(format);
            }

            updateDurationVisibility();
        });

        // Event Delegation for all interactive pills
        document.querySelector(".adv-search-container").addEventListener("click", (e) => {
            const pill = e.target.closest(".pill");
            if (!pill) return;

            // Handle Keywords vs Standard Filters
            if (
                pill.closest("#genres-search-results") ||
                pill.closest("#genres-selected-container")
            ) {
                toggleKeywordPill(pill);
            } else {
                const group = pill.dataset.group;
                if (group) togglePill(pill, group);
            }
        });
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute("aria-busy", "false");

        document.querySelectorAll(".adv-search-container .pill[data-group]").forEach((pill) => {
            pill.setAttribute("aria-pressed", String(pill.classList.contains("active")));
        });
    } catch (err) {
        console.error("Initialization Error:", err);
        pageLoader.showMessage("Unable to load advanced search. Refresh the page to try again.");
    }
}

async function loadUserPreferences(user) {
    if (!user) return;
    try {
        const { data: profile } = await supabaseClient
            .from("profiles")
            .select("services")
            .eq("id", user.id)
            .single();

        // Using optional chaining here!
        if (profile?.services) {
            // 1. Autofill Streaming Providers
            const userProviders = profile.services.streaming || [];
            userProviders.forEach((providerId) => {
                const pill = document.querySelector(
                    `.pill[data-id="${providerId}"][data-group="provider"]`,
                );
                if (pill) {
                    activeProviders.add(String(providerId));
                    pill.classList.add("active");
                }
            });

            // 2. Autofill Preferred Languages
            const userLanguages = profile.services.languages || [];
            userLanguages.forEach((langName) => {
                const pill = document.querySelector(
                    `.pill[data-id="${langName}"][data-group="language"]`,
                );
                if (pill) {
                    activeLanguages.add(langName);
                    pill.classList.add("active");
                }
            });
        }
    } catch (err) {
        console.warn("Could not load user preferences:", err);
    }
}

// ----------------------------------------
// Data Fetching & UI Rendering
// ----------------------------------------
async function fetchTopProviders() {
    try {
        const [movieProvRes, tvProvRes] = await Promise.all([
            fetch(
                `${PROXY_URL}/api/tmdb/watch/providers/movie?language=en-US&watch_region=US`,
            ).then((r) => r.json()),
            fetch(`${PROXY_URL}/api/tmdb/watch/providers/tv?language=en-US&watch_region=US`).then(
                (r) => r.json(),
            ),
        ]);

        const providerMap = new Map();
        [...(movieProvRes.results || []), ...(tvProvRes.results || [])].forEach((p) => {
            if (!providerMap.has(p.provider_id)) providerMap.set(p.provider_id, p);
        });

        allProviders = Array.from(providerMap.values())
            .sort((a, b) => a.display_priorities.US - b.display_priorities.US)
            .slice(0, 25);
        providersContainer.innerHTML = allProviders
            .map((p) => {
                const isActive = activeProviders.has(String(p.provider_id));
                return `
                 <button type="button" class="pill${isActive ? " active" : ""}" data-id="${escapeHtml(p.provider_id)}" data-group="provider" aria-pressed="${isActive}">
                     <img src="https://image.tmdb.org/t/p/w45${escapeHtml(p.logo_path)}" class="pill-logo" alt="">
                     ${escapeHtml(p.provider_name)}
                 </button>
             `;
            })
            .join("");
    } catch (e) {
        console.error("Error loading providers:", e);
        providersContainer.innerHTML = '<p class="meta">Failed to load providers.</p>';
    }
}

async function fetchLanguages() {
    try {
        const langRes = await fetch(`${PROXY_URL}/api/tmdb/configuration/languages`).then((r) =>
            r.json(),
        );

        const sortedLangs = langRes.sort((a, b) => a.english_name.localeCompare(b.english_name));

        sortedLangs.forEach((lang) => {
            languageIsoMap[lang.english_name] = lang.iso_639_1;
        });

        document.getElementById("languages-container").innerHTML = sortedLangs
            .map(
                (lang) => `
            <button type="button" class="pill" data-id="${escapeHtml(lang.english_name)}" data-group="language" aria-pressed="false">
                ${escapeHtml(lang.english_name)}
            </button>
        `,
            )
            .join("");
    } catch (e) {
        console.error("Error loading languages:", e);
        document.getElementById("languages-container").innerHTML =
            '<p class="meta">Failed to load languages.</p>';
    }
}

async function fetchCoreGenres() {
    try {
        const [movieGenRes, tvGenRes] = await Promise.all([
            fetch(`${PROXY_URL}/api/tmdb/genre/movie/list?language=en-US`).then((r) => r.json()),
            fetch(`${PROXY_URL}/api/tmdb/genre/tv/list?language=en-US`).then((r) => r.json()),
        ]);

        // Merge and deduplicate the core genres
        const genreMap = new Map();
        [...(movieGenRes.genres || []), ...(tvGenRes.genres || [])].forEach((g) => {
            if (!genreMap.has(g.id)) genreMap.set(g.id, g);
        });

        // Sort alphabetically so it's easy to read
        allCoreGenres = Array.from(genreMap.values()).sort((a, b) => a.name.localeCompare(b.name));

        document.getElementById("core-genres-container").innerHTML = allCoreGenres
            .map(
                (g) => `
            <button type="button" class="pill" data-id="${escapeHtml(g.id)}" data-group="core-genre" aria-pressed="false">
                ${escapeHtml(g.name)}
            </button>
        `,
            )
            .join("");
    } catch (e) {
        console.error("Error loading genres:", e);
        document.getElementById("core-genres-container").innerHTML =
            '<p class="meta">Failed to load genres.</p>';
    }
}

async function fetchKeywordResults(query) {
    try {
        const res = await fetch(
            `${PROXY_URL}/api/tmdb/search/keyword?query=${encodeURIComponent(query)}&page=1`,
        ).then((r) => r.json());

        const matches = res.results || [];

        if (matches.length === 0) {
            genresSearchResults.innerHTML = `<p class="meta adv-inline-message">No genres/themes found for "${escapeHtml(query)}".</p>`;
        } else {
            genresSearchResults.innerHTML = matches
                .slice(0, 10)
                .map((k) => {
                    const isActive = activeKeywords.has(String(k.id));
                    return `<button type="button" class="pill${isActive ? " active" : ""}" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}" data-group="keyword" aria-pressed="${isActive}">${escapeHtml(k.name)}</button>`;
                })
                .join("");
        }
        genresSearchResults.style.display = "flex";
    } catch (e) {
        console.error("Keyword search error:", e);
    }
}

// ----------------------------------------
// Pill Toggling Logic
// ----------------------------------------
function togglePill(element, type) {
    const id = element.dataset.id;

    let set;
    if (type === "type") set = activeTypes;
    else if (type === "movie-duration") set = activeMovieDurations;
    else if (type === "tv-duration") set = activeTvDurations;
    else if (type === "provider") set = activeProviders;
    else if (type === "core-genre") set = activeCoreGenres;
    else if (type === "language") set = activeLanguages; // <-- CRITICAL: This was missing!

    if (set.has(id)) {
        set.delete(id);
        element.classList.remove("active");
    } else {
        set.add(id);
        element.classList.add("active");
    }
    element.setAttribute("aria-pressed", String(set.has(id)));

    if (type === "type") updateDurationVisibility();
}

window.togglePill = togglePill;

function toggleKeywordPill(element) {
    const id = String(element.dataset.id);
    const name = element.dataset.name;

    if (activeKeywords.has(id)) {
        activeKeywords.delete(id);
    } else {
        activeKeywords.set(id, name);
        genreSearchInput.value = "";
        genresSearchResults.style.display = "none";
    }

    element.setAttribute("aria-pressed", String(activeKeywords.has(id)));

    const searchPill = genresSearchResults.querySelector(`.pill[data-id="${id}"]`);
    if (searchPill) {
        if (activeKeywords.has(id)) searchPill.classList.add("active");
        else searchPill.classList.remove("active");
        searchPill.setAttribute("aria-pressed", String(activeKeywords.has(id)));
    }

    updateSelectedKeywordsUI();
}

window.toggleKeywordPill = toggleKeywordPill;

function updateDurationVisibility() {
    const hasAnime = activeTypes.has("anime");

    // Anime can be a film or a show. Each selected format controls
    // its own duration options.
    const hasAnimeMovie = hasAnime && activeAnimeFormats.has("movie");
    const hasAnimeTv = hasAnime && activeAnimeFormats.has("tv");
    const hasMovie = activeTypes.has("movie") || hasAnimeMovie;
    const hasTv = activeTypes.has("tv") || hasAnimeTv;

    if (animeFormatSection) {
        animeFormatSection.style.display = hasAnime ? "block" : "none";
        animeFormatContainer?.querySelectorAll("[data-anime-format]").forEach((button) => {
            const selected = activeAnimeFormats.has(button.dataset.animeFormat);
            button.classList.toggle("active", selected);
            button.setAttribute("aria-pressed", String(selected));
        });
    }

    durationSection.style.display = hasMovie || hasTv ? "block" : "none";
    movieDurationWrapper.style.display = hasMovie ? "block" : "none";
    tvDurationWrapper.style.display = hasTv ? "block" : "none";

    if (!hasMovie) {
        activeMovieDurations.clear();
        movieDurationWrapper.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    }
    if (!hasTv) {
        activeTvDurations.clear();
        tvDurationWrapper.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    }
}

function matchesSelectedTypes(item) {
    const type = item.media_type;

    // The user chose to keep anime inside Movie and TV results.
    // A selected raw type always passes.
    if (activeTypes.has(type)) return true;

    if (!activeTypes.has("anime") || item.is_anime !== true) return false;

    return activeAnimeFormats.has(type);
}

// Filter & Search Logic
async function executeSearch(isLoadMore = false) {
    if (activeTypes.size === 0)
        return alert("Please select at least one format (Movie, TV Show or Anime).");
    if (activeTypes.has("anime") && activeAnimeFormats.size === 0) {
        return alert("Please select at least one Anime Format: Movies or TV Shows.");
    }

    if (!isLoadMore) {
        currentPage = 1;
        resultsGrid.innerHTML = "";
    } else {
        currentPage++;
    }
    loader.start("Finding matches...");
    loadMoreBtn.style.display = "none";

    const textQuery = document.getElementById("text-search-input").value.toLowerCase().trim();
    const characterQuery = document.getElementById("character-search-input")
        ? document.getElementById("character-search-input").value.trim()
        : "";

    // MOVED UP & ADDED YEARS: Construct filters *before* character search
    const filters = {
        coreGenresStr: Array.from(activeCoreGenres).join(
            document.querySelector('input[name="core-genre-logic"]:checked').value === "all"
                ? ","
                : "|",
        ),
        keywordsStr: Array.from(activeKeywords.keys()).join(
            document.querySelector('input[name="theme-logic"]:checked').value === "all" ? "," : "|",
        ),
        providersStr: Array.from(activeProviders).join("|"),
        includeFree: document.getElementById("include-free-checkbox")?.checked || false,
        langRule: document.querySelector('input[name="lang-rule"]:checked').value,
        selectedIsos: Array.from(activeLanguages).map((name) => languageIsoMap[name]),
        movieBounds: getDurationBounds(activeMovieDurations),
        tvBounds: getDurationBounds(activeTvDurations),
        minYear: document.getElementById("min-year")?.value || null,
        maxYear: document.getElementById("max-year")?.value || null,
    };

    if ((characterQuery || textQuery) && !isLoadMore) {
        try {
            if (await executeCharacterSearch(characterQuery, textQuery, filters)) return;
        } catch (err) {
            console.error("Supabase search failed:", err.message);
        }
    }

    try {
        loader.start("Finding matches...");
        const requests = buildDiscoverUrls(
            activeTypes,
            textQuery,
            filters,
            currentPage,
            PROXY_URL,
            activeAnimeFormats,
        );
        const fetchPromises = requests.map((req) =>
            fetch(req.url)
                .then((r) => r.json())
                .then((data) =>
                    (data.results || []).map((item) => ({ ...item, media_type: req.type })),
                ),
        );

        if (textQuery) currentPage += 4;

        const finalResults = await processCombinedResults(fetchPromises, textQuery, filters);

        if (finalResults.length === 0 && !isLoadMore) {
            showResultsMessage("No matches found. Try widening your filters!");
        } else if (finalResults.length > 0) {
            renderResults(finalResults);
            if (finalResults.length >= (textQuery ? 5 : 10))
                loadMoreBtn.style.display = "inline-block";
        }
    } catch (err) {
        if (!isLoadMore) showResultsMessage("Search failed.");
        console.error("=== [DEBUG] SEARCH FAILED ===", err);
    } finally {
        loader.stop();
        if (!isLoadMore) scrollToResults();
    }
}

async function executeCharacterSearch(characterQuery, textQuery, filters) {
    resultsGrid.innerHTML = "";
    loader.start("Finding matches...");
    loadMoreBtn.style.display = "none";

    try {
        let query = supabaseClient
            .from("global_movies")
            .select(
                "tmdb_id, title, release_year, popularity, overview, tags, media_type, is_anime, characters",
            )
            .order("popularity", { ascending: false })
            .limit(40);

        // Only search characters if the user typed a character
        if (characterQuery) {
            query = query.ilike("characters", `%${characterQuery}%`);
        }

        // Search title and overview if the user typed a general text search
        if (textQuery) {
            query = query.or(`title.ilike.%${textQuery}%,overview.ilike.%${textQuery}%`);
        }

        if (filters.minYear) {
            query = query.gte("release_year", filters.minYear);
        }
        if (filters.maxYear) {
            query = query.lte("release_year", filters.maxYear);
        }

        const queryTypes = new Set();
        if (activeTypes.has("movie")) queryTypes.add("movie");
        if (activeTypes.has("tv")) queryTypes.add("tv");
        if (activeTypes.has("anime")) {
            if (activeAnimeFormats.has("movie")) queryTypes.add("movie");
            if (activeAnimeFormats.has("tv")) queryTypes.add("tv");
        }

        if (queryTypes.size > 0) {
            query = query.in("media_type", Array.from(queryTypes));
        }

        const { data: movies, error } = await query;

        if (error) throw error;

        let matches = (movies || []).map((m) => ({
            id: m.tmdb_id,
            title: m.title,
            release_year: m.release_year,
            media_type: m.media_type || "movie",
            is_anime: typeof m.is_anime === "boolean" ? m.is_anime : null,
            characters: m.characters,
            tags: m.tags,
        }));

        const requiredTags = [
            ...Array.from(activeCoreGenres).map((id) =>
                document.querySelector(`.pill[data-id="${id}"]`)?.innerText?.trim(),
            ),
            ...Array.from(activeKeywords.values()),
        ]
            .filter(Boolean)
            .map((t) => t.toLowerCase());

        if (requiredTags.length > 0) {
            const isAllLogic =
                document.querySelector('input[name="theme-logic"]:checked')?.value === "all";

            matches = matches.filter((m) => {
                const payloadTags = (m.tags || "").toLowerCase();
                return isAllLogic
                    ? requiredTags.every((tag) => payloadTags.includes(tag))
                    : requiredTags.some((tag) => payloadTags.includes(tag));
            });
        }

        // Resolve missing anime classifications before applying the type filter.
        matches = await classifyTMDBItems(matches, PROXY_URL);
        matches = matches.filter(matchesSelectedTypes);

        if (
            activeProviders.size > 0 ||
            activeLanguages.size > 0 ||
            activeMovieDurations.size > 0 ||
            activeTvDurations.size > 0
        ) {
            const detailsResults = await fetchDetailedResults(matches);
            matches = matches.filter((item, index) =>
                evaluateItemDetail(item, detailsResults[index], filters),
            );
        }

        if (matches.length === 0) {
            showResultsMessage("No matches found for that character with your current filters.");
            return true;
        }

        await renderQdrantResults(matches);
        return true;
    } catch (err) {
        console.error("Supabase Character Search Error:", err);
        showResultsMessage("Failed to fetch character data.");
        return false;
    } finally {
        loader.stop();
        scrollToResults();
    }
}

function evaluateItemDetail(item, detailData, filters) {
    if (!detailData) return false;
    return (
        checkDuration(item, detailData) &&
        checkLanguage(detailData, filters.langRule, filters.selectedIsos) &&
        checkProviders(detailData, filters.includeFree, Array.from(activeProviders)) &&
        checkYearLocally(item, filters)
    );
}

function checkDuration(item, detailData) {
    if (item.media_type === "movie" && activeMovieDurations.size > 0) {
        const runtime = detailData.runtime || 0;

        // Failsafe: if TMDB is missing movie runtime data, let it pass so it isn't hidden
        if (runtime === 0) return true;

        return Array.from(activeMovieDurations).some((id) => {
            const el = document.querySelector(`.pill[data-id="${id}"]`);
            return (
                runtime >= Number.parseInt(el.dataset.min) &&
                runtime <= Number.parseInt(el.dataset.max)
            );
        });
    }
    if (item.media_type === "tv" && activeTvDurations.size > 0) {
        const runtimes = detailData.episode_run_time || [];
        const avgRuntime =
            runtimes.length > 0
                ? Math.round(runtimes.reduce((a, b) => a + b, 0) / runtimes.length)
                : 0;

        // Failsafe: If TMDB returns an empty array for a varying-length show, let it pass
        if (avgRuntime === 0) return true;

        return Array.from(activeTvDurations).some((id) => {
            const el = document.querySelector(`.pill[data-id="${id}"]`);
            return (
                avgRuntime >= Number.parseInt(el.dataset.min) &&
                avgRuntime <= Number.parseInt(el.dataset.max)
            );
        });
    }
    return true;
}

// DOM Rendering
function renderResults(items) {
    items.forEach((item) => {
        if (!item.poster_path) return;

        const card = document.createElement("a");
        const mediaType = item.media_type;
        card.className = "media-card";
        card.dataset.type = mediaType;
        card.href = `details.html?id=${encodeURIComponent(item.id)}&type=${encodeURIComponent(mediaType)}`;

        const year = (item.release_date || item.first_air_date || "").split("-")[0];
        const title = escapeHtml(item.title || item.name || "");

        card.innerHTML = `
            <div class="poster-wrapper">
                <img src="https://image.tmdb.org/t/p/w500${item.poster_path}" alt="${title}" loading="lazy">
                <span class="${getMediaBadgeClass(item)}">${getMediaBadgeLabel(item)}</span>
            </div>
            <div class="media-info">
                <div class="title">${title}</div>
                <div class="meta">${escapeHtml(year)}</div>
            </div>`;
        resultsGrid.appendChild(card);
        const image = card.querySelector("img");
        image?.addEventListener(
            "error",
            () => {
                markPosterMissing(image);
            },
            { once: true },
        );
    });
}

async function renderQdrantResults(items) {
    const posterPromises = [];
    items.forEach((item) => {
        const card = document.createElement("a");
        card.className = "media-card";
        card.dataset.type = item.media_type;
        card.href = `details.html?id=${encodeURIComponent(item.id)}&type=${encodeURIComponent(item.media_type)}`;

        const imgId = `poster-${item.id}`;
        const title = escapeHtml(item.title || "");

        // Start with the theme fallback; the poster fills in when it loads.
        card.innerHTML = `
            <div class="poster-wrapper">
                <img id="${imgId}" src="${TRANSPARENT_POSTER}" alt="${title}">
                <span class="${getMediaBadgeClass(item)}">${getMediaBadgeLabel(item)}</span>
            </div>
            <div class="media-info">
                <div class="title">${title}</div>
                <div class="meta">${escapeHtml(item.release_year || "")}</div>
            </div>`;

        resultsGrid.appendChild(card);

        const image = card.querySelector("img");
        image?.addEventListener(
            "error",
            () => {
                markPosterMissing(image);
            },
            { once: true },
        );

        // Tell the background script to go find the actual image!
        posterPromises.push(fetchDynamicPoster(item, imgId));
    });

    await Promise.all(posterPromises);
}

function updateSelectedKeywordsUI() {
    if (activeKeywords.size === 0) {
        genresSelectedContainer.style.display = "none";
        genresSelectedContainer.innerHTML = "";
        return;
    }

    let html = "";
    activeKeywords.forEach((name, id) => {
        html += `
            <button type="button" class="pill active" data-id="${escapeHtml(id)}" data-name="${escapeHtml(name)}" data-keyword-pill aria-pressed="true">
                ${escapeHtml(name)} <span class="keyword-remove" aria-hidden="true">×</span>
            </button>
        `;
    });

    genresSelectedContainer.innerHTML = html;
    genresSelectedContainer.style.display = "flex";
    genresSelectedContainer.querySelectorAll("[data-keyword-pill]").forEach((pill) => {
        pill.addEventListener("click", () => window.toggleKeywordPill(pill));
    });
}

// ----------------------------------------
// Helpers
// ----------------------------------------
// Search Execution Helpers
async function fetchDetailedResults(results) {
    const batchSize = 10; // Number of concurrent requests
    const delayMs = 250; // Pause between batches in milliseconds
    const detailedResults = [];

    for (let i = 0; i < results.length; i += batchSize) {
        const batch = results.slice(i, i + batchSize);
        const batchPromises = batch.map((item) =>
            fetch(
                `${PROXY_URL}/api/tmdb/${item.media_type}/${item.id}?append_to_response=watch/providers,translations`,
            )
                .then((r) => {
                    if (!r.ok) {
                        if (r.status === 429) console.warn(`Rate limited on ${item.id}`);
                        return null;
                    }
                    return r.json();
                })
                .catch(() => null),
        );

        const batchData = await Promise.all(batchPromises);
        detailedResults.push(...batchData);

        // Wait briefly before sending the next batch to respect rate limits
        if (i + batchSize < results.length) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }

    return detailedResults;
}

async function processCombinedResults(fetchPromises, textQuery, filters) {
    const combinedResults = deduplicateResults((await Promise.all(fetchPromises)).flat());
    const detailsResults = await fetchDetailedResults(combinedResults);

    const enrichedResults = [];

    combinedResults.forEach((item, index) => {
        const detailData = detailsResults[index];
        if (!evaluateItemDetail(item, detailData, filters)) return;

        // The detail payload has the genres and origin country needed
        // for the shared anime classification.
        const is_anime = getAnimeClassification({
            ...item,
            ...detailData,
            media_type: item.media_type,
        });

        enrichedResults.push({ ...item, is_anime });
    });

    return applyTextFilter(enrichedResults.filter(matchesSelectedTypes), textQuery);
}

async function fetchDynamicPoster(rec, imgElementId) {
    const imgEl = document.getElementById(imgElementId);
    if (!imgEl) return;

    try {
        if (rec.media_type === "movie" || rec.media_type === "tv") {
            const res = await fetch(`${PROXY_URL}/api/tmdb/${rec.media_type}/${rec.id}`).then((r) =>
                r.json(),
            );

            if (res.poster_path) {
                imgEl.src = `https://image.tmdb.org/t/p/w500${res.poster_path}`;
            } else {
                markPosterMissing(imgEl);
            }
        }
    } catch {
        markPosterMissing(imgEl);
    }
}

function getDurationBounds(durationSet) {
    if (durationSet.size === 0) return null;
    const durations = Array.from(durationSet).map((id) => {
        const el = document.querySelector(`.pill[data-id="${id}"]`);
        return { min: Number.parseInt(el.dataset.min), max: Number.parseInt(el.dataset.max) };
    });
    return {
        min: Math.min(...durations.map((d) => d.min)),
        max: Math.max(...durations.map((d) => d.max)),
    };
}

initAdvSearch();
