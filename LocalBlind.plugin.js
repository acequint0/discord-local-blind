/**
 * @name LocalBlind
 * @author acequint0 & Freebuff
 * @description Turn off other people's video on your own screen only, for a set time or until you switch it back on. Nothing changes for anyone else. A short chat note can tell them, and if it cannot be sent you get a copy button.
 * @version 1.0.1
 */

"use strict";

const PLUGIN_ID = "LocalBlind";
const BLIND_KEY = "blind";
const SETTINGS_KEY = "settings";

/** Durations offered in the context menu, in minutes. */
const DURATIONS = [
    { label: "5 minutes", minutes: 5 },
    { label: "15 minutes", minutes: 15 },
    { label: "30 minutes", minutes: 30 },
    { label: "1 hour", minutes: 60 },
    { label: "6 hours", minutes: 360 },
    { label: "1 day", minutes: 1440 },
    { label: "3 days", minutes: 4320 }
];

const DEFAULT_SETTINGS = { announce: true };

module.exports = class LocalBlind {
    constructor(meta) {
        this.meta = meta;
        /** @type {Record<string, {name: string, until: number|null}>} */
        this.blind = {};
        this.settings = { ...DEFAULT_SETTINGS };
        this.observer = null;
        this.timer = null;
        this.retag = null;
        this.unpatchUserMenu = null;
        this.unpatchChannelMenu = null;
        this._tagQueued = false;
        this._marked = new Set();
        this._messageActions = undefined;
    }

    /* ------------------------------------------------------------------ */
    /* Lifecycle                                                          */
    /* ------------------------------------------------------------------ */

    start() {
        this.blind = BdApi.Data.load(PLUGIN_ID, BLIND_KEY) || {};
        this.settings = { ...DEFAULT_SETTINGS, ...(BdApi.Data.load(PLUGIN_ID, SETTINGS_KEY) || {}) };
        this.prune(false);

        this.injectStyles();
        this.patchUserMenu();
        this.patchChannelMenu();
        this.watchVideos();

        this.timer = setInterval(() => this.prune(true), 1000);
    }

    stop() {
        clearInterval(this.timer);
        this.timer = null;
        clearInterval(this.retag);
        this.retag = null;

        this.observer?.disconnect();
        this.observer = null;

        this.unpatchUserMenu?.();
        this.unpatchUserMenu = null;
        this.unpatchChannelMenu?.();
        this.unpatchChannelMenu = null;

        BdApi.DOM.removeStyle(PLUGIN_ID);
        this.save();
    }

    /* ------------------------------------------------------------------ */
    /* Blind list                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * Turns a user's video off on this screen.
     * @param {string} userId
     * @param {string} name
     * @param {number|null} minutes `null` keeps it off in every call until switched back.
     * @param {boolean} announce send the chat note for this action.
     */
    blindUser(userId, name, minutes, announce = true, quiet = false) {
        const until = minutes ? Date.now() + minutes * 60 * 1000 : null;
        this.blind[userId] = { name, until };
        this.save();
        this.injectStyles();

        const length = until ? ` for ${minutesText(minutes)}` : " until you switch it back on";
        if (!quiet) BdApi.UI.showToast(`Video off on your screen: ${name}${length}.`, { type: "success" });

        if (announce) this.announce(`<@${userId}> your video is off on my screen${length}. (LocalBlind)`);
    }

    unblindUser(userId, announce = true, quiet = false) {
        const entry = this.blind[userId];
        if (!entry) return;
        delete this.blind[userId];
        this.save();
        this.injectStyles();
        if (!quiet) BdApi.UI.showToast(`Video on again: ${entry.name}.`, { type: "info" });
        if (announce) this.announce(`<@${userId}> your video is on my screen again. (LocalBlind)`);
    }

    /** Drops expired entries, optionally telling the user about them. */
    prune(notify) {
        const now = Date.now();
        let changed = false;
        for (const [id, entry] of Object.entries(this.blind)) {
            if (entry.until && entry.until <= now) {
                delete this.blind[id];
                changed = true;
                if (notify) BdApi.UI.showToast(`Timer ended: ${entry.name}'s video is visible again.`, { type: "info" });
            }
        }
        if (changed) {
            this.save();
            this.injectStyles();
        }
        return changed;
    }

    save() {
        BdApi.Data.save(PLUGIN_ID, BLIND_KEY, this.blind);
    }

    /* ------------------------------------------------------------------ */
    /* Hiding the video                                                   */
    /* ------------------------------------------------------------------ */

    /**
     * Discord does not put a user id on the <video> element, so we find the
     * tile the video sits in and match a known user to it. The id is written
     * to the element, and a plain CSS rule hides it. New elements get tagged
     * by the observer, so React can re-render the call without trouble.
     */
    injectStyles() {
        BdApi.DOM.removeStyle(PLUGIN_ID);
        const rules = [];
        for (const id of Object.keys(this.blind)) {
            rules.push(`[data-localblind-user="${id}"] { visibility: hidden !important; }`);
            rules.push(`[data-localblind-tile="${id}"] { position: relative !important; }`);
            rules.push(`[data-localblind-tile="${id}"]::after { content: "Video off (LocalBlind)"; visibility: visible; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: var(--background-secondary, #2b2d31); color: var(--text-muted, #b5bac1); font-size: 14px; z-index: 1; }`);
        }
        if (rules.length) BdApi.DOM.addStyle(PLUGIN_ID, rules.join("\n"));
    }

    tagVideos() {
        const people = this.usersInCall();
        const meId = this.myId;
        const marked = new Set();

        for (const video of document.querySelectorAll("video")) {
            const id = findUserId(video, people, meId);
            if (!id) continue;

            // Hide the video and the boxes around it, up to the tile. The
            // video alone is not enough: the poster and the name plate stay.
            const nodes = tileChain(video);
            nodes.forEach((node, index) => {
                if (node.dataset.localblindUser !== id) node.dataset.localblindUser = id;
                marked.add(node);
                if (index === nodes.length - 1 && node.dataset.localblindTile !== id) {
                    node.dataset.localblindTile = id;
                }
            });
        }

        // Clear old marks from tiles that are gone or belong to someone else.
        for (const node of this._marked) {
            if (marked.has(node)) continue;
            delete node.dataset.localblindUser;
            delete node.dataset.localblindTile;
        }
        this._marked = marked;
    }

    watchVideos() {
        this.observer = new MutationObserver(() => this.scheduleTag());
        this.observer.observe(document.body, { childList: true, subtree: true });

        this.scheduleTag();
        // Videos can also start without a DOM node being added for them.
        this.retag = setInterval(() => this.scheduleTag(), 3000);
    }

    scheduleTag() {
        if (this._tagQueued) return;
        this._tagQueued = true;
        requestAnimationFrame(() => {
            this._tagQueued = false;
            try {
                this.tagVideos();
            }
            catch (error) {
                BdApi.Logger.warn(PLUGIN_ID, "Could not read the call tiles.", error);
            }
        });
    }

    /* ------------------------------------------------------------------ */
    /* People in the call                                                 */
    /* ------------------------------------------------------------------ */

    /** People in the voice channel you are in now, with their display name. */
    usersInCall(channelId = this.voiceChannelId) {
        const voice = BdApi.Webpack.getStore("VoiceStateStore");
        const users = BdApi.Webpack.getStore("UserStore");

        let states = {};
        if (channelId) {
            try {
                states = voice?.getVoiceStatesForChannel?.(channelId) || {};
            }
            catch {
                states = {};
            }
        }

        let ids = stateIds(states);

        // Some Discord builds keep the list under a different key. If the
        // channel list is empty, fall back to every voice state we can read.
        if (!ids.length) {
            try {
                ids = stateIds(voice?.getVoiceStates?.() || {});
            }
            catch {
                ids = [];
            }
        }

        const out = [];
        for (const id of ids) {
            const user = users?.getUser?.(id);
            if (user) out.push({ id, name: displayName(user) });
        }
        return out;
    }

    get myId() {
        try {
            return BdApi.Webpack.getStore("UserStore")?.getCurrentUser?.()?.id ?? null;
        }
        catch {
            return null;
        }
    }

    get voiceChannelId() {
        try {
            const selected = BdApi.Webpack.getStore("SelectedChannelStore")?.getVoiceChannelId?.();
            if (selected) return selected;

            const voice = BdApi.Webpack.getStore("VoiceStateStore");
            return voice?.getVoiceState?.(this.myId)?.channelId ?? null;
        }
        catch {
            return null;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Announcements                                                      */
    /* ------------------------------------------------------------------ */

    /**
     * Sends the note in the open chat. If that is not possible, the same text
     * is shown in a small window with a Copy button, so you can paste it.
     */
    announce(text) {
        if (!this.settings.announce || !text) return;

        const channelId = this.currentChannelId;
        const actions = this.messageActions;
        if (channelId && actions?.sendMessage) {
            try {
                actions.sendMessage(channelId, {
                    content: text,
                    tts: false,
                    invalidEmojis: [],
                    validNonShortcutEmojis: []
                });
                return;
            }
            catch (error) {
                BdApi.Logger.warn(PLUGIN_ID, "Could not send the chat note.", error);
            }
        }
        this.showCopyWindow(text);
    }

    get currentChannelId() {
        try {
            const selected = BdApi.Webpack.getStore("SelectedChannelStore");
            return selected?.getChannelId?.() ?? selected?.getVoiceChannelId?.() ?? null;
        }
        catch {
            return null;
        }
    }

    get messageActions() {
        if (this._messageActions !== undefined) return this._messageActions;
        try {
            this._messageActions = BdApi.Webpack.getByKeys("sendMessage", "editMessage", "deleteMessage") || null;
        }
        catch {
            this._messageActions = null;
        }
        return this._messageActions;
    }

    /** A window with the text, a Copy button and a text box you can select. */
    showCopyWindow(text) {
        const React = BdApi.React;
        const body = React.createElement("textarea", {
            readOnly: true,
            value: text,
            rows: 3,
            style: {
                width: "100%",
                resize: "none",
                padding: "8px",
                boxSizing: "border-box",
                borderRadius: "4px",
                border: "1px solid var(--background-modifier-accent)",
                background: "var(--background-secondary)",
                color: "var(--text-normal)",
                font: "inherit"
            },
            onFocus: event => event.target.select(),
            onClick: event => event.target.select()
        });

        const copy = () => copyText(text, body);

        if (typeof BdApi.UI.showConfirmationModal !== "function") {
            BdApi.UI.showToast("Copy the note from the console.", { type: "warning" });
            console.log(`[${PLUGIN_ID}] ${text}`);
            return;
        }

        BdApi.UI.showConfirmationModal("Announcement", body, {
            confirmText: "Copy",
            cancelText: "Close",
            onConfirm: copy
        });
    }

    /* ------------------------------------------------------------------ */
    /* Context menus                                                      */
    /* ------------------------------------------------------------------ */

    patchUserMenu() {
        this.unpatchUserMenu = BdApi.ContextMenu.patch("user-context", (tree, props) => {
            const user = props?.user;
            if (!user || user.id === this.myId) return;

            const name = displayName(user);
            const entry = this.blind[user.id];
            const permanent = !!entry && entry.until === null;
            const items = [{ type: "separator" }];

            if (entry) {
                items.push({
                    id: "localblind-on",
                    label: `Turn video back on (${permanent ? "permanent" : `${remainingText(entry.until)} left`})`,
                    action: () => this.unblindUser(user.id)
                });
            }
            else {
                items.push({
                    type: "submenu",
                    id: "localblind-off",
                    label: "Turn video off (LocalBlind)",
                    // Submenu entries go in `items`. A `children` array of plain
                    // objects crashes the menu in some BetterDiscord builds.
                    items: DURATIONS.map(duration => ({
                        id: `localblind-off-${duration.minutes}`,
                        label: duration.label,
                        action: () => this.blindUser(user.id, name, duration.minutes)
                    }))
                });
            }

            items.push({
                id: "localblind-permanent",
                label: permanent ? "Stop keeping video off in all calls" : "Keep video off in all calls",
                action: () => (permanent ? this.unblindUser(user.id) : this.blindUser(user.id, name, null))
            });

            items.push({
                id: "localblind-debug",
                label: "LocalBlind: copy tile info",
                action: () => this.debugTile(user)
            });

            appendMenuItems(tree, BdApi.ContextMenu.buildMenuChildren(items));
        });
    }

    patchChannelMenu() {
        this.unpatchChannelMenu = BdApi.ContextMenu.patch("channel-context", (tree, props) => {
            const channel = props?.channel;
            if (!channel || !isVoiceChannel(channel)) return;

            const members = this.usersInCall(channel.id).filter(person => person.id !== this.myId);
            if (!members.length) return;

            const items = [
                { type: "separator" },
                {
                    type: "submenu",
                    id: "localblind-call-off",
                    label: `Turn off all video in this call (${members.length})`,
                    items: DURATIONS.map(duration => ({
                        id: `localblind-call-off-${duration.minutes}`,
                        label: duration.label,
                        action: () => this.blindEveryone(channel.id, duration.minutes)
                    }))
                },
                {
                    id: "localblind-call-on",
                    label: "Turn all video back on in this call",
                    action: () => this.unblindEveryone(channel.id)
                }
            ];

            appendMenuItems(tree, BdApi.ContextMenu.buildMenuChildren(items));
        });
    }

    blindEveryone(channelId, minutes) {
        const members = this.usersInCall(channelId).filter(person => person.id !== this.myId);
        if (!members.length) return;

        for (const person of members) this.blindUser(person.id, person.name, minutes, false, true);
        BdApi.UI.showToast(`Video off on your screen for ${members.length} people, for ${minutesText(minutes)}.`, { type: "success" });

        const names = members.map(person => `<@${person.id}>`).join(", ");
        this.announce(`${names} your video is off on my screen for ${minutesText(minutes)}. (LocalBlind)`);
    }

    unblindEveryone(channelId) {
        const members = this.usersInCall(channelId).filter(person => person.id !== this.myId && this.blind[person.id]);
        if (!members.length) return;

        for (const person of members) this.unblindUser(person.id, false, true);
        BdApi.UI.showToast(`Video on again for ${members.length} people.`, { type: "info" });

        const names = members.map(person => `<@${person.id}>`).join(", ");
        this.announce(`${names} your video is on my screen again. (LocalBlind)`);
    }

    /* ------------------------------------------------------------------ */
    /* Debug                                                              */
    /* ------------------------------------------------------------------ */

    /** Copies a short report about the call tiles, to find why a video is not hidden. */
    debugTile(user) {
        try {
            const people = this.usersInCall();
            if (!people.some(person => person.id === user.id)) {
                people.push({ id: user.id, name: displayName(user) });
            }

            const lines = [
                `LocalBlind ${this.meta?.version || ""}`,
                `me: ${this.myId}`,
                `target: ${user.id} ${displayName(user)}`,
                `voice channel: ${this.voiceChannelId}`,
                `people in call: ${people.map(person => `${person.id} ${person.name}`).join(", ") || "none"}`,
                `blind list: ${JSON.stringify(this.blind)}`
            ];

            const videos = [...document.querySelectorAll("video")];
            lines.push(`videos found: ${videos.length}`);
            videos.forEach((video, index) => {
                const match = findUserId(video, people, this.myId);
                const chain = tileChain(video);
                lines.push(`--- video ${index}: match=${match || "none"} boxes=${chain.length}`);
                lines.push(`src=${String(video.src).slice(0, 80)}`);

                let node = video;
                for (let depth = 0; depth < 8 && node; depth++, node = node.parentElement) {
                    const attrs = [...(node.attributes || [])]
                        .map(attr => `${attr.name}=${attr.value.slice(0, 60)}`)
                        .join(" ");
                    lines.push(`  ^${depth} ${node.tagName?.toLowerCase?.()} ${attrs}`);
                }

                const tile = chain[chain.length - 1] || video;
                lines.push(`tile html: ${(tile.outerHTML || "").slice(0, 1500)}`);
            });

            const report = lines.join("\n");
            console.log(`[${PLUGIN_ID}]\n${report}`);
            this.showCopyWindow(report);
        }
        catch (error) {
            BdApi.Logger.error(PLUGIN_ID, error);
            BdApi.UI.showToast("Could not read the call tiles.", { type: "error" });
        }
    }

    /* ------------------------------------------------------------------ */
    /* Settings                                                           */
    /* ------------------------------------------------------------------ */

    getSettingsPanel() {
        if (typeof BdApi.UI.buildSettingsPanel !== "function") return null;

        return BdApi.UI.buildSettingsPanel({
            settings: [
                {
                    type: "switch",
                    id: "announce",
                    name: "Write a note in chat",
                    note: "Send a short chat message when you turn someone's video off or on. Other people see this message. If it cannot be sent, the same text opens in a window with a Copy button.",
                    value: this.settings.announce
                }
            ],
            onChange: (_category, id, value) => {
                this.settings[id] = value;
                BdApi.Data.save(PLUGIN_ID, SETTINGS_KEY, this.settings);
            }
        });
    }
};

/* ---------------------------------------------------------------------- */
/* Helpers                                                                */
/* ---------------------------------------------------------------------- */

/**
 * Adds built menu items to the patched menu, whatever shape its children have.
 * Some BetterDiscord builds give an array, newer ones give a render function.
 */
function appendMenuItems(tree, built) {
    const props = tree?.props;
    if (!props || !Array.isArray(built) || !built.length) return;

    const existing = props.children;
    if (typeof existing === "function") {
        props.children = (...args) => {
            const rendered = existing(...args);
            if (Array.isArray(rendered)) return [...rendered, ...built];
            return [rendered, ...built].filter(Boolean);
        };
    }
    else if (Array.isArray(existing)) {
        props.children = [...existing, ...built];
    }
    else if (existing) {
        props.children = [existing, ...built];
    }
    else {
        props.children = built;
    }
}

/** Finds the user id of the tile a <video> element belongs to. */
function findUserId(video, people, meId) {
    let node = video;
    for (let depth = 0; depth < 8 && node; depth++, node = node.parentElement) {
        const direct = node.dataset?.localblindUser;
        if (direct && direct !== meId) return direct;

        const listItem = node.getAttribute?.("data-list-item-id")?.match(/\d{5,}/g);
        const attr = node.getAttribute?.("data-user-id")
            || (listItem?.length ? listItem[listItem.length - 1] : "");
        if (attr && attr !== meId) return attr;

        const style = node.getAttribute?.("style") || "";
        const label = node.getAttribute?.("aria-label") || "";
        const text = (node.textContent || "").slice(0, 250);

        for (const person of people) {
            if (person.id === meId) continue;
            if (node.querySelector?.(`img[src*="/avatars/${person.id}/"]`)) return person.id;
            if (style.includes(`/avatars/${person.id}/`)) return person.id;
            if (label && (label.includes(person.name) || label.includes(person.username))) return person.id;
            if (person.name && text.includes(person.name)) return person.id;
        }
    }
    return null;
}

/** Reads user ids out of a voice state list, whatever shape it has. */
function stateIds(states) {
    if (!states) return [];
    const list = states instanceof Map ? [...states.keys()] : Object.keys(states);
    return list.filter(id => typeof id === "string" && /^\d{5,}$/.test(id));
}

/**
 * The boxes around a video that make up one tile, from the video outwards.
 * Stops before a box that holds another video, so the call grid stays.
 */
function tileChain(video) {
    const nodes = [];
    let node = video.parentElement;

    for (let depth = 0; depth < 7 && node && node !== document.body; depth++, node = node.parentElement) {
        if (node.querySelectorAll("video").length > 1) break;

        const width = node.clientWidth;
        const height = node.clientHeight;
        if (width && height && width > window.innerWidth * 0.9) break;

        nodes.push(node);
    }
    return nodes;
}

function displayName(user) {
    return user.globalName || user.username || user.id;
}

function isVoiceChannel(channel) {
    if (typeof channel.isVoiceBased === "function") {
        try {
            return channel.isVoiceBased();
        }
        catch {
            // fall through to the type check
        }
    }
    return channel.type === 2 || channel.type === 13;
}

function copyText(text, element) {
    try {
        if (BdApi.Utils?.copyToClipboard) {
            BdApi.Utils.copyToClipboard(text);
            BdApi.UI.showToast("Copied.", { type: "success" });
            return;
        }
    }
    catch {
        // fall through to the old copy paths
    }

    try {
        element?.focus?.();
        element?.select?.();
        if (document.execCommand("copy")) {
            BdApi.UI.showToast("Copied.", { type: "success" });
            return;
        }
    }
    catch {
        // fall through to the clipboard API
    }

    navigator.clipboard?.writeText(text)
        .then(() => BdApi.UI.showToast("Copied.", { type: "success" }))
        .catch(() => BdApi.UI.showToast("Select the text and press Ctrl+C.", { type: "warning" }));
}

function remainingText(until) {
    const seconds = Math.max(0, Math.round((until - Date.now()) / 1000));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${secs}s`;
    return `${secs}s`;
}

function minutesText(minutes) {
    if (minutes < 60) return `${minutes} minutes`;
    if (minutes < 1440) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
    return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
}
