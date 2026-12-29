// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import {
    normalizeOpenLibraryId,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel,
} from "./core/media.js";
import {
    calculateNewRating,
    formatTag,
    determineTotalPages,
    deriveTVScopePayload,
} from "./logic/log-logic.js";

// Load configuration and initialize Supabase client
let supabaseClient;
let PROXY_URL = "";

// Global vars
let currentMediaRuntime = 0;
let isLiked = false;
let isRewatch = false;
let currentRating = 0;
let albumTracks = [];
let currentTags = [];
let mediaReleaseYear = null;
let currentIsAnime = null;

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Get parameters
const params = new URLSearchParams(window.location.search);
const id = params.get("id");
const type = params.get("type");
const logId = params.get("logId");
const logPageLoader = document.getElementById("log-page-loader");
const logPageContent = document.getElementById("log-content");

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initLog() {
    const config = await loadConfig();
    supabaseClient = await getSupabaseClient();
    PROXY_URL = config.proxy_url;
    await customElements.whenDefined("app-header");
    await document.querySelector("app-header")?.initializeAuth(supabaseClient);

    const dateInput = document.getElementById("watched-date");
    if (dateInput) {
        const today = new Date();
        // Calculate the timezone offset in milliseconds and subtract it from the current time
        const offset = today.getTimezoneOffset();
        const localDate = new Date(today.getTime() - offset * 60 * 1000)
            .toISOString()
            .split("T")[0];

        dateInput.value = localDate;
    }

    const scope = document.getElementById("log-scope");
    const bookGroup = document.getElementById("book-input-group");
    const youtubeGroup = document.getElementById("youtube-input-group");

    const backBtn = document.getElementById("back-to-details-btn");
    if (backBtn) {
        backBtn.onclick = () => {
            const discard = confirm(
                "Are you sure you want to discard this log?\n\nClick 'OK' to discard your changes and go back, or 'Cancel' to finish your log.",
            );
            if (discard) {
                // Routes them back to the exact media they were looking at
                window.location.href = `details.html?id=${id}&type=${type}`;
            }
        };
    }

    if (type === "book") {
        const res = await fetch(`https://openlibrary.org${normalizeOpenLibraryId(id)}.json`).then(
            (r) => r.json(),
        );
        document.getElementById("media-title").textContent = res.title;
        currentIsAnime = null;

        // Capture book release year (just grabbing the first 4 characters/digits if it exists)
        mediaReleaseYear = res.first_publish_date
            ? res.first_publish_date.match(/\d{4}/)?.[0] || null
            : null;

        // Show banners and specific inputs
        const banner = document.getElementById("stats-warning-banner");
        if (banner) {
            banner.style.display = "block";
            document.getElementById("stats-warning-text").textContent =
                "Note: For book stats (Total Books and Pages Read), you must log the Entire Book. Chapter/Progress logs do not count towards overall stats.";
        }

        bookGroup.style.display = "block";
        scope.style.display = "block";

        scope.innerHTML = `
            <option value="entire">Entire Book</option>
            <option value="chapter">Specific Chapter</option>
            <option value="progress">Specific Page</option>
        `;

        // Add listener to toggle inputs based on selection
        scope.onchange = () => {
            const isChapter = scope.value === "chapter";
            const isProgress = scope.value === "progress";
            const isEntire = scope.value === "entire";

            document.getElementById("book-chapter").style.display = isChapter ? "block" : "none";
            document.getElementById("book-page").style.display = isProgress ? "block" : "none";
            document.getElementById("progress-label").style.display =
                isProgress || isChapter ? "block" : "none";
            document.getElementById("book-entire-group").style.display = isEntire
                ? "block"
                : "none";
        };

        // Trigger onchange once to set initial state
        scope.onchange();

        currentMediaRuntime = 0;
    } else if (type === "youtube") {
        const res = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
        ).then((r) => r.json());
        document.getElementById("media-title").textContent = res.title || "YouTube Video";
        currentIsAnime = null;

        mediaReleaseYear = null;

        if (youtubeGroup) youtubeGroup.style.display = "block";
        scope.innerHTML = `<option value="entire">Entire Video</option>`;

        currentMediaRuntime = 0;
    } else if (type === "album") {
        const decodedId = decodeURIComponent(id);
        const [artistName, albumName] = decodedId.split("|||");
        const res = await fetch(
            `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artistName)}&album=${encodeURIComponent(albumName)}`,
        ).then((r) => r.json());

        document.getElementById("media-title").textContent = res.album.name;
        currentIsAnime = null;

        if (res.album?.wiki?.published) {
            const yearMatch = res.album.wiki.published.match(/\d{4}/);
            if (yearMatch) mediaReleaseYear = yearMatch[0];
        }

        // FIX: Force raw track data into an array so .map() doesn't break on singles
        const rawTracks = res.album.tracks?.track;
        albumTracks = rawTracks ? (Array.isArray(rawTracks) ? rawTracks : [rawTracks]) : [];

        scope.innerHTML = `
            <option value="entire">Entire Album</option>
            <option value="track">Specific Track</option>
        `;

        setupAlbumDropdowns();
    } else {
        const res = await fetch(`${PROXY_URL}/api/tmdb/${type}/${id}`).then((r) => r.json());

        document.getElementById("media-title").textContent = res.title || res.name;
        currentIsAnime = getAnimeClassification({ ...res, media_type: type });

        // Capture Movie/TV release year
        mediaReleaseYear = (res.release_date || res.first_air_date || "").split("-")[0] || null;

        bookGroup.style.display = "none";

        if (type === "movie") {
            currentMediaRuntime = res.runtime || 0;
            scope.innerHTML = `<option value="entire">Entire Movie</option>`;
        } else if (type === "tv") {
            const banner = document.getElementById("stats-warning-banner");
            if (banner) {
                banner.style.display = "block";
                document.getElementById("stats-warning-text").textContent =
                    "Note: For TV show stats (Total Shows, Seasons, and Episodes), you must log the Entire Show. Individual season/episode logs do not count towards the overall series stats count.";
            }

            currentMediaRuntime = (res.episode_run_time && res.episode_run_time[0]) || 30;
            scope.innerHTML = `
                <option value="entire">Entire Series</option>
                <option value="season">Specific Season</option>
                <option value="episode">Specific Episode</option>
            `;
            setupDropdowns(res.seasons);
        }
    }

    updateMediaBadge();

    if (logId) {
        await fetchExistingLogData();
    }

    const rewatchBtn = document.getElementById("rewatch-btn");
    if (rewatchBtn) {
        if (type === "book") rewatchBtn.textContent = "Mark as Reread";
        else if (type === "album") rewatchBtn.textContent = "Mark as Relisten";
        else rewatchBtn.textContent = "Mark as Rewatch";
    }

    // Only run this check if we are creating a brand new log
    if (!logId) {
        const {
            data: { user },
        } = await supabaseClient.auth.getUser();
        if (user) {
            const { data: previousLog } = await supabaseClient
                .from("media_logs")
                .select("id")
                .eq("user_id", user.id)
                .eq("media_id", id)
                .limit(1);

            if (previousLog && previousLog.length > 0) {
                isRewatch = true;
                if (rewatchBtn) {
                    rewatchBtn.classList.add("active");
                    rewatchBtn.setAttribute("aria-pressed", "true");
                }
            }
        }
    }

    setupStars();
    setupTagsInput();
    setupActionButtons();
    document.getElementById("save-log-btn").onclick = saveLog;
    logPageLoader.stop();
    logPageContent.hidden = false;
    logPageContent.setAttribute("aria-busy", "false");
}

// ----------------------------------------
// Media-Specific Routing
// ----------------------------------------
function updateMediaBadge() {
    const badge = document.getElementById("log-media-badge");
    if (!badge) return;

    if (!["movie", "tv", "book", "album", "youtube"].includes(type)) {
        badge.style.display = "none";
        return;
    }

    const badgeItem = { media_type: type, is_anime: currentIsAnime };
    badge.className = getMediaBadgeClass(badgeItem);
    badge.textContent = getMediaBadgeLabel(badgeItem);
    badge.style.display = "inline-flex";
}

function setupAlbumDropdowns() {
    const scope = document.getElementById("log-scope");
    const trackGroup = document.getElementById("track-input-group");
    const trackSelect = document.getElementById("track-select");

    // Populate track dropdown
    trackSelect.innerHTML = albumTracks
        .map((track, index) => {
            const duration = parseInt(track.duration) || 0;
            const mins = Math.floor(duration / 60);
            const secs = (duration % 60).toString().padStart(2, "0");
            return `<option value="${index + 1}">${index + 1}. ${track.name} (${mins}:${secs})</option>`;
        })
        .join("");

    const updateTotalRuntime = () => {
        const totalSecs = albumTracks.reduce(
            (sum, track) => sum + (parseInt(track.duration) || 0),
            0,
        );
        currentMediaRuntime = Math.floor(totalSecs / 60);
    };

    const updateTrackRuntime = () => {
        const selectedTrackIndex = parseInt(trackSelect.value) - 1;
        const trackDuration = parseInt(albumTracks[selectedTrackIndex]?.duration) || 0;
        currentMediaRuntime = Math.floor(trackDuration / 60);
    };

    // Initialize runtime for entire album
    updateTotalRuntime();

    scope.onchange = () => {
        if (scope.value === "track") {
            trackGroup.style.display = "block";
            updateTrackRuntime();
        } else {
            trackGroup.style.display = "none";
            updateTotalRuntime();
        }
    };

    trackSelect.onchange = () => {
        if (scope.value === "track") updateTrackRuntime();
    };
}

async function loadEpisodeList() {
    const seasonNum = document.getElementById("season-select").value;
    const episodeSelect = document.getElementById("episode-select");
    episodeSelect.innerHTML = '<option value="">Loading episodes...</option>';

    try {
        const res = await fetch(`${PROXY_URL}/api/tmdb/tv/${id}/season/${seasonNum}`).then((r) =>
            r.json(),
        );
        if (res.episodes && res.episodes.length > 0) {
            episodeSelect.innerHTML = res.episodes
                .map(
                    (ep) =>
                        `<option value="${ep.episode_number}">Episode ${ep.episode_number}: ${ep.name}</option>`,
                )
                .join("");
        } else {
            episodeSelect.innerHTML = '<option value="">No episodes found</option>';
        }
    } catch (e) {
        episodeSelect.innerHTML = '<option value="">Error loading episodes</option>';
    }
}

// ----------------------------------------
// UI Hydration (Edit Mode)
// ----------------------------------------
async function fetchExistingLogData() {
    const { data: log, error } = await supabaseClient
        .from("media_logs")
        .select("*")
        .eq("id", logId)
        .single();

    if (log) {
        if (typeof log.is_anime === "boolean") {
            currentIsAnime = log.is_anime;
            updateMediaBadge();
        }

        // Fill Rating
        currentRating = log.rating;
        updateStarUI();
        document.getElementById("rating-display").textContent = `${currentRating.toFixed(1)} / 5.0`;

        // Fill Notes, Date, & Tags
        document.getElementById("user-notes").value = log.notes || "";
        document.getElementById("watched-date").value = log.watched_on;

        currentTags = log.tags || [];
        renderTags();

        // Fill Toggles
        isLiked = log.is_liked;
        isRewatch = log.is_rewatch;
        const likeToggle = document.getElementById("like-btn");
        const rewatchToggle = document.getElementById("rewatch-btn");
        likeToggle.classList.toggle("active", Boolean(isLiked));
        rewatchToggle.classList.toggle("active", Boolean(isRewatch));
        likeToggle.setAttribute("aria-pressed", String(Boolean(isLiked)));
        rewatchToggle.setAttribute("aria-pressed", String(Boolean(isRewatch)));

        // Fill Scope (Limited for edits to prevent breaking relational data)
        const scope = document.getElementById("log-scope");

        if (log.media_type === "youtube") {
            const ytInput = document.getElementById("youtube-duration");
            if (ytInput) ytInput.value = log.runtime || "";
        } else if (log.media_type === "album" && log.episode_number) {
            scope.value = "track";
            document.getElementById("track-input-group").style.display = "block";
            document.getElementById("track-select").value = log.episode_number;
            currentMediaRuntime = log.runtime || 0;
        } else if (log.episode_number) {
            scope.value = "episode";
            // Manually trigger visibility of dropdowns
            document.getElementById("dropdown-group").style.display = "flex";
            document.getElementById("episode-select").style.display = "block";

            // Set values (Note: This assumes the lists are already loaded)
            document.getElementById("season-select").value = log.season_number;
            await loadEpisodeList(); // Wait for episodes to load
            document.getElementById("episode-select").value = log.episode_number;
        } else if (log.season_number) {
            scope.value = "season";
            document.getElementById("dropdown-group").style.display = "flex";
            document.getElementById("season-select").value = log.season_number;
        }

        // Change Button Text
        document.getElementById("save-log-btn").textContent = "Update Journal Entry";
    }
}

function renderTags() {
    const container = document.getElementById("tags-display-container");
    container.innerHTML = currentTags
        .map(
            (tag, index) => `
        <span class="tag-pill">
            ${escapeHtml(tag)}
            <button type="button" class="tag-remove" data-tag-index="${index}" aria-label="Remove tag ${escapeHtml(tag)}">×</button>
        </span>
    `,
        )
        .join("");
    container.querySelectorAll(".tag-remove").forEach((button) => {
        button.addEventListener("click", () => {
            window.removeTag(Number(button.dataset.tagIndex));
        });
    });
}

// ----------------------------------------
// Component Listeners
// ----------------------------------------
function setupDropdowns(seasons) {
    const scope = document.getElementById("log-scope");
    const group = document.getElementById("dropdown-group");
    const sSelect = document.getElementById("season-select");
    const eSelect = document.getElementById("episode-select");

    sSelect.innerHTML = seasons
        .map((s) => `<option value="${s.season_number}">${s.name}</option>`)
        .join("");

    scope.onchange = () => {
        group.style.display = scope.value === "entire" ? "none" : "flex";
        eSelect.style.display = scope.value === "episode" ? "block" : "none";
        if (scope.value === "episode") loadEpisodeList();
    };

    sSelect.onchange = loadEpisodeList;
}

function setupStars() {
    const stars = document.querySelectorAll(".star");
    const display = document.getElementById("rating-display");

    stars.forEach((star) => {
        const starValue = parseInt(star.dataset.value, 10);
        star.setAttribute("role", "button");
        star.setAttribute("aria-label", `Rate ${starValue} star${starValue === 1 ? "" : "s"}`);
        star.tabIndex = 0;

        star.onclick = (e) => {
            const rect = star.getBoundingClientRect();
            const clickX = e.clientX - rect.left;
            const isLeftHalf = clickX < rect.width / 2;

            currentRating = calculateNewRating(currentRating, starValue, isLeftHalf);

            updateStarUI();
            display.textContent = `${currentRating.toFixed(1)} / 5.0`;
        };

        star.onkeydown = (e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            currentRating = starValue;
            updateStarUI();
            display.textContent = `${currentRating.toFixed(1)} / 5.0`;
        };
    });
}

function setupTagsInput() {
    const tagInput = document.getElementById("log-tags-input");
    tagInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            const newTag = formatTag(tagInput.value);

            if (newTag && !currentTags.includes(newTag)) {
                currentTags.push(newTag);
                tagInput.value = "";
                renderTags();
            } else if (currentTags.includes(newTag)) {
                tagInput.value = "";
            }
        }
    });
}

function setupActionButtons() {
    const likeBtn = document.getElementById("like-btn");
    const watchlistBtn = document.getElementById("watchlist-btn");
    const rewatchBtn = document.getElementById("rewatch-btn");

    likeBtn.setAttribute("aria-pressed", String(Boolean(isLiked)));
    rewatchBtn.setAttribute("aria-pressed", String(Boolean(isRewatch)));

    likeBtn.onclick = () => {
        isLiked = !isLiked;
        likeBtn.classList.toggle("active", Boolean(isLiked));
        likeBtn.setAttribute("aria-pressed", String(Boolean(isLiked)));
    };

    rewatchBtn.onclick = () => {
        isRewatch = !isRewatch;
        rewatchBtn.classList.toggle("active", Boolean(isRewatch));
        rewatchBtn.setAttribute("aria-pressed", String(Boolean(isRewatch)));
    };
}

function updateStarUI() {
    const stars = document.querySelectorAll(".star");

    stars.forEach((s) => {
        const val = parseInt(s.dataset.value);

        // Reset both classes first
        s.classList.remove("active");
        s.classList.remove("half-active");

        if (val <= currentRating) {
            // Full star: rating is equal or higher than star value
            s.classList.add("active");
        } else if (val - 0.5 === currentRating) {
            // Half star: rating is exactly 0.5 less than star value
            s.classList.add("half-active");
        }
    });
}

window.removeTag = function (index) {
    currentTags.splice(index, 1);
    renderTags();
};

// ----------------------------------------
// Database Mutations
// ----------------------------------------
async function saveLog() {
    // 1. Grab the button and disable it immediately to prevent duplicate clicks
    const saveBtn = document.getElementById("save-log-btn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    if (!user) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save to Diary";
        return alert("Please sign in.");
    }

    const scopeValue = document.getElementById("log-scope").value;
    const userNotes = document.getElementById("user-notes").value;
    const watchedDate = document.getElementById("watched-date").value;
    const rating = currentRating;
    const mediaTitleStr = document.getElementById("media-title").textContent;
    const parsedTags = currentTags;

    try {
        if (type === "book") {
            if (scopeValue === "chapter") {
                const chapterNum = parseInt(document.getElementById("book-chapter").value);
                const payload = {
                    user_id: user.id,
                    media_id: id,
                    media_type: "book",
                    chapter_number: chapterNum || null,
                    notes: userNotes,
                    tags: parsedTags,
                    watched_on: watchedDate,
                    rating: rating,
                    is_liked: isLiked,
                    release_year: mediaReleaseYear,
                };

                if (logId) {
                    payload.id = logId;
                }

                const { error } = await supabaseClient.from("media_logs").upsert(payload);
                if (error) throw error;
            } else {
                const olRes = await fetch(
                    `https://openlibrary.org${normalizeOpenLibraryId(id)}.json`,
                ).then((r) => r.json());
                const customPagesInput = document.getElementById("book-custom-pages").value;

                // Extracted Logic Check
                let totalPages = determineTotalPages(olRes.number_of_pages, customPagesInput);
                if (customPagesInput && parseInt(customPagesInput) > 0) {
                    totalPages = parseInt(customPagesInput);
                }

                const { data: activeLog } = await supabaseClient
                    .from("media_logs")
                    .select("id")
                    .eq("user_id", user.id)
                    .eq("media_id", id)
                    .eq("is_finished", false)
                    .maybeSingle();

                const finalData = {
                    user_id: user.id,
                    media_id: id,
                    media_type: "book",
                    rating: rating,
                    notes: userNotes,
                    tags: parsedTags,
                    watched_on: watchedDate,
                    is_finished: true,
                    current_page: totalPages,
                    total_pages: totalPages,
                    is_liked: isLiked,
                    is_rewatch: isRewatch,
                };

                if (logId) {
                    finalData.id = logId;
                } else if (activeLog) {
                    finalData.id = activeLog.id;
                }

                const { error } = await supabaseClient.from("media_logs").upsert(finalData);
                if (error) throw error;
            }
        } else {
            let currentScopeValue = document.getElementById("log-scope").value;

            if (type === "youtube") {
                const ytDuration = document.getElementById("youtube-duration").value;
                currentMediaRuntime = parseInt(ytDuration) || 0;
            }

            const payload = {
                user_id: user.id,
                media_id: id,
                media_type: type,
                media_title: mediaTitleStr,
                rating: rating,
                notes: userNotes,
                tags: parsedTags,
                watched_on: watchedDate,
                is_liked: isLiked,
                is_rewatch: isRewatch,
                runtime: currentMediaRuntime,
            };

            if (type === "movie" || type === "tv") {
                payload.is_anime = currentIsAnime;
            }

            if (type === "tv") {
                currentScopeValue = document.getElementById("log-scope").value;
                const seasonVal = document.getElementById("season-select")?.value;
                const episodeVal = document.getElementById("episode-select")?.value;

                let totalEpisodes = 0;
                if (currentScopeValue === "entire") {
                    const tvData = await fetch(`${PROXY_URL}/api/tmdb/tv/${id}`).then((r) =>
                        r.json(),
                    );
                    totalEpisodes = tvData.number_of_episodes || 0;
                }

                // Extracted Logic Check
                const scopePayload = deriveTVScopePayload(
                    currentScopeValue,
                    seasonVal,
                    episodeVal,
                    totalEpisodes,
                );
                Object.assign(payload, scopePayload);
            } else if (type === "album") {
                const trackSelect = document.getElementById("track-select");
                if (
                    logId &&
                    trackSelect &&
                    document.getElementById("track-input-group").style.display !== "none"
                ) {
                    currentScopeValue = "track";
                }

                if (currentScopeValue === "track") {
                    payload.episode_number = parseInt(trackSelect.value);
                }
            }

            if (logId) {
                payload.id = logId;
            }

            try {
                const { error } = await supabaseClient.from("media_logs").upsert(payload);

                if (error) throw error;
            } catch (err) {
                alert("Error: " + err.message);
            }
        }
        alert(logId ? "Entry updated!" : "Log saved successfully!");
        window.location.href = `details.html?id=${id}&type=${type}`;
    } catch (err) {
        console.error("Save Error:", err);
        alert("Error saving log: " + err.message);

        // Re-enable the button if there was an error so the user can try again
        saveBtn.disabled = false;
        saveBtn.textContent = logId ? "Update Journal Entry" : "Save to Diary";
    }
}

initLog().catch((err) => {
    console.error("Log init error:", err);
    logPageLoader.showMessage("Unable to load this log entry. Refresh the page to try again.");
});
