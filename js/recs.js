// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { debounce } from "./core/utils.js";
import {
    getUniversalId,
    validateVibeInput,
    evaluateStreamingAvailability,
    buildRecommendationPayload,
    buildPickerOptions,
    togglePick,
    countPicks,
    formatMatchedFeatures,
    sortRecommendationsBySimilarity,
    selectRecommendationsForDisplay,
    buildRecommendationSections,
    getProfileStreamingServices,
    normalizePick,
    MAX_PICKS_PER_TITLE,
    PICK_MATCH_SLOTS,
    DISPLAY_LIMIT,
    SECTION_DISPLAY_LIMIT,
    SEARCH_MODE_EACH,
    SEARCH_MODE_BLEND,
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
const featurePicks = {};
const favoriteMetaCache = new Map();
let searchMode = SEARCH_MODE_EACH;
let isGenerating = false;

// Picker state
let pickerOpen = false;
let pickerLoading = false;
let pickerCloseTimer = null;
let pickerCloseHandler = null;
let pickerRequestSeq = 0;
let pickerLastFocus = null;
let backgroundLocked = false;
let previousBodyOverflow = "";
let previousBodyPaddingRight = "";

const PICKER_CLOSE_FALLBACK_MS = 320;
const MODE_HINTS = {
    [SEARCH_MODE_EACH]: "Each title gets its own search and its own section of results.",
    [SEARCH_MODE_BLEND]: "One shared search blends all titles together.",
};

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
const appHeader = document.querySelector("app-header");
const tuningBlock = document.getElementById("taste-tuning");
const modeGroup = document.getElementById("rec-mode-group");
const modeInputs = Array.from(document.querySelectorAll('input[name="rec-mode"]'));
const modeHint = document.getElementById("rec-mode-hint");
const openPickerBtn = document.getElementById("open-picker-btn");
const pickerBtnLabel = document.getElementById("picker-btn-label");
const pickerSummary = document.getElementById("picker-summary");
const pickerOverlay = document.getElementById("picker-overlay");
const pickerSheet = document.getElementById("picker-sheet");
const pickerBody = document.getElementById("picker-body");
const pickerCloseBtn = document.getElementById("picker-close-btn");
const pickerClearBtn = document.getElementById("picker-clear-btn");
const pickerDoneBtn = document.getElementById("picker-done-btn");
const pickerLive = document.getElementById("picker-live");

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

function setInert(element, value) {
    if (!element) return;
    if (value) element.setAttribute("inert", "");
    else element.removeAttribute("inert");
}

// ----------------------------------------
// Initialization
// ----------------------------------------
async function loadUserStreamingServices(user) {
    userStreamingServices.length = 0;
    if (!user) return;

    try {
        const { data: profile, error } = await supabaseClient
            .from("profiles")
            .select("services")
            .eq("id", user.id)
            .single();

        if (error) throw error;
        userStreamingServices.push(...getProfileStreamingServices(profile));
    } catch (error) {
        console.warn("Could not load streaming services:", error);
    }
}

async function initRecs() {
    try {
        configData = await loadConfig();
        PROXY_URL = configData.proxy_url;
        supabaseClient = await getSupabaseClient();
        await customElements.whenDefined("app-header");
        const header = document.querySelector("app-header");
        const user = header ? await header.initializeAuth(supabaseClient) : null;
        await loadUserStreamingServices(user);

        setupLiveSearch();
        setupTuningControls();
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("[E] Could not load config.json:", err);
        pageLoader.showMessage(
            "Unable to prepare recommendations. Refresh the page to try again.",
        );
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
                    const year = item.release_date
                        ? ` (${item.release_date.split("-")[0]})`
                        : "";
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

function removeInputAt(index) {
    const removed = favoriteInputs[index];
    if (!removed) return;

    favoriteInputs.splice(index, 1);
    delete featurePicks[String(removed.universalId)];
    renderTags();
}

window.removeInput = function (index) {
    removeInputAt(index);
};

function renderTags() {
    if (favoriteInputs.length === 0) {
        tagsContainer.innerHTML = "";
        tagsContainer.appendChild(emptyMsg);
        emptyMsg.style.display = "block";
        generateBtn.disabled = true;
        syncTuningUi();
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

    generateBtn.disabled = isGenerating;
    syncTuningUi();
}

// ----------------------------------------
// Search Tuning (Modes + Liked Picks)
// ----------------------------------------
function syncModeUi() {
    const selected = modeInputs.find((input) => input.checked);
    searchMode = selected?.value === SEARCH_MODE_BLEND ? SEARCH_MODE_BLEND : SEARCH_MODE_EACH;
    modeHint.textContent = MODE_HINTS[searchMode];
}

function setGenerating(value) {
    isGenerating = value;
    generateBtn.disabled = value || favoriteInputs.length === 0;
    openPickerBtn.disabled = value;
}

function syncClearButton() {
    pickerClearBtn.disabled = pickerLoading || countPicks(featurePicks) === 0;
}

function syncTuningUi() {
    const count = favoriteInputs.length;
    tuningBlock.hidden = count === 0;
    modeGroup.hidden = count < 2;
    openPickerBtn.disabled = isGenerating;

    const total = countPicks(featurePicks);
    pickerBtnLabel.textContent =
        total > 0 ? `Edit liked picks (${total})` : "Choose what you liked";

    if (total === 0) {
        pickerSummary.hidden = true;
        pickerSummary.textContent = "";
    } else {
        const pickedTitles = favoriteInputs.filter(
            (favorite) => (featurePicks[String(favorite.universalId)] || []).length > 0,
        );
        const seen = new Set();
        const picks = [];

        for (const favorite of favoriteInputs) {
            for (const pick of featurePicks[String(favorite.universalId)] || []) {
                const key = normalizePick(pick);
                if (seen.has(key)) continue;
                seen.add(key);
                picks.push(pick);
            }
        }

        const shown = picks.slice(0, 4).join(", ");
        const more = picks.length > 4 ? ` +${picks.length - 4} more` : "";
        pickerSummary.textContent = `${total} ${
            total === 1 ? "pick" : "picks"
        } across ${pickedTitles.length} ${
            pickedTitles.length === 1 ? "title" : "titles"
        }: ${shown}${more}. Picks favor close matches; Similarity stays the raw score.`;
        pickerSummary.hidden = false;
    }

    syncClearButton();
}

function formatTypeLabel(type) {
    if (type === "tv") return "TV";
    if (type === "movie") return "Movie";
    if (type === "book") return "Book";
    return type || "";
}

async function fetchFavoriteMetadata(ids) {
    const { data, error } = await supabaseClient
        .from("global_movies")
        .select("tmdb_id, tags, overview")
        .in("tmdb_id", ids);

    if (error) throw new Error(error.message || "Could not load title details.");

    const rows = new Map();
    for (const row of data || []) {
        if (!row || row.tmdb_id === undefined || row.tmdb_id === null) continue;

        rows.set(String(row.tmdb_id), {
            tags: Array.isArray(row.tags) ? row.tags.join(", ") : String(row.tags ?? ""),
            overview: typeof row.overview === "string" ? row.overview : "",
        });
    }
    return rows;
}

async function ensureFavoriteMetadata() {
    const missing = favoriteInputs.filter(
        (favorite) => !favoriteMetaCache.has(String(favorite.universalId)),
    );
    if (missing.length === 0) return;

    const rows = await fetchFavoriteMetadata(missing.map((favorite) => favorite.universalId));
    for (const favorite of missing) {
        const key = String(favorite.universalId);
        favoriteMetaCache.set(key, rows.get(key) || null);
    }
}

function renderChipGroup(label, items, favoriteKey, selectedKeys, atLimit) {
    if (items.length === 0) return "";

    const chips = items
        .map((item) => {
            const isSelected = selectedKeys.has(normalizePick(item));
            const disabled = atLimit && !isSelected;
            return `<button type="button" class="pick-chip${
                isSelected ? " is-selected" : ""
            }" data-favorite-key="${escapeHtml(favoriteKey)}" data-feature="${escapeHtml(
                item,
            )}" aria-pressed="${isSelected ? "true" : "false"}"${
                disabled ? " disabled" : ""
            }><span class="pick-chip-mark" aria-hidden="true">✓</span><span>${escapeHtml(
                item,
            )}</span></button>`;
        })
        .join("");

    return `<div class="picker-group"><h3 class="picker-group-label">${label}</h3><div class="picker-chips">${chips}</div></div>`;
}

function buildPickerCardHtml(favorite) {
    const key = String(favorite.universalId);
    const meta = favoriteMetaCache.get(key) || null;
    const options = buildPickerOptions(meta?.tags, meta?.overview);
    const picks = featurePicks[key] || [];
    const selectedKeys = new Set(picks.map(normalizePick));
    const atLimit = picks.length >= MAX_PICKS_PER_TITLE;

    const tagHtml = renderChipGroup("Tags", options.tags, key, selectedKeys, atLimit);
    const wordHtml = renderChipGroup(
        "Description words",
        options.words,
        key,
        selectedKeys,
        atLimit,
    );
    const hasOptions = Boolean(tagHtml || wordHtml);

    return `
        <article class="picker-card" data-picker-card="${escapeHtml(key)}">
            <header class="picker-card-header">
                <div class="picker-card-heading">
                    <h3 class="picker-card-title">${escapeHtml(favorite.title)}</h3>
                    <span class="picker-card-type">${escapeHtml(
                        formatTypeLabel(favorite.type),
                    )}</span>
                </div>
                <span class="picker-card-count${atLimit ? " is-full" : ""}">${
                    picks.length
                }/${MAX_PICKS_PER_TITLE} picked</span>
            </header>
            <p class="picker-limit-note"${atLimit ? "" : " hidden"}>Limit reached. Remove a pick to choose another.</p>
            ${
                hasOptions
                    ? `${tagHtml}${wordHtml}`
                    : '<p class="picker-card-empty">No tags or description words are ready for this title yet.</p>'
            }
        </article>
    `;
}

function renderPickerLoading() {
    pickerLoading = true;
    pickerBody.setAttribute("aria-busy", "true");
    pickerBody.innerHTML = '<p class="picker-state" role="status">Loading tags and words...</p>';
    syncClearButton();
}

function renderPickerError() {
    pickerLoading = false;
    pickerBody.setAttribute("aria-busy", "false");
    pickerBody.innerHTML = `
        <div class="picker-state picker-error">
            <p>Could not load tags and words right now.</p>
            <button type="button" class="secondary-btn picker-retry-btn" data-picker-retry>Try again</button>
        </div>
    `;
    syncClearButton();
}

function renderPickerCards() {
    pickerLoading = false;
    pickerBody.setAttribute("aria-busy", "false");

    if (favoriteInputs.length === 0) {
        pickerBody.innerHTML = '<p class="picker-state">Add a title first.</p>';
    } else {
        pickerBody.innerHTML = favoriteInputs.map(buildPickerCardHtml).join("");
    }
    syncClearButton();
}

async function loadPickerContent() {
    const requestId = ++pickerRequestSeq;
    renderPickerLoading();

    try {
        await ensureFavoriteMetadata();
        if (!pickerOpen || requestId !== pickerRequestSeq) return;
        renderPickerCards();
    } catch (error) {
        console.error("Could not load title details for picker:", error);
        if (!pickerOpen || requestId !== pickerRequestSeq) return;
        renderPickerError();
    }
}

function setBackgroundLocked(locked) {
    if (locked === backgroundLocked) return;
    backgroundLocked = locked;

    if (locked) {
        previousBodyOverflow = document.body.style.overflow;
        previousBodyPaddingRight = document.body.style.paddingRight;
        const scrollbarGap = window.innerWidth - document.documentElement.clientWidth;
        const currentPaddingRight =
            parseFloat(window.getComputedStyle(document.body).paddingRight) || 0;

        document.body.style.overflow = "hidden";
        if (scrollbarGap > 0) {
            document.body.style.paddingRight = `${currentPaddingRight + scrollbarGap}px`;
        }
        setInert(pageContent, true);
        setInert(appHeader, true);
        return;
    }

    document.body.style.overflow = previousBodyOverflow;
    document.body.style.paddingRight = previousBodyPaddingRight;
    setInert(pageContent, false);
    setInert(appHeader, false);
}

function clearPendingPickerClose() {
    if (pickerCloseTimer) {
        clearTimeout(pickerCloseTimer);
        pickerCloseTimer = null;
    }
    if (pickerCloseHandler) {
        pickerSheet.removeEventListener("transitionend", pickerCloseHandler);
        pickerCloseHandler = null;
    }
}

function finishClosePicker() {
    clearPendingPickerClose();
    if (pickerOpen) return;

    pickerOverlay.hidden = true;
    setBackgroundLocked(false);

    const target =
        pickerLastFocus && document.contains(pickerLastFocus) ? pickerLastFocus : openPickerBtn;
    pickerLastFocus = null;
    if (target && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
    }
}

function openPicker() {
    if (isGenerating || pickerOpen) return;

    clearPendingPickerClose();
    pickerOpen = true;
    pickerRequestSeq += 1;
    pickerLastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    pickerOverlay.hidden = false;
    setBackgroundLocked(true);
    pickerSheet.focus({ preventScroll: true });

    if (prefersReducedMotion()) {
        pickerOverlay.classList.add("is-open");
    } else {
        requestAnimationFrame(() => {
            if (pickerOpen) pickerOverlay.classList.add("is-open");
        });
    }

    const allCached = favoriteInputs.every((favorite) =>
        favoriteMetaCache.has(String(favorite.universalId)),
    );
    if (allCached) renderPickerCards();
    else loadPickerContent();
}

function closePicker() {
    if (!pickerOpen) return;

    pickerOpen = false;
    pickerOverlay.classList.remove("is-open");

    if (prefersReducedMotion()) {
        finishClosePicker();
        return;
    }

    clearPendingPickerClose();

    const onTransitionEnd = (event) => {
        if (event.target !== pickerSheet || event.propertyName !== "transform") return;
        finishClosePicker();
    };

    pickerCloseHandler = onTransitionEnd;
    pickerSheet.addEventListener("transitionend", onTransitionEnd);
    pickerCloseTimer = setTimeout(finishClosePicker, PICKER_CLOSE_FALLBACK_MS);
}

function syncPickerCard(favoriteKey) {
    const picks = featurePicks[favoriteKey] || [];
    const selectedKeys = new Set(picks.map(normalizePick));
    const atLimit = picks.length >= MAX_PICKS_PER_TITLE;
    const card = Array.from(pickerBody.querySelectorAll(".picker-card")).find(
        (element) => element.dataset.pickerCard === favoriteKey,
    );
    if (!card) return;

    card.querySelectorAll(".pick-chip").forEach((chip) => {
        const isSelected = selectedKeys.has(normalizePick(chip.dataset.feature));
        chip.classList.toggle("is-selected", isSelected);
        chip.setAttribute("aria-pressed", isSelected ? "true" : "false");
        chip.disabled = atLimit && !isSelected;
    });

    const countEl = card.querySelector(".picker-card-count");
    if (countEl) {
        countEl.textContent = `${picks.length}/${MAX_PICKS_PER_TITLE} picked`;
        countEl.classList.toggle("is-full", atLimit);
    }

    const limitNote = card.querySelector(".picker-limit-note");
    if (limitNote) limitNote.hidden = !atLimit;
}

function handlePickerBodyClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.closest("[data-picker-retry]")) {
        if (!pickerLoading) loadPickerContent();
        return;
    }

    const chip = target.closest(".pick-chip");
    if (!chip || chip.disabled) return;

    const favoriteKey = chip.dataset.favoriteKey;
    const feature = chip.dataset.feature;
    if (!favoriteKey || !feature) return;

    const favorite = favoriteInputs.find(
        (item) => String(item.universalId) === favoriteKey,
    );
    const title = favorite?.title || "this title";
    const current = featurePicks[favoriteKey] || [];
    const wasSelected = current.some((pick) => normalizePick(pick) === normalizePick(feature));
    const next = togglePick(current, feature, MAX_PICKS_PER_TITLE);

    if (next.length === current.length && !wasSelected) return;

    if (next.length === 0) delete featurePicks[favoriteKey];
    else featurePicks[favoriteKey] = next;

    syncPickerCard(favoriteKey);
    syncTuningUi();

    pickerLive.textContent = wasSelected
        ? `${feature} removed from ${title}. ${next.length} of ${MAX_PICKS_PER_TITLE} picks.`
        : `${feature} added to ${title}. ${next.length} of ${MAX_PICKS_PER_TITLE} picks.`;
}

function clearAllPicks() {
    if (pickerLoading || countPicks(featurePicks) === 0) return;

    for (const favorite of favoriteInputs) {
        delete featurePicks[String(favorite.universalId)];
    }

    for (const favorite of favoriteInputs) {
        syncPickerCard(String(favorite.universalId));
    }
    syncTuningUi();
    pickerLive.textContent = "All picks cleared.";
    pickerDoneBtn.focus({ preventScroll: true });
}

function getPickerFocusableElements() {
    return Array.from(
        pickerSheet.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
    ).filter((element) => element instanceof HTMLElement && element.offsetParent !== null);
}

function handleGlobalKeydown(event) {
    if (!pickerOpen) return;

    if (event.key === "Escape") {
        event.preventDefault();
        closePicker();
        return;
    }

    if (event.key !== "Tab") return;

    const focusable = getPickerFocusableElements();
    if (focusable.length === 0) {
        event.preventDefault();
        pickerSheet.focus({ preventScroll: true });
        return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
        if (active === first || active === pickerSheet || !pickerSheet.contains(active)) {
            event.preventDefault();
            last.focus();
        }
        return;
    }

    if (active === last || !pickerSheet.contains(active)) {
        event.preventDefault();
        first.focus();
    }
}

function setupTuningControls() {
    modeInputs.forEach((input) => {
        input.addEventListener("change", () => {
            if (input.checked) syncModeUi();
        });
    });

    openPickerBtn.addEventListener("click", openPicker);
    pickerCloseBtn.addEventListener("click", closePicker);
    pickerDoneBtn.addEventListener("click", closePicker);
    pickerClearBtn.addEventListener("click", clearAllPicks);
    pickerBody.addEventListener("click", handlePickerBodyClick);
    pickerOverlay.addEventListener("click", (event) => {
        if (
            event.target === pickerOverlay ||
            (event.target instanceof Element && event.target.closest("[data-picker-close]"))
        ) {
            closePicker();
        }
    });
    document.addEventListener("keydown", handleGlobalKeydown);

    syncModeUi();
    syncTuningUi();
}

// ----------------------------------------
// Edge Function Controller
// ----------------------------------------
generateBtn.addEventListener("click", async () => {
    if (!configData || isGenerating || favoriteInputs.length === 0) return;

    const checkboxes = document.querySelectorAll(
        ".output-checkbox:not(.output-checkbox-services) input:checked",
    );
    const desiredOutputs = Array.from(checkboxes).map((cb) => cb.value);

    if (desiredOutputs.length === 0) {
        return alert("Please select at least one target media type.");
    }

    setGenerating(true);
    generateBtn.textContent = "Calculating Vibe...";
    setStatus();
    resultsGrid.innerHTML = "";
    resultsHeader.style.display = "none";
    generateLoader.start("Crafting your recommendations...");

    try {
        const payload = buildRecommendationPayload(
            favoriteInputs,
            desiredOutputs,
            favoriteInputs.length >= 2 ? searchMode : SEARCH_MODE_BLEND,
            featurePicks,
        );
        console.log("[I] Sending recommendation request...", payload);

        const response = await fetch(
            `${configData.supabase_url}/functions/v1/get-recommendations`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${configData.supabase_key}`,
                },
                body: JSON.stringify(payload),
            },
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || `Server error: ${response.status}`);
        }

        console.log("[S] Received recommendations!");
        await renderRecommendations(data.recommendations, data.sections, payload.mode);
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
        setGenerating(false);
        generateBtn.textContent = "Generate Recommendations";
    }
});

// ----------------------------------------
// UI Rendering (Outputs)
// ----------------------------------------
async function renderRecommendations(recs, sections, mode) {
    const recList = Array.isArray(recs) ? recs : [];
    const sectionModels = buildRecommendationSections(recList, sections, mode, favoriteInputs);
    const totalSectionRecs = sectionModels.reduce(
        (total, section) => total + section.recs.length,
        0,
    );

    if (recList.length === 0 && totalSectionRecs === 0) {
        setStatus("No recommendations found. Try adding different items!", "warning");
        return;
    }

    const toggle = document.getElementById("services-toggle");
    const wantsStreamingFilter = Boolean(toggle && toggle.checked);
    const filterStreaming = wantsStreamingFilter && userStreamingServices.length > 0;
    const streamingFilterSkipped = wantsStreamingFilter && userStreamingServices.length === 0;
    const hasNamedSections =
        mode === SEARCH_MODE_EACH &&
        sectionModels.some((section) => section.sourceTitle || section.sourceId);
    const sectionLimit = hasNamedSections ? SECTION_DISPLAY_LIMIT : DISPLAY_LIMIT;
    const pickSlots = Math.min(PICK_MATCH_SLOTS, sectionLimit);
    const displayDataCache = new Map();

    const getMatchedCount = (rec) =>
        Array.isArray(rec?.matched_features) ? rec.matched_features.length : 0;

    const loadDisplayData = (rec) => {
        const key = `${rec.media_type ?? ""}_${rec.id}`;
        if (displayDataCache.has(key)) return displayDataCache.get(key);

        const promise = (async () => {
            let posterUrl = null;
            let isAvailable = true;

            if (rec.media_type === "movie" || rec.media_type === "tv") {
                // If availability cannot be checked while the filter is on,
                // hide the card instead of showing an unverified match.
                if (filterStreaming) isAvailable = false;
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

            return {
                rec,
                posterUrl,
                badgeItem: { media_type: rec.media_type, is_anime: rec.is_anime },
                isAvailable,
            };
        })();

        displayDataCache.set(key, promise);
        return promise;
    };

    const renderSections = [];
    const orderedRecs = [];

    for (const section of sectionModels) {
        const sorted = sortRecommendationsBySimilarity(section.recs);
        let selectedRecs;

        if (!filterStreaming) {
            selectedRecs = selectRecommendationsForDisplay(sorted, sectionLimit);
            await Promise.all(selectedRecs.map((rec) => loadDisplayData(rec)));
        } else {
            // Check cards in raw Similarity order until the section is full,
            // then add the best available pick matches for this title.
            const availableRecs = [];
            const availableSet = new Set();

            for (const rec of sorted) {
                if (availableRecs.length >= sectionLimit) break;
                const data = await loadDisplayData(rec);
                if (data.isAvailable && !availableSet.has(rec)) {
                    availableRecs.push(rec);
                    availableSet.add(rec);
                }
            }

            const matchedCandidates = sorted
                .filter((rec) => getMatchedCount(rec) > 0)
                .sort((a, b) => getMatchedCount(b) - getMatchedCount(a));

            let availableMatchCount = availableRecs.filter(
                (rec) => getMatchedCount(rec) > 0,
            ).length;

            for (const rec of matchedCandidates) {
                if (availableMatchCount >= pickSlots) break;
                const data = await loadDisplayData(rec);
                if (data.isAvailable && !availableSet.has(rec)) {
                    availableRecs.push(rec);
                    availableSet.add(rec);
                    if (getMatchedCount(rec) > 0) availableMatchCount++;
                }
            }

            selectedRecs = selectRecommendationsForDisplay(availableRecs, sectionLimit);
        }

        renderSections.push({ ...section, selectedRecs });
        orderedRecs.push(...selectedRecs);
    }

    resultsGrid.innerHTML = "";
    let sectionNumber = 0;

    for (const section of renderSections) {
        const wrapper = document.createElement("section");
        wrapper.className = "rec-section";

        if (section.sourceTitle) {
            const heading = document.createElement("h3");
            heading.className = "rec-section-title";
            heading.id = `rec-section-title-${sectionNumber}`;
            heading.textContent = `Closest to ${section.sourceTitle}`;
            wrapper.setAttribute("aria-labelledby", heading.id);
            wrapper.appendChild(heading);
        }

        if (section.selectedRecs.length === 0) {
            const note = document.createElement("p");
            note.className = "rec-section-note";
            const hasCandidates = section.recs.length > 0;
            note.textContent =
                filterStreaming && hasCandidates
                    ? `No matches on your streaming services for ${
                          section.sourceTitle || "this search"
                      }.`
                    : `No recommendations found for ${section.sourceTitle || "this search"}.`;
            wrapper.appendChild(note);
        } else {
            const grid = document.createElement("div");
            grid.className = "rec-cards-grid";

            for (const rec of section.selectedRecs) {
                const item = await loadDisplayData(rec);
                const card = document.createElement("a");
                card.id = `rec-card-${sectionNumber}-${rec.media_type || "item"}-${rec.id}`;
                card.className = "rec-horizontal-card";
                card.href = `details.html?id=${encodeURIComponent(rec.id)}&type=${encodeURIComponent(
                    rec.media_type,
                )}`;

                const shortOverview = rec.overview
                    ? `${rec.overview.substring(0, 130)}...`
                    : "No overview available.";
                const sourceTitle =
                    !section.sourceTitle && typeof rec.source_title === "string"
                        ? rec.source_title.trim()
                        : "";
                const matchedText = formatMatchedFeatures(rec.matched_features, 3);
                const contextHtml =
                    sourceTitle || matchedText
                        ? `<span class="rec-context">
                    ${
                        sourceTitle
                            ? `<span class="rec-source">Closest to ${escapeHtml(
                                  sourceTitle,
                              )}</span>`
                            : ""
                    }
                    ${
                        matchedText
                            ? `<span class="rec-matched">Matched picks: ${escapeHtml(
                                  matchedText,
                              )}</span>`
                            : ""
                    }
                </span>`
                        : "";

                card.innerHTML = `
            <img class="rec-poster" src="${escapeHtml(item.posterUrl || EMPTY_IMG)}" alt="">
            <span class="rec-info">
                <span class="rec-card-top">
                    <span class="${escapeHtml(
                        getMediaBadgeClass(item.badgeItem),
                    )}">${escapeHtml(getMediaBadgeLabel(item.badgeItem))}</span>
                    <span class="match-score">Similarity: ${escapeHtml(
                        rec.match_percentage,
                    )}%</span>
                </span>
                <span class="rec-title">${escapeHtml(rec.title)}</span>
                ${contextHtml}
                <span class="rec-overview">${escapeHtml(shortOverview)}</span>
            </span>
        `;

                const poster = card.querySelector(".rec-poster");
                if (poster) setPosterFallback(poster);

                grid.appendChild(card);
            }

            wrapper.appendChild(grid);
        }

        resultsGrid.appendChild(wrapper);
        sectionNumber += 1;
    }

    if (orderedRecs.length > 0) {
        console.log(
            "[I] Displayed recommendations (highest Similarity first):",
            renderSections.flatMap((section) =>
                section.selectedRecs.map(
                    (rec) =>
                        `${
                            section.sourceTitle ? `${section.sourceTitle} -> ` : ""
                        }${rec.title}: ${rec.match_percentage}%`,
                ),
            ),
        );

        const hasPicks = countPicks(featurePicks) > 0;
        const hasMatchedFeatureField = orderedRecs.every((rec) =>
            Array.isArray(rec.matched_features),
        );
        const matchedCount = orderedRecs.filter((rec) => getMatchedCount(rec) > 0).length;

        if (hasPicks && hasMatchedFeatureField && matchedCount === 0) {
            setStatus(
                "Your picks did not match these top cards. Try other words or Blended mode.",
                "warning",
            );
        } else if (streamingFilterSkipped) {
            setStatus(
                "Add your streaming services in Settings to use this filter. Showing all matches.",
                "warning",
            );
        }
    } else if (filterStreaming) {
        setStatus(
            "Matches found, but none are on your streaming services. Try unchecking the filter!",
            "warning",
        );
    } else {
        setStatus("No recommendations found. Try adding different items!", "warning");
    }
}

initRecs();
