// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { normalizeOpenLibraryId } from "./core/media.js";
import { processFetchedLists, filterListsByCategory } from "./logic/lists-logic.js";
import {
    getGeneratedListCount,
    getGeneratedListDefinition,
    getGeneratedPreviewItems,
} from "./logic/generated-lists-logic.js";
import { withSectionLoader } from "./core/utils.js";

// Transparent 1x1 GIF. The CSS background shows the themed fallback art.
const FALLBACK_IMG =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

// Load configuration and initialize Supabase client
let PROXY_URL = "";
let supabaseClient = null;

// Global vars
let allFetchedLists = [];
let generatedLists = [];
let generatedListsError = false;
let currentListTab = "owned";
let isManagingLists = false;
let listsSortableInstance = null;
let listOwnerId = null;
let isViewerOwner = false;
const customImgsMap = new Map();
const listsLoader = document.getElementById("lists-page-loader");
const listsContent = document.getElementById("lists-content");
const listsSectionLoader = document.getElementById("lists-section-loader");

const LIST_TAB_MESSAGES = {
    owned: "Gathering your owned lists...",
    shared: "Gathering lists shared with you...",
    tier: "Gathering your tier lists...",
    generated: "Gathering your generated lists...",
};

function escapeHtml(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        (char) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[char],
    );
}

// ----------------------------------------
// Initialization
// ----------------------------------------
async function loadLists() {
    const config = await loadConfig();
    PROXY_URL = config.proxy_url;
    supabaseClient = await getSupabaseClient();
    await customElements.whenDefined("app-header");
    await document.querySelector("app-header").initializeAuth(supabaseClient);

    const params = new URLSearchParams(window.location.search);
    const urlId = params.get("id");
    const {
        data: { session },
    } = await supabaseClient.auth.getSession();
    const currentUserId = session?.user?.id;

    listOwnerId = urlId || currentUserId;
    isViewerOwner = listOwnerId === currentUserId;

    if (!listOwnerId) {
        window.location.href = "index.html";
        return;
    }

    const generatedTab = document.getElementById("generated-lists-tab");
    if (generatedTab) generatedTab.hidden = !isViewerOwner;

    const requestedTab = params.get("tab");
    if (
        requestedTab &&
        Object.prototype.hasOwnProperty.call(LIST_TAB_MESSAGES, requestedTab) &&
        (requestedTab !== "generated" || isViewerOwner)
    ) {
        currentListTab = requestedTab;
    }

    if (!isViewerOwner) {
        // 1. Update the page heading to show it's another user's collection
        const pageTitle = document.querySelector("h1");
        if (pageTitle) pageTitle.textContent = "Shared Lists";

        // 2. Hide the creation panel since visitors can't make lists for other users
        const createSection = document.querySelector(".create-list-section");
        if (createSection) createSection.style.display = "none";

        // 3. Hide any reordering/management controls
        const manageBtn = document.getElementById("manage-lists-btn");
        if (manageBtn) manageBtn.style.display = "none";
    } else {
        // Standard owner adjustments
        const pageTitle = document.querySelector("h1");
        if (pageTitle) pageTitle.textContent = "My Lists";

        const createSection = document.querySelector(".create-list-section");
        if (createSection) createSection.style.display = "block";
    }

    const backToProfileBtn = document.getElementById("back-to-profile-btn");
    if (backToProfileBtn) {
        backToProfileBtn.removeAttribute("onclick");
        backToProfileBtn.onclick = () => (window.location.href = `profile.html?id=${listOwnerId}`);
    }

    const createSection = document.querySelector(".create-list-section");
    const pageTitle = document.querySelector("h1");
    const manageListsBtn = document.getElementById("manage-lists-btn");
    const saveListsBtn = document.getElementById("save-lists-order-btn");

    if (isViewerOwner) {
        pageTitle.textContent = "My Lists";
        if (createSection) createSection.style.display = "block";
        manageListsBtn.style.display = "inline-block";
        document.getElementById("create-list-btn").onclick = () => createList(currentUserId);
    } else {
        if (createSection) createSection.style.display = "none";
        manageListsBtn.style.display = "none";

        const { data: profile } = await supabaseClient
            .from("profiles")
            .select("display_name")
            .eq("id", listOwnerId)
            .single();
        pageTitle.textContent = profile ? `${profile.display_name}'s Lists` : "Lists";

        const navActions = document.querySelector(".nav-actions");
        if (navActions && !document.getElementById("context-profile-btn")) {
            const contextBtn = document.createElement("button");
            contextBtn.id = "context-profile-btn";
            contextBtn.type = "button";
            contextBtn.className = "secondary-btn context-profile-btn";
            contextBtn.textContent = profile
                ? `← ${profile.display_name}'s Profile`
                : "← Back to Profile";
            contextBtn.onclick = () => (window.location.href = `profile.html?id=${listOwnerId}`);
            navActions.prepend(contextBtn);
        }
    }

    const { data: customImgs } = await supabaseClient
        .from("custom_imgs")
        .select("*")
        .eq("user_id", listOwnerId);
    if (customImgs) {
        customImgs.forEach((img) => customImgsMap.set(`${img.media_type}_${img.media_id}`, img));
    }

    // Reorder Button Logic
    manageListsBtn.onclick = () => {
        if (currentListTab === "generated") return;
        isManagingLists = true;
        syncListsReorderControls();
        renderFilteredLists();
    };

    saveListsBtn.onclick = async () => {
        saveListsBtn.textContent = "Saving...";
        saveListsBtn.disabled = true;
        try {
            await saveListsOrder();
            isManagingLists = false;
            syncListsReorderControls();
            renderFilteredLists();
        } catch (err) {
            alert(`Error saving order: ${err.message}`);
        } finally {
            saveListsBtn.textContent = "Save Order";
            saveListsBtn.disabled = false;
        }
    };

    await fetchUserLists(listOwnerId, currentUserId);
}

// ----------------------------------------
// Data Fetching
// ----------------------------------------
async function fetchUserLists(userId, currentUserId) {
    const container = document.getElementById("lists-container");

    try {
        const { data: ownedLists, error: ownedError } = await supabaseClient
            .from("media_lists")
            .select(
                "*, list_items(media_id, media_type, added_at, tier_rank, custom_image_url, media_title)",
            )
            .eq("user_id", listOwnerId);

        const { data: collabRecords, error: collabError } = await supabaseClient
            .from("list_collaborators")
            .select(
                "list_id, media_lists(*, list_items(media_id, media_type, added_at, tier_rank, custom_image_url, media_title))",
            )
            .eq("user_id", userId);

        if (ownedError || collabError) throw ownedError || collabError;

        let visitorCollabs = new Set();
        if (!isViewerOwner && currentUserId) {
            const { data: vc } = await supabaseClient
                .from("list_collaborators")
                .select("list_id")
                .eq("user_id", currentUserId);
            if (vc) visitorCollabs = new Set(vc.map((c) => c.list_id));
        }

        // Delegate to pure logic function
        allFetchedLists = processFetchedLists(
            ownedLists,
            collabRecords,
            listOwnerId,
            currentUserId,
            visitorCollabs,
            isViewerOwner,
        );

        if (isViewerOwner) {
            await fetchGeneratedLists(listOwnerId);
        } else {
            generatedLists = [];
            generatedListsError = false;
        }

        await applyListFilter(currentListTab, { showLoader: false });
    } catch (err) {
        console.error("Critical Fetch Error:", err);
        container.innerHTML =
            "<p class='meta lists-message is-error'>Error loading lists. Permission denied.</p>";
    }
}

async function fetchGeneratedLists(userId) {
    try {
        const { data, error } = await supabaseClient
            .from("generated_lists")
            .select(
                "id, user_id, list_key, name, description, generated_at, generated_list_items(media_id, media_type, is_anime, media_title, image_url, season_number, season_name, season_air_date, is_returning, profile_rank, rank, added_at)",
            )
            .eq("user_id", userId)
            .order("generated_at", { ascending: false });

        if (error) throw error;

        generatedLists = (data || []).map((list) => ({
            ...list,
            generated_list_items: list.generated_list_items || [],
        }));
        generatedListsError = false;
    } catch (error) {
        console.warn("Unable to load generated lists:", error);
        generatedLists = [];
        generatedListsError = true;
    }
}

function syncListsReorderControls() {
    const manageListsBtn = document.getElementById("manage-lists-btn");
    const saveListsBtn = document.getElementById("save-lists-order-btn");
    const reorderActions = document.querySelector(".lists-reorder-actions");
    if (!manageListsBtn || !saveListsBtn) return;

    const shouldHide = !isViewerOwner || currentListTab === "generated";
    if (reorderActions) reorderActions.style.display = shouldHide ? "none" : "flex";

    if (shouldHide) {
        manageListsBtn.style.display = "none";
        saveListsBtn.style.display = "none";
        return;
    }

    manageListsBtn.style.display = isManagingLists ? "none" : "inline-block";
    saveListsBtn.style.display = isManagingLists ? "inline-block" : "none";
}

// ----------------------------------------
// State Management & Filtering
// ----------------------------------------
async function applyListFilter(category, { showLoader = true } = {}) {
    currentListTab = category;

    if (category === "generated" && isManagingLists) {
        isManagingLists = false;
        if (listsSortableInstance) {
            listsSortableInstance.destroy();
            listsSortableInstance = null;
        }
    }

    // Update Tab UI
    document.querySelectorAll("#lists-filter-nav .filter-btn").forEach((btn) => {
        const isActive = btn.dataset.listFilter === category;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
    });

    syncListsReorderControls();

    const container = document.getElementById("lists-container");
    const message = LIST_TAB_MESSAGES[category] || "Gathering your lists...";

    if (!showLoader) {
        await renderFilteredLists(() => true);
        return;
    }

    await withSectionLoader({
        loader: listsSectionLoader,
        hide: [container],
        message,
        task: async (isCurrent) => {
            await renderFilteredLists(isCurrent);
        },
    });
}

// Window level filter function to handle tab clicks
window.filterLists = async (category) => {
    await applyListFilter(category, { showLoader: true });
};

// ----------------------------------------
// UI Rendering
// ----------------------------------------
const PREVIEW_FETCH_TIMEOUT_MS = 8000;

async function fetchPreviewJson(url) {
    const response = await fetch(url, {
        signal: AbortSignal.timeout(PREVIEW_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Preview fetch failed: ${response.status}`);
    return response.json();
}

async function resolvePreviewPoster(item) {
    let posterUrl = FALLBACK_IMG;
    try {
        if (item.media_type === "book") {
            const res = await fetchPreviewJson(
                `https://openlibrary.org${normalizeOpenLibraryId(item.media_id)}.json`,
            );
            if (res.covers)
                posterUrl = `https://covers.openlibrary.org/b/id/${res.covers[0]}-S.jpg`;
        } else if (item.media_type === "youtube") {
            const res = await fetchPreviewJson(
                `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${item.media_id}`)}&format=json`,
            );
            if (res.thumbnail_url) posterUrl = res.thumbnail_url;
        } else if (item.media_type === "album") {
            const decodedId = decodeURIComponent(item.media_id);
            const [artist, albumName] = decodedId.split("|||");
            const res = await fetchPreviewJson(
                `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(albumName)}`,
            );
            if (res.album?.image?.[3]["#text"]) posterUrl = res.album.image[3]["#text"];
        } else if (item.media_type === "movie" || item.media_type === "tv") {
            const res = await fetchPreviewJson(
                `${PROXY_URL}/api/tmdb/${item.media_type}/${item.media_id}`,
            );
            if (res.poster_path) posterUrl = `https://image.tmdb.org/t/p/w185${res.poster_path}`;
        } else if (
            ["character", "author", "artist"].includes(item.media_type) ||
            (item.media_type === "person" && !/^\d+$/.test(item.media_id))
        ) {
            posterUrl = item.custom_image_url || FALLBACK_IMG;
        }
    } catch (e) {
        console.warn("Poster fetch failed", e);
    }

    const customArt = customImgsMap.get(`${item.media_type}_${String(item.media_id)}`);
    if (customArt && customArt.custom_poster) {
        posterUrl = customArt.custom_poster;
    }
    return posterUrl;
}

// Cache successful preview poster lookups so repeated renders do not refetch them.
const previewPosterCache = new Map();
function loadPreviewPoster(item) {
    const key = `${item.media_type}_${String(item.media_id)}`;
    if (!previewPosterCache.has(key)) {
        const pending = resolvePreviewPoster(item).then((posterUrl) => {
            // Do not cache failures, so the next render can retry them.
            if (!posterUrl || posterUrl === FALLBACK_IMG) {
                previewPosterCache.delete(key);
            }
            return posterUrl;
        });
        previewPosterCache.set(key, pending);
    }
    return previewPosterCache.get(key);
}

async function renderFilteredLists(isCurrent = () => true) {
    const container = document.getElementById("lists-container");

    if (!isCurrent()) return;

    if (listsSortableInstance) {
        listsSortableInstance.destroy();
        listsSortableInstance = null;
    }

    if (currentListTab === "generated") {
        renderGeneratedLists(container, isCurrent);
        return;
    }

    // Delegate to pure logic function
    const filtered = filterListsByCategory(allFetchedLists, currentListTab, listOwnerId);

    if (filtered.length === 0) {
        if (isCurrent()) {
            container.innerHTML =
                "<p class='meta lists-message'>No lists found in this category.</p>";
        }
        return;
    }

    if (!isCurrent()) return;
    container.innerHTML = "";

    filtered.forEach((list) => {
        if (!isCurrent()) return;
        const isShared = list.user_id !== listOwnerId;
        const firstItems = (list.list_items || [])
            .sort((a, b) => new Date(a.added_at) - new Date(b.added_at))
            .slice(0, 3);

        const listCard = document.createElement("div");
        listCard.className = `list-card${isManagingLists ? " managing" : ""}`;
        listCard.setAttribute("data-list-id", list.id);

        const listHref = `list-details.html?id=${encodeURIComponent(list.id)}&context=${encodeURIComponent(listOwnerId)}`;
        const itemCount = list.list_items?.length || 0;

        if (isManagingLists) {
            listCard.setAttribute("aria-label", `${list.name}, ${itemCount} items`);
        } else {
            listCard.onclick = () => {
                window.location.href = listHref;
            };
            listCard.tabIndex = 0;
            listCard.setAttribute("role", "link");
            listCard.setAttribute("aria-label", `${list.name}, ${itemCount} items`);
            listCard.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    window.location.href = listHref;
                }
            });
        }

        let postersHtml = '<div class="list-poster-preview">';
        firstItems.forEach((item) => {
            postersHtml += `<img src="${FALLBACK_IMG}" class="preview-poster is-missing" loading="lazy" decoding="async" alt="" data-type="${escapeHtml(item.media_type)}">`;
        });
        postersHtml += "</div>";

        const sharedBadge = isShared ? '<span class="collab-badge is-shared">Shared</span>' : "";
        const privateBadge = !list.is_public
            ? '<span class="collab-badge is-private">Private</span>'
            : "";
        const tierBadge = list.is_tiered
            ? '<span class="collab-badge is-tiered">Tiered</span>'
            : "";

        listCard.innerHTML = `
            ${postersHtml}
            <div class="list-card-content">
                <div class="list-card-top">
                    <h3 class="list-card-title">${escapeHtml(list.name)}</h3>
                    <div class="list-card-badges">
                        ${privateBadge}${sharedBadge}${tierBadge}
                    </div>
                </div>
                <p class="list-card-count">${itemCount} items</p>
            </div>
        `;
        if (!isCurrent()) return;
        container.appendChild(listCard);

        // Fill in posters after the cards are visible.
        const previewImages = listCard.querySelectorAll(".preview-poster");
        firstItems.forEach((item, index) => {
            const image = previewImages[index];
            if (!image) return;
            loadPreviewPoster(item).then((posterUrl) => {
                if (!posterUrl || posterUrl === FALLBACK_IMG || !image.isConnected) return;
                image.src = posterUrl;
                image.classList.remove("is-missing");
            });
        });
    });

    if (isCurrent() && isViewerOwner && isManagingLists && typeof window.Sortable !== "undefined") {
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        listsSortableInstance = new window.Sortable(container, {
            animation: reduceMotion ? 0 : 150,
            ghostClass: "sortable-ghost",
        });
    }
}

function renderGeneratedLists(container, isCurrent = () => true) {
    if (!isCurrent()) return;

    if (generatedListsError) {
        container.innerHTML =
            "<p class='meta lists-message is-error'>Unable to load generated lists right now.</p>";
        return;
    }

    if (generatedLists.length === 0) {
        container.innerHTML =
            "<p class='meta lists-message'>No generated lists yet. They update automatically.</p>";
        return;
    }

    container.innerHTML = "";

    generatedLists.forEach((list) => {
        const definition = getGeneratedListDefinition(list.list_key);
        const name = list.name || definition?.name || "Generated List";
        const itemCount = getGeneratedListCount(list);
        const listHref = `list-details.html?generated=${encodeURIComponent(list.list_key)}`;
        const previewItems = getGeneratedPreviewItems(list, 3);

        const listCard = document.createElement("div");
        listCard.className = "list-card generated-list-card";
        listCard.setAttribute("data-generated-key", list.list_key);
        listCard.tabIndex = 0;
        listCard.setAttribute("role", "link");
        listCard.setAttribute(
            "aria-label",
            `${name}, ${itemCount} ${itemCount === 1 ? "item" : "items"}`,
        );

        const openList = () => {
            window.location.href = listHref;
        };
        listCard.onclick = openList;
        listCard.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                openList();
            }
        });

        let postersHtml = '<div class="list-poster-preview">';
        if (previewItems.length === 0) {
            postersHtml += '<span class="generated-preview-empty">No new seasons yet</span>';
        } else {
            previewItems.forEach((item) => {
                const customArt = customImgsMap.get(`tv_${String(item.media_id)}`);
                const posterUrl = customArt?.custom_poster || item.image_url || FALLBACK_IMG;
                const missingClass = posterUrl === FALLBACK_IMG ? " is-missing" : "";
                postersHtml += `<img src="${escapeHtml(posterUrl)}" class="preview-poster${missingClass}" loading="lazy" decoding="async" alt="" data-type="tv">`;
            });
        }
        postersHtml += "</div>";

        listCard.innerHTML = `
            ${postersHtml}
            <div class="list-card-content">
                <div class="list-card-top">
                    <h3 class="list-card-title">${escapeHtml(name)}</h3>
                    <div class="list-card-badges">
                        <span class="collab-badge is-private">Private</span>
                        <span class="collab-badge is-generated">Generated</span>
                    </div>
                </div>
                <p class="list-card-count">${itemCount} ${itemCount === 1 ? "item" : "items"}</p>
            </div>
        `;

        if (!isCurrent()) return;
        container.appendChild(listCard);
    });
}

// ----------------------------------------
// CRUD Operations & Integrations
// ----------------------------------------
async function createList(userId) {
    const nameInput = document.getElementById("list-name-input");
    const name = nameInput.value.trim();
    const isTiered = document.getElementById("create-tiered-toggle").checked;

    if (!name) return alert("Please enter a list name.");

    const { error } = await supabaseClient.from("media_lists").insert({
        user_id: userId,
        name,
        is_tiered: isTiered,
        is_ranked: isTiered, // Inherently true for tiered lists
    });

    if (error) {
        alert(`Error creating list: ${error.message}`);
    } else {
        nameInput.value = "";
        document.getElementById("create-tiered-toggle").checked = false;
        // Switch to the correct tab to show the new list
        currentListTab = isTiered ? "tier" : "owned";
        fetchUserLists(userId, userId);
    }
}

async function saveListsOrder() {
    const container = document.getElementById("lists-container");
    const cards = container.querySelectorAll(".list-card");

    const updates = [];
    cards.forEach((card, index) => {
        const listId = card.getAttribute("data-list-id");
        const rank = index + 1;

        // Update the global state so tab switching doesn't reset it
        const listRef = allFetchedLists.find((l) => l.id === listId);
        if (listRef) listRef.sort_rank = rank;

        updates.push({ id: listId, sort_rank: rank });
    });

    for (const u of updates) {
        const { error } = await supabaseClient
            .from("media_lists")
            .update({ sort_rank: u.sort_rank })
            .eq("id", u.id);
        if (error) throw new Error(error.message);
    }
}

// ----------------------------------------
// Event Delegation
// ----------------------------------------
document.querySelectorAll("[data-list-filter]").forEach((button) => {
    button.addEventListener("click", () => window.filterLists(button.dataset.listFilter));
});

async function initLists() {
    try {
        await loadLists();
        if (!listOwnerId) return;
        listsLoader.stop();
        listsContent.hidden = false;
        listsContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("Lists init error:", err);
        listsLoader.showMessage("Unable to load your lists. Refresh the page to try again.");
    }
}

// Broken posters fall back to the themed gradient behind the image.
document.getElementById("lists-container")?.addEventListener(
    "error",
    (event) => {
        const img = event.target;
        if (!(img instanceof HTMLImageElement) || !img.classList.contains("preview-poster")) return;
        if (img.dataset.fallbackApplied === "true") return;
        img.dataset.fallbackApplied = "true";
        img.classList.add("is-missing");
        img.src = FALLBACK_IMG;
    },
    true,
);

initLists();
