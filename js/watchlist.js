// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { withSectionLoader } from "./core/utils.js";
import {
    normalizeOpenLibraryId,
    classifyTMDBItems,
    getAnimeClassification,
    renderMediaBadge,
    MEDIA_FILTER_LABELS,
} from "./core/media.js";
import { calculatePagination } from "./logic/watchlist-logic.js";

// Load configuration and initialize Supabase client
let supabaseClient = null;
let PROXY_URL = "";

// Global vars
let allWatchlistItems = [];
let watchlistOwnerId = null;
let isViewerOwner = false;
let currentWatchlistPage = 1;
const WATCHLIST_PAGE_SIZE = 50;
let currentWatchlistFilter = "all";
let customImgsMap = new Map();
const pageLoader = document.getElementById("watchlist-page-loader");
const pageContent = document.getElementById("watchlist-content");
const sectionLoader = document.getElementById("watchlist-section-loader");

const WATCHLIST_FILTER_MESSAGES = {
    all: "Gathering all your saved titles...",
    movie: "Gathering your saved movies...",
    tv: "Gathering your saved TV shows...",
    anime: "Gathering your saved anime...",
    book: "Gathering your saved books...",
    album: "Gathering your saved albums...",
    youtube: "Gathering your saved videos...",
};

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initWatchlist() {
    const config = await loadConfig();
    PROXY_URL = config.proxy_url;
    supabaseClient = await getSupabaseClient();
    await customElements.whenDefined("app-header");
    await document.querySelector("app-header").initializeAuth(supabaseClient);

    // 1. Identify whose watchlist to load
    const params = new URLSearchParams(window.location.search);
    const urlId = params.get("id");
    const {
        data: { session },
    } = await supabaseClient.auth.getSession();
    const loggedInUserId = session?.user?.id;

    watchlistOwnerId = urlId || loggedInUserId;
    isViewerOwner = watchlistOwnerId === loggedInUserId;

    if (!watchlistOwnerId) {
        window.location.href = "index.html";
        return;
    }

    // 2. UI Adjustments
    const pageTitle = document.querySelector("h1");
    const backBtn = document.querySelector('button[onclick*="profile.html"]');

    if (!isViewerOwner) {
        // Fetch owner name for a better title
        const { data: profile } = await supabaseClient
            .from("profiles")
            .select("display_name")
            .eq("id", watchlistOwnerId)
            .single();

        pageTitle.textContent = profile ? `${profile.display_name}'s Watchlist` : "Watchlist";

        // Inject the "Back to Profile" Context Button
        const navActions = document.querySelector(".nav-actions");
        if (navActions && !document.getElementById("context-profile-btn")) {
            const contextBtn = document.createElement("button");
            contextBtn.id = "context-profile-btn";
            contextBtn.type = "button";
            contextBtn.className = "secondary-btn";
            contextBtn.textContent = profile
                ? `← ${profile.display_name}'s Profile`
                : "← Back to Profile";
            contextBtn.onclick = () =>
                (window.location.href = `profile.html?id=${watchlistOwnerId}`);
            navActions.prepend(contextBtn);
        }
    } else {
        pageTitle.textContent = "My Watchlist";
    }

    // Dynamic Back Button
    if (backBtn) {
        backBtn.removeAttribute("onclick"); // Removes the hardcoded HTML link
        backBtn.onclick = () => {
            window.location.href = `profile.html?id=${watchlistOwnerId}`;
        };
    }

    const { data: customImgs } = await supabaseClient
        .from("custom_imgs")
        .select("*")
        .eq("user_id", watchlistOwnerId);

    if (customImgs) {
        customImgs.forEach((img) => {
            customImgsMap.set(`${img.media_type}_${img.media_id}`, img);
        });
    }

    // 3. Fetch items for the specific owner
    const { data: items } = await supabaseClient
        .from("user_watchlist")
        .select("*")
        .eq("user_id", watchlistOwnerId)
        .order("created_at", { ascending: false });

    allWatchlistItems = await classifyTMDBItems(items || [], PROXY_URL);
    await confirmPendingClassifications();
    await applyWatchlistFilter("all", { showLoader: false });
    pageLoader.stop();
    pageContent.hidden = false;
    pageContent.setAttribute("aria-busy", "false");
}

// ----------------------------------------
// Data Fetching & Base Rendering
// ----------------------------------------
async function confirmPendingClassifications() {
    const pending = allWatchlistItems.filter(
        (item) => ["movie", "tv"].includes(item.media_type) && typeof item.is_anime !== "boolean",
    );

    if (pending.length === 0) return;

    const classified = await classifyTMDBItems(pending, PROXY_URL);
    const byKey = new Map(
        classified.map((item) => [`${item.media_type}_${item.media_id}`, item.is_anime]),
    );

    allWatchlistItems.forEach((item) => {
        const key = `${item.media_type}_${item.media_id}`;
        if (byKey.has(key) && typeof byKey.get(key) === "boolean") {
            item.is_anime = byKey.get(key);
        }
    });
}

async function renderWatchlist(items, isCurrent = () => true) {
    const grid = document.getElementById("watchlist-grid");

    try {
        const mediaPromises = items.map(async (item) => {
            let title, image;
            try {
                if (item.media_type === "book") {
                    const res = await fetch(
                        `https://openlibrary.org${normalizeOpenLibraryId(item.media_id)}.json`,
                    ).then((r) => r.json());
                    title = item.media_title || res.title || "Unknown Book";
                    image = res.covers
                        ? `https://covers.openlibrary.org/b/id/${res.covers[0]}-M.jpg`
                        : null;
                } else if (item.media_type === "youtube") {
                    const res = await fetch(
                        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${item.media_id}`)}&format=json`,
                    ).then((r) => r.json());
                    title = res.title || "YouTube Video";
                    image = res.thumbnail_url || null;
                } else if (item.media_type === "album") {
                    const decodedId = decodeURIComponent(item.media_id);
                    const [artist, albumName] = decodedId.split("|||");
                    title = albumName;

                    // Fetch music metadata dynamically.
                    try {
                        const res = await fetch(
                            `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(albumName)}`,
                        ).then((r) => r.json());
                        image = res.album?.image?.[3]?.["#text"] || null;
                    } catch (e) {
                        image = null;
                    }
                } else {
                    const res = await fetch(
                        `${PROXY_URL}/api/tmdb/${item.media_type}/${item.media_id}`,
                    ).then((r) => r.json());
                    if (
                        ["movie", "tv"].includes(item.media_type) &&
                        typeof item.is_anime !== "boolean"
                    ) {
                        item.is_anime = getAnimeClassification({
                            ...res,
                            media_type: item.media_type,
                        });
                    }
                    title = item.media_title || res.title || res.name || "Unknown Title";
                    image = res.poster_path
                        ? `https://image.tmdb.org/t/p/w500${res.poster_path}`
                        : null;
                }
            } catch (err) {
                title = item.media_title || "Unknown Item";
                image = null;
            }

            const customArt = customImgsMap.get(`${item.media_type}_${String(item.media_id)}`);
            if (customArt && customArt.custom_poster) {
                image = customArt.custom_poster;
            }

            return { ...item, title, image };
        });

        const fullItems = await Promise.all(mediaPromises);

        if (!isCurrent()) return;

        // Remove loading spinner and render cards
        grid.innerHTML = "";

        fullItems.forEach((item) => {
            const card = document.createElement("a");
            card.className = "media-card";
            card.setAttribute("data-type", item.media_type);
            card.href = `details.html?id=${encodeURIComponent(item.media_id)}&type=${encodeURIComponent(item.media_type)}`;
            card.setAttribute("aria-label", item.title);
            card.innerHTML = `
                <div class="poster-wrapper">
                    ${renderMediaBadge(item)}
                </div>
                <div class="media-info">
                    <div class="title"></div>
                </div>
            `;

            const titleElement = card.querySelector(".title");
            if (titleElement) titleElement.textContent = item.title;

            const posterWrapper = card.querySelector(".poster-wrapper");
            if (item.image && posterWrapper) {
                const imageElement = document.createElement("img");
                imageElement.src = item.image;
                imageElement.alt = "";
                imageElement.loading = "lazy";
                imageElement.addEventListener(
                    "error",
                    () => {
                        imageElement.remove();
                        posterWrapper.classList.add("is-missing");
                    },
                    { once: true },
                );
                posterWrapper.prepend(imageElement);
            } else if (posterWrapper) {
                posterWrapper.classList.add("is-missing");
            }

            grid.appendChild(card);
        });
    } catch (err) {
        console.error("Watchlist render error:", err);
        grid.innerHTML = "<p class='meta'>Error loading items. Please try again.</p>";
    }
}

// ----------------------------------------
// State Management (Filters & Pagination)
// ----------------------------------------
async function applyWatchlistFilter(type = "all", { showLoader = true } = {}) {
    currentWatchlistFilter = type;
    currentWatchlistPage = 1;

    document.querySelectorAll("[data-watchlist-filter]").forEach((button) => {
        const isActive = button.dataset.watchlistFilter === type;

        button.classList.toggle("active", isActive);
        button.setAttribute("aria-pressed", String(isActive));
    });

    const grid = document.getElementById("watchlist-grid");
    const pagination = document.getElementById("watchlist-pagination");
    const message = WATCHLIST_FILTER_MESSAGES[type] || "Filtering your watchlist...";

    const run = async (isCurrent) => {
        await confirmPendingClassifications();
        if (!isCurrent()) return;
        await renderWatchlistPage(isCurrent);
    };

    if (!showLoader) {
        await run(() => true);
        return;
    }

    await withSectionLoader({
        loader: sectionLoader,
        hide: [grid, pagination],
        message,
        task: run,
    });
}

window.filterWatchlist = async (type = "all") => {
    await applyWatchlistFilter(type, { showLoader: true });
};

window.changeWatchlistPage = async (direction) => {
    const grid = document.getElementById("watchlist-grid");
    const pagination = document.getElementById("watchlist-pagination");

    await withSectionLoader({
        loader: sectionLoader,
        hide: [grid, pagination],
        message: "Opening another page of your watchlist...",
        task: async (isCurrent) => {
            currentWatchlistPage += direction;
            await renderWatchlistPage(isCurrent);
        },
    });

    // Scroll back to the top (instant when reduced motion is requested)
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelector("h1")?.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
    });
};

async function renderWatchlistPage(isCurrent = () => true) {
    // 1. Delegate math to the pure function
    const { paginatedItems, totalPages, boundedCurrentPage, totalFilteredItems } =
        calculatePagination(
            allWatchlistItems,
            currentWatchlistPage,
            WATCHLIST_PAGE_SIZE,
            currentWatchlistFilter,
        );

    if (!isCurrent()) return;

    // Sync the global variable with the mathematically bounded result
    currentWatchlistPage = boundedCurrentPage;

    // 2. Update the subtitle with the TRUE TOTAL (Not just the 50 on the page)
    const subtitle = document.getElementById("watchlist-subtitle");
    const filterLabel =
        currentWatchlistFilter === "all"
            ? "items"
            : (MEDIA_FILTER_LABELS[currentWatchlistFilter] || "items").toLowerCase();

    subtitle.textContent = `${totalFilteredItems} ${filterLabel} saved.`;

    // 3. Pass the small chunk to your existing render engine
    await renderWatchlist(paginatedItems, isCurrent);

    if (!isCurrent()) return;

    // 4. Update the UI Pagination Buttons
    const paginationContainer = document.getElementById("watchlist-pagination");
    if (!paginationContainer) return;

    if (totalFilteredItems > WATCHLIST_PAGE_SIZE) {
        const prevDisabled = currentWatchlistPage === 1 ? " disabled" : "";
        const nextDisabled = currentWatchlistPage === totalPages ? " disabled" : "";
        paginationContainer.innerHTML = `
            <button type="button" class="secondary-btn" data-watchlist-page="-1"${prevDisabled}>Previous</button>
            <span class="meta watchlist-page-status">Page ${currentWatchlistPage} of ${totalPages}</span>
            <button type="button" class="secondary-btn" data-watchlist-page="1"${nextDisabled}>Next</button>
        `;
        paginationContainer.querySelectorAll("[data-watchlist-page]").forEach((button) => {
            button.addEventListener("click", () =>
                window.changeWatchlistPage(Number(button.dataset.watchlistPage)),
            );
        });
    } else {
        paginationContainer.innerHTML = "";
    }
}

// ----------------------------------------
// Event Delegation
// ----------------------------------------
document.querySelectorAll("[data-watchlist-filter]").forEach((button) => {
    button.addEventListener("click", () => window.filterWatchlist(button.dataset.watchlistFilter));
});

initWatchlist().catch((err) => {
    console.error("Watchlist init error:", err);
    pageLoader.showMessage("Unable to load your watchlist. Refresh the page to try again.");
});
