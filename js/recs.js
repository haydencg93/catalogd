// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { debounce } from "./core/utils.js";
import {
    getUniversalId,
    validateVibeInput,
    evaluateStreamingAvailability,
} from "./logic/recs-logic.js";
import {
    classifyTMDBItems,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel,
} from "./core/media.js";

// Load configuration and initialize Supabase client
let configData = null;
let supabaseClient = null;
let PROXY_URL = "";

// Global vars
const favoriteInputs = [];
const userStreamingServices = [];

// Transparent placeholder; CSS provides the themed media fallback gradient.
const EMPTY_IMG =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='180'/%3E";

// DOM Elements
const searchInput = document.getElementById("rec-search-input");
const searchResults = document.getElementById("rec-search-results");
const tagsContainer = document.getElementById("active-inputs-container");
const emptyMsg = document.getElementById("empty-inputs-msg");
const generateBtn = document.getElementById("generate-btn");
const statusMsg = document.getElementById("status-msg");
const resultsGrid = document.getElementById("results-grid");
const resultsHeader = document.getElementById("results-header");
const pageLoader = document.getElementById("recs-page-loader");
const pageContent = document.getElementById("recs-content");
const generateLoader = document.getElementById("recs-generate-loader");

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function prefersReducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function setStatus(message = "", kind = "") {
    statusMsg.textContent = message;
    statusMsg.classList.remove("is-error", "is-warning");
    if (kind) statusMsg.classList.add(`is-${kind}`);
}

function setPosterFallback(img) {
    img.addEventListener(
        "error",
        () => {
            img.src = EMPTY_IMG;
        },
        { once: true },
    );
}

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initRecs() {
    try {
        configData = await loadConfig();
        PROXY_URL = configData.proxy_url;
        supabaseClient = await getSupabaseClient();
        await customElements.whenDefined("app-header");
        await document.querySelector("app-header")?.initializeAuth(supabaseClient);

        setupLiveSearch();
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("[E] Could not load config.json:", err);
        pageLoader.showMessage("Unable to prepare recommendations. Refresh the page to try again.");
        setStatus("Error loading configuration.", "error");
    }
}

// ----------------------------------------
// Search Logic (Debounced)
// ----------------------------------------
function setupLiveSearch() {
    searchInput.addEventListener(
        "input",
        debounce(async (e) => {
            const query = e.target.value.trim();

            if (query.length < 3) {
                searchResults.innerHTML = "";
                searchResults.style.display = "none";
                return;
            }

            try {
                // Fetch from TMDB and OpenLibrary
                const [movieRes, tvRes, bookRes] = await Promise.all([
                    fetch(
                        `${PROXY_URL}/api/tmdb/search/movie?query=${encodeURIComponent(query)}`,
                    ).then((r) => r.json()),
                    fetch(
                        `${PROXY_URL}/api/tmdb/search/tv?query=${encodeURIComponent(query)}`,
                    ).then((r) => r.json()),
                    fetch(
                        `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5`,
                    ).then((r) => r.json()),
                ]);

                searchResults.innerHTML = "";
                searchResults.style.display = "block";

                const createSearchRow = (id, title, year, type, imageUrl, subtitle) => {
                    const row = document.createElement("button");
                    row.type = "button";
                    row.className = "search-item-dropdown";
                    row.innerHTML = `
                        <img class="search-item-poster" src="${escapeHtml(imageUrl)}" alt="">
                        <span class="search-item-body">
                            <span class="search-item-title">
                                <strong>${escapeHtml(title)}${escapeHtml(year)}</strong>
                                <span class="search-item-type">— ${escapeHtml(type)}</span>
                            </span>
                            <span class="search-item-subtitle">${escapeHtml(subtitle)}</span>
                        </span>
                    `;
                    const poster = row.querySelector(".search-item-poster");
                    if (poster) setPosterFallback(poster);
                    row.addEventListener("click", () => {
                        addVibeInput({
                            id,
                            universalId: getUniversalId(id, type),
                            title,
                            type,
                        });
                        searchResults.innerHTML = "";
                        searchInput.value = "";
                        searchResults.style.display = "none";
                    });
                    return row;
                };

                // Populate Movies (Anime is labelled but keeps the movie storage type)
                const movieItems = await classifyTMDBItems(
                    (movieRes.results || []).slice(0, 3),
                    PROXY_URL,
                    "movie",
                );
                movieItems.forEach((item) => {
                    const year = item.release_date ? ` (${item.release_date.split("-")[0]})` : "";
                    const img = item.poster_path
                        ? `https://image.tmdb.org/t/p/w92${item.poster_path}`
                        : EMPTY_IMG;
                    searchResults.appendChild(
                        createSearchRow(
                            item.id,
                            item.title,
                            year,
                            "movie",
                            img,
                            item.is_anime === true ? "Anime" : "Movie",
                        ),
                    );
                });

                // Populate TV (Anime is labelled but keeps the tv storage type)
                const tvItems = await classifyTMDBItems(
                    (tvRes.results || []).slice(0, 3),
                    PROXY_URL,
                    "tv",
                );
                tvItems.forEach((item) => {
                    const year = item.first_air_date
                        ? ` (${item.first_air_date.split("-")[0]})`
                        : "";
                    const img = item.poster_path
                        ? `https://image.tmdb.org/t/p/w92${item.poster_path}`
                        : EMPTY_IMG;
                    searchResults.appendChild(
                        createSearchRow(
                            item.id,
                            item.name,
                            year,
                            "tv",
                            img,
                            item.is_anime === true ? "Anime" : "TV Show",
                        ),
                    );
                });

                // Populate Books
                (bookRes.docs || []).slice(0, 3).forEach((book) => {
                    const year = book.first_publish_year ? ` (${book.first_publish_year})` : "";
                    const img = book.cover_i
                        ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg`
                        : EMPTY_IMG;
                    const author = book.author_name ? book.author_name[0] : "Unknown Author";
                    searchResults.appendChild(
                        createSearchRow(book.key, book.title, year, "book", img, author),
                    );
                });
            } catch (error) {
                console.error("Search error:", error);
            }
        }, 300),
    );

    // Close dropdown if clicked outside
    document.addEventListener("click", (e) => {
        if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
            searchResults.style.display = "none";
        }
    });
}

// ----------------------------------------
// Input State Managers
// ----------------------------------------
function addVibeInput(item) {
    const { valid, error } = validateVibeInput(favoriteInputs, item);

    if (!valid) {
        if (error) alert(error);
        return;
    }

    favoriteInputs.push(item);
    renderTags();
}

window.removeInput = function (index) {
    favoriteInputs.splice(index, 1);
    renderTags();
};

function renderTags() {
    if (favoriteInputs.length === 0) {
        tagsContainer.innerHTML = "";
        tagsContainer.appendChild(emptyMsg);
        emptyMsg.style.display = "block";
        generateBtn.disabled = true;
        return;
    }

    emptyMsg.style.display = "none";
    tagsContainer.innerHTML = "";

    favoriteInputs.forEach((item, index) => {
        const tag = document.createElement("div");
        tag.className = "vibe-tag";

        const type = document.createElement("span");
        type.textContent = `[${item.type}]`;

        const title = document.createElement("span");
        title.className = "vibe-tag-title";
        title.textContent = item.title;

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "vibe-tag-remove";
        remove.dataset.removeInput = String(index);
        remove.setAttribute("aria-label", `Remove ${item.title}`);
        remove.textContent = "×";
        remove.addEventListener("click", () => window.removeInput(index));

        tag.append(type, title, remove);
        tagsContainer.appendChild(tag);
    });

    generateBtn.disabled = false;
}

// ----------------------------------------
// Edge Function Controller
// ----------------------------------------
generateBtn.addEventListener("click", async () => {
    if (!configData) return;

    const checkboxes = document.querySelectorAll(".output-checkbox input:checked");
    const desiredOutputs = Array.from(checkboxes).map((cb) => cb.value);

    if (desiredOutputs.length === 0) {
        return alert("Please select at least one target media type.");
    }

    generateBtn.disabled = true;
    generateBtn.textContent = "Calculating Vibe...";
    setStatus();
    resultsGrid.innerHTML = "";
    resultsHeader.style.display = "none";
    generateLoader.start("Crafting your recommendations...");

    try {
        console.log("[I] Sending accurate IDs to Edge Function...");

        const response = await fetch(
            `${configData.supabase_url}/functions/v1/get-recommendations`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${configData.supabase_key}`,
                },
                body: JSON.stringify({
                    favoriteIds: favoriteInputs.map((f) => f.universalId),
                    desiredOutputs,
                }),
            },
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || `Server error: ${response.status}`);
        }

        console.log("[S] Received recommendations!");
        await renderRecommendations(data.recommendations);
        generateLoader.stop();
        if (resultsGrid.childElementCount > 0) {
            resultsHeader.style.display = "block";
            setTimeout(() => {
                resultsHeader.scrollIntoView({
                    behavior: prefersReducedMotion() ? "auto" : "smooth",
                    block: "start",
                });
            }, 100);
        }
    } catch (error) {
        console.error("[E] Recommendation Pipeline Error:", error);
        setStatus("AI Engine is currently unavailable.", "error");
    } finally {
        generateLoader.stop();
        generateBtn.disabled = false;
        generateBtn.textContent = "Generate Recommendations";
    }
});

// ----------------------------------------
// UI Rendering (Outputs)
// ----------------------------------------
async function renderRecommendations(recs) {
    if (!recs || recs.length === 0) {
        setStatus("No recommendations found. Try adding different items!", "warning");
        return;
    }

    const toggle = document.getElementById("services-toggle");
    const filterStreaming = toggle && toggle.checked && userStreamingServices.length > 0;

    let visibleCount = 0;
    const targetCount = 12;

    for (const rec of recs) {
        if (visibleCount >= targetCount) break;

        // Check availability before rendering if filter is enabled
        let posterUrl = null;
        let isAvailable = true;

        if (rec.media_type === "movie" || rec.media_type === "tv") {
            try {
                const res = await fetch(
                    `${PROXY_URL}/api/tmdb/${rec.media_type}/${rec.id}?append_to_response=watch/providers`,
                ).then((r) => r.json());

                if (filterStreaming) {
                    const providers = res["watch/providers"]?.results?.US;
                    isAvailable = evaluateStreamingAvailability(providers, userStreamingServices);
                }

                // Re-confirm the category from the API so old recommendation
                // payloads never report an unconfirmed item as non-anime.
                rec.is_anime = getAnimeClassification({
                    ...res,
                    media_type: rec.media_type,
                });

                if (res.poster_path) {
                    posterUrl = `https://image.tmdb.org/t/p/w185${res.poster_path}`;
                }
            } catch (e) {
                console.error(`Error checking details for ${rec.title}:`, e);
            }
        } else if (rec.media_type === "book") {
            try {
                const rawNum = parseInt(rec.id) - 100000000;
                const res = await fetch(`https://openlibrary.org/works/OL${rawNum}W.json`).then(
                    (r) => r.json(),
                );
                if (res.covers && res.covers.length > 0) {
                    posterUrl = `https://covers.openlibrary.org/b/id/${res.covers[0]}-M.jpg`;
                }
            } catch (e) {
                console.error("Error checking book cover:", e);
            }
        }

        // If streaming filter is on and item is not available, skip it
        if (filterStreaming && !isAvailable) {
            continue;
        }

        // Create and append the card
        visibleCount++;
        const card = document.createElement("a");
        card.id = `rec-card-${rec.id}`;
        card.className = "rec-horizontal-card";
        card.href = `details.html?id=${encodeURIComponent(rec.id)}&type=${encodeURIComponent(rec.media_type)}`;

        const shortOverview = rec.overview
            ? `${rec.overview.substring(0, 130)}...`
            : "No overview available.";
        const badgeItem = { media_type: rec.media_type, is_anime: rec.is_anime };

        card.innerHTML = `
            <img class="rec-poster" src="${escapeHtml(posterUrl || EMPTY_IMG)}" alt="">
            <span class="rec-info">
                <span class="rec-card-top">
                    <span class="${escapeHtml(getMediaBadgeClass(badgeItem))}">${escapeHtml(getMediaBadgeLabel(badgeItem))}</span>
                    <span class="match-score">Similarity: ${escapeHtml(rec.match_percentage)}%</span>
                </span>
                <span class="rec-title">${escapeHtml(rec.title)}</span>
                <span class="rec-overview">${escapeHtml(shortOverview)}</span>
            </span>
        `;

        const poster = card.querySelector(".rec-poster");
        if (poster) setPosterFallback(poster);

        resultsGrid.appendChild(card);
    }

    if (visibleCount === 0) {
        setStatus(
            "Matches found, but none are on your streaming services. Try unchecking the filter!",
            "warning",
        );
    }
}

initRecs();
