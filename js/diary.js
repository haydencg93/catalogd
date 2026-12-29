// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import {
    normalizeOpenLibraryId,
    matchesMediaFilter,
    getAnimeClassification,
    classifyTMDBItems,
    getMediaBadgeClass,
    getMediaBadgeLabel,
} from "./core/media.js";
import { filterLogs, sortLogs, calculateStats } from "./logic/diary-logic.js";
import { debounce, withSectionLoader } from "./core/utils.js";
import { createDialog } from "./core/motion.js";

// Load configuration and initialize Supabase client
let PROXY_URL = "";
let supabaseClient = null;

// Global Data & Pagination
let allLogs = [];
let filteredLogs = [];
let currentPage = 1;
const PAGE_SIZE = 10;
let sortOrder = "desc";
let currentType = "all";
let diaryOwnerId = null;
let isViewerOwner = false;
let customImgsMap = new Map();
let currentSortColumn = "date";
const albumTrackCache = {};
let statsUpdateId = 0;
const diaryLoader = document.getElementById("diary-page-loader");
const diaryContent = document.getElementById("diary-content");
const diarySectionLoader = document.getElementById("diary-section-loader");
const diaryStats = document.querySelector(".diary-stats");
const diaryTableWrapper = document.querySelector(".table-wrapper");

const DIARY_TYPE_MESSAGES = {
    all: "Gathering your diary entries...",
    movie: "Gathering your movie logs...",
    tv: "Gathering your TV logs...",
    anime: "Gathering your anime logs...",
    book: "Gathering your book logs...",
    album: "Gathering your music logs...",
    youtube: "Gathering your YouTube logs...",
};

const DIARY_FILTER_MESSAGES = {
    "rating-filter": "Filtering your diary by rating...",
    "year-filter": "Filtering your diary by release year...",
    "liked-filter": "Filtering your diary by likes...",
    "review-filter": "Filtering your diary by reviews...",
    "rewatch-filter": "Filtering your diary by watch history...",
    "tag-filter": "Filtering your diary by tag...",
};

// ----------------------------------------
// Initizalization
// ----------------------------------------
async function initDiary() {
    try {
        const config = await loadConfig();
        supabaseClient = await getSupabaseClient();

        PROXY_URL = config.proxy_url;

        await customElements.whenDefined("app-header");
        await document.querySelector("app-header").initializeAuth(supabaseClient);

        // 1. Identify whose diary to load
        const params = new URLSearchParams(window.location.search);
        const urlId = params.get("id");
        const {
            data: { session },
        } = await supabaseClient.auth.getSession();
        const loggedInUserId = session?.user?.id;

        // Fallback to logged-in user if no ID is in URL
        diaryOwnerId = urlId || loggedInUserId;
        isViewerOwner = diaryOwnerId === loggedInUserId;

        if (!diaryOwnerId) {
            window.location.href = "index.html";
            return;
        }

        // --- FETCH ALL CUSTOM IMAGES FOR THIS DIARY OWNER ---
        const { data: customImgs } = await supabaseClient
            .from("custom_imgs")
            .select("*")
            .eq("user_id", diaryOwnerId);

        if (customImgs) {
            customImgs.forEach((img) => {
                customImgsMap.set(`${img.media_type}_${img.media_id}`, img);
            });
        }

        // 2. UI Adjustments for Networking
        const pageTitle = document.querySelector("h1");
        if (!isViewerOwner) {
            // Fetch owner name for the title
            const { data: profile } = await supabaseClient
                .from("profiles")
                .select("display_name")
                .eq("id", diaryOwnerId)
                .single();

            pageTitle.textContent = profile ? `${profile.display_name}'s Diary` : "Diary";

            // HIDE Action/Tags columns for non-owners (see css/diary.css)
            document.body.classList.add("diary-viewer-mode");

            // --- NEW: Inject the "Back to Profile" Context Button ---
            const navActions = document.querySelector(".nav-actions");
            if (navActions && !document.getElementById("context-profile-btn")) {
                const contextBtn = document.createElement("button");
                contextBtn.type = "button";
                contextBtn.id = "context-profile-btn";
                contextBtn.className = "secondary-btn context-profile-btn";
                contextBtn.textContent = profile
                    ? `← ${profile.display_name}'s Profile`
                    : "← Back to Profile";
                contextBtn.onclick = () =>
                    (window.location.href = `profile.html?id=${diaryOwnerId}`);

                // Prepend puts it at the very left of the nav-actions container
                navActions.prepend(contextBtn);
            }
        }

        // 3. Fetch logs for the SPECIFIC user
        const diaryLogFields = isViewerOwner
            ? "*"
            : "id,user_id,media_id,media_type,is_anime,media_title,watched_on,created_at,rating,is_liked,is_rewatch,notes,release_year,season_number,episode_number,log_level,is_finished,ep_count_in_season,runtime";
        const { data: logs } = await supabaseClient
            .from("media_logs")
            .select(diaryLogFields)
            .eq("user_id", diaryOwnerId)
            .order("watched_on", { ascending: false })
            .order("created_at", { ascending: false });

        allLogs = await classifyTMDBItems(logs || [], PROXY_URL);
        await confirmPendingLogClassifications();

        // Build Year Filter (Based on Release Year)
        const yearSelect = document.getElementById("year-filter");
        const uniqueYearsRaw = [...new Set(allLogs.map((l) => l.release_year))];

        // Filter out specific numeric years
        const uniqueYears = uniqueYearsRaw
            .filter((y) => y && !isNaN(y) && y.toString().trim() !== "")
            .map(Number)
            .sort((a, b) => b - a);

        // Calculate Decades
        const decades = [...new Set(uniqueYears.map((y) => Math.floor(y / 10) * 10))].sort(
            (a, b) => b - a,
        );

        let yearHTML =
            '<optgroup label="None"><option value="all">All Release Years</option></optgroup>';

        if (decades.length > 0) {
            yearHTML += '<optgroup label="Decades">';
            decades.forEach((d) => {
                yearHTML += `<option value="${d}s">${d}s</option>`;
            });
            yearHTML += "</optgroup>";
        }

        if (uniqueYears.length > 0) {
            yearHTML += '<optgroup label="Specific Years">';
            uniqueYears.forEach((y) => {
                yearHTML += `<option value="${y}">${y}</option>`;
            });
            yearHTML += "</optgroup>";
        }

        // Check for null, empty strings, or invalid years
        const hasUnknown = uniqueYearsRaw.some((y) => !y || isNaN(y) || y.toString().trim() === "");
        if (hasUnknown) {
            yearHTML +=
                '<optgroup label="Unknown"><option value="unknown">Unknown</option></optgroup>';
        }

        yearSelect.innerHTML = yearHTML;

        // Build Tag Filter
        const allTags = [...new Set(allLogs.flatMap((l) => l.tags || []))].sort();
        const tagSelect = document.getElementById("tag-filter");
        tagSelect.innerHTML = '<option value="all">All Tags</option>'; // Reset first
        allTags.forEach((t) => (tagSelect.innerHTML += `<option value="${t}">${t}</option>`));

        await applyDiaryFilters({ showLoader: false });
        setupLoadMore(config);
        diaryLoader.stop();
        diaryContent.hidden = false;
        diaryContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("Diary init error:", err);
        diaryLoader.showMessage("Unable to load your diary. Refresh the page to try again.");
    }
}

// ----------------------------------------
// Data Fetching & Integration
// ----------------------------------------
async function confirmPendingLogClassifications() {
    const pending = allLogs.filter(
        (log) => ["movie", "tv"].includes(log.media_type) && typeof log.is_anime !== "boolean",
    );

    if (pending.length === 0) return;

    const classified = await classifyTMDBItems(pending, PROXY_URL);
    const byId = new Map(classified.map((log) => [log.id, log.is_anime]));

    allLogs.forEach((log) => {
        if (byId.has(log.id) && typeof byId.get(log.id) === "boolean") {
            log.is_anime = byId.get(log.id);
        }
    });
}

async function fetchAndFormatRow(log, config) {
    try {
        let title, year, image, displayTitle;
        let tracks = [];

        // 1. Fetch Basic Media Info
        if (log.media_type === "youtube") {
            const res = await fetch(
                `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${log.media_id}`)}&format=json`,
            ).then((r) => r.json());
            title = res.title || "Unknown Video";
            year = "YouTube";
            image = res.thumbnail_url || "";
        } else if (log.media_type === "album") {
            const decodedId = decodeURIComponent(log.media_id);
            const [artistName, albumName] = decodedId.split("|||");

            const res = await fetch(
                `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artistName)}&album=${encodeURIComponent(albumName)}`,
            ).then((r) => r.json());

            title = res.album?.name || "Unknown Album";

            year = "Album"; // Fallback just in case
            if (res.album?.wiki?.published) {
                // Scans the published string (e.g. "06 Apr 1999, 00:00") for a 4-digit year
                const yearMatch = res.album.wiki.published.match(/\d{4}/);
                if (yearMatch) year = yearMatch[0];
            }

            image = "";
            if (res.album?.image && res.album.image.length > 2 && res.album.image[2]["#text"]) {
                image = res.album.image[2]["#text"];
            }
            tracks = res.album?.tracks?.track || [];
        } else if (log.media_type === "book") {
            const res = await fetch(
                `https://openlibrary.org${normalizeOpenLibraryId(log.media_id)}.json`,
            )
                .then((r) => r.json())
                .catch(() => ({}));
            title = log.media_title || res.title || "Unknown Book";
            year = res.first_publish_date || "N/A";
            image = res.covers ? `https://covers.openlibrary.org/b/id/${res.covers[0]}-S.jpg` : "";
        } else {
            const res = await fetch(
                `${PROXY_URL}/api/tmdb/${log.media_type}/${log.media_id}?language=en-US`,
            ).then((r) => r.json());

            if (res.success === false) throw new Error("TMDB returned an error JSON");

            if (["movie", "tv"].includes(log.media_type) && typeof log.is_anime !== "boolean") {
                log.is_anime = getAnimeClassification({ ...res, media_type: log.media_type });
            }

            title = log.media_title || res.title || res.name || "Unknown Title"; // Fallback prevents "undefined"
            year = (res.release_date || res.first_air_date || "").split("-")[0];
            image = res.poster_path ? `https://image.tmdb.org/t/p/w92${res.poster_path}` : "";
        }

        // --- NEW: OVERRIDE WITH CUSTOM POSTER ---
        const customArt = customImgsMap.get(`${log.media_type}_${String(log.media_id)}`);
        if (customArt && customArt.custom_poster) {
            image = customArt.custom_poster;
        }

        // 2. Logic to build the "Display Title" based on log depth
        if (log.media_type === "tv") {
            if (log.episode_number) {
                displayTitle = `${title} <span class="diary-meta">S${log.season_number} E${log.episode_number}</span>`;
            } else if (log.season_number) {
                displayTitle = `${title} <span class="diary-meta">Season ${log.season_number}</span>`;
            } else {
                displayTitle = title;
            }
        } else if (log.media_type === "album") {
            if (log.episode_number && tracks[log.episode_number - 1]) {
                displayTitle = `${tracks[log.episode_number - 1].name} <span class="diary-meta">${title}</span>`;
            } else {
                displayTitle = title;
            }
        } else {
            displayTitle = title;
        }

        let rewatchText = "Rewatch";
        if (log.media_type === "book") rewatchText = "Reread";
        else if (log.media_type === "album") rewatchText = "Relisten";

        const heartBadge = log.is_liked
            ? `<span class="diary-badge-heart" role="img" title="Liked" aria-label="Liked">❤️</span>`
            : "";
        const rewatchBadge = log.is_rewatch
            ? `<span class="diary-badge-rewatch" role="img" title="${rewatchText}" aria-label="${rewatchText}">🔁</span>`
            : "";

        const badgeRow =
            log.is_liked || log.is_rewatch
                ? `<div class="diary-badges">
                ${heartBadge}
                ${rewatchBadge}
            </div>`
                : "";

        // 3. Review Indicator
        let reviewHtml = '<td class="review-cell"></td>';
        if (log.notes) {
            reviewHtml = `<td class="review-cell"><button type="button" class="review-indicator" data-review-title="${encodeURIComponent(title)}" data-review-notes="${encodeURIComponent(log.notes)}" aria-label="View review" title="View review">📝</button></td>`;
        }

        // 4. Tags Setup
        const tagsHtml =
            log.tags && log.tags.length > 0
                ? `<div class="diary-tags-container">
                ${log.tags.map((tag) => `<span class="diary-tag">${tag}</span>`).join("")}
            </div>`
                : "";

        const logHref = `details.html?id=${encodeURIComponent(log.media_id)}&type=${encodeURIComponent(log.media_type)}`;
        const posterHtml = image
            ? `<span class="diary-poster-frame"><img src="${image}" class="diary-poster" alt="" data-type="${log.media_type}" data-fallback="true" loading="lazy" decoding="async"></span>`
            : `<span class="diary-poster-frame is-missing" role="img" aria-label="No cover"></span>`;

        return `
            <tr id="row-${log.id}">
                <td class="diary-year">${log.watched_on || "Unknown"}</td>
                <td>${posterHtml}</td>
                <td class="diary-name" data-diary-route="${logHref}">
                    <div class="diary-title-row">
                        <a class="diary-title-link" href="${logHref}">${displayTitle}</a>

                        <span class="${getMediaBadgeClass(log)} badge-inline">
                            ${getMediaBadgeLabel(log)}
                        </span>

                        ${badgeRow}
                    </div>
                </td>
                <td class="diary-year">${year}</td>
                <td class="star-rating">${"★".repeat(Math.floor(log.rating)) + (log.rating % 1 !== 0 ? "½" : "")}</td>
                ${reviewHtml}
                <td>${tagsHtml}</td>
                <td class="diary-action-cell">
                    <div class="diary-actions">
                        <button type="button" class="diary-action-btn diary-action-edit"
                            data-diary-route="log.html?id=${encodeURIComponent(log.media_id)}&type=${encodeURIComponent(log.media_type)}&logId=${encodeURIComponent(log.id)}"
                            title="Edit Log" aria-label="Edit log">✏️</button>
                        <button type="button" class="diary-action-btn diary-action-delete"
                            data-delete-diary="${encodeURIComponent(log.id)}"
                            title="Delete Log" aria-label="Delete log">🗑️</button>
                    </div>
                </td>
            </tr>`;
    } catch (e) {
        return "";
    }
}

function setupLoadMore(config) {
    const btn = document.getElementById("load-more-btn");
    if (btn) {
        btn.onclick = async () => {
            await withSectionLoader({
                loader: diarySectionLoader,
                hide: [diaryTableWrapper],
                message: "Loading more diary entries...",
                task: async (isCurrent) => {
                    currentPage++;
                    await renderDiary(config, true, isCurrent);
                },
            });
        };
    }
}

// ----------------------------------------
// Business Logic & Filtering
// ----------------------------------------
function getDiarySortMessage() {
    const labels = {
        date: "date",
        name: "name",
        released: "release year",
        rating: "rating",
    };
    return `Sorting your diary by ${labels[currentSortColumn] || "date"}...`;
}

async function renderCurrentDiary(isCurrent) {
    console.log(
        `[APPLY SORT] Sorting ${filteredLogs.length} items by ${currentSortColumn} in ${sortOrder} order.`,
    );
    const config = await loadConfig();

    filteredLogs = sortLogs(filteredLogs, currentSortColumn, sortOrder);
    currentPage = 1;

    if (!isCurrent()) return;

    await renderDiary(config, false, isCurrent);
    if (!isCurrent()) return;
    // Song totals load in the background so they do not hold up the diary.
    void updateStatsDisplay(config, isCurrent);
}

async function applyDiaryFilters({ showLoader = true, message = "Filtering your diary..." } = {}) {
    const run = async (isCurrent) => {
        await confirmPendingLogClassifications();
        if (!isCurrent()) return;

        const filters = {
            searchTerm: document.getElementById("diary-search").value.toLowerCase(),
            rating: document.getElementById("rating-filter").value,
            year: document.getElementById("year-filter").value,
            liked: document.getElementById("liked-filter").value,
            review: document.getElementById("review-filter").value,
            rewatch: document.getElementById("rewatch-filter").value,
            tag: document.getElementById("tag-filter").value,
            type: currentType,
        };

        filteredLogs = filterLogs(allLogs, filters);
        await renderCurrentDiary(isCurrent);
    };

    if (!showLoader) {
        await run(() => true);
        return;
    }

    await withSectionLoader({
        loader: diarySectionLoader,
        hide: [diaryStats, diaryTableWrapper],
        message,
        task: run,
    });
}

async function applyDiarySort({ message = getDiarySortMessage() } = {}) {
    await withSectionLoader({
        loader: diarySectionLoader,
        hide: [diaryStats, diaryTableWrapper],
        message,
        task: async (isCurrent) => {
            await confirmPendingLogClassifications();
            if (!isCurrent()) return;
            await renderCurrentDiary(isCurrent);
        },
    });
}

window.applyFilters = async () => {
    const searchTerm = document.getElementById("diary-search")?.value.trim();
    await applyDiaryFilters({
        message: searchTerm ? "Searching your diary..." : "Filtering your diary...",
    });
};

// Bind directly to the window so the HTML click handlers can find it
window.applyCurrentSort = async () => {
    await applyDiarySort();
};

async function updateStatsDisplay(config, isCurrent = () => true) {
    const updateId = ++statsUpdateId;
    // Use the extracted logic for the math
    const stats = calculateStats(filteredLogs);

    // Extra local calculations for specific UI components
    const albumLogs = filteredLogs.filter((l) => l.media_type === "album" && !l.episode_number);
    const songLogs = filteredLogs.filter((l) => l.media_type === "album" && l.episode_number);
    const totalAlbums = albumLogs.length;

    const totalYoutube = filteredLogs.filter((l) => l.media_type === "youtube").length;
    const isEntireSeriesLog = (log) =>
        log.log_level === "entire" || (!log.season_number && !log.episode_number);

    const uniqueSeries = filteredLogs.filter(
        (log) => matchesMediaFilter(log, "tv") && isEntireSeriesLog(log),
    ).length;

    document.getElementById("total-logs").textContent = stats.totalLogs;
    document.getElementById("avg-rating").textContent = stats.avgRating;
    document.getElementById("total-movies").textContent = stats.totalMovies;
    document.getElementById("total-series").textContent = uniqueSeries;
    document.getElementById("total-anime-movies").textContent = stats.totalAnimeMovies;

    document.getElementById("total-anime-series").textContent = stats.totalAnimeSeries;
    document.getElementById("total-books").textContent = stats.totalBooks;

    const albumStat = document.getElementById("total-albums");
    if (albumStat) albumStat.textContent = totalAlbums;

    const ytStat = document.getElementById("total-youtube");
    if (ytStat) ytStat.textContent = totalYoutube;

    const timeElement = document.getElementById("total-time");
    if (timeElement) timeElement.textContent = `${stats.days}d ${stats.hours}h ${stats.minutes}m`;

    // ASYNC SONG CALCULATION
    const songStat = document.getElementById("total-songs");
    if (songStat) {
        songStat.textContent = "...";
        let totalSongs = songLogs.length;

        const uncachedAlbums = [
            ...new Map(
                albumLogs
                    .filter((log) => !(log.media_id in albumTrackCache))
                    .map((log) => [log.media_id, log]),
            ).values(),
        ];
        const trackCounts = await Promise.all(
            uncachedAlbums.map(async (log) => {
                try {
                    const decodedId = decodeURIComponent(log.media_id);
                    const [artistName, albumName] = decodedId.split("|||");
                    const res = await fetch(
                        `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artistName)}&album=${encodeURIComponent(albumName)}`,
                    ).then((r) => r.json());
                    return [log.media_id, res.album?.tracks?.track?.length || 0];
                } catch (e) {
                    console.error("Failed to fetch track count for", log.media_id);
                    return null;
                }
            }),
        );
        if (!isCurrent() || updateId !== statsUpdateId) return;
        trackCounts.forEach((entry) => {
            if (entry) albumTrackCache[entry[0]] = entry[1];
        });
        for (const log of albumLogs) {
            totalSongs += albumTrackCache[log.media_id] || 0;
        }
        songStat.textContent = totalSongs;
    }
}

// ----------------------------------------
// UI Rendering
// ----------------------------------------
async function renderDiary(config, append = false, isCurrent = () => true) {
    const tbody = document.getElementById("diary-body");
    const loadMoreContainer = document.getElementById("load-more-container");
    const searchTerm = document.getElementById("diary-search").value.toLowerCase();

    if (!isCurrent()) return;

    if (!append) {
        tbody.innerHTML = '<tr><td colspan="8" class="diary-message-cell">Loading...</td></tr>';
        currentPage = 1;
    }

    const start = (currentPage - 1) * PAGE_SIZE;
    const end = start + PAGE_SIZE;
    let pageItems = filteredLogs.slice(start, end);

    try {
        const rowPromises = pageItems.map((log) => fetchAndFormatRow(log, config));
        const rows = await Promise.all(rowPromises);

        if (!isCurrent()) return;

        let html = "";
        for (const rowHtml of rows) {
            if (!rowHtml) continue;
            if (searchTerm.trim() !== "") {
                const tempDiv = document.createElement("div");
                tempDiv.innerHTML = rowHtml;
                if (!tempDiv.textContent.toLowerCase().includes(searchTerm)) continue;
            }
            html += rowHtml;
        }

        if (!append) {
            tbody.innerHTML =
                html ||
                '<tr><td colspan="8" class="diary-message-cell">No matches found.</td></tr>';
        } else {
            tbody.innerHTML += html;
        }

        loadMoreContainer.style.display = end < filteredLogs.length ? "block" : "none";
    } catch (err) {
        console.error("Render error:", err);
        if (isCurrent()) {
            tbody.innerHTML =
                '<tr><td colspan="8" class="diary-message-cell is-error">Error loading data.</td></tr>';
        }
    }
}

// ----------------------------------------
// Event Delegation
// ----------------------------------------
// Sorting Listener
document.addEventListener("click", function (event) {
    // 1. Check if the click happened on (or inside) a sortable header
    const th = event.target.closest("th.sortable");
    if (!th) return; // Ignore clicks anywhere else on the page

    // 2. Identify which column was clicked using our data attribute
    const column = th.getAttribute("data-sort");
    if (!column) return;

    console.log(`[CLICK CAPTURED] Firing sort for: ${column}`);

    // 3. Clear all other icons
    ["date", "name", "released", "rating"].forEach((col) => {
        if (col !== column) {
            const icon = document.getElementById(`${col}-sort-icon`);
            if (icon) icon.textContent = "";
        }
    });

    // 4. Toggle the sort order
    if (currentSortColumn === column) {
        sortOrder = sortOrder === "desc" ? "asc" : "desc";
    } else {
        currentSortColumn = column;
        sortOrder = column === "name" ? "asc" : "desc";
    }

    // 5. Update the correct icon
    const iconSpan = document.getElementById(`${column}-sort-icon`);
    if (iconSpan) iconSpan.textContent = sortOrder === "desc" ? "↓" : "↑";

    // 5b. Tell assistive tech which column is sorted.
    document.querySelectorAll("#diary-table th.sortable").forEach((header) => {
        if (header === th) {
            header.setAttribute("aria-sort", sortOrder === "desc" ? "descending" : "ascending");
        } else {
            header.removeAttribute("aria-sort");
        }
    });

    // 6. Reset page to 1, sort the array, and redraw the table
    currentPage = 1;

    if (typeof window.applyCurrentSort === "function") {
        window.applyCurrentSort();
    }

    // Rendering is handled by applyCurrentSort above.
});

// Type Swicther
window.filterType = async (type) => {
    currentType = type;
    document.querySelectorAll(".filter-btn").forEach((btn) => {
        const isActive = btn.id === `btn-${type}`;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
    });
    await applyDiaryFilters({
        message: DIARY_TYPE_MESSAGES[type] || "Filtering your diary...",
    });
};

// Review Modal
const reviewModal = document.getElementById("review-modal");
const reviewCloseBtn = reviewModal?.querySelector(".close-modal");
const reviewDialog = reviewModal
    ? createDialog(reviewModal, {
          initialFocus: reviewCloseBtn,
          display: "block",
          onClosed: () => reviewModal.setAttribute("aria-hidden", "true"),
      })
    : null;

window.showReviewModal = (title, notes, trigger) => {
    if (!reviewModal || !reviewDialog) return;
    document.getElementById("modal-title").textContent = `Review: ${title}`;
    document.getElementById("modal-body").textContent = notes;
    reviewModal.setAttribute("aria-hidden", "false");
    reviewDialog.open(trigger);
};

if (reviewCloseBtn) {
    reviewCloseBtn.addEventListener("click", () => reviewDialog?.close());
}

document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
        const sortHeader = event.target.closest?.("th.sortable");
        if (!sortHeader) return;
        event.preventDefault();
        sortHeader.click();
    }
});

document.addEventListener("click", (event) => {
    const routeTarget = event.target.closest("[data-diary-route]");
    if (routeTarget) {
        // Let the title link handle its own navigation (including new-tab clicks).
        if (event.target.closest("a[href]")) return;
        window.location.href = routeTarget.dataset.diaryRoute;
        return;
    }
    const reviewTarget = event.target.closest("[data-review-title]");
    if (reviewTarget) {
        window.showReviewModal(
            decodeURIComponent(reviewTarget.dataset.reviewTitle),
            decodeURIComponent(reviewTarget.dataset.reviewNotes),
            reviewTarget,
        );
        return;
    }
    const deleteTarget = event.target.closest("[data-delete-diary]");
    if (deleteTarget) window.deleteDiaryEntry(decodeURIComponent(deleteTarget.dataset.deleteDiary));
});

document.addEventListener(
    "error",
    (event) => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.dataset.fallback) {
            delete image.dataset.fallback;
            const frame = image.closest(".diary-poster-frame");
            if (frame) frame.classList.add("is-missing");
            image.remove();
        }
    },
    true,
);

const debouncedDiarySearch = debounce(() => {
    const term = document.getElementById("diary-search")?.value.trim();
    applyDiaryFilters({
        message: term ? "Searching your diary..." : "Filtering your diary...",
    });
}, 250);

document.getElementById("diary-search")?.addEventListener("input", debouncedDiarySearch);

document.querySelectorAll("#advanced-filters select").forEach((select) => {
    select.addEventListener("change", () =>
        applyDiaryFilters({
            message: DIARY_FILTER_MESSAGES[select.id] || "Filtering your diary...",
        }),
    );
});

document.getElementById("toggle-filters-btn")?.addEventListener("click", (event) => {
    const panel = document.getElementById("advanced-filters");
    if (!panel) return;
    const expanded = panel.classList.toggle("show");
    event.currentTarget.setAttribute("aria-expanded", String(expanded));
});

document.querySelectorAll("[data-diary-type]").forEach((button) => {
    button.addEventListener("click", () => window.filterType(button.dataset.diaryType));
});

// Delete Diary Entry
window.deleteDiaryEntry = async (logId) => {
    if (!confirm("Are you sure you want to delete this entry from your diary?")) return;

    try {
        // 1. Delete from Supabase
        const { error } = await supabaseClient.from("media_logs").delete().eq("id", logId);

        if (error) {
            alert("Error: " + error.message);
            return;
        }

        // 2. Show the success alert
        alert("Entry deleted successfully.");

        // 3. Force a full page reload
        // This ensures all global arrays and the table are rebuilt from scratch
        setTimeout(() => {
            location.reload();
        });
    } catch (err) {
        console.error("Delete failed:", err);
        alert("An unexpected error occurred.");
    }
};

initDiary();
