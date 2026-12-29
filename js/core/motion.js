// Small, interruptible spring helper for menus, modals, and other overlays.
// Spring model: Apple's damping ratio + response (Designing Fluid Interfaces, WWDC 2018).
// No dependencies. Reduced motion uses a short opacity cross-fade instead.

const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const FADE_MS = 150;
const states = new WeakMap();
const DIALOG_SELECTOR =
    ".auth-card, .modal-content, .social-modal-content, .cast-modal-card, .winner-card, [data-motion-surface]";

function getState(element) {
    let state = states.get(element);
    if (!state) {
        state = {
            channels: new Map(),
            rafId: 0,
            token: 0,
            resolve: null,
            visibilityToken: 0,
            lastTime: 0,
        };
        states.set(element, state);
    }
    return state;
}

export function prefersReducedMotion() {
    return reducedMotionQuery.matches;
}

function springConstants(response, dampingRatio) {
    const omega = (2 * Math.PI) / Math.max(response, 0.05);
    return { stiffness: omega * omega, damping: 2 * dampingRatio * omega };
}

function applyStyles(element, state) {
    const opacity = state.channels.get("opacity");
    if (opacity) {
        element.style.opacity = String(opacity.value);
    }

    const scale = state.channels.get("scale");
    const x = state.channels.get("x");
    const y = state.channels.get("y");
    if (scale || x || y) {
        const scaleValue = scale ? scale.value : 1;
        const xValue = x ? x.value : 0;
        const yValue = y ? y.value : 0;
        element.style.transform = `translate3d(${xValue.toFixed(2)}px, ${yValue.toFixed(2)}px, 0) scale(${scaleValue.toFixed(4)})`;
    }
}

function cancelAnimation(element) {
    const state = getState(element);
    if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = 0;
    }
    state.token += 1;
    if (state.resolve) {
        const finish = state.resolve;
        state.resolve = null;
        finish(false);
    }
}

function seedChannels(element, values) {
    cancelAnimation(element);
    const state = getState(element);
    state.channels.clear();
    for (const [name, value] of Object.entries(values)) {
        state.channels.set(name, { value, velocity: 0, target: value });
    }
    applyStyles(element, state);
}

function startSpring(element, targets, options = {}) {
    const state = getState(element);
    cancelAnimation(element);
    const token = state.token;
    const response = options.response ?? 0.35;
    const dampingRatio = options.damping ?? 1;
    const { stiffness, damping } = springConstants(response, dampingRatio);

    for (const [name, target] of Object.entries(targets)) {
        let channel = state.channels.get(name);
        if (!channel) {
            channel = { value: target, velocity: 0, target };
            state.channels.set(name, channel);
        }
        channel.target = target;
        const initialVelocity = options.velocity?.[name];
        if (typeof initialVelocity === "number") {
            channel.velocity = initialVelocity;
        }
    }

    return new Promise((resolve) => {
        state.resolve = resolve;
        state.lastTime = performance.now();

        const tick = (now) => {
            if (state.token !== token) return;
            const elapsed = Math.min((now - state.lastTime) / 1000, 1 / 30);
            state.lastTime = now;
            let settled = true;
            const steps = Math.max(1, Math.ceil(elapsed / (1 / 120)));
            const step = elapsed / steps;

            for (const channel of state.channels.values()) {
                if (channel.value === channel.target && channel.velocity === 0) continue;
                for (let index = 0; index < steps; index += 1) {
                    const acceleration =
                        -stiffness * (channel.value - channel.target) - damping * channel.velocity;
                    channel.velocity += acceleration * step;
                    channel.value += channel.velocity * step;
                }
                if (
                    Math.abs(channel.value - channel.target) < 0.001 &&
                    Math.abs(channel.velocity) < 0.01
                ) {
                    channel.value = channel.target;
                    channel.velocity = 0;
                } else {
                    settled = false;
                }
            }

            applyStyles(element, state);
            if (settled) {
                state.rafId = 0;
                state.resolve = null;
                resolve(true);
                return;
            }
            state.rafId = requestAnimationFrame(tick);
        };

        state.rafId = requestAnimationFrame(tick);
    });
}

function startFade(element, targetOpacity) {
    const state = getState(element);
    cancelAnimation(element);
    const token = state.token;
    const computed = Number.parseFloat(window.getComputedStyle(element).opacity);
    const from = Number.isFinite(computed) ? computed : 0;

    element.style.transform = "";
    element.style.opacity = String(from);

    return new Promise((resolve) => {
        state.resolve = resolve;
        const startTime = performance.now();

        const tick = (now) => {
            if (state.token !== token) return;
            const progress = Math.min((now - startTime) / FADE_MS, 1);
            const eased = 1 - (1 - progress) * (1 - progress);
            element.style.opacity = String(from + (targetOpacity - from) * eased);

            if (progress >= 1) {
                element.style.opacity = String(targetOpacity);
                state.rafId = 0;
                state.resolve = null;
                resolve(true);
                return;
            }
            state.rafId = requestAnimationFrame(tick);
        };

        state.rafId = requestAnimationFrame(tick);
    });
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function setOriginFromTrigger(element, trigger) {
    if (!trigger) {
        element.style.transformOrigin = "center";
        return;
    }
    const elementRect = element.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    if (!elementRect.width || !elementRect.height) {
        element.style.transformOrigin = "center";
        return;
    }
    const triggerX = triggerRect.left + triggerRect.width / 2;
    const triggerY = triggerRect.top + triggerRect.height / 2;
    const originX = clamp(((triggerX - elementRect.left) / elementRect.width) * 100, 0, 100);
    const originY = clamp(((triggerY - elementRect.top) / elementRect.height) * 100, 0, 100);
    element.style.transformOrigin = `${originX.toFixed(1)}% ${originY.toFixed(1)}%`;
}

function isShown(element) {
    return element.dataset.motionState === "open" || element.dataset.motionState === "closing";
}

export function isSurfaceOpen(element) {
    return isShown(element);
}

function finishMenuHidden(element) {
    element.style.display = "none";
    element.style.opacity = "";
    element.style.transform = "";
    element.dataset.motionState = "closed";
}

// Menus and popovers: scale and slide in from the trigger, and leave the same way.
export function openMenu(menu, trigger, options = {}) {
    const display = options.display ?? "block";
    const offset = options.offset ?? -6;
    const state = getState(menu);
    const fresh = !isShown(menu);

    menu.style.display = display;
    menu.dataset.motionState = "open";
    state.visibilityToken += 1;

    if (prefersReducedMotion()) {
        if (fresh) {
            menu.style.opacity = "0";
        }
        menu.style.transform = "";
        return startFade(menu, 1);
    }

    if (fresh) {
        seedChannels(menu, { opacity: 0, scale: 0.94, y: offset });
    }
    setOriginFromTrigger(menu, trigger);
    return startSpring(menu, { opacity: 1, scale: 1, y: 0 }, { response: 0.3, damping: 1 });
}

export function closeMenu(menu, options = {}) {
    if (!isShown(menu) || menu.dataset.motionState === "closing") {
        return Promise.resolve(false);
    }
    const offset = options.offset ?? -6;
    const state = getState(menu);
    menu.dataset.motionState = "closing";
    const visibilityToken = ++state.visibilityToken;

    if (prefersReducedMotion()) {
        return startFade(menu, 0).then((finished) => {
            if (finished && state.visibilityToken === visibilityToken) {
                finishMenuHidden(menu);
            }
            return finished;
        });
    }

    return startSpring(
        menu,
        { opacity: 0, scale: 0.94, y: offset },
        { response: 0.24, damping: 1 },
    ).then((finished) => {
        if (finished && state.visibilityToken === visibilityToken) {
            finishMenuHidden(menu);
        }
        return finished;
    });
}

function getDialog(overlay) {
    return overlay.querySelector(DIALOG_SELECTOR) || overlay.firstElementChild || overlay;
}

function finishModalHidden(overlay, dialog) {
    overlay.style.display = "none";
    overlay.style.opacity = "";
    overlay.dataset.motionState = "closed";
    dialog.style.opacity = "";
    dialog.style.transform = "";
    dialog.style.transformOrigin = "";
}

// Modals: dim the page, then grow the dialog from the trigger. Reverse to close.
export function openModal(overlay, trigger, options = {}) {
    const display = options.display ?? "flex";
    const overlayState = getState(overlay);
    const dialog = getDialog(overlay);
    const fresh = !isShown(overlay);

    overlay.style.display = display;
    overlay.dataset.motionState = "open";
    overlayState.visibilityToken += 1;

    if (prefersReducedMotion()) {
        dialog.style.transform = "";
        dialog.style.opacity = "";
        if (fresh) {
            overlay.style.opacity = "0";
        }
        return startFade(overlay, 1);
    }

    setOriginFromTrigger(dialog, trigger);
    if (fresh) {
        seedChannels(overlay, { opacity: 0 });
        seedChannels(dialog, { opacity: 0, scale: 0.94 });
    }

    return Promise.all([
        startSpring(overlay, { opacity: 1 }, { response: 0.3, damping: 1 }),
        startSpring(dialog, { opacity: 1, scale: 1 }, { response: 0.35, damping: 1 }),
    ]);
}

export function closeModal(overlay) {
    if (!isShown(overlay) || overlay.dataset.motionState === "closing") {
        return Promise.resolve(false);
    }
    const dialog = getDialog(overlay);
    const overlayState = getState(overlay);
    overlay.dataset.motionState = "closing";
    const visibilityToken = ++overlayState.visibilityToken;

    if (prefersReducedMotion()) {
        return startFade(overlay, 0).then((finished) => {
            if (finished && overlayState.visibilityToken === visibilityToken) {
                finishModalHidden(overlay, dialog);
            }
            return finished;
        });
    }

    return Promise.all([
        startSpring(overlay, { opacity: 0 }, { response: 0.28, damping: 1 }),
        startSpring(dialog, { opacity: 0, scale: 0.96 }, { response: 0.28, damping: 1 }),
    ]).then((results) => {
        const finished = results.every(Boolean);
        if (finished && overlayState.visibilityToken === visibilityToken) {
            finishModalHidden(overlay, dialog);
        }
        return finished;
    });
}

function restoreFocus(target) {
    if (target instanceof HTMLElement && target.isConnected && target.offsetParent !== null) {
        target.focus({ preventScroll: true });
    }
}

function getFocusableElements(container) {
    return [
        ...container.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
    ].filter((element) => element.offsetParent !== null);
}

function trapFocus(container, event) {
    if (event.key !== "Tab") return;
    const focusable = getFocusableElements(container);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !container.contains(active))) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && (active === last || !container.contains(active))) {
        event.preventDefault();
        first.focus();
    }
}

// Shared dialog behavior: open and close with a spring, trap focus, close on Escape,
// return focus to the trigger, and close on a scrim click only when the press both
// starts and ends on the scrim.
export function createDialog(overlay, options = {}) {
    const dialog = getDialog(overlay);
    const controller = new AbortController();
    const { signal } = controller;
    let returnTarget = null;
    let pressedOnOverlay = false;

    function focusInitial() {
        const initial = options.initialFocus;
        let target = null;
        if (typeof initial === "function") {
            target = initial();
        } else if (initial instanceof HTMLElement) {
            target = initial;
        }
        if (target && typeof target.focus === "function") {
            target.focus({ preventScroll: true });
        }
    }

    function open(trigger) {
        if (trigger instanceof HTMLElement) {
            returnTarget = trigger;
        } else if (
            document.activeElement instanceof HTMLElement &&
            !overlay.contains(document.activeElement)
        ) {
            returnTarget = document.activeElement;
        } else {
            returnTarget = null;
        }
        const result = openModal(overlay, returnTarget, { display: options.display });
        focusInitial();
        return result;
    }

    function close() {
        if (!isSurfaceOpen(overlay)) {
            overlay.style.display = "none";
            return Promise.resolve(false);
        }
        const target = returnTarget;
        returnTarget = null;
        return closeModal(overlay).then((finished) => {
            if (!finished) return false;
            restoreFocus(target);
            if (typeof options.onClosed === "function") options.onClosed();
            return true;
        });
    }

    document.addEventListener(
        "keydown",
        (event) => {
            if (!isSurfaceOpen(overlay) || overlay.dataset.motionState !== "open") return;
            if (event.key === "Escape") {
                event.preventDefault();
                close();
                return;
            }
            trapFocus(overlay, event);
        },
        { signal },
    );

    overlay.addEventListener(
        "pointerdown",
        (event) => {
            pressedOnOverlay = event.target === overlay;
        },
        { signal },
    );
    overlay.addEventListener(
        "pointerup",
        (event) => {
            pressedOnOverlay = pressedOnOverlay && event.target === overlay;
        },
        { signal },
    );
    overlay.addEventListener(
        "pointercancel",
        () => {
            pressedOnOverlay = false;
        },
        { signal },
    );
    overlay.addEventListener(
        "click",
        (event) => {
            if (event.target === overlay && pressedOnOverlay) {
                pressedOnOverlay = false;
                close();
            }
        },
        { signal },
    );

    return {
        overlay,
        dialog,
        open,
        close,
        destroy() {
            controller.abort();
        },
    };
}
