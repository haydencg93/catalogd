import { closeMenu, openMenu } from "../core/motion.js";
import { getResolvedTheme, onThemeChange, toggleTheme } from "../core/theme.js";

export class AppHeader extends HTMLElement {
    unsubscribeTheme = null;

    closeDropdown = (event) => {
        if (!this.contains(event.target)) this.setDropdownOpen(false);
    };

    handleKeydown = (event) => {
        if (event.key !== "Escape") return;
        const content = this.querySelector("#dropdown-content");
        const focusWasInside = Boolean(content && content.contains(document.activeElement));
        this.setDropdownOpen(false);
        if (focusWasInside) {
            this.querySelector("#profile-trigger-btn")?.focus();
        }
    };

    handleScroll = () => {
        this.classList.toggle("is-scrolled", window.scrollY > 4);
    };

    setDropdownOpen(isOpen) {
        const trigger = this.querySelector("#profile-trigger-btn");
        const content = this.querySelector("#dropdown-content");
        if (!trigger || !content) return;

        trigger.classList.toggle("active", isOpen);
        trigger.setAttribute("aria-expanded", String(isOpen));
        if (isOpen) {
            openMenu(content, trigger);
        } else {
            closeMenu(content);
        }
    }

    syncThemeButton() {
        const button = this.querySelector("#theme-toggle-btn");
        if (!button) return;
        const nextTheme = getResolvedTheme() === "dark" ? "light" : "dark";
        const label = `Switch to ${nextTheme} theme`;
        button.setAttribute("aria-label", label);
        button.title = label;
    }

    connectedCallback() {
        this.innerHTML = `
        <header>
            <a href="index.html" class="css-logo">
                <div class="logo-text">catalog<span>d</span></div>
                <div class="logo-circles" aria-hidden="true">
                    <div class="circle c-movie"></div>
                    <div class="circle c-tv"></div>
                    <div class="circle c-anime"></div>
                    <div class="circle c-book"></div>
                    <div class="circle c-album"></div>
                    <div class="circle c-game"></div>
                    <div class="circle c-art"></div>
                    <div class="circle c-youtube"></div>
                </div>
            </a>
            <div class="nav-actions">
                <button id="theme-toggle-btn" class="icon-btn theme-toggle-btn" type="button" aria-label="Switch to light theme">
                    <svg class="theme-icon-sun" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
                        <circle cx="12" cy="12" r="4"></circle>
                        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>
                    </svg>
                    <svg class="theme-icon-moon" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
                        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
                    </svg>
                </button>
                <button id="login-btn" class="secondary-btn" style="display:none;">Sign In</button>
                <a href="info.html" class="info-icon-link" aria-label="Information">
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" fill="currentColor" class="bi bi-info-circle" viewBox="0 0 16 16">
                        <path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14m0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16"/>
                        <path d="m8.93 6.588-2.29.287-.082.38.45.083c.294.07.352.176.288.469l-.738 3.468c-.194.897.105 1.319.808 1.319.545 0 1.178-.252 1.465-.598l.088-.416c-.2.176-.492.246-.686.246-.275 0-.375-.193-.304-.533zM9 4.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0"/>
                    </svg>
                </a>
                <div id="profile-menu" class="profile-dropdown" style="display:none;">
                    <button class="profile-trigger" id="profile-trigger-btn" aria-expanded="false" aria-controls="dropdown-content" aria-label="Open profile menu">
                        <img src="https://ui-avatars.com/api/?name=User&background=0d0776&color=fff" id="nav-avatar" alt="Profile">
                        <span class="dropdown-arrow"></span>
                    </button>
                    <div id="dropdown-content" class="dropdown-content" style="display: none;">
                        <a href="index.html">Home</a>
                        <a href="diary.html">Diary</a>
                        <a href="lists.html">Lists</a>
                        <a href="watchlist.html">Watchlist</a>
                        <a href="stats.html">Stats</a>
                        <a href="profile.html">Profile</a>
                        <a href="settings.html">Settings</a>
                        <hr>
                        <button id="sign-out-btn" class="dropdown-signout" type="button">Sign Out</button>
                    </div>
                </div>
            </div>
        </header>
        `;

        const trigger = this.querySelector("#profile-trigger-btn");
        const content = this.querySelector("#dropdown-content");
        const themeToggle = this.querySelector("#theme-toggle-btn");

        if (trigger && content) {
            trigger.addEventListener("click", (event) => {
                event.stopPropagation();
                const isOpen = trigger.getAttribute("aria-expanded") === "true";
                this.setDropdownOpen(!isOpen);
            });
            document.addEventListener("click", this.closeDropdown);
            document.addEventListener("keydown", this.handleKeydown);
        }

        if (themeToggle) {
            themeToggle.addEventListener("click", () => toggleTheme());
            this.syncThemeButton();
            this.unsubscribeTheme = onThemeChange(() => this.syncThemeButton());
        }

        window.addEventListener("scroll", this.handleScroll, { passive: true });
        this.handleScroll();
    }

    disconnectedCallback() {
        document.removeEventListener("click", this.closeDropdown);
        document.removeEventListener("keydown", this.handleKeydown);
        window.removeEventListener("scroll", this.handleScroll);
        if (this.unsubscribeTheme) {
            this.unsubscribeTheme();
            this.unsubscribeTheme = null;
        }
    }

    /**
     * Initializes authentication UI and returns the current user.
     * @param {Object} supabaseClient - The initialized Supabase instance.
     * @param {Function} [onLoginClick] - Optional callback for the Sign In button.
     * @returns {Object|null} The authenticated user object or null.
     */
    async initializeAuth(supabaseClient, onLoginClick) {
        const loginBtn = this.querySelector("#login-btn");
        const profileMenu = this.querySelector("#profile-menu");
        const avatar = this.querySelector("#nav-avatar");
        const signOutBtn = this.querySelector("#sign-out-btn");

        // Read the saved session first so the header does not wait on a network call.
        const {
            data: { session },
        } = await supabaseClient.auth.getSession();
        const user = session?.user ?? null;
        this.user = user; // Store internally in case needed later via document.querySelector('app-header').user

        if (user) {
            if (loginBtn) loginBtn.style.display = "none";
            if (profileMenu) profileMenu.style.display = "inline-block";
            if (avatar && user.user_metadata?.avatar_url) {
                try {
                    const avatarUrl = new URL(user.user_metadata.avatar_url, window.location.href);
                    if (avatarUrl.protocol === "https:") avatar.src = avatarUrl.href;
                } catch {
                    // Ignore invalid profile avatar URLs and retain the default.
                }
            }

            if (signOutBtn) {
                signOutBtn.addEventListener("click", async () => {
                    await supabaseClient.auth.signOut();
                    window.location.reload();
                });
            }
        } else {
            if (loginBtn) {
                loginBtn.style.display = "inline-block";
                loginBtn.textContent = "Sign In";
                loginBtn.addEventListener("click", () => {
                    if (onLoginClick) onLoginClick();
                    else window.location.href = "index.html";
                });
            }
            if (profileMenu) profileMenu.style.display = "none";
        }

        return user;
    }
}

customElements.define("app-header", AppHeader);
