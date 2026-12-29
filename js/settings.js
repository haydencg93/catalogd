// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import { debounce } from "./core/utils.js";
import { createDialog } from "./core/motion.js";
import { initThemeControls } from "./core/theme.js";
import {
    splitProviders,
    sortLanguages,
    parseYouTubeId,
    buildFavsCsvArray,
    parseLetterboxdListCsv,
    parseAdvancedCsv,
    buildImportPayload,
} from "./logic/settings-logic.js";
import {
    MEDIA_CATEGORIES,
    MEDIA_CATEGORY_LABELS,
    classifyFavorites,
    classifyTMDBItems,
    getAnimeClassification,
    resolveAnimeClassification,
} from "./core/media.js";

// Load configuration and initialize Supabase client
let supabaseClient = null;
let PROXY_URL = "";

// Global vars
let currentUser = null;
let currentFavs = { movie: [], tv: [], anime: [], book: [], album: [], youtube: [], all: [] };
let currentServices = { streaming: [], buying: [], listening: [], languages: [] };
const exportTitleCache = new Map();
const exportAnimeCache = new Map();

const EMPTY_IMAGE =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='92' height='138'/%3E";

const bulkLogModalEl = document.getElementById("bulk-log-modal");
const bulkLogDialog = bulkLogModalEl
    ? createDialog(bulkLogModalEl, {
          display: "flex",
          initialFocus: document.getElementById("cancel-bulk-log"),
      })
    : null;

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// UI Elements
const favSearchInput = document.getElementById("fav-search-input");
const favSearchResults = document.getElementById("fav-search-results");
const pageLoader = document.getElementById("settings-page-loader");
const pageContent = document.getElementById("settings-content");

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initSettings() {
    const config = await loadConfig();
    PROXY_URL = config.proxy_url;

    supabaseClient = await getSupabaseClient({
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
        },
    });
    await customElements.whenDefined("app-header");
    await document.querySelector("app-header")?.initializeAuth(supabaseClient);

    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    currentUser = user;
    if (!user) {
        window.location.href = "index.html";
        return;
    }

    supabaseClient.auth.onAuthStateChange(async (_event, _session) => {
        if (
            _event === "SIGNED_IN" ||
            _event === "TOKEN_REFRESHED" ||
            _event === "USER_UPDATED" ||
            _event === "SIGNED_OUT"
        ) {
            await refreshCurrentUserState();
        }
    });

    // Fetch existing Bio/Website/Favs to prefill
    const { data: profile } = await supabaseClient
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();

    if (profile) {
        const socials = profile.socials || {};
        // Helper function to safely set values only if the element exists
        const setVal = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.value = val;
        };
        const setCheck = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.checked = val;
        };

        // Safely prefill text fields
        setVal("edit-bio", profile.bio || "");
        setVal("edit-website", profile.website_url || "");
        setVal("edit-instagram", socials.instagram || "");
        setVal("edit-snapchat", socials.snapchat || "");
        setVal("edit-tiktok", socials.tiktok || "");
        setVal("edit-youtube", socials.youtube || "");
        setVal("edit-github", socials.github || "");
        setVal("edit-reddit", socials.reddit || "");
        setVal("edit-goodreads", socials.goodreads || "");
        setVal("edit-facebook", socials.facebook || "");
        setVal("edit-x", socials.x || "");
        setVal("edit-pinterest", socials.pinterest || "");
        setVal("edit-letterboxd", socials.letterboxd || "");
        setVal("edit-discord", socials.discord || "");
        setVal("edit-apple-music", socials.apple_music || "");
        setVal("edit-spotify", socials.spotify || "");
        setVal("listenbrainz-username-input", socials.listenbrainz_username || "");
        setVal("display-listenbrainz-username", socials.listenbrainz_username || "");
        setCheck("listenbrainz-show-profile", socials.show_listenbrainz === true);
        const listenBrainzStatus = document.getElementById("listenbrainz-profile-status");
        if (listenBrainzStatus)
            listenBrainzStatus.textContent =
                socials.show_listenbrainz === true ? "Shown on profile" : "Not shown on profile";

        // Populate the link
        const currentPath = window.location.pathname;
        const basePath = currentPath.substring(0, currentPath.lastIndexOf("/") + 1);
        const customLink = `${window.location.origin}${basePath}profile.html?user=${profile.username}`;
        setVal("display-custom-link", customLink);

        // Wire up the inline copy button safely
        const settingsShareBtn = document.getElementById("settings-share-btn");
        if (settingsShareBtn) {
            settingsShareBtn.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(customLink);
                    showSuccess();
                } catch (err) {
                    const tempInput = document.createElement("input");
                    tempInput.value = customLink;
                    document.body.appendChild(tempInput);
                    tempInput.select();
                    document.execCommand("copy");
                    document.body.removeChild(tempInput);
                    showSuccess();
                }
                function showSuccess() {
                    settingsShareBtn.innerHTML = "✅";
                    settingsShareBtn.classList.add("is-copied");
                    setTimeout(() => {
                        settingsShareBtn.innerHTML = "🔗";
                        settingsShareBtn.classList.remove("is-copied");
                    }, 2000);
                }
            };
        }

        // Safely set checkboxes
        setCheck("toggle-active-status", profile.show_active_status !== false);
        setCheck("toggle-paused-status", profile.show_paused_dropped_status !== false);
        setCheck("toggle-fandoms-status", profile.show_fandoms === true);
        setCheck("toggle-characters-status", profile.show_characters === true);

        // Normalize favorites and move confirmed legacy anime into Anime.
        currentFavs = await classifyFavorites(profile.favorites, PROXY_URL);
        renderFavManager();

        // Ensure all provider arrays exist even if the profile object is partially defined
        const defaultServices = { streaming: [], buying: [], listening: [], languages: [] };
        currentServices = {
            ...defaultServices,
            ...(profile.services || {}),
        };
        // Ensure nested keys are arrays if they were saved as null/undefined
        ["streaming", "buying", "listening", "languages"].forEach((key) => {
            if (!Array.isArray(currentServices[key])) currentServices[key] = [];
        });
        if (!currentServices.languages) currentServices.languages = [];

        await fetchAndRenderProviders();
        await fetchAndRenderLanguages();
        renderActiveServicePills();
    }

    // Prefill current data
    const meta = user.user_metadata || {};
    document.getElementById("edit-name").value = meta.display_name || "";
    document.getElementById("edit-username").value = meta.username || "";
    document.getElementById("edit-avatar").value = meta.avatar_url || "";
    document.getElementById("edit-banner").value = meta.banner_url || "";
    document.getElementById("current-email").value = currentUser?.email || user.email || "";
    document.getElementById("save-services-btn").onclick = saveAllProfileData;

    // --- Change Email ---
    document.getElementById("change-email-btn").onclick = async () => {
        const newEmail = document.getElementById("new-email").value.trim();
        const currentPassword = document.getElementById("change-email-password").value;

        if (!newEmail) return alert("Please enter a new email.");
        if (newEmail === (currentUser?.email || user.email))
            return alert("That is already your current email.");

        if (!currentPassword)
            return alert("Please enter your current password to confirm the email change.");

        const { error: reauthError } = await supabaseClient.auth.signInWithPassword({
            email: currentUser?.email || user.email,
            password: currentPassword,
        });

        if (reauthError) return alert("Current password is incorrect.");

        const { error } = await supabaseClient.auth.updateUser(
            { email: newEmail },
            { emailRedirectTo: new URL("settings.html", document.baseURI).href },
        );

        if (error) {
            alert(error.message);
        } else {
            alert(
                "Email change requested. Press the confirmation link in both your current and new email inboxes to confirm the update.",
            );
            document.getElementById("new-email").value = "";
            document.getElementById("change-email-password").value = "";
            await refreshCurrentUserState();
        }
    };

    // --- Change Password ---
    document.getElementById("change-password-btn").onclick = async () => {
        const pass = document.getElementById("new-password").value;
        const confirmPass = document.getElementById("confirm-new-password").value;

        if (pass !== confirmPass) return alert("Passwords do not match!");
        if (pass.length < 6) return alert("Password too short!");

        const { error } = await supabaseClient.auth.updateUser({ password: pass });

        if (error) alert(error.message);
        else {
            alert("Password changed!");
            document.getElementById("new-password").value = "";
            document.getElementById("confirm-new-password").value = "";
        }
    };

    // --- Export Functionality ---
    const rangeSelect = document.getElementById("export-range-select");
    const dateInputs = document.getElementById("date-range-inputs");

    rangeSelect.onchange = async () => {
        const isRange = rangeSelect.value === "range";
        dateInputs.style.display = isRange ? "flex" : "none";

        if (isRange) {
            // 1. Get Today's Date
            const today = new Date();
            const todayStr = today.toISOString().split("T")[0];

            // 2. Calculate One Week Ago
            const lastWeek = new Date();
            lastWeek.setDate(today.getDate() - 7);
            const lastWeekStr = lastWeek.toISOString().split("T")[0];

            // 3. Set the defaults in the UI
            document.getElementById("export-start-date").value = lastWeekStr;
            document.getElementById("export-end-date").value = todayStr;

            console.log(`📅 Default range set: ${lastWeekStr} to ${todayStr}`);
        }
    };

    // --- Export Type Multi-Select ---
    const exportTypeCheckboxes = Array.from(document.querySelectorAll(".export-type-checkbox"));
    const selectAllExportBtn = document.getElementById("select-all-export-types");
    const startExportBtn = document.getElementById("start-export-btn");

    function updateExportTypeControls() {
        const checkedCount = exportTypeCheckboxes.filter((cb) => cb.checked).length;
        const allChecked =
            exportTypeCheckboxes.length > 0 && checkedCount === exportTypeCheckboxes.length;

        if (startExportBtn) {
            startExportBtn.disabled = checkedCount === 0;
        }
        if (selectAllExportBtn) {
            selectAllExportBtn.textContent = allChecked ? "Deselect All" : "Select All";
            selectAllExportBtn.setAttribute("aria-pressed", String(allChecked));
        }
    }

    exportTypeCheckboxes.forEach((cb) => cb.addEventListener("change", updateExportTypeControls));
    selectAllExportBtn?.addEventListener("click", () => {
        const allChecked = exportTypeCheckboxes.every((cb) => cb.checked);
        exportTypeCheckboxes.forEach((cb) => {
            cb.checked = !allChecked;
        });
        updateExportTypeControls();
    });
    updateExportTypeControls();

    document.getElementById("start-export-btn").onclick = async () => {
        const {
            data: { user },
        } = await supabaseClient.auth.getUser();
        if (!user) return alert("Please sign in to export data.");

        const rangeType = document.getElementById("export-range-select").value;
        const startDate = document.getElementById("export-start-date").value;
        const endDate = document.getElementById("export-end-date").value;
        const selectedTypes = getSelectedExportTypes();

        if (selectedTypes.length === 0) {
            return alert("Please select at least one export type.");
        }

        startFullAccountExport(user, rangeType, startDate, endDate, selectedTypes);
    };

    // --- Import Functionality ---
    const importBtn = document.getElementById("start-import-btn");
    const fileInput = document.getElementById("import-csv-input");

    importBtn.onclick = () => {
        const file = fileInput.files[0];
        if (!file) return alert("Please select a CSV file first.");

        Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            complete: (results) => startImport(results.data, user.id),
        });
    };

    // --- Delete Account ---
    document.getElementById("final-delete-btn").onclick = async () => {
        const password = document.getElementById("delete-confirm-password").value;
        if (!password) return alert("Enter password to confirm deletion.");

        if (confirm("This will permanently delete your data. Continue?")) {
            // Re-auth check
            const { error: authErr } = await supabaseClient.auth.signInWithPassword({
                email: user.email,
                password: password,
            });

            if (authErr) return alert("Incorrect password.");

            const { error: delErr } = await supabaseClient.rpc("delete_user_account");
            if (delErr) alert(delErr.message);
            else {
                await supabaseClient.auth.signOut();
                window.location.href = "index.html";
            }
        }
    };

    const hash = window.location.hash;
    if (hash && hash.includes("type=recovery")) {
        alert(
            "Password recovery mode active. Please enter your new password in the Security section.",
        );
        document.getElementById("new-password").scrollIntoView({ behavior: "smooth" });
        document.getElementById("new-password").focus();
    }

    // Helper function to safely assign clicks only if the element exists
    const safeClick = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.onclick = fn;
    };

    // Safely attach the functions
    safeClick("save-profile-btn", saveAllProfileData);
    safeClick("save-favs-btn", saveAllProfileData);
    safeClick("save-privacy-btn", saveAllProfileData);
    safeClick("save-services-btn", saveAllProfileData);

    setupFavoritesSearch();
    pageLoader.stop();
    pageContent.hidden = false;
    pageContent.setAttribute("aria-busy", "false");
}

function initServicePillDelegation() {
    document.addEventListener("click", (event) => {
        const pill = event.target.closest(".pill[data-service-category]");
        if (!pill) return;
        const category = pill.dataset.serviceCategory;
        if (!category) return;
        window.toggleServicePill(pill, category);
    });
}

async function refreshCurrentUserState() {
    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    currentUser = user;

    const currentEmailInput = document.getElementById("current-email");
    if (currentEmailInput) {
        currentEmailInput.value = user?.email || "";
    }

    return user;
}

// ----------------------------------------
// UI Component Rendering
// ----------------------------------------
async function fetchAndRenderProviders() {
    try {
        const [movieProvRes, tvProvRes] = await Promise.all([
            fetch(
                `${PROXY_URL}/api/tmdb/watch/providers/movie?language=en-US&watch_region=US`,
            ).then((r) => r.json()),
            fetch(`${PROXY_URL}/api/tmdb/watch/providers/tv?language=en-US&watch_region=US`).then(
                (r) => r.json(),
            ),
        ]);

        const rawProviders = [...(movieProvRes.results || []), ...(tvProvRes.results || [])];
        const { topStreaming, topBuying } = splitProviders(rawProviders);

        const generatePillHTML = (p, category) => {
            const isActive = currentServices[category].includes(String(p.provider_id));
            return `
                <button type="button" class="pill${isActive ? " active" : ""}" data-id="${p.provider_id}" data-service-category="${category}" aria-pressed="${isActive ? "true" : "false"}">
                    <img src="https://image.tmdb.org/t/p/w45${p.logo_path}" class="pill-logo" alt="">
                    ${escapeHtml(p.provider_name)}
                </button>
            `;
        };

        document.getElementById("settings-streaming-container").innerHTML = topStreaming
            .map((p) => generatePillHTML(p, "streaming"))
            .join("");
        document.getElementById("settings-buying-container").innerHTML = topBuying
            .map((p) => generatePillHTML(p, "buying"))
            .join("");
    } catch (e) {
        document.getElementById("settings-streaming-container").innerHTML =
            '<p class="meta pill-grid-message">Failed to load streaming providers.</p>';
        document.getElementById("settings-buying-container").innerHTML =
            '<p class="meta pill-grid-message">Failed to load buying providers.</p>';
    }
}

async function fetchAndRenderLanguages() {
    try {
        const langRes = await fetch(`${PROXY_URL}/api/tmdb/configuration/languages`).then((r) =>
            r.json(),
        );
        const sortedLangs = sortLanguages(langRes);

        document.getElementById("settings-languages-container").innerHTML = sortedLangs
            .map((lang) => {
                const isActive = Boolean(
                    currentServices.languages &&
                    currentServices.languages.includes(lang.english_name),
                );
                return `
                <button type="button" class="pill${isActive ? " active" : ""}" data-id="${escapeHtml(lang.english_name)}" data-service-category="languages" aria-pressed="${isActive ? "true" : "false"}">
                    ${escapeHtml(lang.english_name)}
                </button>
            `;
            })
            .join("");
    } catch (e) {
        document.getElementById("settings-languages-container").innerHTML =
            '<p class="meta pill-grid-message">Failed to load languages.</p>';
    }
}

function renderFavManager() {
    const container = document.getElementById("favorites-manager");
    container.innerHTML = ""; // Clear existing

    const categories = MEDIA_CATEGORIES;
    const categoryLabels = MEDIA_CATEGORY_LABELS;

    categories.forEach((cat) => {
        const section = document.createElement("div");
        section.className = "fav-category-admin";

        const label = categoryLabels[cat];

        section.innerHTML = `<h4 class="fav-category-heading">Top 5 ${escapeHtml(label)}</h4>`;

        const list = currentFavs[cat] || [];

        const itemContainer = document.createElement("div");
        itemContainer.className = "fav-items";

        list.forEach((item, index) => {
            const itemDiv = document.createElement("div");
            // Added data-id and a grab handle for SortableJS
            itemDiv.className = "fav-item";
            itemDiv.innerHTML = `
                <span class="drag-handle fav-drag-handle" title="Drag to reorder" aria-hidden="true">☰</span>
                <span class="fav-rank">#${index + 1}</span>
                <span class="fav-title">${escapeHtml(item.title)}</span>
                <button type="button" class="fav-remove" data-remove-favorite="${cat}" data-favorite-index="${index}" aria-label="Remove ${escapeHtml(item.title)}">×</button>
            `;
            itemContainer.appendChild(itemDiv);
        });

        if (list.length === 0) {
            itemContainer.innerHTML = `<p class="fav-empty">No ${escapeHtml(label.toLowerCase())} added yet.</p>`;
        }

        section.appendChild(itemContainer);
        container.appendChild(section);

        // Initialize SortableJS on the container if there are items to sort
        if (list.length > 0) {
            new Sortable(itemContainer, {
                animation: 150,
                handle: ".drag-handle", // Only allow dragging from the hamburger icon
                onEnd: (evt) => {
                    // Update the underlying data array to match the new DOM order
                    const movedItem = currentFavs[cat].splice(evt.oldIndex, 1)[0];
                    currentFavs[cat].splice(evt.newIndex, 0, movedItem);

                    // Visually update the #1, #2, #3 text without needing a full re-render
                    itemContainer.querySelectorAll(".fav-rank").forEach((el, i) => {
                        el.textContent = `#${i + 1}`;
                    });

                    updateTopAll();
                },
            });
        }
    });
}

function renderActiveServicePills() {
    // This handles visually updating the hardcoded Music pills on page load
    const musicPills = document.querySelectorAll("#settings-listening-container .pill");
    musicPills.forEach((pill) => {
        const id = pill.getAttribute("data-id");
        const isActive = currentServices.listening.includes(id);
        pill.classList.toggle("active", isActive);
        pill.setAttribute("aria-pressed", String(isActive));
    });
}

function setupFavoritesSearch() {
    const favSearchInput = document.getElementById("fav-search-input");
    const favSearchResults = document.getElementById("fav-search-results");

    favSearchInput.oninput = debounce(async (event) => {
        const query = event.target.value.trim();

        if (query.length < 3) {
            favSearchResults.innerHTML = "";
            favSearchResults.style.display = "none";
            return;
        }

        const ytId = parseYouTubeId(query);

        if (ytId) {
            fetch(
                `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`,
            )
                .then((r) => r.json())
                .then((res) => {
                    if (res && res.title) {
                        favSearchResults.innerHTML = "";
                        favSearchResults.style.display = "block";

                        const div = document.createElement("button");
                        div.type = "button";
                        div.className = "settings-search-row";
                        div.innerHTML = `
                        <img src="${res.thumbnail_url ? escapeHtml(res.thumbnail_url) : EMPTY_IMAGE}" class="settings-search-thumb" alt="">
                        <span class="settings-search-body">
                            <span class="settings-search-title"><strong>${escapeHtml(res.title)}</strong></span>
                            <span class="settings-search-sub">YOUTUBE</span>
                        </span>
                    `;
                        div.onclick = () => {
                            addFavorite({
                                id: ytId,
                                title: res.title,
                                type: "youtube",
                                image: res.thumbnail_url,
                            });
                            favSearchResults.innerHTML = "";
                            favSearchInput.value = "";
                        };
                        favSearchResults.appendChild(div);
                    }
                });
            return; // Stop here so it doesn't try to search TMDB for a URL
        }

        try {
            // Fetch everything in parallel
            const [movieRes, tvRes, bookRes, albumRes] = await Promise.all([
                fetch(`${PROXY_URL}/api/tmdb/search/movie?query=${encodeURIComponent(query)}`).then(
                    (r) => r.json(),
                ),
                fetch(`${PROXY_URL}/api/tmdb/search/tv?query=${encodeURIComponent(query)}`).then(
                    (r) => r.json(),
                ),
                fetch(
                    `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5`,
                ).then((r) => r.json()),
                fetch(
                    `${PROXY_URL}/api/music?method=searchAlbums&album=${encodeURIComponent(query)}`,
                )
                    .then((r) => r.json())
                    .catch(() => null),
            ]);

            const [movieResults, tvResults] = await Promise.all([
                classifyTMDBItems((movieRes.results || []).slice(0, 5), PROXY_URL, "movie"),
                classifyTMDBItems((tvRes.results || []).slice(0, 5), PROXY_URL, "tv"),
            ]);

            // Clear UI once before rendering new results
            favSearchResults.innerHTML = "";
            favSearchResults.style.display = "block";

            const seenIds = new Set();

            const createSearchRow = (title, year, type, imageUrl, subtitle, clickAction) => {
                const div = document.createElement("button");
                div.type = "button";
                div.className = "settings-search-row";
                div.innerHTML = `
                    <img src="${imageUrl ? escapeHtml(imageUrl) : EMPTY_IMAGE}" class="settings-search-thumb" alt="">
                    <span class="settings-search-body">
                        <span class="settings-search-title">
                            <strong>${escapeHtml(title)}${escapeHtml(year)}</strong>
                            <span class="settings-search-type">— ${escapeHtml(type)}</span>
                        </span>
                        <span class="settings-search-sub">${escapeHtml(subtitle)}</span>
                    </span>
                `;
                div.onclick = clickAction;
                return div;
            };

            // --- MOVIES ---
            for (const item of movieResults) {
                if (seenIds.has(item.id)) continue;
                seenIds.add(item.id);

                const isAnime = item.is_anime === true;
                const favoriteCategory = isAnime ? "anime" : "movie";
                const year = item.release_date ? ` (${item.release_date.split("-")[0]})` : "";
                const img = item.poster_path
                    ? `https://image.tmdb.org/t/p/w92${item.poster_path}`
                    : EMPTY_IMAGE;

                favSearchResults.appendChild(
                    createSearchRow(
                        item.title,
                        year,
                        isAnime ? "Anime" : "Movie",
                        img,
                        isAnime ? "Anime" : "Movie",
                        () => {
                            addFavorite({
                                id: item.id,
                                title: `${item.title}${year}`,
                                type: "movie",
                                category: favoriteCategory,
                                image: img.replace("w92", "w500"),
                                is_anime: isAnime,
                            });
                            favSearchResults.innerHTML = "";
                            favSearchInput.value = "";
                        },
                    ),
                );
            }

            // --- TV ---
            for (const item of tvResults) {
                if (seenIds.has(item.id)) continue;
                seenIds.add(item.id);

                const isAnime = item.is_anime === true;
                const favoriteCategory = isAnime ? "anime" : "tv";
                const year = item.first_air_date ? ` (${item.first_air_date.split("-")[0]})` : "";
                const img = item.poster_path
                    ? `https://image.tmdb.org/t/p/w92${item.poster_path}`
                    : EMPTY_IMAGE;

                favSearchResults.appendChild(
                    createSearchRow(
                        item.name,
                        year,
                        isAnime ? "Anime" : "TV Show",
                        img,
                        isAnime ? "Anime" : "TV Show",
                        () => {
                            addFavorite({
                                id: item.id,
                                title: `${item.name}${year}`,
                                type: "tv",
                                category: favoriteCategory,
                                image: img.replace("w92", "w500"),
                                is_anime: isAnime,
                            });
                            favSearchResults.innerHTML = "";
                            favSearchInput.value = "";
                        },
                    ),
                );
            }

            // --- BOOKS ---
            bookRes.docs.forEach((book) => {
                if (seenIds.has(book.key)) return;
                seenIds.add(book.key);

                const year = book.first_publish_year ? ` (${book.first_publish_year})` : "";
                const img = book.cover_i
                    ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg`
                    : EMPTY_IMAGE;
                const author = book.author_name ? book.author_name[0] : "Unknown Author";

                favSearchResults.appendChild(
                    createSearchRow(book.title, year, "book", img, author, () => {
                        addFavorite({
                            id: book.key,
                            title: `${book.title}${year}`,
                            type: "book",
                            image: img,
                        });
                        favSearchResults.innerHTML = "";
                        favSearchInput.value = "";
                    }),
                );
            });

            // --- ALBUMS ---
            if (albumRes?.albums) {
                for (const a of albumRes.albums.slice(0, 5)) {
                    const compositeId = encodeURIComponent(`${a.artist}|||${a.name}`);
                    if (seenIds.has(compositeId)) continue;
                    seenIds.add(compositeId);

                    const img = a.image && a.image[2]["#text"] ? a.image[2]["#text"] : EMPTY_IMAGE;

                    favSearchResults.appendChild(
                        createSearchRow(a.name, "", "album", img, a.artist, () => {
                            addFavorite({
                                id: compositeId,
                                title: a.name,
                                type: "album",
                                image: img.replace("92x138", "500x500"),
                            });
                            favSearchResults.innerHTML = "";
                            favSearchInput.value = "";
                        }),
                    );
                }
            }
        } catch (error) {
            console.error("Search error:", error);
        }
    }, 300);
}

// ----------------------------------------
// Profile Mutations (Saves)
// ----------------------------------------
async function saveAllProfileData() {
    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    if (!user) return alert("Session lost. Please log in again.");

    // 1. Get values from the UI
    const nameValue = document.getElementById("edit-name").value;
    const usernameValue = document.getElementById("edit-username").value;
    const avatarValue = document.getElementById("edit-avatar").value;
    const bannerValue = document.getElementById("edit-banner").value;
    const bioValue = document.getElementById("edit-bio").value;
    const websiteValue = document.getElementById("edit-website").value;

    const instagramVal = document.getElementById("edit-instagram").value.trim();
    const snapchatVal = document.getElementById("edit-snapchat").value.trim();
    const tiktokVal = document.getElementById("edit-tiktok").value.trim();
    let youtubeVal = document.getElementById("edit-youtube").value.trim();
    const githubVal = document.getElementById("edit-github").value.trim();
    const redditVal = document.getElementById("edit-reddit").value.trim();
    const goodreadsVal = document.getElementById("edit-goodreads").value.trim();
    const facebookVal = document.getElementById("edit-facebook").value.trim();
    const xVal = document.getElementById("edit-x").value.trim();
    const pinterestVal = document.getElementById("edit-pinterest").value.trim();
    const letterboxdVal = document.getElementById("edit-letterboxd").value.trim();
    const discordVal = document.getElementById("edit-discord").value.trim();
    const appleMusicVal = document.getElementById("edit-apple-music").value.trim();
    const spotifyVal = document.getElementById("edit-spotify").value.trim();
    const listenBrainzShowProfile =
        document.getElementById("listenbrainz-show-profile")?.checked ?? false;

    if (youtubeVal && !youtubeVal.startsWith("@")) youtubeVal = "@" + youtubeVal;

    const showActive = document.getElementById("toggle-active-status")?.checked ?? true;
    const showPaused = document.getElementById("toggle-paused-status")?.checked ?? true;
    const showFandoms = document.getElementById("toggle-fandoms-status")?.checked ?? false;
    const showCharacters = document.getElementById("toggle-characters-status")?.checked ?? false;

    // 2. Update Auth Metadata (Keep this for session consistency)
    const { error: authError } = await supabaseClient.auth.updateUser({
        data: {
            display_name: nameValue,
            username: usernameValue,
            avatar_url: avatarValue,
            banner_url: bannerValue,
        },
    });

    // 3. Update Profiles Table
    const socials = {
        instagram: instagramVal,
        snapchat: snapchatVal,
        tiktok: tiktokVal,
        youtube: youtubeVal,
        github: githubVal,
        reddit: redditVal,
        goodreads: goodreadsVal,
        facebook: facebookVal,
        x: xVal,
        pinterest: pinterestVal,
        letterboxd: letterboxdVal,
        discord: discordVal,
        apple_music: appleMusicVal,
        spotify: spotifyVal,
        listenbrainz_username: document.getElementById("listenbrainz-username-input").value.trim(),
        show_listenbrainz: listenBrainzShowProfile,
    };

    const { error: profileError } = await supabaseClient
        .from("profiles")
        .update({
            display_name: nameValue,
            username: usernameValue,
            avatar_url: avatarValue,
            banner_url: bannerValue,
            bio: bioValue,
            website_url: websiteValue,
            socials,
            favorites: currentFavs,
            services: currentServices,
            show_active_status: showActive,
            show_paused_dropped_status: showPaused,
            show_fandoms: showFandoms,
            show_characters: showCharacters,
        })
        .eq("id", user.id);

    if (authError || profileError) {
        alert("Error: " + (authError?.message || profileError?.message));
    } else {
        alert("Changes saved successfully!");
        window.location.reload();
    }
}

function addFavorite(item) {
    // `type` is the storage/API type (movie/tv); `category` is the favorites
    // bucket (anime for confirmed anime).
    const category = item.category || item.type;

    if (!currentFavs[category]) {
        currentFavs[category] = [];
    }

    if (currentFavs[category].length >= 5) {
        return alert("You can only have 5 favorites per category!");
    }

    const storedItem = { ...item };
    delete storedItem.category;

    currentFavs[category].push(storedItem);
    updateTopAll(); // Syncs the #1s to the 'all' list
    renderFavManager(); // Refresh the UI
}

function updateTopAll() {
    const topMovie = currentFavs.movie?.[0];
    const topTv = currentFavs.tv?.[0];
    const topAnime = currentFavs.anime?.[0];
    const topBook = currentFavs.book?.[0];
    const topAlbum = currentFavs.album?.[0];
    const topYoutube = currentFavs.youtube?.[0];

    currentFavs.all = [topMovie, topTv, topAnime, topBook, topAlbum, topYoutube].filter(Boolean);
}

// ----------------------------------------
// Data Export Pipelines
// ----------------------------------------
function getSelectedExportTypes() {
    return Array.from(document.querySelectorAll(".export-type-checkbox:checked")).map(
        (cb) => cb.value,
    );
}

async function startFullAccountExport(user, rangeType, startDate, endDate, selectedTypes) {
    const statusDiv = document.getElementById("export-status");
    const progressBar = document.getElementById("export-progress-bar");
    const progressText = document.getElementById("export-text");
    const logList = document.getElementById("export-log-list");
    const logContainer = document.getElementById("export-log-container");

    statusDiv.style.display = "block";
    logContainer.style.display = "block";
    logList.innerHTML = "";

    const zip = new JSZip();

    progressText.textContent = "Fetching custom images & maps...";
    const { data: customs } = await supabaseClient
        .from("custom_imgs")
        .select("*")
        .eq("user_id", user.id);
    const customImgMap = new Map();
    (customs || []).forEach((c) =>
        customImgMap.set(`${c.media_type}_${c.media_id}`, {
            poster: c.custom_poster,
            bg: c.custom_background,
        }),
    );

    const rangeFilters = { type: rangeType, start: startDate, end: endDate };

    // --- Build a real step-by-step progress tracker ---
    // Each media type contributes 4 discrete units of work inside
    // generateMediaData (Diary, Watchlist, Statuses) + generateListFiles (Lists).
    const allowedTypes = ["movie", "tv", "anime", "book", "album", "youtube"];
    const typesToExport = (Array.isArray(selectedTypes) ? selectedTypes : []).filter((type) =>
        allowedTypes.includes(type),
    );

    if (typesToExport.length === 0) {
        statusDiv.style.display = "none";
        logContainer.style.display = "none";
        return alert("Please select at least one export type.");
    }

    const STEPS_PER_TYPE = 4;
    const totalSteps =
        1 + // fetching custom images/maps (already done above, counted for smoothness)
        1 + // account settings
        1 + // list details
        typesToExport.length * STEPS_PER_TYPE +
        1 + // zipping
        1; // finalizing download

    let completedSteps = 1; // the custom image/map fetch above already happened
    const progress = {
        step(label) {
            completedSteps++;
            const pct = Math.min(100, Math.round((completedSteps / totalSteps) * 100));
            progressText.textContent = label;
            progressBar.style.width = `${pct}%`;
        },
        set(pct, label) {
            progressBar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
            if (label) progressText.textContent = label;
        },
    };
    // Reflect the already-completed image/map fetch on the bar immediately.
    progressBar.style.width = `${Math.round((completedSteps / totalSteps) * 100)}%`;

    try {
        // 1. Account Settings & Details
        await exportAccountSettings(zip, user, customImgMap);
        progress.step("Exported Account Settings...");

        await exportListDetails(zip, user);
        progress.step("Exported List Details...");

        // 2. Media Specific Exports based on selected types
        if (typesToExport.includes("movie")) {
            await exportMovies(zip, user, rangeFilters, customImgMap, progress);
        }
        if (typesToExport.includes("tv")) {
            await exportTV(zip, user, rangeFilters, customImgMap, progress);
        }
        if (typesToExport.includes("anime")) {
            await exportAnime(zip, user, rangeFilters, customImgMap, progress);
        }
        if (typesToExport.includes("book")) {
            await exportBooks(zip, user, rangeFilters, customImgMap, progress);
        }
        if (typesToExport.includes("album")) {
            await exportMusic(zip, user, rangeFilters, customImgMap, progress);
        }
        if (typesToExport.includes("youtube")) {
            await exportYouTube(zip, user, rangeFilters, customImgMap, progress);
        }

        const content = await zip.generateAsync({ type: "blob" }, (metadata) => {
            // JSZip reports its own internal 0-100% while compressing; blend that
            // into the remaining slice of the bar reserved for "Zipping files...".
            const zipStartPct = Math.round((completedSteps / totalSteps) * 100);
            const zipEndPct = Math.round(((completedSteps + 1) / totalSteps) * 100);
            const blended = zipStartPct + (zipEndPct - zipStartPct) * (metadata.percent / 100);
            progress.set(blended, `Zipping files... ${Math.round(metadata.percent)}%`);
        });
        const url = URL.createObjectURL(content);

        completedSteps++; // zipping step is now fully complete
        progress.step("Finalizing download...");

        const now = new Date();
        const dateStr = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}${now.getFullYear()}`;
        const filename = `Catalogd_${user.user_metadata?.username || "user"}_${dateStr}.zip`;

        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();

        progress.set(100, "Export Complete!");
    } catch (e) {
        console.error(e);
        alert("Export failed: " + e.message);
    }
}

async function exportAccountSettings(zip, user, customImgMap) {
    const folder = zip.folder("Account").folder("Settings");

    const { data: profile } = await supabaseClient
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();
    if (!profile) return;

    // Header Info
    const headerInfo = [
        ["Field", "Value"],
        ["Display Name", profile.display_name || ""],
        ["Username", profile.username || ""],
        ["Bio", profile.bio || ""],
        ["Website", profile.website_url || ""],
    ];
    folder.file("HeaderInfo.csv", Papa.unparse(headerInfo));

    // Confirm legacy favorites through the API before exporting their category.
    const classifiedFavorites = profile.favorites
        ? await classifyFavorites(profile.favorites, PROXY_URL)
        : null;
    const favoritesForExport = classifiedFavorites
        ? Object.fromEntries(
              MEDIA_CATEGORIES.map((category) => [category, classifiedFavorites[category] || []]),
          )
        : null;
    const favsData = buildFavsCsvArray(favoritesForExport, customImgMap);

    // We still need to populate the exportTitleCache locally for the rest of the zip process
    if (favoritesForExport) {
        for (const [type, list] of Object.entries(favoritesForExport)) {
            for (const item of list) {
                exportTitleCache.set(`${type}_${item.id}`, item.title);
            }
        }
    }

    folder.file("Favorites.csv", Papa.unparse(favsData));
    addExportLog("Account Settings", "Exported profile & favorites", "success");
}

async function exportMovies(zip, user, filters, customImgMap, progress) {
    console.log("[Export] Starting Movies Export...");
    try {
        const folder = zip.folder("Movies");
        const animeOptions = { excludeAnime: true };

        await generateMediaData(
            folder,
            user,
            ["movie"],
            filters,
            customImgMap,
            progress,
            true,
            animeOptions,
        );
        await generateListFiles(folder, user, ["movie"], customImgMap, progress, animeOptions);
        console.log("[Export] Movies Export Complete.");
    } catch (e) {
        console.error("[Export Error] Failed in exportMovies:", e);
        addExportLog("Movies", `Fatal error: ${e.message}`, "error");
    }
}

async function exportTV(zip, user, filters, customImgMap, progress) {
    console.log("[Export] Starting TV Export...");
    try {
        const folder = zip.folder("TV Shows");
        const animeOptions = { excludeAnime: true };

        await generateMediaData(
            folder,
            user,
            ["tv"],
            filters,
            customImgMap,
            progress,
            true,
            animeOptions,
        );
        await generateListFiles(folder, user, ["tv"], customImgMap, progress, animeOptions);
        console.log("[Export] TV Export Complete.");
    } catch (e) {
        console.error("[Export Error] Failed in exportTV:", e);
        addExportLog("TV Shows", `Fatal error: ${e.message}`, "error");
    }
}

async function exportAnime(zip, user, filters, customImgMap, progress) {
    console.log("[Export] Starting Anime Export...");
    try {
        const folder = zip.folder("Anime");
        const animeOptions = { animeOnly: true };

        await generateMediaData(
            folder,
            user,
            ["movie", "tv"],
            filters,
            customImgMap,
            progress,
            true,
            animeOptions,
        );
        await generateListFiles(
            folder,
            user,
            ["movie", "tv"],
            customImgMap,
            progress,
            animeOptions,
        );
        console.log("[Export] Anime Export Complete.");
    } catch (e) {
        console.error("[Export Error] Failed in exportAnime:", e);
        addExportLog("Anime", `Fatal error: ${e.message}`, "error");
    }
}

async function exportBooks(zip, user, filters, customImgMap, progress) {
    try {
        const folder = zip.folder("Books");
        await generateMediaData(folder, user, ["book"], filters, customImgMap, progress, false);
        await generateListFiles(folder, user, ["book"], customImgMap, progress);
    } catch (e) {
        console.error("Books Error:", e);
    }
}

async function exportMusic(zip, user, filters, customImgMap, progress) {
    try {
        const folder = zip.folder("Music");
        await generateMediaData(folder, user, ["album"], filters, customImgMap, progress, false);
        await generateListFiles(folder, user, ["album"], customImgMap, progress);
    } catch (e) {
        console.error("Music Error:", e);
    }
}

async function exportYouTube(zip, user, filters, customImgMap, progress) {
    try {
        const folder = zip.folder("YouTube");
        await generateMediaData(folder, user, ["youtube"], filters, customImgMap, progress, false);
        await generateListFiles(folder, user, ["youtube"], customImgMap, progress);
    } catch (e) {
        console.error("YouTube Error:", e);
    }
}

async function getExportTitle(id, type) {
    if (!id) return "Unknown Title";
    const cacheKey = `${type}_${id}`;
    if (exportTitleCache.has(cacheKey)) return exportTitleCache.get(cacheKey);

    let title = "Unknown Title";
    try {
        if (type === "movie") {
            const res = await fetch(`${PROXY_URL}/api/tmdb/movie/${id}`).then((r) => r.json());
            title = res.title || title;
        } else if (type === "tv") {
            const res = await fetch(`${PROXY_URL}/api/tmdb/tv/${id}`).then((r) => r.json());
            title = res.name || title;
        } else if (type === "book") {
            const formattedId = id.startsWith("/") ? id : `/works/${id}`;
            const res = await fetch(`https://openlibrary.org${formattedId}.json`).then((r) =>
                r.json(),
            );
            title = res.title || title;
        } else if (type === "album") {
            const parts = decodeURIComponent(id).split("|||");
            title = parts[1] || parts[0] || title;
        } else if (type === "youtube") {
            const res = await fetch(
                `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
            ).then((r) => r.json());
            title = res.title || title;
        }
    } catch (e) {
        console.warn(`Could not resolve title for ${type} ${id}`);
    }

    exportTitleCache.set(cacheKey, title);
    // 50ms buffer to respect API rate limits during bulk exports
    await new Promise((r) => setTimeout(r, 50));
    return title;
}

async function exportListDetails(zip, user) {
    const folder = zip.folder("Account").folder("Lists");
    const { data: lists } = await supabaseClient
        .from("media_lists")
        .select("*")
        .eq("user_id", user.id);

    const listCsv = [["List ID", "Name", "Description", "Is Public", "Is Ranked", "Created At"]];
    (lists || []).forEach((l) => {
        listCsv.push([l.id, l.name, l.description || "", l.is_public, l.is_ranked, l.created_at]);
    });

    folder.file("List Details.csv", Papa.unparse(listCsv));
    addExportLog("List Details", `Exported metadata for ${lists?.length || 0} lists`, "success");
}

async function generateMediaData(
    folder,
    user,
    typesArray,
    filters,
    customImgMap,
    progress,
    isLetterboxd,
    animeOptions = {},
) {
    const typeLabel = typesArray.join("/");
    console.log(`[Export] Generating Data for: ${typeLabel}`);

    try {
        // 1. DIARY
        console.log(`[Export] Fetching Diary for ${typeLabel}`);
        progress.step(`Exporting ${typeLabel} Diary...`);
        const diaryHeaders = isLetterboxd
            ? [
                  "tmdbID",
                  "Title",
                  "Year",
                  "Rating",
                  "WatchedDate",
                  "Rewatch",
                  "Tags",
                  "Review",
                  "Custom Poster",
                  "Custom Background",
              ]
            : [
                  "ID",
                  "Title",
                  "Rating",
                  "Date",
                  "Rewatch",
                  "Tags",
                  "Notes",
                  "Custom Poster",
                  "Custom Background",
              ];

        const diaryCsv = [diaryHeaders];
        let diaryQuery = supabaseClient
            .from("media_logs")
            .select("*")
            .eq("user_id", user.id)
            .in("media_type", typesArray);

        if (filters.type === "range") {
            if (filters.start)
                diaryQuery = diaryQuery.gte("created_at", `${filters.start}T00:00:00.000Z`);
            if (filters.end)
                diaryQuery = diaryQuery.lte("created_at", `${filters.end}T23:59:59.999Z`);
        }

        const { data: diaryLogs, error: diaryError } = await diaryQuery;
        if (diaryError) throw new Error(`Diary Query Error: ${diaryError.message}`);

        const filteredDiaryLogs = await filterExportRows(diaryLogs || [], animeOptions, true);

        for (const log of filteredDiaryLogs) {
            console.log(`[Export] Processing Diary Log ID: ${log.id}`);
            const title = log.media_title || "Unknown Title";
            const custom = customImgMap.get(`${log.media_type}_${log.media_id}`) || {
                poster: "",
                bg: "",
            };
            // Every exported Diary log gets an additional "catalogd" tag appended,
            // regardless of media type (movie/tv/book/album/youtube).
            const tags = [...(log.tags || []), "catalogd"].join(", ");

            // Safe date fallback
            let date = log.watched_on;
            if (!date && log.created_at) date = log.created_at.split("T")[0];
            if (!date) date = "";

            if (isLetterboxd) {
                diaryCsv.push([
                    log.media_id,
                    title,
                    "",
                    log.rating || "",
                    date,
                    log.is_rewatch ? "Yes" : "",
                    tags,
                    log.notes || "",
                    custom.poster,
                    custom.bg,
                ]);
            } else {
                diaryCsv.push([
                    log.media_id,
                    title,
                    log.rating || "",
                    date,
                    log.is_rewatch ? "Yes" : "No",
                    tags,
                    log.notes || "",
                    custom.poster,
                    custom.bg,
                ]);
            }
        }
        folder.file("Diary.csv", Papa.unparse(diaryCsv));

        // 2. WATCHLIST
        console.log(`[Export] Fetching Watchlist for ${typeLabel}`);
        progress.step(`Exporting ${typeLabel} Watchlist...`);
        const wlHeaders = isLetterboxd
            ? ["tmdbID", "Title", "Date", "Custom Poster", "Custom Background"]
            : ["ID", "Title", "Date Added", "Custom Poster", "Custom Background"];

        const wlCsv = [wlHeaders];
        const { data: wlLogs, error: wlError } = await supabaseClient
            .from("user_watchlist")
            .select("*")
            .eq("user_id", user.id)
            .in("media_type", typesArray);
        if (wlError) throw new Error(`Watchlist Query Error: ${wlError.message}`);

        const filteredWlLogs = await filterExportRows(wlLogs || [], animeOptions, true);

        for (const log of filteredWlLogs) {
            const title = log.media_title || "Unknown Title";
            const custom = customImgMap.get(`${log.media_type}_${log.media_id}`) || {
                poster: "",
                bg: "",
            };
            const date = log.created_at ? log.created_at.split("T")[0] : "";
            wlCsv.push([log.media_id, title, date, custom.poster, custom.bg]);
        }
        folder.file("Watchlist.csv", Papa.unparse(wlCsv));

        // 3. STATUSES
        console.log(`[Export] Fetching Statuses for ${typeLabel}`);
        progress.step(`Exporting ${typeLabel} Statuses...`);
        const statHeaders = isLetterboxd
            ? ["tmdbID", "Title", "Status", "Date", "Custom Poster", "Custom Background"]
            : ["ID", "Title", "Status", "Last Updated", "Custom Poster", "Custom Background"];

        const statCsv = [statHeaders];
        const { data: statLogs, error: statError } = await supabaseClient
            .from("media_status")
            .select("*")
            .eq("user_id", user.id)
            .in("media_type", typesArray);
        if (statError) throw new Error(`Status Query Error: ${statError.message}`);

        const filteredStatLogs = await filterExportRows(statLogs || [], animeOptions, true);
        for (const log of filteredStatLogs) {
            const title = log.media_title || "Unknown Title";
            const custom = customImgMap.get(`${log.media_type}_${log.media_id}`) || {
                poster: "",
                bg: "",
            };
            const date = log.updated_at ? log.updated_at.split("T")[0] : "";
            statCsv.push([log.media_id, title, log.status, date, custom.poster, custom.bg]);
        }
        folder.file("Statuses.csv", Papa.unparse(statCsv));

        addExportLog(typeLabel, `Core data exported`, "success");
    } catch (error) {
        console.error(`[Export Error] generateMediaData failure for ${typeLabel}:`, error);
        throw error; // Bubble up to specific export function
    }
}

async function resolveExportAnime(type, id) {
    if (!["movie", "tv"].includes(type)) return false;

    const cacheKey = `${type}_${id}`;
    if (exportAnimeCache.has(cacheKey)) {
        return exportAnimeCache.get(cacheKey);
    }

    let isAnime = null;
    try {
        isAnime = await resolveAnimeClassification(PROXY_URL, type, id);
    } catch (e) {
        console.warn(`Could not classify anime for export: ${type} ${id}`, e);
    }

    if (isAnime !== null) {
        exportAnimeCache.set(cacheKey, isAnime);
    }
    // Small buffer to respect TMDB rate limits during bulk exports.
    await new Promise((r) => setTimeout(r, 50));
    return isAnime;
}

async function filterExportRows(rows, animeOptions = {}, resolveMissing = false) {
    if (!animeOptions.animeOnly && !animeOptions.excludeAnime) {
        return rows;
    }

    const output = [];

    for (const row of rows) {
        let isAnime = row.is_anime;

        // Old diary, watchlist, status, and list rows may not have a stored value.
        if (
            resolveMissing &&
            typeof isAnime !== "boolean" &&
            ["movie", "tv"].includes(row.media_type)
        ) {
            isAnime = await resolveExportAnime(row.media_type, row.media_id);
        }

        const unconfirmedMovieTv =
            ["movie", "tv"].includes(row.media_type) && isAnime !== true && isAnime !== false;

        if (animeOptions.animeOnly && isAnime !== true) continue;
        if (animeOptions.excludeAnime && (isAnime === true || unconfirmedMovieTv)) continue;

        output.push(row);
    }

    return output;
}

async function generateListFiles(
    parentFolder,
    user,
    typesArray,
    customImgMap,
    progress,
    animeOptions = {},
) {
    try {
        console.log(`[Export] Processing Lists for ${typesArray}`);
        progress.step(`Processing Custom Lists for ${typesArray.join("/")}...`);

        const { data: lists, error: listError } = await supabaseClient
            .from("media_lists")
            .select("*")
            .eq("user_id", user.id);
        if (listError) throw new Error(`List Query Error: ${listError.message}`);
        if (!lists || lists.length === 0) return;

        const listFolder = parentFolder.folder("Lists");

        for (const list of lists) {
            const { data: items, error: itemError } = await supabaseClient
                .from("list_items")
                .select("*")
                .eq("list_id", list.id)
                .in("media_type", typesArray)
                .order("rank", { ascending: true });

            if (itemError)
                throw new Error(`List Item Query Error for List ${list.id}: ${itemError.message}`);

            const filteredItems = await filterExportRows(items || [], animeOptions, true);

            if (filteredItems.length > 0) {
                const listCsv = [
                    ["Position", "tmdbID", "Title", "Custom Poster", "Custom Background"],
                ];

                for (let i = 0; i < filteredItems.length; i++) {
                    const item = filteredItems[i];
                    const title = await getExportTitle(item.media_id, item.media_type);
                    const custom = customImgMap.get(`${item.media_type}_${item.media_id}`) || {
                        poster: "",
                        bg: "",
                    };
                    const position = list.is_ranked ? item.rank || i + 1 : "";

                    listCsv.push([position, item.media_id, title, custom.poster, custom.bg]);
                }

                const safeFileName = list.name.replace(/[/\\?%*:|"<>]/g, "-");
                listFolder.file(`${safeFileName}.csv`, Papa.unparse(listCsv));
                addExportLog("List", `Created ${safeFileName}.csv`, "success");
            }
        }
    } catch (error) {
        console.error(`[Export Error] generateListFiles failure:`, error);
        throw error;
    }
}

function addExportLog(title, message, type) {
    const logList = document.getElementById("export-log-list");
    const li = document.createElement("li");
    li.className = "settings-log-item";

    const isSuccess = type === "success";
    const icon = isSuccess ? "🎬" : "❌";

    li.innerHTML = `<span class="log-title ${isSuccess ? "is-success" : "is-error"}">${icon} ${escapeHtml(title)}</span>: <span class="log-message">${escapeHtml(message)}</span>`;
    logList.prepend(li);
}

async function processListData(rawData, userId) {
    const statusDiv = document.getElementById("import-status");
    const progressBar = document.getElementById("import-progress-bar");
    const progressText = document.getElementById("import-text");
    const logList = document.getElementById("import-log-list");

    statusDiv.style.display = "block";
    document.getElementById("import-log-container").style.display = "block";
    logList.innerHTML = "";

    const parsedList = parseLetterboxdListCsv(rawData);
    if (parsedList.error) return alert(parsedList.error);

    const { listName, listDescription, movieRows } = parsedList;

    try {
        progressText.textContent = `Creating list: ${listName}...`;

        const { data: newList, error: listError } = await supabaseClient
            .from("media_lists")
            .insert({
                user_id: userId,
                name: listName,
                description: listDescription,
                is_public: true,
            })
            .select()
            .single();

        if (listError) throw listError;

        let successCount = 0;

        for (let i = 0; i < movieRows.length; i++) {
            const row = movieRows[i];
            const title = row[1]; // Index 1 is 'Name'
            const year = row[2]; // Index 2 is 'Year'

            const progress = Math.round(((i + 1) / movieRows.length) * 100);
            progressBar.style.width = `${progress}%`;
            progressText.textContent = `Adding to ${listName}: ${title}`;

            const mediaInfo = await resolveMedia(title, year);
            if (mediaInfo) {
                const itemPayload = {
                    list_id: newList.id,
                    media_id: String(mediaInfo.id),
                    media_type: mediaInfo.type,
                    media_title: title,
                };
                if (typeof mediaInfo.isAnime === "boolean") {
                    itemPayload.is_anime = mediaInfo.isAnime;
                }

                const { error: itemError } = await supabaseClient
                    .from("list_items")
                    .insert(itemPayload);

                if (!itemError) {
                    addImportLog(title, "Added to list", "success");
                    successCount++;
                } else {
                    addImportLog(title, "Error adding to list", "error");
                }
            } else {
                addImportLog(title, "Not found on TMDB", "error");
            }
            await new Promise((r) => setTimeout(r, 150));
        }

        progressText.textContent = "List import complete!";
        alert(`Imported "${listName}" with ${successCount} items.`);
    } catch (err) {
        console.error(err);
        alert("Failed to create list: " + err.message);
    }
}

// ----------------------------------------
// Data Import Pipeline
// ----------------------------------------
async function startImport(data, userId) {
    const statusDiv = document.getElementById("import-status");
    const progressBar = document.getElementById("import-progress-bar");
    const progressText = document.getElementById("import-text");
    const logList = document.getElementById("import-log-list");
    const shouldOverwrite = document.getElementById("overwrite-toggle").checked;

    statusDiv.style.display = "block";
    document.getElementById("import-log-container").style.display = "block";
    logList.innerHTML = "";

    let successCount = 0;
    let skipCount = 0;
    let failCount = 0;
    let overwriteCount = 0;

    for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const title = row.Name || "Unknown Title";
        const progress = Math.round(((i + 1) / data.length) * 100);

        progressBar.style.width = `${progress}%`;
        progressText.textContent = `Processing ${i + 1}/${data.length}: ${title}`;

        try {
            const mediaInfo = await resolveMedia(title, row.Year);
            if (!mediaInfo) {
                addImportLog(title, "Could not find on TMDB", "error");
                failCount++;
                continue;
            }

            const watchedDate = row["Watched Date"] || row.Date;
            const rowRating = parseFloat(row.Rating) || 0;

            // 1. Look for an existing match
            const { data: existing } = await supabaseClient
                .from("media_logs")
                .select("id")
                .eq("user_id", userId)
                .eq("media_id", String(mediaInfo.id))
                .eq("watched_on", watchedDate)
                .maybeSingle();

            const isRewatch = row.Rewatch === "Yes";
            let payloadId = null;

            if (existing) {
                if (shouldOverwrite) {
                    payloadId = existing.id;
                    addImportLog(title, "Updated/Overwritten", "success");
                    overwriteCount++;
                } else {
                    addImportLog(title, "Already in Catalogd (Skipped)", "warning");
                    skipCount++;
                    continue;
                }
            } else {
                successCount++;
            }

            const payload = buildImportPayload(
                userId,
                mediaInfo,
                title,
                watchedDate,
                rowRating,
                isRewatch,
                payloadId,
            );

            const { error } = await supabaseClient.from("media_logs").upsert(payload);
            if (error) throw error;
        } catch (err) {
            console.error(err);
            addImportLog(title, "Database error", "error");
            failCount++;
        }

        await new Promise((r) => setTimeout(r, 200));
    }

    progressText.textContent = `Import Complete!`;
    alert(
        `Finished!\nNew: ${successCount}\nOverwritten: ${overwriteCount}\nSkipped: ${skipCount}\nFailed: ${failCount}`,
    );
}

window.handleAdvancedImport = async (type) => {
    const fileInput = document.getElementById(`import-${type}-input`);
    const file = fileInput.files[0];
    if (!file) return alert(`Please select the ${type} CSV file.`);

    const {
        data: { user },
    } = await supabaseClient.auth.getUser();

    Papa.parse(file, {
        header: false,
        skipEmptyLines: true,
        complete: (results) => {
            if (type === "list") {
                processListData(results.data, user.id);
            } else {
                const rows = parseAdvancedCsv(results.data);
                processAdvancedData(type, rows, user.id);
            }
        },
    });
};

async function processAdvancedData(importType, data, userId) {
    const statusDiv = document.getElementById("import-status");
    const progressBar = document.getElementById("import-progress-bar");
    const progressText = document.getElementById("import-text");
    const logList = document.getElementById("import-log-list");

    statusDiv.style.display = "block";
    document.getElementById("import-log-container").style.display = "block";
    logList.innerHTML = "";

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const title = row.Name || "Unknown";
        const progress = Math.round(((i + 1) / data.length) * 100);
        progressBar.style.width = `${progress}%`;
        progressText.textContent = `Syncing ${importType}: ${title}`;

        try {
            const mediaInfo = await resolveMedia(title, row.Year);
            if (!mediaInfo) {
                addImportLog(title, "Not found on TMDB", "error");
                failCount++;
                continue;
            }

            if (importType === "watchlist") {
                // WATCHLIST: Insert into user_watchlist table
                const watchlistPayload = {
                    user_id: userId,
                    media_id: String(mediaInfo.id),
                    media_type: mediaInfo.type,
                    media_title: title,
                };
                if (typeof mediaInfo.isAnime === "boolean") {
                    watchlistPayload.is_anime = mediaInfo.isAnime;
                }

                const { error } = await supabaseClient
                    .from("user_watchlist")
                    .upsert(watchlistPayload, { onConflict: "user_id, media_id, media_type" }); // Prevents duplicates if constraint exists

                if (error) throw error;
                addImportLog(title, "Added to Watchlist", "success");
            } else {
                // REVIEWS or LIKES: Update existing logs in media_logs
                const { data: existingLogs } = await supabaseClient
                    .from("media_logs")
                    .select("id")
                    .eq("user_id", userId)
                    .eq("media_id", String(mediaInfo.id));

                if (!existingLogs || existingLogs.length === 0) {
                    addImportLog(title, "No existing diary log found to update", "warning");
                    failCount++;
                } else {
                    for (const log of existingLogs) {
                        let updateData = {};
                        if (importType === "reviews") updateData.notes = row.Review;
                        if (importType === "likes") updateData.is_liked = true;

                        await supabaseClient.from("media_logs").update(updateData).eq("id", log.id);
                    }
                    addImportLog(title, `Updated ${importType}`, "success");
                }
            }
            successCount++;
        } catch (err) {
            console.error(err);
            failCount++;
        }
        await new Promise((r) => setTimeout(r, 150));
    }

    progressText.textContent = `${importType} sync complete!`;
    alert(`Import Finished!\nSuccess: ${successCount}\nFailed/Skipped: ${failCount}`);
}

async function resolveMedia(title, year) {
    if (!title) return null;

    const query = encodeURIComponent(title);
    const movieUrl = `${PROXY_URL}/api/tmdb/search/movie?query=${query}&year=${year || ""}`;

    try {
        const res = await fetch(movieUrl).then((r) => r.json());

        if (res.results && res.results.length > 0) {
            const movieId = res.results[0].id;
            // Fetch full details to get the runtime
            const details = await fetch(`${PROXY_URL}/api/tmdb/movie/${movieId}`).then((r) =>
                r.json(),
            );

            return {
                id: movieId,
                type: "movie",
                runtime: details.runtime || 0, // Movies use .runtime
                isAnime: getAnimeClassification({ ...details, media_type: "movie" }),
            };
        }

        // Fallback for TV
        const tvUrl = `${PROXY_URL}/api/tmdb/search/tv?query=${query}&first_air_date_year=${year || ""}`;
        const tvRes = await fetch(tvUrl).then((r) => r.json());

        if (tvRes.results && tvRes.results.length > 0) {
            const tvId = tvRes.results[0].id;
            const details = await fetch(`${PROXY_URL}/api/tmdb/tv/${tvId}`).then((r) => r.json());

            return {
                id: tvId,
                type: "tv",
                // TV shows use episode_run_time (an array)
                runtime: details.episode_run_time ? details.episode_run_time[0] : 0,
                isAnime: getAnimeClassification({ ...details, media_type: "tv" }),
            };
        }
    } catch (e) {
        console.error("TMDB Resolve Error:", e);
        return null;
    }
    return null;
}

function setupBulkInteractions(albumsArray) {
    window.bulkRatings = new Array(albumsArray.length).fill(0);
    window.bulkLikes = new Array(albumsArray.length).fill(false);

    const applyRating = (stars, index, rating) => {
        window.bulkRatings[index] = rating;
        stars.forEach((s) => {
            const sVal = parseInt(s.dataset.val);
            s.classList.toggle("is-full", sVal <= rating);
            s.classList.toggle("is-half", sVal > rating && sVal - 0.5 === rating);
        });
    };

    // 1. Setup Stars (With Half-Star Visuals)
    document.querySelectorAll(".mini-star-rater").forEach((rater) => {
        const index = rater.dataset.index;
        const stars = rater.querySelectorAll(".bulk-star");

        stars.forEach((star) => {
            star.onclick = (e) => {
                const rect = star.getBoundingClientRect();
                const isLeftHalf = e.clientX - rect.left < rect.width / 2;
                const val = parseInt(star.dataset.val);
                applyRating(stars, index, isLeftHalf ? val - 0.5 : val);
            };
            star.onkeydown = (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    applyRating(stars, index, parseInt(star.dataset.val));
                }
            };
        });
    });

    // 2. Setup Likes
    document.querySelectorAll(".bulk-like-btn").forEach((btn) => {
        const index = btn.dataset.index;
        btn.onclick = () => {
            window.bulkLikes[index] = !window.bulkLikes[index];
            btn.classList.toggle("active", window.bulkLikes[index]);
            btn.setAttribute("aria-pressed", String(window.bulkLikes[index]));
        };
    });

    // 3. Setup Toggle All Button
    const toggleBtn = document.getElementById("bulk-toggle-all-btn");
    if (toggleBtn) {
        toggleBtn.onclick = () => {
            const checkboxes = document.querySelectorAll(".bulk-import-checkbox");
            const isDeselecting = toggleBtn.textContent === "Deselect All";

            checkboxes.forEach((cb) => (cb.checked = !isDeselecting));
            toggleBtn.textContent = isDeselecting ? "Select All" : "Deselect All";
        };
    }
}

function addImportLog(title, message, type) {
    const logList = document.getElementById("import-log-list");
    const li = document.createElement("li");
    li.className = "settings-log-item";

    let titleClass = "is-warning";
    let icon = "⏭️";
    if (type === "error") {
        titleClass = "is-error";
        icon = "❌";
    } else if (type === "success") {
        titleClass = "is-success";
        icon = "✅";
    }

    li.innerHTML = `<span class="log-title ${titleClass}">${icon} ${escapeHtml(title)}</span>: <span class="log-message">${escapeHtml(message)}</span>`;
    logList.prepend(li);
}

// ----------------------------------------
// Event Delegation
// ----------------------------------------
window.toggleServicePill = (pill, category) => {
    const id = pill.dataset.id;
    const isActive = pill.classList.contains("active");
    pill.classList.toggle("active", !isActive);
    pill.setAttribute("aria-pressed", String(!isActive));

    if (isActive) {
        currentServices[category] = currentServices[category].filter((val) => val !== id);
    } else if (!currentServices[category].includes(id)) {
        currentServices[category].push(id);
    }
};

document.getElementById("start-listenbrainz-sync-btn").onclick = async () => {
    const username = document.getElementById("listenbrainz-username-input").value.trim();
    const syncType = document.getElementById("listenbrainz-sync-type").value;
    const limit = document.getElementById("listenbrainz-sync-limit").value;

    if (!username) return alert("Please enter a ListenBrainz username.");

    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    if (!user) return alert("Session lost. Please log in again.");

    const { data: profile } = await supabaseClient
        .from("profiles")
        .select("socials")
        .eq("id", user.id)
        .single();
    await supabaseClient
        .from("profiles")
        .update({
            socials: {
                ...(profile?.socials || {}),
                listenbrainz_username: username,
                show_listenbrainz:
                    document.getElementById("listenbrainz-show-profile")?.checked ?? false,
            },
        })
        .eq("id", user.id);

    const statusDiv = document.getElementById("import-status");
    const progressBar = document.getElementById("import-progress-bar");
    const progressText = document.getElementById("import-text");
    const logList = document.getElementById("import-log-list");

    statusDiv.style.display = "block";
    document.getElementById("import-log-container").style.display = "block";
    logList.innerHTML = "";
    progressBar.style.width = "10%";
    progressText.textContent = `Fetching data from ListenBrainz for @${username}...`;

    try {
        let url = "";
        if (syncType === "top") {
            url = `${PROXY_URL}/api/listenbrainz?method=getTopReleases&user=${encodeURIComponent(username)}&limit=${limit}`;
        } else {
            url = `${PROXY_URL}/api/listenbrainz?method=getRecentListens&user=${encodeURIComponent(username)}&limit=${limit}`;
        }

        const res = await fetch(url).then((r) => r.json());
        if (res.error) throw new Error(res.message);

        let itemsToProcess = [];

        // 1. Parse based on type
        if (syncType === "top" && res.releases) {
            itemsToProcess = res.releases.map((a) => ({
                artist: a.artist,
                name: a.name, // Album Name
                image: a.image?.[3]?.["#text"] || "",
                isTrack: false,
            }));
        } else if (syncType === "recent" && res.listens) {
            // Map directly to individual tracks!
            const rawTracks = res.listens.slice(0, parseInt(limit));

            rawTracks.forEach((t) => {
                const albumName = t.release;
                const artistName = t.artist;
                const trackName = t.track;

                // Catalogd requires an album to group the track under.
                // Skip ListenBrainz listens that have no release name.
                if (albumName) {
                    itemsToProcess.push({
                        isTrack: true,
                        trackName: trackName,
                        artist: artistName,
                        name: albumName,
                        image: t.image?.[3]?.["#text"] || "",
                    });
                }
            });
        }

        if (itemsToProcess.length === 0) {
            progressText.textContent = "No valid data found.";
            return (progressBar.style.width = "100%");
        }

        progressText.textContent = "Data fetched! Opening review modal...";
        progressBar.style.width = "100%";

        const listContainer = document.getElementById("bulk-log-list");
        listContainer.innerHTML = "";

        // 2. Generate the UI Modal
        itemsToProcess.forEach((item, index) => {
            const rawId = `${item.artist}|||${item.name}`;
            const displayName = item.isTrack ? item.trackName : item.name;
            const displaySub = item.isTrack ? `${item.artist} (from ${item.name})` : item.artist;

            listContainer.innerHTML += `
                <div class="bulk-log-item" data-id="${escapeHtml(rawId)}" data-image="${escapeHtml(item.image || "")}" data-istrack="${item.isTrack}" data-trackname="${encodeURIComponent(item.trackName || "")}" data-artist="${encodeURIComponent(item.artist)}" data-album="${encodeURIComponent(item.name)}">
                    <input type="checkbox" class="bulk-import-checkbox" checked aria-label="Select ${escapeHtml(displayName)}">
                    <img src="${item.image ? escapeHtml(item.image) : EMPTY_IMAGE}" class="bulk-log-image" alt="">
                    <div class="bulk-log-info">
                        <div class="bulk-log-name">${escapeHtml(displayName)}</div>
                        <div class="bulk-log-sub">${escapeHtml(displaySub)}</div>
                    </div>
                    <div class="mini-star-rater" data-index="${index}" role="group" aria-label="Rating for ${escapeHtml(displayName)}">
                        <span class="bulk-star" data-val="1" role="button" tabindex="0" aria-label="1 star">★</span>
                        <span class="bulk-star" data-val="2" role="button" tabindex="0" aria-label="2 stars">★</span>
                        <span class="bulk-star" data-val="3" role="button" tabindex="0" aria-label="3 stars">★</span>
                        <span class="bulk-star" data-val="4" role="button" tabindex="0" aria-label="4 stars">★</span>
                        <span class="bulk-star" data-val="5" role="button" tabindex="0" aria-label="5 stars">★</span>
                    </div>
                    <button type="button" class="bulk-like-btn action-btn-icon" data-index="${index}" aria-label="Like ${escapeHtml(displayName)}" aria-pressed="false">
                        <span class="heart-icon" aria-hidden="true">❤</span>
                    </button>
                </div>
            `;
        });

        setTimeout(() => {
            statusDiv.style.display = "none";
            document.getElementById("import-log-container").style.display = "none";
        }, 1000);

        bulkLogDialog?.open(document.getElementById("start-listenbrainz-sync-btn"));
        setupBulkInteractions(itemsToProcess);
    } catch (err) {
        console.error(err);
        progressText.textContent = "Error during sync.";
        alert("Failed to import ListenBrainz history: " + err.message);
    }
};

document.getElementById("save-bulk-logs-btn").onclick = async () => {
    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    const items = document.querySelectorAll(".bulk-log-item");
    const today = new Date().toISOString().split("T")[0];
    const btn = document.getElementById("save-bulk-logs-btn");

    btn.textContent = "Saving... (This may take a moment)";
    btn.disabled = true;

    let successCount = 0;

    for (let i = 0; i < items.length; i++) {
        const item = items[i];

        // NEW: Check if this item is selected. If not, skip it!
        const checkbox = item.querySelector(".bulk-import-checkbox");
        if (!checkbox || !checkbox.checked) continue;

        const compositeId = item.dataset.id;
        const image = item.dataset.image;
        const isTrack = item.dataset.istrack === "true";

        const trackName = decodeURIComponent(item.dataset.trackname);
        const artist = decodeURIComponent(item.dataset.artist);
        const album = decodeURIComponent(item.dataset.album);

        const rating = window.bulkRatings[i];
        const isLiked = window.bulkLikes[i];

        let payload = {
            user_id: user.id,
            media_id: compositeId,
            media_type: "album",
            media_title: isTrack ? trackName : album,
            rating: rating,
            is_liked: isLiked,
            image_url: image,
            watched_on: today,
            created_at: new Date().toISOString(),
        };

        if (isTrack) {
            try {
                const albumRes = await fetch(
                    `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}`,
                ).then((r) => r.json());

                if (albumRes.album && albumRes.album.tracks && albumRes.album.tracks.track) {
                    const trackList = Array.isArray(albumRes.album.tracks.track)
                        ? albumRes.album.tracks.track
                        : [albumRes.album.tracks.track];
                    const safeTrackName = trackName.toLowerCase().trim();

                    let foundIndex = trackList.findIndex(
                        (tr) => tr.name.toLowerCase().trim() === safeTrackName,
                    );

                    if (foundIndex === -1) {
                        foundIndex = trackList.findIndex(
                            (tr) =>
                                tr.name.toLowerCase().includes(safeTrackName) ||
                                safeTrackName.includes(tr.name.toLowerCase()),
                        );
                    }

                    if (foundIndex !== -1) {
                        payload.episode_number = foundIndex + 1;
                    } else {
                        console.warn(`Could not map track number for: ${trackName}`);
                    }
                }
            } catch (e) {
                console.error("Could not fetch track index for", trackName);
            }
        }

        const { error } = await supabaseClient.from("media_logs").insert(payload);
        if (!error) successCount++;
    }

    alert(`Saved ${successCount} logs to your diary!`);
    bulkLogDialog?.close();
    btn.textContent = "Save All to Diary";
    btn.disabled = false;
};

document.querySelectorAll("[data-import-type]").forEach((button) => {
    button.addEventListener("click", () => window.handleAdvancedImport(button.dataset.importType));
});

document.addEventListener("click", (event) => {
    const removeTarget = event.target.closest("[data-remove-favorite]");
    if (removeTarget) {
        window.removeFavorite(
            removeTarget.dataset.removeFavorite,
            Number(removeTarget.dataset.favoriteIndex),
        );
    }
});

window.removeFavorite = (type, index) => {
    currentFavs[type].splice(index, 1);
    updateTopAll();
    renderFavManager();
};

document.getElementById("cancel-bulk-log").onclick = () => {
    bulkLogDialog?.close();
};

initThemeControls();
initServicePillDelegation();
initSettings().catch((err) => {
    console.error("Settings init error:", err);
    pageLoader.showMessage("Unable to load your account settings. Refresh the page to try again.");
});
