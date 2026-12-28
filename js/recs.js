// Import necessary modules and functions
import { loadConfig } from './core/config.js';
import { getSupabaseClient } from './core/supabase.js';
import './components/AppLoader.js';
import { debounce, waitForImages } from './core/utils.js';
import {
    getUniversalId,
    validateVibeInput,
    evaluateStreamingAvailability
} from './logic/recs-logic.js';
import {
    classifyTMDBItems,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel
} from './core/media.js';

// Load configuration and initialize Supabase client
let configData = null;
let supabaseClient = null;
let PROXY_URL = '';

// Global vars
let favoriteInputs = [];
let userStreamingServices = [];


// DOM Elements
const searchInput = document.getElementById('rec-search-input');
const searchResults = document.getElementById('rec-search-results');
const tagsContainer = document.getElementById('active-inputs-container');
const emptyMsg = document.getElementById('empty-inputs-msg');
const generateBtn = document.getElementById('generate-btn');
const statusMsg = document.getElementById('status-msg');
const resultsGrid = document.getElementById('results-grid');
const resultsHeader = document.getElementById('results-header');
const pageLoader = document.getElementById('recs-page-loader');
const pageContent = document.getElementById('recs-content');
const generateLoader = document.getElementById('recs-generate-loader');

// ----------------------------------------
// Initialization
// ----------------------------------------
async function initRecs() {
    try {
        configData = await loadConfig();
        PROXY_URL = configData.proxy_url;
        supabaseClient = await getSupabaseClient();
        await document.querySelector('app-header')?.initializeAuth(supabaseClient);
        
        setupLiveSearch();
        await waitForImages(pageContent);
        pageLoader.stop();
        pageContent.hidden = false;
        pageContent.setAttribute('aria-busy', 'false');
    } catch (err) {
        console.error("[E] Could not load config.json:", err);
        pageLoader.showMessage("Unable to prepare recommendations. Refresh the page to try again.");
        statusMsg.textContent = "Error loading configuration.";
        statusMsg.style.color = "#ff4d4d";
    }
}

// ----------------------------------------
// Search Logic (Debounced)
// ----------------------------------------
function setupLiveSearch() {
    searchInput.addEventListener('input', debounce(async (e) => {
        const query = e.target.value.trim();

        if (query.length < 3) {
            searchResults.innerHTML = '';
            searchResults.style.display = 'none';
            return;
        }

        try {
            // Fetch from TMDB and OpenLibrary
            const [movieRes, tvRes, bookRes] = await Promise.all([
                fetch(`${PROXY_URL}/api/tmdb/search/movie?query=${encodeURIComponent(query)}`).then(r => r.json()),
                fetch(`${PROXY_URL}/api/tmdb/search/tv?query=${encodeURIComponent(query)}`).then(r => r.json()),
                fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5`).then(r => r.json())
            ]);

            searchResults.innerHTML = '';
            searchResults.style.display = 'block';

            const createSearchRow = (id, title, year, type, imageUrl, subtitle) => {
                const div = document.createElement('div');
                div.className = 'search-item-dropdown';
                div.style.cssText = `display: flex; align-items: center; gap: 12px; padding: 10px; cursor: pointer; border-bottom: 1px solid #2c3440;`;
                div.innerHTML = `
                    <img src="${imageUrl}" style="width: 40px; height: 60px; object-fit: cover; border-radius: 4px; background: #1a1d23;" alt="cover">
                    <div style="flex: 1;">
                        <div style="display: flex; align-items: baseline; gap: 6px;">
                            <strong style="font-size: 1rem;">${title}${year}</strong>
                            <span style="opacity:0.5; font-size: 0.7rem; text-transform: uppercase;">— ${type}</span>
                        </div>
                        <div style="font-size: 0.75rem; color: #9ab; margin-top: 2px;">${subtitle}</div>
                    </div>
                `;
                div.onclick = () => {
                    addVibeInput({ 
                        id: id, 
                        universalId: getUniversalId(id, type),
                        title: title, 
                        type: type 
                    });
                    searchResults.innerHTML = ''; 
                    searchInput.value = '';
                    searchResults.style.display = 'none';
                };
                return div;
            };

            // Populate Movies (Anime is labelled but keeps the movie storage type)
            const movieItems = await classifyTMDBItems(
                (movieRes.results || []).slice(0, 3),
                PROXY_URL,
                'movie'
            );
            movieItems.forEach(item => {
                const year = item.release_date ? ` (${item.release_date.split('-')[0]})` : "";
                const img = item.poster_path ? `https://image.tmdb.org/t/p/w92${item.poster_path}` : 'https://placehold.co/92x138/1b2228/9ab?text=No+Image';
                searchResults.appendChild(createSearchRow(item.id, item.title, year, 'movie', img, item.is_anime === true ? "Anime" : "Movie"));
            });

            // Populate TV (Anime is labelled but keeps the tv storage type)
            const tvItems = await classifyTMDBItems(
                (tvRes.results || []).slice(0, 3),
                PROXY_URL,
                'tv'
            );
            tvItems.forEach(item => {
                const year = item.first_air_date ? ` (${item.first_air_date.split('-')[0]})` : "";
                const img = item.poster_path ? `https://image.tmdb.org/t/p/w92${item.poster_path}` : 'https://placehold.co/92x138/1b2228/9ab?text=No+Image';
                searchResults.appendChild(createSearchRow(item.id, item.name, year, 'tv', img, item.is_anime === true ? "Anime" : "TV Show"));
            });

            // Populate Books
            (bookRes.docs || []).slice(0, 3).forEach(book => {
                const year = book.first_publish_year ? ` (${book.first_publish_year})` : "";
                const img = book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : 'https://placehold.co/92x138/1b2228/9ab?text=No+Cover';
                const author = book.author_name ? book.author_name[0] : "Unknown Author";
                searchResults.appendChild(createSearchRow(book.key, book.title, year, 'book', img, author));
            });

        } catch (error) {
            console.error("Search error:", error);
        }
    }, 300));

    // Close dropdown if clicked outside
    document.addEventListener('click', (e) => {
        if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
            searchResults.style.display = 'none';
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

window.removeInput = function(index) {
    favoriteInputs.splice(index, 1);
    renderTags();
};

function renderTags() {
    if (favoriteInputs.length === 0) {
        tagsContainer.innerHTML = '';
        tagsContainer.appendChild(emptyMsg);
        emptyMsg.style.display = 'block';
        generateBtn.disabled = true;
        return;
    }

    emptyMsg.style.display = 'none';
    tagsContainer.innerHTML = '';
    
    favoriteInputs.forEach((item, index) => {
        const tag = document.createElement('div');
        tag.className = 'vibe-tag';
        tag.innerHTML = `
            <span>[${item.type}]</span> ${item.title}
            <button data-remove-input="${index}">×</button>
        `;
        tag.querySelector('[data-remove-input]').addEventListener('click', () => window.removeInput(index));
        tagsContainer.appendChild(tag);
    });

    generateBtn.disabled = false;
}

// ----------------------------------------
// Edge Function Controller
// ----------------------------------------
generateBtn.addEventListener('click', async () => {
    if (!configData) return;

    const checkboxes = document.querySelectorAll('.output-checkbox input:checked');
    const desiredOutputs = Array.from(checkboxes).map(cb => cb.value);

    if (desiredOutputs.length === 0) {
        return alert("Please select at least one target media type.");
    }

    generateBtn.disabled = true;
    generateBtn.textContent = "Calculating Vibe...";
    statusMsg.textContent = "";
    resultsGrid.innerHTML = "";
    resultsHeader.style.display = "none";
    generateLoader.start("Crafting your recommendations...");

    try {
        console.log("[I] Sending accurate IDs to Edge Function...");
        
        const response = await fetch(`${configData.supabase_url}/functions/v1/get-recommendations`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${configData.supabase_key}` 
            },
            body: JSON.stringify({
                favoriteIds: favoriteInputs.map(f => f.universalId), 
                desiredOutputs: desiredOutputs
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || `Server error: ${response.status}`);
        }

        console.log("[S] Received recommendations!");
        await renderRecommendations(data.recommendations);
        await waitForImages(resultsGrid);
        generateLoader.stop();
        if (resultsGrid.childElementCount > 0) {
            resultsHeader.style.display = "block";
            setTimeout(() => {
                resultsHeader.scrollIntoView({ behavior: "smooth", block: "start" });
            }, 100);
        }

    } catch (error) {
        console.error("[E] Recommendation Pipeline Error:", error);
        statusMsg.textContent = "AI Engine is currently unavailable.";
        statusMsg.style.color = "#ff4d4d";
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
        statusMsg.textContent = "No recommendations found. Try adding different items!";
        statusMsg.style.color = "#ffb347";
        return;
    }

    const toggle = document.getElementById('services-toggle');
    const filterStreaming = toggle && toggle.checked && userStreamingServices.length > 0;

    let visibleCount = 0;
    const targetCount = 12;

    for (const rec of recs) {
        if (visibleCount >= targetCount) break;

        // Check availability before rendering if filter is enabled
        let posterUrl = null;
        let isAvailable = true;

        if (rec.media_type === 'movie' || rec.media_type === 'tv') {
            try {
                const res = await fetch(`${PROXY_URL}/api/tmdb/${rec.media_type}/${rec.id}?append_to_response=watch/providers`).then(r => r.json());

                if (filterStreaming) {
                    const providers = res['watch/providers']?.results?.US;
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
        } else if (rec.media_type === 'book') {
            try {
                const rawNum = parseInt(rec.id) - 100000000;
                const res = await fetch(`https://openlibrary.org/works/OL${rawNum}W.json`).then(r => r.json());
                if (res.covers && res.covers.length > 0) {
                    posterUrl = `https://covers.openlibrary.org/b/id/${res.covers[0]}-M.jpg`;
                }
            } catch (e) {
                console.error(`Error checking book cover:`, e);
            }
        }

        // If streaming filter is on and item is not available, skip it
        if (filterStreaming && !isAvailable) {
            continue;
        }

        // Create and append the card
        visibleCount++;
        const card = document.createElement('div');
        card.id = `rec-card-${rec.id}`;
        card.className = 'rec-horizontal-card';
        card.onclick = () => {
            window.location.href = `details.html?id=${encodeURIComponent(rec.id)}&type=${rec.media_type}`;
        };

        const shortOverview = rec.overview ? rec.overview.substring(0, 130) + '...' : 'No overview available.';
        const fallbackPoster = 'https://placehold.co/120x180/1b2228/9ab?text=No+Poster';
        const badgeItem = { media_type: rec.media_type, is_anime: rec.is_anime };

        card.innerHTML = `
            <img class="rec-poster" src="${posterUrl || fallbackPoster}" alt="Poster">
            <div class="rec-info">
                <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                    <span class="${getMediaBadgeClass(badgeItem)}">${getMediaBadgeLabel(badgeItem)}</span>
                    <span class="match-score">${rec.match_percentage}% Match</span>
                </div>
                <div class="title" style="font-size: 1.15rem; margin-top: 8px; font-weight: bold; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${rec.title}</div>
                <div class="meta" style="font-size: 0.85rem; line-height: 1.4; color: #9ab; margin-top: 8px;">${shortOverview}</div>
            </div>
        `;

        resultsGrid.appendChild(card);
    }

    if (visibleCount === 0) {
        statusMsg.textContent = "Matches found, but none are on your streaming services. Try unchecking the filter!";
        statusMsg.style.color = "#ffb347";
    }
}

// ----------------------------------------
// Lazy Loading & Availability Fallbacks
// ----------------------------------------
async function fetchPosterAndAvail(rec, imgElementId, cardId) {
    const imgEl = document.getElementById(imgElementId);
    const cardEl = document.getElementById(cardId);
    if (!imgEl || !configData) return;

    try {
        if (rec.media_type === 'movie' || rec.media_type === 'tv') {
            
            // Appends the providers payload to the standard details fetch
            const res = await fetch(`${PROXY_URL}/api/tmdb/${rec.media_type}/${rec.id}?append_to_response=watch/providers`).then(r => r.json());
            
            // Availability Filter Logic
            const toggle = document.getElementById('services-toggle');
            if (toggle && toggle.checked && userStreamingServices.length > 0) {
                const providers = res['watch/providers']?.results?.US;
                
                const isAvailable = evaluateStreamingAvailability(providers, userStreamingServices);
                
                if (!isAvailable) {
                    if (cardEl) {
                        cardEl.style.display = 'none'; 
                        window.visibleRecsCount--;
                        
                        if (window.visibleRecsCount === 0) {
                            statusMsg.textContent = "Matches found, but none are on your streaming services. Try unchecking the filter!";
                            statusMsg.style.color = "#ffb347";
                        }
                    }
                    return; 
                }
            }

            if (res.poster_path) {
                imgEl.src = `https://image.tmdb.org/t/p/w185${res.poster_path}`;
            } else {
                imgEl.src = 'https://placehold.co/120x180/1b2228/9ab?text=No+Poster';
            }
        } 
        else if (rec.media_type === 'book') {
            const rawNum = parseInt(rec.id) - 100000000;
            const res = await fetch(`https://openlibrary.org/works/OL${rawNum}W.json`).then(r => r.json());
            
            if (res.covers && res.covers.length > 0) {
                imgEl.src = `https://covers.openlibrary.org/b/id/${res.covers[0]}-M.jpg`;
            } else {
                imgEl.src = 'https://placehold.co/120x180/1b2228/9ab?text=No+Cover';
            }
        }
    } catch (e) {
        console.error(`Error fetching poster for ${rec.title}:`, e);
        imgEl.src = 'https://placehold.co/120x180/1b2228/ff4d4d?text=Error';
    }
}

initRecs();
