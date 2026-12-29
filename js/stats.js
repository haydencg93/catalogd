// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import {
    getSafeDate,
    checkIsOngoing,
    filterStatsData,
    calculateBasicStats,
} from "./logic/stats-logic.js";
import { classifyTMDBItems } from "./core/media.js";
import { withSectionLoader } from "./core/utils.js";

// Load configuration and initialize Supabase client
let supabaseClient = null;
let PROXY_URL = "";

// Global vars
let currentUser = null;
let allMediaLogs = [];
let earliestDate = new Date();
let statsChartInstance = null;
let currentDepth = "all-time";
let currentPeriod = "all";
let currentFilter = "all";
let isOngoingPeriod = true;
const pageLoader = document.getElementById("stats-page-loader");
const pageContent = document.getElementById("stats-page-content");
const statsLoader = document.getElementById("stats-loader");

const STATS_FILTER_MESSAGES = {
    all: "Crunching stats for all media...",
    movie: "Crunching your movie stats...",
    tv: "Crunching your TV stats...",
    anime: "Crunching your anime stats...",
    book: "Crunching your book stats...",
    album: "Crunching your music stats...",
    youtube: "Crunching your YouTube stats...",
};

async function confirmPendingLogClassifications() {
    const pending = allMediaLogs.filter(
        (log) => ["movie", "tv"].includes(log.media_type) && typeof log.is_anime !== "boolean",
    );

    if (pending.length === 0) return;

    const classified = await classifyTMDBItems(pending, PROXY_URL);
    const byId = new Map(classified.map((log) => [log.id, log.is_anime]));

    allMediaLogs.forEach((log) => {
        if (byId.has(log.id) && typeof byId.get(log.id) === "boolean") {
            log.is_anime = byId.get(log.id);
        }
    });
}

let lastChartLogs = null;
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

// Read a CSS custom property as a resolved color so Chart.js can paint it on canvas.
function readColorToken(token) {
    const probe = document.createElement("span");
    probe.style.display = "none";
    probe.style.color = `var(${token})`;
    document.body.appendChild(probe);
    const color = window.getComputedStyle(probe).color;
    probe.remove();
    return color;
}

function getChartColors() {
    const theme = document.documentElement.dataset.theme || "dark";
    return {
        bar: theme === "light" ? readColorToken("--accent") : readColorToken("--text-accent"),
        barHover: theme === "light" ? readColorToken("--accent-hover") : readColorToken("--accent"),
        grid: readColorToken("--border-soft"),
        text: readColorToken("--text-muted"),
        surface: readColorToken("--surface-solid"),
        textStrong: readColorToken("--text"),
        textSoft: readColorToken("--text-soft"),
        border: readColorToken("--border"),
        font: window.getComputedStyle(document.body).fontFamily,
    };
}

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initStats() {
    try {
        const config = await loadConfig();
        PROXY_URL = config.proxy_url;
        supabaseClient = await getSupabaseClient();
        await customElements.whenDefined("app-header");
        await document.querySelector("app-header")?.initializeAuth(supabaseClient);

        const {
            data: { user },
        } = await supabaseClient.auth.getUser();
        if (!user) {
            window.location.href = "index.html";
            return;
        }
        currentUser = user;

        const avatar = document.getElementById("nav-avatar");
        if (avatar && currentUser.user_metadata && currentUser.user_metadata.avatar_url) {
            avatar.src = currentUser.user_metadata.avatar_url;
        }

        // 1. Fetch all user logs to determine boundaries and calculate raw stats
        const { data: logs } = await supabaseClient
            .from("media_logs")
            .select("*")
            .eq("user_id", currentUser.id)
            .order("watched_on", { ascending: true });

        if (logs && logs.length > 0) {
            allMediaLogs = await classifyTMDBItems(logs, PROXY_URL);
            await confirmPendingLogClassifications();
            earliestDate = new Date(allMediaLogs[0].watched_on || allMediaLogs[0].created_at);
        }

        await window.switchStatsDepth("all-time"); // Initialize UI
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("Stats Init Error:", err);
        pageLoader.showMessage("Unable to load your stats. Refresh the page to try again.");
    }
}

// ----------------------------------------
// Time & Date Utilities
// ----------------------------------------
function getWeekNumber(d) {
    d = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    var yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    var weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
    return weekNo;
}

// ----------------------------------------
// UI Routing & Filters
// ----------------------------------------
window.switchStatsDepth = async (depth) => {
    currentDepth = depth;

    // Update active tab styling
    document.querySelectorAll("#depth-1-tabs .tab-btn").forEach((btn) => {
        const isActive = btn.dataset.statsDepth === depth;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
    });

    const controlsContainer = document.getElementById("depth-2-controls");
    controlsContainer.innerHTML = ""; // Clear existing controls

    const currentYear = new Date().getFullYear();
    const earliestYear = earliestDate.getFullYear();

    if (depth === "all-time") {
        currentPeriod = "all";
        await loadStatsData("Crunching your all-time stats...");
    } else if (depth === "by-year") {
        // Generate Year Dropdown
        let selectHtml = `<select id="year-select" class="stats-dropdown" aria-label="Year">`;
        for (let y = currentYear; y >= earliestYear; y--) {
            selectHtml += `<option value="${y}">${y}</option>`;
        }
        selectHtml += `</select>`;
        controlsContainer.innerHTML = selectHtml;
        document
            .getElementById("year-select")
            .addEventListener("change", (event) => window.updatePeriod(event.target.value));
        currentPeriod = currentYear.toString();
        await loadStatsData(`Crunching your ${currentPeriod} stats...`);
    } else if (depth === "by-season") {
        // Generate Season & Year Dropdowns
        controlsContainer.innerHTML = `
            <select id="season-select" class="stats-dropdown" aria-label="Season">
                <option value="Winter">Winter</option>
                <option value="Spring">Spring</option>
                <option value="Summer">Summer</option>
                <option value="Fall">Fall</option>
            </select>
            <select id="season-year-select" class="stats-dropdown" aria-label="Season year"></select>
        `;
        document
            .getElementById("season-select")
            .addEventListener("change", () => window.generateSeasonYears());
        document.getElementById("season-year-select").addEventListener("change", (event) => {
            const season = document.getElementById("season-select").value;
            window.updatePeriod(`${season} ${event.target.value}`);
        });
        await window.generateSeasonYears(); // Populate the second dropdown based on default "Winter"
    }
};

window.generateSeasonYears = async () => {
    const season = document.getElementById("season-select").value;
    const yearSelect = document.getElementById("season-year-select");
    yearSelect.innerHTML = "";

    const currentYear = new Date().getFullYear();
    const earliestYear = earliestDate.getFullYear();

    if (season === "Winter") {
        // Pairs (e.g., 2023-2024)
        for (let y = currentYear; y >= earliestYear; y--) {
            // Include current year wrapping into next if we are in December
            yearSelect.innerHTML += `<option value="${y - 1}-${y}">${y - 1}-${y}</option>`;
        }
    } else {
        // Single Years
        for (let y = currentYear; y >= earliestYear; y--) {
            yearSelect.innerHTML += `<option value="${y}">${y}</option>`;
        }
    }

    // Trigger update with combined string
    await window.updatePeriod(`${season} ${yearSelect.value}`);
};

window.updatePeriod = async (newPeriod) => {
    currentPeriod = newPeriod;
    await loadStatsData(`Crunching your ${newPeriod} stats...`);
};

window.filterStats = async (type) => {
    currentFilter = type;
    document.querySelectorAll(".filter-nav .filter-btn").forEach((btn) => {
        const isActive = btn.dataset.statsFilter === type;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
    });
    await loadStatsData(STATS_FILTER_MESSAGES[type] || "Crunching the numbers...");
};

// ----------------------------------------
// Data Sync & Queueing
// ----------------------------------------
async function queueStatsForUpdate() {
    try {
        // 1. Check if a row already exists for this exact configuration
        const { data: existingRow } = await supabaseClient
            .from("user_stats")
            .select("id")
            .eq("user_id", currentUser.id)
            .eq("stat_depth", currentDepth)
            .eq("stat_period", currentPeriod)
            .eq("media_type", currentFilter)
            .maybeSingle();

        if (existingRow) {
            // Update existing row
            const { error: updateError } = await supabaseClient
                .from("user_stats")
                .update({ needs_update: true })
                .eq("id", existingRow.id);
            if (updateError) throw updateError;
        } else {
            // Insert a new tracking row
            const { error: insertError } = await supabaseClient.from("user_stats").insert({
                user_id: currentUser.id,
                stat_depth: currentDepth,
                stat_period: currentPeriod,
                media_type: currentFilter,
                heavy_stats: {},
                needs_update: true,
            });
            if (insertError) throw insertError;
        }
        return true;
    } catch (err) {
        console.error("Error queuing stats update:", err);
        return false;
    }
}

async function loadStatsData(message = "Crunching the numbers...") {
    const statsContent = document.getElementById("stats-content");

    await withSectionLoader({
        loader: statsLoader,
        hide: [statsContent],
        message,
        task: async (isCurrent) => {
            await confirmPendingLogClassifications();
            if (!isCurrent()) return;

            isOngoingPeriod = checkIsOngoing(currentDepth, currentPeriod, new Date());

            const filteredLogs = filterStatsData(
                allMediaLogs,
                currentFilter,
                currentDepth,
                currentPeriod,
            );

            // 2. Fetch Heavy Stats from `user_stats`
            const { data: dbStats } = await supabaseClient
                .from("user_stats")
                .select("heavy_stats, needs_update")
                .eq("user_id", currentUser.id)
                .eq("stat_depth", currentDepth)
                .eq("stat_period", currentPeriod)
                .eq("media_type", currentFilter)
                .maybeSingle();

            if (!isCurrent()) return;

            let heavyStatsData = dbStats?.heavy_stats || {};
            let isQueued = dbStats?.needs_update || false;

            // If no row exists at all for this period, automatically queue it
            if (!dbStats) {
                console.log(
                    `No stats row found for ${currentPeriod} ${currentFilter}. Auto-queuing...`,
                );
                const success = await queueStatsForUpdate();
                if (!isCurrent()) return;
                if (success) {
                    isQueued = true;
                }
            }

            // Manage the Refresh Button UI
            const refreshBtn = document.getElementById("refresh-stats-btn");
            const refreshStatus = document.getElementById("refresh-status");

            if (isQueued) {
                // If it's queued (either manually or automatically), hide button and show green text
                refreshBtn.style.display = "none";
                refreshStatus.style.display = "block";
            } else {
                refreshBtn.style.display = "inline-block";
                refreshBtn.innerText = "↻ Refresh This Period";
                refreshBtn.disabled = false;
                refreshStatus.style.display = "none";
            }

            // 3. Render Basic Stats & Chart
            renderBasicStats(filteredLogs);
            renderChart(filteredLogs);

            // 4. Render Heavy Stats / Vibes dynamically
            const heavyArea = document.getElementById("heavy-stats-area");

            if (hasRealHeavyData(heavyStatsData)) {
                renderHeavyStats(heavyStatsData);
            } else if (isQueued) {
                heavyArea.innerHTML = `<p class="meta stats-note is-success">Your deep insights are currently queued for processing. Check back soon!</p>`;
            } else if (isOngoingPeriod || currentDepth === "all-time") {
                heavyArea.innerHTML = `<p class="meta stats-note">Detailed insights (Vibes, Top Actors, Genres) are automatically generated at the end of a time period. You can generate them now by clicking Refresh below.</p>`;
            } else {
                heavyArea.innerHTML = `<p class="meta stats-note">No deep insights available. Click Refresh below to generate them!</p>`;
            }

            renderMilestones(filteredLogs);
        },
    });
}

// ----------------------------------------
// Component Renderers
// ----------------------------------------
function renderBasicStats(logs) {
    const grid = document.getElementById("basic-stats-grid");
    if (!logs || logs.length === 0) {
        grid.innerHTML =
            '<div class="stats-box stats-box-wide"><span class="meta">No activity found for this period.</span></div>';
        return;
    }

    const stats = calculateBasicStats(logs);

    // Build the dynamic HTML
    let html = `
        <div class="stats-box"><div class="stats-box-value">${stats.totalLogs}</div><div class="stats-box-label">Logs</div></div>
    `;

    if (currentFilter === "book") {
        const entireBooks = logs.filter(
            (l) => l.media_type === "book" && l.is_finished === true,
        ).length;
        html += `<div class="stats-box"><div class="stats-box-value">${entireBooks}</div><div class="stats-box-label">Entire Books Read</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.totalPages.toLocaleString()}</div><div class="stats-box-label">Pages Read</div></div>`;
    } else if (currentFilter === "tv") {
        html += `<div class="stats-box"><div class="stats-box-value">${stats.totalShows}</div><div class="stats-box-label">Complete Shows</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.totalTvSeasons}</div><div class="stats-box-label">Total Seasons</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.totalTvEpisodes}</div><div class="stats-box-label">Total Episodes</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.hoursWatched}</div><div class="stats-box-label">Hours</div></div>`;
    } else if (currentFilter === "anime") {
        const isEntireSeriesLog = (log) =>
            log.log_level === "entire" || (!log.season_number && !log.episode_number);
        const animeMovies = logs.filter((log) => log.media_type === "movie").length;
        const animeSeries = logs.filter(
            (log) => log.media_type === "tv" && isEntireSeriesLog(log),
        ).length;

        html += `<div class="stats-box"><div class="stats-box-value">${animeMovies}</div><div class="stats-box-label">Anime Movies</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${animeSeries}</div><div class="stats-box-label">Anime Series</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.hoursWatched}</div><div class="stats-box-label">Hours</div></div>`;
    } else if (currentFilter === "all") {
        html += `<div class="stats-box"><div class="stats-box-value">${stats.hoursWatched}</div><div class="stats-box-label">Hours</div></div>`;
        html += `<div class="stats-box"><div class="stats-box-value">${stats.totalPages.toLocaleString()}</div><div class="stats-box-label">Pages Read</div></div>`;
    } else {
        html += `<div class="stats-box"><div class="stats-box-value">${stats.hoursWatched}</div><div class="stats-box-label">Hours</div></div>`;
    }

    html += `
        <div class="stats-box"><div class="stats-box-value">${stats.totalReviews}</div><div class="stats-box-label">Reviews</div></div>
        <div class="stats-box"><div class="stats-box-value">${stats.fiveStars}</div><div class="stats-box-label">5-Star Ratings</div></div>
    `;

    // First and Last Logic
    if (currentFilter === "all") {
        const firstWatch = stats.sortedLogs.find(
            (l) => l.media_type === "movie" || l.media_type === "tv",
        );
        const firstRead = stats.sortedLogs.find((l) => l.media_type === "book");
        const firstListen = stats.sortedLogs.find((l) => l.media_type === "album");
        const firstVid = stats.sortedLogs.find((l) => l.media_type === "youtube");

        if (firstWatch)
            html += `<div class="stats-box context-box"><div class="stats-box-label">First Watch</div><div class="meta">${firstWatch.media_title || "Unknown"}</div></div>`;
        if (firstRead)
            html += `<div class="stats-box context-box"><div class="stats-box-label">First Read</div><div class="meta">${firstRead.media_title || "Unknown"}</div></div>`;
        if (firstListen)
            html += `<div class="stats-box context-box"><div class="stats-box-label">First Listen</div><div class="meta">${firstListen.media_title || "Unknown"}</div></div>`;
        if (firstVid)
            html += `<div class="stats-box context-box"><div class="stats-box-label">First Video</div><div class="meta">${firstVid.media_title || "Unknown"}</div></div>`;
    } else {
        html += `
            <div class="stats-box context-box"><div class="stats-box-label">First Log</div><div class="meta">${stats.sortedLogs[0].media_title || "Unknown"}</div></div>
            <div class="stats-box context-box"><div class="stats-box-label">Last Log</div><div class="meta">${stats.sortedLogs[stats.sortedLogs.length - 1].media_title || "Unknown"}</div></div>
        `;
    }

    grid.innerHTML = html;
}

function renderChart(logs) {
    const ctx = document.getElementById("statsChart");
    if (!ctx) return;

    // Destroy existing chart if it exists
    if (statsChartInstance) {
        statsChartInstance.destroy();
        statsChartInstance = null;
    }

    lastChartLogs = logs || [];
    if (!lastChartLogs.length || typeof window.Chart === "undefined") return;

    const dataCounts = {};

    if (currentDepth === "all-time") {
        // Bin by Year
        lastChartLogs.forEach((l) => {
            const y = getSafeDate(l).getFullYear();
            dataCounts[y] = (dataCounts[y] || 0) + 1;
        });
    } else {
        // Bin by Week
        lastChartLogs.forEach((l) => {
            const d = getSafeDate(l);
            // Format: "Wk 12" or "Dec 1st Week" depending on preference, sticking to Wk #
            const w = `Wk ${getWeekNumber(d)}`;
            dataCounts[w] = (dataCounts[w] || 0) + 1;
        });
    }

    // Sort Keys properly
    const sortedKeys = Object.keys(dataCounts).sort((a, b) => {
        if (currentDepth === "all-time") return parseInt(a) - parseInt(b);
        return parseInt(a.replace("Wk ", "")) - parseInt(b.replace("Wk ", ""));
    });

    const dataset = sortedKeys.map((k) => dataCounts[k]);
    const colors = getChartColors();
    const reduceMotion = reducedMotionQuery.matches;

    statsChartInstance = new window.Chart(ctx, {
        type: "bar",
        data: {
            labels: sortedKeys,
            datasets: [
                {
                    label: "Logs",
                    data: dataset,
                    backgroundColor: colors.bar,
                    hoverBackgroundColor: colors.barHover,
                    borderColor: colors.bar,
                    borderWidth: 1,
                    borderRadius: 6,
                    maxBarThickness: 48,
                },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: reduceMotion
                ? false
                : {
                      duration: 350,
                      easing: "easeOutQuart",
                  },
            font: { family: colors.font },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: colors.surface,
                    titleColor: colors.textStrong,
                    bodyColor: colors.textSoft,
                    borderColor: colors.border,
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 10,
                    displayColors: false,
                    titleFont: { family: colors.font, weight: "700" },
                    bodyFont: { family: colors.font },
                },
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grid: { color: colors.grid },
                    ticks: {
                        color: colors.text,
                        precision: 0,
                        font: { family: colors.font },
                    },
                },
                x: {
                    grid: { display: false },
                    ticks: {
                        color: colors.text,
                        maxRotation: 45,
                        font: { family: colors.font },
                    },
                },
            },
        },
    });
}

function renderHeavyStats(heavyData) {
    const area = document.getElementById("heavy-stats-area");

    if (!hasRealHeavyData(heavyData)) {
        area.innerHTML = "";
        return;
    }

    let html = `<h3 class="stats-subheading">Deeper Insights</h3>`;

    // Only build the grid if there are actual text stats to show
    const hasLists =
        (heavyData.top_actors && heavyData.top_actors.length > 0) ||
        (heavyData.top_directors && heavyData.top_directors.length > 0) ||
        (heavyData.top_genres && heavyData.top_genres.length > 0) ||
        (heavyData.top_themes && heavyData.top_themes.length > 0);

    if (hasLists) {
        html += `<div class="stats-grid">`;
        if (heavyData.top_actors && heavyData.top_actors.length > 0) {
            html += `<div class="stats-box context-box"><div class="stats-box-label">Most Watched Actors</div>
                     <div class="meta">${heavyData.top_actors.join("<br>")}</div></div>`;
        }
        if (heavyData.top_directors && heavyData.top_directors.length > 0) {
            html += `<div class="stats-box context-box"><div class="stats-box-label">Most Watched Directors</div>
                     <div class="meta">${heavyData.top_directors.join("<br>")}</div></div>`;
        }
        if (heavyData.top_genres && heavyData.top_genres.length > 0) {
            html += `<div class="stats-box context-box"><div class="stats-box-label">Top 3 Genres</div>
                     <div class="meta">${heavyData.top_genres.slice(0, 3).join("<br>")}</div></div>`;
        }
        if (heavyData.top_themes && heavyData.top_themes.length > 0) {
            html += `<div class="stats-box context-box"><div class="stats-box-label">Top 3 Themes</div>
                     <div class="meta">${heavyData.top_themes.slice(0, 3).join("<br>")}</div></div>`;
        }
        html += `</div>`;
    }

    // Vibes Integration
    if (heavyData.vibe && currentFilter !== "youtube" && currentFilter !== "all") {
        // No external placeholder image: without a picture, use the themed
        // --media-fallback gradient from CSS.
        function vibeHalfClass(img) {
            return img ? "vibe-half" : "vibe-half is-fallback";
        }

        function backgroundStyle(img) {
            return img ? `style="background-image: url('${img}');"` : "";
        }

        // Builds a small, unobtrusive credit line for a CC-licensed image. Returns
        // an empty string if there's nothing to attribute (e.g. the fallback gradient,
        // or a public-domain image where we chose not to show a credit).
        function attributionHtml(attr) {
            if (!attr || !attr.text) return "";
            const label = attr.url
                ? `<a href="${attr.url}" target="_blank" rel="noopener noreferrer" class="vibe-attribution-link">${attr.text}</a>`
                : `<div class="vibe-attribution">${attr.text}</div>`;
            return label;
        }

        // Two separate attribution objects — one per image — instead of a single
        // combined string. Matches the genreAttr / themeAttr split in scriptingIndex.js.
        const genreAttr = {
            text: heavyData.vibe.image_genre_attribution,
            url: heavyData.vibe.image_genre_attribution_url,
        };
        const themeAttr = {
            text: heavyData.vibe.image_theme_attribution,
            url: heavyData.vibe.image_theme_attribution_url,
        };

        // Books & Music don't have a meaningful "genre" half for this feature —
        // just show the theme, full-width, with no blend divider.
        const themeOnly = currentFilter === "book" || currentFilter === "album";

        const themeImage = heavyData.vibe.image_theme;
        const genreImage = heavyData.vibe.image_genre;
        const vibeBoxInner = themeOnly
            ? `<div class="${vibeHalfClass(themeImage)}" ${backgroundStyle(themeImage)}>
                    <span class="vibe-text">${heavyData.vibe.theme}</span>
                    ${attributionHtml(themeAttr)}
                </div>`
            : `<div class="${vibeHalfClass(genreImage)}" ${backgroundStyle(genreImage)}>
                    <span class="vibe-text">${heavyData.vibe.genre}</span>
                    ${attributionHtml(genreAttr)}
                </div>
                <div class="${vibeHalfClass(themeImage)}" ${backgroundStyle(themeImage)}>
                    <span class="vibe-text">${heavyData.vibe.theme}</span>
                    ${attributionHtml(themeAttr)}
                </div>
                <div class="vibe-blend"></div>`;

        html += `
            <div class="vibe-container">
                <div class="vibe-title">Your Vibe</div>
                <div class="vibe-box">
                    ${vibeBoxInner}
                </div>
            </div>
        `;
    }

    area.innerHTML = html;
}

function hasRealHeavyData(heavy) {
    if (!heavy) return false;
    if (heavy.top_actors && heavy.top_actors.length > 0) return true;
    if (heavy.top_directors && heavy.top_directors.length > 0) return true;
    if (heavy.top_genres && heavy.top_genres.length > 0) return true;
    if (heavy.top_themes && heavy.top_themes.length > 0) return true;
    if (heavy.vibe) return true;
    return false;
}

function renderMilestones(logs) {
    const area = document.getElementById("milestones-area");
    if (!logs || logs.length === 0) {
        area.innerHTML = "";
        return;
    }

    // Determine thresholds based on depth
    let thresholds = {};
    if (currentFilter === "anime") {
        const animeThresholds = { "all-time": 1000, "by-year": 50, "by-season": 15 };
        thresholds = { anime: animeThresholds[currentDepth] || 1000 };
    } else if (currentDepth === "all-time") {
        thresholds = { movie: 1000, tv: 100, book: 10, album: 100, youtube: 1000 };
    } else if (currentDepth === "by-year") {
        thresholds = { movie: 50, tv: 10, book: 5, album: 10, youtube: 100 };
    } else {
        // by-season
        thresholds = { movie: 15, tv: 5, book: 1, album: 5, youtube: 50 };
    }

    const typeCounts = { movie: 0, tv: 0, anime: 0, book: 0, album: 0, youtube: 0 };
    const hitMilestones = [];

    // Ensure logs are chronological for accurate milestone hitting
    const sorted = [...logs].sort((a, b) => getSafeDate(a) - getSafeDate(b));

    sorted.forEach((log) => {
        const type = currentFilter === "anime" ? "anime" : log.media_type;
        if (typeCounts[type] !== undefined) {
            typeCounts[type]++;
            const threshold = thresholds[type];
            if (threshold && typeCounts[type] % threshold === 0) {
                hitMilestones.push({
                    number: typeCounts[type],
                    type: type,
                    title: log.media_title || "Unknown",
                    date: getSafeDate(log),
                });
            }
        }
    });

    if (hitMilestones.length === 0) {
        area.innerHTML = '<p class="meta stats-note">Keep tracking to hit your next milestone!</p>';
        return;
    }

    // Sort milestones newest to oldest
    hitMilestones.sort((a, b) => b.date - a.date);

    let html = `<h3 class="stats-subheading">Milestones Reached</h3>
                <div class="milestone-list">`;

    hitMilestones.forEach((m) => {
        html += `
            <div class="milestone-item">
                <div class="milestone-badge badge-${m.type}">${m.number}</div>
                <div class="milestone-info">
                    <div class="milestone-text">You logged your <strong>${m.number}th ${m.type}</strong>!</div>
                    <div class="milestone-title">${m.title} <span class="meta">(${m.date.toLocaleDateString()})</span></div>
                </div>
            </div>
        `;
    });

    html += `</div>`;
    area.innerHTML = html;
}

// ----------------------------------------
// Event Delegation
// ----------------------------------------
// The shared header owns the profile menu and sign out.
window.requestStatsUpdate = async () => {
    const btn = document.getElementById("refresh-stats-btn");
    const status = document.getElementById("refresh-status");

    btn.disabled = true;
    btn.innerText = "Queuing...";

    const success = await queueStatsForUpdate();

    if (success) {
        btn.style.display = "none";
        status.style.display = "block";
    } else {
        btn.innerText = "Error - Try Again";
        btn.disabled = false;
    }
};

document.querySelectorAll("[data-stats-depth]").forEach((button) => {
    button.addEventListener("click", () => window.switchStatsDepth(button.dataset.statsDepth));
});

document.querySelectorAll("[data-stats-filter]").forEach((button) => {
    button.addEventListener("click", () => window.filterStats(button.dataset.statsFilter));
});

document
    .getElementById("refresh-stats-btn")
    ?.addEventListener("click", () => window.requestStatsUpdate());

// Rebuild the chart with the new theme's token colors when the theme changes.
window.addEventListener("catalogd:themechange", () => {
    if (lastChartLogs && lastChartLogs.length > 0) {
        renderChart(lastChartLogs);
    }
});

initStats();
