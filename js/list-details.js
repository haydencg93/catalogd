// Import necessary modules and functions
import { loadConfig } from "./core/config.js";
import { getSupabaseClient } from "./core/supabase.js";
import "./components/AppLoader.js";
import {
    normalizeOpenLibraryId,
    getAnimeClassification,
    getMediaBadgeClass,
    getMediaBadgeLabel,
    classifyTMDBItems,
} from "./core/media.js";
import { createDialog } from "./core/motion.js";
import {
    getGeneratedListDefinition,
    groupGeneratedItems,
} from "./logic/generated-lists-logic.js";

/* global Sortable */

// Load configuration and initialize Supabase client
let PROXY_URL = "";
let supabaseClient = null;

// Global vars
let isRanked = false;
let isTiered = false;
let tierColors = {};
let isManaging = false;
let currentItems = [];
let sortableInstance = null;
let sortableInstances = [];
let isOwner = false;
let isGeneratedList = false;
const customImgsMap = new Map();

// Get parameters
const params = new URLSearchParams(window.location.search);
const listId = params.get("id");
const generatedKey = params.get("generated");
const listDetailsLoader = document.getElementById("list-details-page-loader");
const listDetailsContent = document.getElementById("list-details-content");

// Fallback art: a transparent SVG. CSS shows the themed gradient behind it.
const FALLBACK_IMAGE =
    "data:image/svg+xml;charset=UTF-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 500 750'%3E%3C/svg%3E";

// Avatar fallback uses the Catalogd indigo and white to read in both themes.
function buildAvatarUrl(name, size = 300) {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "Unknown")}&background=3f35eb&color=ffffff&size=${size}`;
}

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => {
        switch (character) {
            case "&":
                return "&amp;";
            case "<":
                return "&lt;";
            case ">":
                return "&gt;";
            case '"':
                return "&quot;";
            default:
                return "&#39;";
        }
    });
}

// Pick a readable text token for a user-chosen tier color.
function getTierTextClass(color) {
    const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(color || ""));
    if (!match) return "tier-label--dark-text";

    const luminance = [1, 2, 3]
        .map((index) => {
            const channel = parseInt(match[index], 16) / 255;
            return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        })
        .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);

    return luminance > 0.2 ? "tier-label--dark-text" : "tier-label--light-text";
}

function makeResultInteractive(element, onActivate) {
    element.setAttribute("role", "button");
    element.tabIndex = 0;
    element.addEventListener("click", onActivate);
    element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onActivate();
        }
    });
}

// Dialogs share focus trap, Escape close, scrim close, and focus return.
const editModal = document.getElementById("edit-list-modal");
const customCardModal = document.getElementById("custom-card-modal");
const collabModal = document.getElementById("collab-modal");

const editDialog = editModal
    ? createDialog(editModal, { initialFocus: document.getElementById("edit-list-name") })
    : null;
const customCardDialog = customCardModal
    ? createDialog(customCardModal, { initialFocus: document.getElementById("custom-card-name") })
    : null;
const collabDialog = collabModal
    ? createDialog(collabModal, { initialFocus: document.getElementById("collab-username") })
    : null;

document.getElementById("close-edit-list-modal")?.addEventListener("click", () => {
    editDialog?.close();
});

document.getElementById("close-custom-card-modal")?.addEventListener("click", () => {
    customCardDialog?.close();
});

document.getElementById("close-collab-modal")?.addEventListener("click", () => {
    collabDialog?.close();
});

// One listener swaps broken remote images for the themed fallback art.
document.addEventListener(
    "error",
    (event) => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.dataset.fallback) {
            image.src = image.dataset.fallback;
            delete image.dataset.fallback;
        }
    },
    true,
);

// ----------------------------------------
// Initialization
// ----------------------------------------
async function loadListDetails() {
    // 1. Initialize Supabase and Config
    const config = await loadConfig();
    supabaseClient = await getSupabaseClient();
    await customElements.whenDefined("app-header");
    await document.querySelector("app-header").initializeAuth(supabaseClient);

    PROXY_URL = config.proxy_url;

    if (!listId && !generatedKey) {
        window.location.href = "index.html";
        return;
    }

    // 2. Fetch Current User
    const {
        data: { user },
    } = await supabaseClient.auth.getUser();
    const currentUserId = user?.id;

    if (generatedKey) {
        await loadGeneratedListDetails(generatedKey, currentUserId);
        return;
    }

    // 3. Fetch List Details
    const { data: fetchedList, error: listError } = await supabaseClient
        .from("media_lists")
        .select("*")
        .eq("id", listId)
        .single();

    if (listError || !fetchedList) {
        alert("List not found or private.");
        window.location.href = "index.html";
        return;
    }

    const list = fetchedList;
    isRanked = list.is_ranked;
    isTiered = list.is_tiered || false;
    // Default tier colors are content data chosen by the list owner.
    tierColors = list.tier_colors || {
        S: "#ff7f7f",
        A: "#ffbf7f",
        B: "#ffff7f",
        C: "#7fff7f",
        D: "#7fbfff",
        F: "#ff7fff",
    };

    // 4. Determine Permissions (Owner vs Collaborator vs Visitor)
    const isActualOwner = currentUserId === list.user_id;
    let isCollaborator = false;

    if (!isActualOwner && currentUserId) {
        const { data: collab } = await supabaseClient
            .from("list_collaborators")
            .select("id")
            .eq("list_id", listId)
            .eq("user_id", currentUserId)
            .maybeSingle();

        if (collab) isCollaborator = true;
    }

    isOwner = isActualOwner || isCollaborator;

    // --- Fetch the correct Custom Images based on ownership ---
    const targetImgUserId = isOwner ? currentUserId : list.user_id;
    if (targetImgUserId) {
        const { data: customImgs } = await supabaseClient
            .from("custom_imgs")
            .select("*")
            .eq("user_id", targetImgUserId);

        if (customImgs) {
            customImgs.forEach((img) => {
                customImgsMap.set(`${img.media_type}_${img.media_id}`, img);
            });
        }
    }

    // 5. UI Permissions & Edit Setup
    const manageBtn = document.getElementById("manage-order-btn");
    const editListBtn = document.getElementById("edit-list-btn");
    const collabBtn = document.getElementById("open-collab-modal-btn");

    if (!isOwner) {
        // Visitor mode: Hide editing UI
        const addSection = document.getElementById("add-to-list-section");
        if (addSection) addSection.style.display = "none";
        document.querySelector(".list-controls").style.display = "none";
        if (list.is_public === false) {
            alert("This list is private.");
            window.location.href = "index.html";
            return;
        }

        // Fetch profile and inject context button
        const { data: profile } = await supabaseClient
            .from("profiles")
            .select("display_name")
            .eq("id", list.user_id)
            .single();

        const navActions = document.querySelector(".nav-actions");
        if (navActions && !document.getElementById("context-profile-btn")) {
            const contextBtn = document.createElement("button");
            contextBtn.type = "button";
            contextBtn.id = "context-profile-btn";
            contextBtn.className = "secondary-btn";
            contextBtn.textContent = profile
                ? `← ${profile.display_name}'s Lists`
                : "← Back to Lists";
            contextBtn.addEventListener("click", () => {
                window.location.href = `lists.html?id=${list.user_id}`;
            });
            navActions.prepend(contextBtn);
        }
    } else {
        manageBtn.style.display = isRanked ? "inline-block" : "none";

        // --- SHARED LOGIC: Both Owners and Collaborators can Edit the List Details ---
        editListBtn.style.display = "inline-block";

        editListBtn.addEventListener("click", () => {
            // Populate the modal with current data
            document.getElementById("edit-list-name").value = list.name;
            document.getElementById("edit-list-desc").value = list.description || "";
            document.getElementById("edit-visibility-select").value = String(list.is_public);
            document.getElementById("edit-ranked-toggle").checked = isRanked;

            const tierSection = document.getElementById("edit-tier-colors-section");
            const tierColorsContainer = document.getElementById("tier-colors-container");
            if (isTiered) {
                tierSection.style.display = "block";
                tierColorsContainer.innerHTML = Object.keys(tierColors)
                    .map(
                        (tier) => `
                    <div class="tier-color-row">
                        <label class="tier-color-label" for="color-${escapeHtml(tier)}">${escapeHtml(tier)}</label>
                        <input type="color" id="color-${escapeHtml(tier)}" class="tier-color-input" value="${escapeHtml(tierColors[tier])}">
                    </div>
                `,
                    )
                    .join("");
            } else {
                tierSection.style.display = "none";
            }

            editDialog?.open(editListBtn);
        });

        document.getElementById("save-list-edits-btn").addEventListener("click", async () => {
            const newName = document.getElementById("edit-list-name").value.trim();
            const newDesc = document.getElementById("edit-list-desc").value.trim();
            const isNowPublic = document.getElementById("edit-visibility-select").value === "true";
            const isNowRanked = document.getElementById("edit-ranked-toggle").checked;

            const updatedColors = { ...tierColors };
            if (isTiered) {
                Object.keys(tierColors).forEach((tier) => {
                    const colorInput = document.getElementById(`color-${tier}`);
                    if (colorInput) updatedColors[tier] = colorInput.value;
                });
            }

            if (!newName) return alert("List name cannot be empty.");

            const btn = document.getElementById("save-list-edits-btn");
            btn.textContent = "Saving...";
            btn.disabled = true;

            try {
                // 1. Update Core List Settings
                const { error: listUpdateErr } = await supabaseClient
                    .from("media_lists")
                    .update({
                        name: newName,
                        description: newDesc,
                        is_public: isNowPublic,
                        is_ranked: isNowRanked,
                        tier_colors: updatedColors,
                    })
                    .eq("id", listId);

                if (listUpdateErr) throw listUpdateErr;

                // 2. If Ranked was just turned ON, assign initial ranks to existing items
                if (isNowRanked && !isRanked && currentItems.length > 0) {
                    const updates = currentItems.map((item, index) => {
                        return supabaseClient
                            .from("list_items")
                            .update({ rank: index + 1 })
                            .eq("id", item.id);
                    });
                    await Promise.all(updates);
                }

                // 3. Update Local Variables & UI smoothly
                list.name = newName;
                list.description = newDesc;
                list.is_public = isNowPublic;
                isRanked = isNowRanked;
                tierColors = updatedColors;

                document.getElementById("list-name").textContent = list.name;
                document.getElementById("list-desc").textContent = list.description || "Collection";
                manageBtn.style.display = isRanked ? "inline-block" : "none";

                editDialog?.close();
                await fetchListItems(); // Re-render the cards (adds/removes numbers)
            } catch (err) {
                alert("Error updating list: " + err.message);
            } finally {
                btn.textContent = "Save Changes";
                btn.disabled = false;
            }
        });

        // --- Split Owner vs Collaborator Logic for the Modal/Invites ---
        if (isActualOwner) {
            // OWNER ONLY: Can invite collaborators and delete list
            setupCollabModal();
            collabBtn.style.display = "inline-block";

            const deleteBtn = document.getElementById("delete-list-btn");
            if (deleteBtn) {
                deleteBtn.style.display = "inline-flex";
                deleteBtn.addEventListener("click", async () => {
                    if (
                        confirm(
                            "Are you sure you want to permanently delete this list? This cannot be undone.",
                        )
                    ) {
                        deleteBtn.textContent = "Deleting...";
                        deleteBtn.disabled = true;

                        // Delete items and collabs first to avoid foreign key constraint errors
                        await supabaseClient.from("list_items").delete().eq("list_id", listId);
                        await supabaseClient
                            .from("list_collaborators")
                            .delete()
                            .eq("list_id", listId);
                        const { error } = await supabaseClient
                            .from("media_lists")
                            .delete()
                            .eq("id", listId);

                        if (error) {
                            alert("Error deleting list: " + error.message);
                            deleteBtn.textContent = "Delete List";
                            deleteBtn.disabled = false;
                        } else {
                            window.location.href = `lists.html?id=${currentUserId}`;
                        }
                    }
                });
            }
        } else {
            // COLLABORATOR ONLY: Change Collab button to "Leave List"
            collabBtn.textContent = "Leave List";
            collabBtn.className = "danger-btn";
            collabBtn.style.display = "inline-block";

            collabBtn.addEventListener("click", async () => {
                if (confirm("Are you sure you want to remove yourself from this list?")) {
                    const { error } = await supabaseClient
                        .from("list_collaborators")
                        .delete()
                        .eq("list_id", listId)
                        .eq("user_id", currentUserId);

                    if (!error) window.location.href = "lists.html";
                    else alert("Error leaving list: " + error.message);
                }
            });
        }
    }

    const contextId = params.get("context");
    const backToListsBtn = document.getElementById("back-to-lists-btn");

    if (backToListsBtn) {
        backToListsBtn.addEventListener("click", () => {
            if (contextId) {
                // Go back to the specific user's lists we came from
                window.location.href = `lists.html?id=${contextId}`;
            } else {
                // Fallback: Go to the list owner's page
                window.location.href = `lists.html?id=${list.user_id}`;
            }
        });
    }

    // 6. Final UI Rendering
    document.getElementById("list-name").textContent = list.name;
    document.getElementById("list-desc").textContent = list.description || "Collection";

    await fetchListItems();
    if (isOwner) {
        setupSearch();
        setupCustomCardModal();
    }
}

async function loadGeneratedListDetails(key, currentUserId) {
    const definition = getGeneratedListDefinition(key);
    if (!definition) {
        alert("Generated list not found.");
        window.location.href = "lists.html?tab=generated";
        return;
    }

    if (!currentUserId) {
        alert("Sign in to view your generated lists.");
        window.location.href = "index.html";
        return;
    }

    isGeneratedList = true;
    isOwner = false;
    isRanked = false;
    isTiered = false;
    document.body.classList.add("is-generated-list");

    const hiddenSections = [
        document.querySelector(".list-controls"),
        document.getElementById("add-to-list-section"),
        document.getElementById("reorder-controls-container"),
    ];
    hiddenSections.forEach((element) => {
        if (element) element.style.display = "none";
    });

    const { data: customImgs } = await supabaseClient
        .from("custom_imgs")
        .select("*")
        .eq("user_id", currentUserId);
    if (customImgs) {
        customImgs.forEach((img) => {
            customImgsMap.set(`${img.media_type}_${img.media_id}`, img);
        });
    }

    const { data: generated, error: generatedError } = await supabaseClient
        .from("generated_lists")
        .select("*")
        .eq("user_id", currentUserId)
        .eq("list_key", key)
        .maybeSingle();
    if (generatedError) throw generatedError;

    let items = [];
    if (generated) {
        const { data: fetchedItems, error: itemsError } = await supabaseClient
            .from("generated_list_items")
            .select("*")
            .eq("list_id", generated.id)
            .order("is_anime", { ascending: true })
            .order("rank", { ascending: true });
        if (itemsError) throw itemsError;
        items = fetchedItems || [];
    }

    currentItems = items;
    const name = generated?.name || definition.name;
    const description = generated?.description || definition.description;

    document.title = `Catalogd | ${name}`;
    document.getElementById("list-name").textContent = name;
    document.getElementById("list-desc").textContent = description;

    const itemsHeading = document.querySelector("#list-details-content > h2");
    if (itemsHeading) itemsHeading.textContent = "Unwatched Seasons";

    const navActions = document.querySelector(".nav-actions");
    if (navActions && !document.getElementById("back-to-generated-lists-btn")) {
        const backBtn = document.createElement("button");
        backBtn.type = "button";
        backBtn.id = "back-to-generated-lists-btn";
        backBtn.className = "secondary-btn context-profile-btn";
        backBtn.textContent = "← Back to Lists";
        backBtn.addEventListener("click", () => {
            window.location.href = "lists.html?tab=generated";
        });
        navActions.prepend(backBtn);
    }

    await renderList();
}

// ----------------------------------------
// Data Fetching & Rendering
// ----------------------------------------
async function fetchListItems() {
    let query = supabaseClient.from("list_items").select("*").eq("list_id", listId);

    if (isTiered) {
        query = query.order("rank", { ascending: true }); // We'll group locally by tier
    } else if (isRanked) {
        query = query.order("rank", { ascending: true });
    } else {
        query = query.order("added_at", { ascending: false });
    }

    const { data: items, error } = await query;
    if (error) return console.error("Error fetching items:", error);

    currentItems = items || [];
    await renderList();
}

async function renderList() {
    const container = document.getElementById("list-content");
    container.innerHTML = "";

    if (sortableInstance) {
        sortableInstance.destroy();
        sortableInstance = null;
    }
    sortableInstances.forEach((inst) => inst.destroy());
    sortableInstances = [];

    if (isGeneratedList) {
        renderGeneratedList(container);
        return;
    }

    if (currentItems.length === 0) {
        container.innerHTML = "<p class='meta'>No items in this list yet.</p>";
        return;
    }

    container.innerHTML = '<p class="meta">Loading items...</p>';

    if (isTiered) {
        await renderTieredList(container);
    } else {
        await renderStandardList(container);
    }
}

async function createListCard(item, index, listType) {
    const details = item.is_custom
        ? {
              title: item.custom_name || "Untitled",
              poster: item.custom_image_url || FALLBACK_IMAGE,
          }
        : await fetchMediaDetails(item);

    const customArt = customImgsMap.get(`${item.media_type}_${String(item.media_id)}`);
    if (customArt && customArt.custom_poster) {
        details.poster = customArt.custom_poster;
    }

    const badgeItem = { media_type: item.media_type, is_anime: details.is_anime ?? item.is_anime };
    const badgeType = getMediaBadgeLabel(badgeItem);
    let badgeHtml = ["movie", "tv", "book", "album", "youtube"].includes(item.media_type)
        ? `<span class="${escapeHtml(getMediaBadgeClass(badgeItem))}">${escapeHtml(badgeType)}</span>`
        : `<span class="badge badge-${escapeHtml(item.media_type)}">${escapeHtml(item.media_type)}</span>`;
    let metaHtml = "";

    if (
        [
            "character",
            "author",
            "artist",
            "actor",
            "crew",
            "person",
            "other",
            "fandom",
            "collection",
        ].includes(item.media_type)
    ) {
        badgeHtml = "";

        if (item.media_type === "character" && item.source_media_title) {
            metaHtml = `<div class="meta card-source-meta">Character from ${escapeHtml(item.source_media_title)}</div>`;
        }
    }

    const title = details.title || "Unknown";
    const card = document.createElement("div");

    // Apply proper classes based on list type
    if (listType === "standard") {
        card.className = `media-card ${isManaging ? "managing" : ""} ${isRanked ? "ranked-card" : ""}`;
    } else {
        card.className = `media-card ${isManaging ? "managing" : ""}`;
    }

    card.setAttribute("data-type", item.media_type);
    card.setAttribute("data-id", item.id);

    const rankBadge =
        listType === "standard" && isRanked ? `<div class="rank-badge">${index + 1}</div>` : "";
    const removeBtn = isOwner
        ? `<button type="button" class="remove-btn" data-remove-item="${encodeURIComponent(item.id)}" aria-label="${escapeHtml(`Remove ${title} from list`)}">✕</button>`
        : "";

    card.innerHTML = `
        ${rankBadge}
        ${removeBtn}
        <div class="poster-wrapper">
            <img src="${escapeHtml(details.poster || FALLBACK_IMAGE)}" alt="${escapeHtml(title)}" data-fallback="${FALLBACK_IMAGE}">
            ${badgeHtml}
        </div>
        <div class="media-info">
            <div class="title">${escapeHtml(title)}</div>
            ${metaHtml}
        </div>
    `;

    card.querySelector("[data-remove-item]")?.addEventListener("click", (event) => {
        event.stopPropagation();
        window.removeItem(decodeURIComponent(event.currentTarget.dataset.removeItem), event);
    });

    if (!isManaging && !item.is_custom) {
        card.tabIndex = 0;
        card.setAttribute("role", "link");
        card.setAttribute("aria-label", title);
        card.addEventListener("keydown", (event) => {
            if (event.target !== card) return;
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                card.click();
            }
        });
        card.addEventListener("click", () => {
            if (["character", "author", "artist"].includes(item.media_type)) {
                const param =
                    item.media_type === "character"
                        ? "characterWiki"
                        : item.media_type === "author"
                          ? "authorId"
                          : "artist";
                window.location.href = `cast.html?${param}=${encodeURIComponent(item.media_id)}`;
            } else if (
                item.media_type === "person" ||
                item.media_type === "actor" ||
                item.media_type === "crew"
            ) {
                window.location.href = `cast.html?personId=${item.media_id}`;
            } else {
                window.location.href = `details.html?id=${item.media_id}&type=${item.media_type}`;
            }
        });
    }

    return card;
}

function createGeneratedCard(item, index) {
    const title = item.media_title || "Unknown";
    const fallbackSeasonName = item.season_number
        ? `Season ${item.season_number}`
        : "New season";
    const seasonName = item.season_name || fallbackSeasonName;
    const badgeItem = { media_type: "tv", is_anime: item.is_anime === true };
    const badgeHtml = `<span class="${escapeHtml(getMediaBadgeClass(badgeItem))}">${escapeHtml(getMediaBadgeLabel(badgeItem))}</span>`;
    const customArt = customImgsMap.get(`tv_${String(item.media_id)}`);
    const poster = customArt?.custom_poster || item.image_url || FALLBACK_IMAGE;
    const rankValue = Number(item.rank);
    const rank = Number.isFinite(rankValue) && rankValue > 0 ? rankValue : index + 1;

    const card = document.createElement("div");
    card.className = "media-card generated-card";
    card.dataset.type = "tv";
    card.dataset.id = String(item.id || item.media_id);
    card.tabIndex = 0;
    card.setAttribute("role", "link");
    card.setAttribute("aria-label", `${title}, ${seasonName}`);

    card.innerHTML = `
        <div class="poster-wrapper">
            <div class="rank-badge">#${rank}</div>
            <img src="${escapeHtml(poster)}" alt="${escapeHtml(title)}" data-fallback="${FALLBACK_IMAGE}">
            ${badgeHtml}
        </div>
        <div class="media-info">
            <div class="title">${escapeHtml(title)}</div>
            <div class="meta card-source-meta">${escapeHtml(seasonName)}</div>
        </div>
    `;

    const openDetails = () => {
        window.location.href = `details.html?id=${encodeURIComponent(item.media_id)}&type=tv`;
    };
    card.addEventListener("click", openDetails);
    card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openDetails();
        }
    });

    return card;
}

function renderGeneratedList(container) {
    container.classList.remove("list-items-grid");
    container.classList.add("tiered-list-container", "generated-list-container");
    const sections = groupGeneratedItems(currentItems);

    sections.forEach((section) => {
        const sectionRow = document.createElement("div");
        sectionRow.className = "tier-row generated-section-row";
        sectionRow.dataset.generatedSection = section.key;

        const label = document.createElement("div");
        label.className = "tier-label generated-section-label";
        label.style.setProperty("--section-bg", `var(${section.colorVar})`);
        label.textContent = section.label;

        const content = document.createElement("div");
        content.className = "tier-content generated-section-content";
        content.dataset.section = section.key;
        sectionRow.append(label, content);
        container.appendChild(sectionRow);

        if (section.items.length === 0) {
            const empty = document.createElement("p");
            empty.className = "meta generated-section-empty";
            empty.textContent = section.isAnime
                ? "No new anime seasons right now."
                : "No new TV seasons right now.";
            content.appendChild(empty);
            return;
        }

        section.items.forEach((item, index) => {
            content.appendChild(createGeneratedCard(item, index));
        });
    });
}

async function renderStandardList(container) {
    container.innerHTML = "";
    container.classList.add("list-items-grid");
    container.classList.remove("tiered-list-container");

    const fragment = document.createDocumentFragment();

    for (let i = 0; i < currentItems.length; i++) {
        const card = await createListCard(currentItems[i], i, "standard");
        fragment.appendChild(card);
    }

    container.appendChild(fragment);

    if (isManaging && isRanked && typeof Sortable !== "undefined") {
        sortableInstance = new Sortable(container, {
            animation: 150,
            disabled: !isManaging || !isRanked,
            onEnd: () => {
                updateRankBadges();
            },
        });
    }
}

async function renderTieredList(container) {
    container.innerHTML = "";
    container.classList.remove("list-items-grid");
    container.classList.add("tiered-list-container");

    const tiers = ["S", "A", "B", "C", "D", "F", "NS"];

    for (const tier of tiers) {
        const tierItems = currentItems
            .filter((item) => item.tier_rank === tier)
            .sort((a, b) => (a.rank || 0) - (b.rank || 0));
        const tierLabel = tier === "NS" ? "N/A" : tier;
        const tierColor = tierColors[tier];

        const tierRow = document.createElement("div");
        tierRow.className = "tier-row";

        const labelEl = document.createElement("div");
        labelEl.className = "tier-label";
        if (tier === "NS" || !tierColor) {
            labelEl.classList.add("tier-label--ns");
        } else {
            labelEl.style.setProperty("--tier-bg", tierColor);
            labelEl.classList.add(getTierTextClass(tierColor));
        }
        labelEl.textContent = tierLabel;

        const contentDiv = document.createElement("div");
        contentDiv.className = "tier-content";
        contentDiv.dataset.tier = tier;
        contentDiv.id = `tier-content-${tier}`;

        tierRow.append(labelEl, contentDiv);
        container.appendChild(tierRow);

        for (let i = 0; i < tierItems.length; i++) {
            const card = await createListCard(tierItems[i], i, "tiered");
            contentDiv.appendChild(card);
        }

        if (isManaging && typeof Sortable !== "undefined") {
            const sortable = new Sortable(contentDiv, {
                group: "shared-tiers",
                animation: 150,
                disabled: !isManaging,
                ghostClass: "sortable-ghost",
            });
            sortableInstances.push(sortable);
        }
    }
}

// ----------------------------------------
// Rank & Sort Logic
// ----------------------------------------
function updateRankBadges() {
    document.querySelectorAll(".rank-badge").forEach((badge, index) => {
        badge.textContent = index + 1;
    });
}

const manageOrderBtn = document.getElementById("manage-order-btn");
const saveOrderBtn = document.getElementById("save-order-btn");

manageOrderBtn?.addEventListener("click", () => {
    isManaging = true;
    manageOrderBtn.style.display = "none";
    saveOrderBtn.style.display = "inline-block";
    renderList();
});

saveOrderBtn?.addEventListener("click", async () => {
    const btn = saveOrderBtn;
    btn.textContent = "Saving...";
    btn.disabled = true;

    try {
        if (isTiered) {
            const tiers = ["S", "A", "B", "C", "D", "F", "NS"];
            for (const tier of tiers) {
                const contentDiv = document.getElementById(`tier-content-${tier}`);
                if (!contentDiv) continue;
                const cards = contentDiv.querySelectorAll(".media-card");

                for (let i = 0; i < cards.length; i++) {
                    const dbId = cards[i].getAttribute("data-id");
                    const newRank = i + 1;
                    if (!dbId) continue;

                    const { error } = await supabaseClient
                        .from("list_items")
                        .update({ rank: newRank, tier_rank: tier })
                        .eq("id", dbId);

                    if (error) throw new Error(`Database error on rank ${newRank}.`);
                }
            }
        } else {
            const container = document.getElementById("list-content");
            const cards = container.querySelectorAll(".media-card");

            for (let i = 0; i < cards.length; i++) {
                const dbId = cards[i].getAttribute("data-id");
                const newRank = i + 1;

                if (!dbId) continue;

                const { error } = await supabaseClient
                    .from("list_items")
                    .update({ rank: newRank })
                    .eq("id", dbId);

                if (error)
                    throw new Error(`Permission denied or database error on rank ${newRank}.`);
            }
        }

        alert("Order saved successfully!");
        isManaging = false;
        saveOrderBtn.style.display = "none";
        manageOrderBtn.style.display = "inline-block";
        fetchListItems();
    } catch (err) {
        alert("Error saving: " + err.message);
    } finally {
        btn.textContent = "Save Order";
        btn.disabled = false;
    }
});

// ----------------------------------------
// Search Integration (Adding Items)
// ----------------------------------------
async function setupSearch() {
    const input = document.getElementById("list-search-input");
    const resultsDiv = document.getElementById("search-results");

    input.addEventListener("input", async () => {
        const query = input.value.trim();
        if (query.length < 3) {
            resultsDiv.style.display = "none";
            return;
        }

        const ytRegex =
            /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/;
        const ytMatch = query.match(ytRegex);

        if (ytMatch && ytMatch[1]) {
            const ytId = ytMatch[1];
            try {
                const res = await fetch(
                    `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`,
                ).then((r) => r.json());

                if (res && res.title) {
                    resultsDiv.innerHTML = "";
                    resultsDiv.style.display = "block";

                    const div = document.createElement("div");
                    div.className = "search-result-item";
                    div.innerHTML = `
                        <img src="${escapeHtml(res.thumbnail_url || FALLBACK_IMAGE)}" alt="" data-fallback="${FALLBACK_IMAGE}">
                        <div>
                            <strong>${escapeHtml(res.title)}</strong>
                            <div class="meta">YOUTUBE</div>
                        </div>
                    `;
                    makeResultInteractive(div, () => addItem(ytId, "youtube", res.title));
                    resultsDiv.appendChild(div);
                    return; // Stop here so we don't fetch TMDB/OpenLibrary
                }
            } catch (err) {
                console.error("YouTube fetch error:", err);
            }
        }

        const tmdbRes = await fetch(
            `${PROXY_URL}/api/tmdb/search/multi?query=${encodeURIComponent(query)}`,
        ).then((r) => r.json());

        const bookRes = await fetch(
            `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=3`,
        ).then((r) => r.json());

        let albumRes = { albums: [] };
        try {
            albumRes = await fetch(
                `${PROXY_URL}/api/music?method=searchAlbums&album=${encodeURIComponent(query)}`,
            ).then((r) => r.json());
        } catch (e) {
            console.error("MusicBrainz search failed", e);
        }

        await renderSearchResults(tmdbRes.results, bookRes.docs, albumRes);
    });
}

async function renderSearchResults(tmdb, books, albums) {
    const resultsDiv = document.getElementById("search-results");
    resultsDiv.innerHTML = "";
    resultsDiv.style.display = "block";

    const classifiedTmdb = await classifyTMDBItems(tmdb || [], PROXY_URL);

    classifiedTmdb
        .filter((item) => isTiered || item.media_type !== "person")
        .slice(0, 5)
        .forEach((item) => {
            const div = document.createElement("div");
            const imgPath = item.poster_path || item.profile_path;
            const typeLabel = item.is_anime === true ? "ANIME" : item.media_type.toUpperCase();
            const posterSrc = imgPath ? `https://image.tmdb.org/t/p/w92${imgPath}` : FALLBACK_IMAGE;
            div.className = "search-result-item";
            div.innerHTML = `
                <img src="${escapeHtml(posterSrc)}" alt="" data-fallback="${FALLBACK_IMAGE}">
                <div>
                    <strong>${escapeHtml(item.title || item.name || "Untitled")}</strong>
                    <div class="meta">${escapeHtml(typeLabel)}</div>
                </div>
            `;
            makeResultInteractive(div, () =>
                addItem(item.id, item.media_type, item.title || item.name, item.is_anime),
            );
            resultsDiv.appendChild(div);
        });

    books?.forEach((book) => {
        const div = document.createElement("div");
        const posterSrc = book.cover_i
            ? `https://covers.openlibrary.org/b/id/${book.cover_i}-S.jpg`
            : FALLBACK_IMAGE;
        div.className = "search-result-item";
        div.innerHTML = `
            <img src="${escapeHtml(posterSrc)}" alt="" data-fallback="${FALLBACK_IMAGE}">
            <div>
                <strong>${escapeHtml(book.title || "Untitled")}</strong>
                <div class="meta">BOOK</div>
            </div>
        `;
        makeResultInteractive(div, () => addItem(book.key, "book", book.title || "Untitled"));
        resultsDiv.appendChild(div);
    });

    albums?.albums?.slice(0, 3).forEach((a) => {
        const div = document.createElement("div");
        div.className = "search-result-item";
        const img = a.image?.[2]?.["#text"] || FALLBACK_IMAGE;
        div.innerHTML = `
            <img src="${escapeHtml(img)}" alt="" data-fallback="${FALLBACK_IMAGE}">
            <div>
                <strong>${escapeHtml(a.name || "Untitled")}</strong>
                <div class="meta">ALBUM • ${escapeHtml(a.artist || "")}</div>
            </div>
        `;
        const compositeId = encodeURIComponent(`${a.artist}|||${a.name}`);
        makeResultInteractive(div, () => addItem(compositeId, "album", a.name));
        resultsDiv.appendChild(div);
    });
}

async function addItem(mediaId, mediaType, mediaTitle, isAnime = null) {
    const newRank = isRanked || isTiered ? currentItems.length + 1 : null;
    const newTierRank = isTiered ? "NS" : "NS";

    const { error } = await supabaseClient.from("list_items").insert({
        list_id: listId,
        media_id: String(mediaId),
        media_type: mediaType,
        media_title: mediaTitle,
        is_anime: typeof isAnime === "boolean" ? isAnime : null,
        rank: newRank,
        tier_rank: newTierRank,
    });

    if (error) {
        alert(
            error.code === "23505"
                ? "Item already in list!"
                : "Error adding item: " + error.message,
        );
    } else {
        document.getElementById("search-results").style.display = "none";
        document.getElementById("list-search-input").value = "";
        fetchListItems();
    }
}

// ----------------------------------------
// Media Definition (Fallback Data)
// ----------------------------------------
async function fetchMediaDetails(item) {
    const id = item.media_id;
    const type = item.media_type;
    try {
        if (
            ["character", "author", "artist", "actor", "crew", "other"].includes(type) ||
            (type === "person" && !/^\d+$/.test(id))
        ) {
            return {
                title: item.media_title || item.custom_name || id,
                poster: item.custom_image_url || buildAvatarUrl(item.media_title || id),
            };
        } else if (type === "youtube") {
            const res = await fetch(
                `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
            ).then((r) => r.json());
            return {
                title: res.title || "YouTube Video",
                poster: res.thumbnail_url || FALLBACK_IMAGE,
            };
        } else if (type === "book") {
            const res = await fetch(
                `https://openlibrary.org${normalizeOpenLibraryId(id)}.json`,
            ).then((r) => r.json());
            return {
                title: item.media_title || res.title || "Unknown Book",
                poster: res.covers?.[0]
                    ? `https://covers.openlibrary.org/b/id/${res.covers[0]}-M.jpg`
                    : FALLBACK_IMAGE,
            };
        } else if (type === "album") {
            const decodedId = decodeURIComponent(id);
            const [artist, albumName] = decodedId.split("|||");
            const res = await fetch(
                `${PROXY_URL}/api/music?method=getAlbum&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(albumName)}`,
            ).then((r) => r.json());
            return {
                title: res.album?.name || albumName,
                poster: res.album?.image?.[3]?.["#text"] || FALLBACK_IMAGE,
            };
        } else if (type === "person") {
            const res = await fetch(`${PROXY_URL}/api/tmdb/person/${id}`).then((r) => r.json());
            return {
                title: res.name,
                poster: res.profile_path
                    ? `https://image.tmdb.org/t/p/w500${res.profile_path}`
                    : FALLBACK_IMAGE,
            };
        } else {
            const res = await fetch(`${PROXY_URL}/api/tmdb/${type}/${id}`).then((r) => r.json());
            return {
                title: item.media_title || res.title || res.name || "Unknown Title",
                poster: res.poster_path
                    ? `https://image.tmdb.org/t/p/w500${res.poster_path}`
                    : FALLBACK_IMAGE,
                is_anime: getAnimeClassification({
                    ...res,
                    media_type: type,
                    is_anime: typeof item.is_anime === "boolean" ? item.is_anime : undefined,
                }),
            };
        }
    } catch (e) {
        return {
            title: "Unknown",
            poster: FALLBACK_IMAGE,
            is_anime: typeof item.is_anime === "boolean" ? item.is_anime : null,
            e,
        };
    }
}

// ----------------------------------------
// Modal Managers
// ----------------------------------------
function setupCustomCardModal() {
    const openBtn = document.getElementById("open-custom-card-modal");
    const submitBtn = document.getElementById("submit-custom-card");

    openBtn.addEventListener("click", () => {
        customCardDialog?.open(openBtn);
    });

    submitBtn.addEventListener("click", async () => {
        const name = document.getElementById("custom-card-name").value.trim();
        const img = document.getElementById("custom-card-img").value.trim() || null;
        const type = document.getElementById("custom-card-type").value;

        if (!name) return alert("Name is required for custom cards.");

        submitBtn.disabled = true;
        submitBtn.textContent = "Adding...";

        const newRank = isRanked || isTiered ? currentItems.length + 1 : null;
        const newTierRank = isTiered ? "NS" : "NS";

        const { error } = await supabaseClient.from("list_items").insert({
            list_id: listId,
            media_id: "custom_" + Date.now(),
            media_type: type,
            media_title: name,
            rank: newRank,
            tier_rank: newTierRank,
            is_custom: true,
            custom_name: name,
            custom_image_url: img,
        });

        if (error) alert("Error adding custom card: " + error.message);
        else {
            document.getElementById("custom-card-name").value = "";
            document.getElementById("custom-card-img").value = "";
            customCardDialog?.close();
            fetchListItems();
        }

        submitBtn.disabled = false;
        submitBtn.textContent = "Add Card";
    });
}

function setupCollabModal() {
    const openBtn = document.getElementById("open-collab-modal-btn");
    const collabListDiv = document.getElementById("collab-list");

    const refreshCollabList = async () => {
        const { data, error } = await supabaseClient
            .from("list_collaborators")
            .select(`id, user_id, profiles:user_id (username, display_name, avatar_url)`)
            .eq("list_id", listId);

        if (error) return;

        collabListDiv.innerHTML = data?.length ? "" : '<p class="meta">No collaborators yet.</p>';
        data?.forEach((collab) => {
            const u = collab.profiles;
            if (!u) return;
            const displayName = u.display_name || u.username || "User";
            const avatar = u.avatar_url || buildAvatarUrl(u.username || displayName, 80);
            const row = document.createElement("div");
            row.className = "social-user-row collab-row";
            row.innerHTML = `
                <div class="collab-user">
                    <img src="${escapeHtml(avatar)}" class="social-avatar" alt="" data-fallback="${FALLBACK_IMAGE}">
                    <div class="social-info">
                        <span class="social-name">${escapeHtml(displayName)}</span>
                        <span class="social-username">@${escapeHtml(u.username || "")}</span>
                    </div>
                </div>
                <button type="button" class="collab-remove-btn" data-remove-collaborator="${encodeURIComponent(collab.id)}" aria-label="${escapeHtml(`Remove ${displayName}`)}">&times;</button>
            `;
            collabListDiv.appendChild(row);
        });
    };

    openBtn.addEventListener("click", () => {
        collabDialog?.open(openBtn);
        refreshCollabList();
    });

    window.removeCollaborator = async (id) => {
        if (confirm("Remove collaborator?")) {
            await supabaseClient.from("list_collaborators").delete().eq("id", id);
            refreshCollabList();
        }
    };

    collabListDiv.addEventListener("click", (event) => {
        const removeBtn = event.target.closest("[data-remove-collaborator]");
        if (!removeBtn) return;
        window.removeCollaborator(decodeURIComponent(removeBtn.dataset.removeCollaborator));
    });

    document.getElementById("add-collab-btn").addEventListener("click", async () => {
        const input = document.getElementById("collab-username");
        const username = input.value.trim();
        const { data: profile } = await supabaseClient
            .from("profiles")
            .select("id")
            .eq("username", username)
            .single();
        if (!profile) return alert("User not found!");
        const { error } = await supabaseClient
            .from("list_collaborators")
            .insert({ list_id: listId, user_id: profile.id });
        if (error) alert("Already a collaborator or error occurred.");
        else {
            input.value = "";
            refreshCollabList();
        }
    });
}

// ----------------------------------------
// Global Event Listeners
// ----------------------------------------
window.removeItem = async (itemId, event) => {
    if (event) event.stopPropagation();
    if (!confirm("Remove this item?")) return;

    const { error } = await supabaseClient.from("list_items").delete().eq("id", itemId);
    if (error) alert("Error removing item: " + error.message);
    else fetchListItems();
};

async function initListDetails() {
    try {
        await loadListDetails();
        if (!listId && !generatedKey) return;
        listDetailsLoader.stop();
        listDetailsContent.hidden = false;
        listDetailsContent.setAttribute("aria-busy", "false");
    } catch (err) {
        console.error("List details init error:", err);
        listDetailsLoader.showMessage("Unable to load this list. Refresh the page to try again.");
    }
}

initListDetails();
