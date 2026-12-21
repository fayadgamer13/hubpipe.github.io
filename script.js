import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-analytics.js";
import { getFirestore, doc, getDoc, setDoc, collection, getDocs } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";
import {
    getAuth,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    sendEmailVerification,
    sendPasswordResetEmail,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    deleteUser,
    updateProfile,
    setPersistence,
    browserLocalPersistence,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyB66qIHfSITp8FhmE_F5mvYlrZ2fetzLwk",
    authDomain: "hubpipe-84e1d.firebaseapp.com",
    projectId: "hubpipe-84e1d",
    storageBucket: "hubpipe-84e1d.firebasestorage.app",
    messagingSenderId: "216900174133",
    appId: "1:216900174133:web:a5dcc64db9d7cf676f0c7c",
    measurementId: "G-X6CMEXN4H0"
};

const GIPHY_API_KEY = "R7YEl6RpmQCxoZZvVEaO8pNR6vX4fQvq";
const TENOR_API_KEY = "R7YEl6RpmQCxoZZvVEaO8pNR6vX4fQvq";
const REPORT_EMAIL_TARGET = "brostoplookingonmyemailyoudumbass@gmail.com";
const DISCOVER_SYNC_ROOM = "observable-hubpipe-discover-v1";
const SOCIAL_SYNC_ROOM = "observable-hubpipe-social-v1";
const MAX_SAVED_ACCOUNTS = 10;

const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
const auth = getAuth(app);
const db = getFirestore(app);

// ---- Cloud sync: progress + discover groups follow the account across devices ----
let cloudPushTimer = null;
function isCloudUid(uid) { return uid && !String(uid).startsWith("local_") && !String(uid).startsWith("user_"); }
function pushCloudState() {
    const u = window.currentUser;
    if (!u || !isCloudUid(u.uid)) return;
    clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(async () => {
        try {
            const strip = (v) => (typeof v === "string" && v.startsWith("data:") && v.length > 150000) ? "" : v;
            const ts = Date.now();
            await setDoc(doc(db, "users", u.uid), {
                updated: ts,
                profile: { name: u.name, tag: u.tag, pfp: strip(u.pfp), bio: u.bio || "", status: u.status || "Online", nameStyle: u.nameStyle || "normal", bannerColor: u.bannerColor || "#ff6600", bannerUrl: strip(u.bannerUrl || ""), memberSince: u.memberSince || "" },
                rooms: JSON.stringify(window.activeRooms),
                friends: JSON.stringify(window.friendsList),
                requests: JSON.stringify(window.incomingFriendRequests),
                muted: JSON.stringify(window.mutedServers),
                channels: JSON.stringify(window.groupChannels),
                theme: localStorage.getItem(getAccountStorageKey("theme")) || ""
            }, { merge: true });
            localStorage.setItem(getAccountStorageKey("cloudts"), String(ts));
        } catch (e) { console.warn("Cloud save failed:", e); }
    }, 1500);
}
async function pullCloudState() {
    const u = window.currentUser;
    if (!u || !isCloudUid(u.uid)) return;
    try {
        const snap = await getDoc(doc(db, "users", u.uid));
        if (snap.exists()) {
            const c = snap.data();
            const localTs = Number(localStorage.getItem(getAccountStorageKey("cloudts")) || 0);
            if ((c.updated || 0) > localTs) {
                const j = (x, d) => { try { return JSON.parse(x); } catch (e) { return d; } };
                if (c.rooms) window.activeRooms = j(c.rooms, window.activeRooms);
                if (c.friends) window.friendsList = j(c.friends, window.friendsList);
                if (c.requests) window.incomingFriendRequests = j(c.requests, window.incomingFriendRequests);
                if (c.muted) window.mutedServers = j(c.muted, window.mutedServers);
                if (c.channels) window.groupChannels = { ...window.groupChannels, ...j(c.channels, {}) };
                if (c.profile) window.currentUser = { ...window.currentUser, ...c.profile, pfp: c.profile.pfp || window.currentUser.pfp, bannerUrl: c.profile.bannerUrl || window.currentUser.bannerUrl };
                if (c.theme) { localStorage.setItem(getAccountStorageKey("theme"), c.theme); const t = j(c.theme, null); if (t) applyThemeColors(t.accent, t.sidebar, t.hubBg, t.mode || "dark"); }
                localStorage.setItem(getAccountStorageKey("cloudts"), String(c.updated));
                saveAccountState(true);
                syncHeaderAndFooterProfile();
            }
        }
        const groups = await getDocs(collection(db, "discoverGroups"));
        groups.forEach(g => {
            if (!window.discoverableGroups.some(x => x.id === g.id)) window.discoverableGroups.push(g.data());
        });
        localStorage.setItem("hubpipe_shared_discover_groups", JSON.stringify(window.discoverableGroups));
        window.renderDiscoverCards?.();
        window.renderHubState();
    } catch (e) { console.warn("Cloud load failed (check Firestore rules):", e); }
}

setPersistence(auth, browserLocalPersistence).catch((err) => {
    console.error("Persistence setup error:", err);
});

let drone = null;
let room = null;
let discoverDroneRoom = null;
let socialDroneRoom = null;
let pendingUser = null;
let pendingGroupIconDataUrl = null;
let pendingGroupBannerDataUrl = null;
let pendingEditServerIconDataUrl = null;
let pendingFriendCandidate = null;
let activeContextFriend = null;
let activeContextServer = null;
let activeContextMessage = null;
let activeProfileUsername = null;
let activeMediaStream = null;
let activeEmojiCategory = "Smileys";
let activeGifSource = "all";
let deferredPwaPrompt = null;
let customNotifAudioUrl = localStorage.getItem("hubpipe_custom_notif_audio") || null;

let replyTargetMessage = null;
let stagedAttachment = null;
let markNextAsSpoiler = false;
let reactionTargetMsgId = null;
let forwardTargetMsgId = null;

window.isSignUpMode = false;
window.currentModalTab = "group";
window.currentUser = null;
window.currentRoomId = null;

function normalizeHandle(raw) {
    return (raw || "").trim().replace(/^@/, "").toLowerCase();
}

function getAccountStorageKey(suffix) {
    const handle = normalizeHandle(window.currentUser?.name || window.currentUser?.uid || "guest");
    return `hubpipe_${handle}_${suffix}`;
}

window.activeRooms = [];
window.discoverableGroups = JSON.parse(localStorage.getItem("hubpipe_shared_discover_groups") || "[]");
window.friendsList = [];
window.incomingFriendRequests = [];
window.roomMessages = {};
window.groupChannels = JSON.parse(localStorage.getItem("hubpipe_group_channels") || "{}");
window.mutedServers = [];
window.notificationsEnabled = false;
window.savedAccounts = JSON.parse(localStorage.getItem("hubpipe_saved_accounts") || "[]");

const TRANSLATIONS = {
    en: {
        hub: "Hub",
        friends: "Friends",
        addFriend: "Add Friend +",
        discover: "Discover",
        joinOrCreate: "Join or Create +",
        settings: "Settings"
    },
    es: {
        hub: "Centro",
        friends: "Amigos",
        addFriend: "Añadir amigo +",
        discover: "Descubrir",
        joinOrCreate: "Unirse o crear +",
        settings: "Ajustes"
    },
    fr: {
        hub: "Accueil",
        friends: "Amis",
        addFriend: "Ajouter un ami +",
        discover: "Découvrir",
        joinOrCreate: "Rejoindre ou créer +",
        settings: "Paramètres"
    },
    de: {
        hub: "Hub",
        friends: "Freunde",
        addFriend: "Freund hinzufügen +",
        discover: "Entdecken",
        joinOrCreate: "Beitreten oder erstellen +",
        settings: "Einstellungen"
    },
    pt: {
        hub: "Hub",
        friends: "Amigos",
        addFriend: "Adicionar amigo +",
        discover: "Descobrir",
        joinOrCreate: "Entrar ou criar +",
        settings: "Configurações"
    },
    ja: {
        hub: "ハブ",
        friends: "フレンド",
        addFriend: "フレンド追加 +",
        discover: "見つける",
        joinOrCreate: "参加または作成 +",
        settings: "設定"
    },
    ar: {
        hub: "المركز",
        friends: "الأصدقاء",
        addFriend: "إضافة صديق +",
        discover: "استكشاف",
        joinOrCreate: "انضمام أو إنشاء +",
        settings: "الإعدادات"
    }
};

const EMOJI_CATEGORIES = {
    Smileys: ["😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "🙃", "😉", "😊", "😇", "🥰", "😍", "🤩", "😘", "😗", "😚", "😋", "😛", "😜", "🤪", "😝", "🤑", "🤗", "🤭", "🤫", "🤔", "🤐", "🤨", "😐", "😑", "😶", "😏", "😒", "🙄", "😬", "🤥", "😌", "😔", "😪", "🤤", "😴", "😷", "🤒", "🤕", "🤢", "🤮", "🤧", "🥵", "🥶", "🥴", "🤯", "🤠", "🥳", "😎", "🤓", "🧐", "😕", "😟", "🙁", "😮", "😯", "😲", "😳", "🥺", "😦", "😧", "😨", "😰", "😥", "😢", "😭", "😱", "😖", "😣", "😞", "😓", "😩", "😫", "🥱", "😤", "😡", "😠", "🤬"],
    Gestures: ["👍", "👎", "👊", "✊", "🤛", "🤜", "🤞", "✌️", "🤟", "🤘", "👌", "🤌", "🤏", "👈", "👉", "👆", "👇", "☝️", "✋", "🤚", "🖐️", "🖖", "👋", "🤙", "💪", "🦾", "🖕", "✍️", "🙏", "🦶", "🦵", "👂", "🦻", "👃", "👏", "🙌", "👐", "🤲", "🤝", "🫶", "🫵", "🫱", "🫲", "🫳", "🫴"],
    Hearts: ["❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💔", "❤️‍🔥", "❤️‍🩹", "💕", "💞", "💓", "💗", "💖", "💘", "💝", "💟", "💌", "🔥", "✨", "🌟", "💫", "💥", "💢", "💯", "🎉", "🎊", "🎈", "🏆", "🥇", "👑", "💎"],
    Objects: ["💬", "💭", "🗨️", "🗯️", "📱", "📲", "💻", "🖥️", "🖨️", "⌨️", "🖱️", "🎮", "🕹️", "🎧", "🎤", "📷", "📸", "🎥", "📺", "📻", "🔔", "🔕", "📢", "📣", "📁", "📂", "📄", "📃", "📑", "📌", "📍", "🔑", "🔒", "🔓", "🛠️", "⚙️", "🧲", "💡", "🔦", "🔋", "🔌", "🎁", "🎀", "📦"],
    Nature: ["🌞", "🌝", "🌛", "🌜", "🌚", "🌕", "🌖", "🌗", "🌘", "🌑", "🌒", "🌓", "🌔", "☀️", "⭐", "🌟", "🌠", "☁️", "⛅", "⛈️", "🌤️", "🌦️", "🌧️", "🌨️", "🌩️", "🌪️", "🌈", "☔", "⚡", "❄️", "☃️", "🔥", "💧", "🌊", "🌸", "🌺", "🌻", "🌼", "🌷", "🌱", "🌲", "🌳", "🌴", "🌵", "🍀", "🍁", "🍂", "🍃", "🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮", "🐷", "🐸", "🐵", "🐔", "🐧", "🐦", "🐤", "🦆", "🦅", "🦉", "🦇", "🐺", "🐗", "🐴", "🦄", "🐝", "🐛", "🦋", "🐌", "🐞", "🐢", "🐍", "🐙", "🐠", "🐬", "🐳", "🦈", "🦖"]
};

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🔥", "😮", "😢", "👏", "🎉", "💯", "👀"];

const GIF_SUGGESTIONS = [
    { title: "Hello Wave", query: "hello wave", source: "giphy", url: "https://media.giphy.com/media/hvRJCLFzcasrR4ia7z/giphy.gif" },
    { title: "Thumbs Up GG", query: "thumbs up", source: "giphy", url: "https://media.giphy.com/media/111ebonMs90YLu/giphy.gif" },
    { title: "Celebration Party", query: "celebration party", source: "tenor", url: "https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif" },
    { title: "Laughing LOL", query: "laughing funny", source: "giphy", url: "https://media.giphy.com/media/3o6Zt4HU9uwXmXSAuI/giphy.gif" },
    { title: "Mind Blown WOW", query: "mind blown shock", source: "tenor", url: "https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/giphy.gif" },
    { title: "High Five Team", query: "high five", source: "giphy", url: "https://media.giphy.com/media/s78f2r6L66z71/giphy.gif" },
    { title: "Typing Code", query: "typing cat", source: "tenor", url: "https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif" },
    { title: "Rocket Boost", query: "rocket launch", source: "giphy", url: "https://media.giphy.com/media/3ohnEqJ1XOfvWaSk7e/giphy.gif" },
    { title: "Dance Groove", query: "dance party", source: "tenor", url: "https://media.giphy.com/media/3o7abKhOpu0NwenH3O/giphy.gif" },
    { title: "Applause Clap", query: "applause clap", source: "giphy", url: "https://media.giphy.com/media/7gVN2R2PussmI/giphy.gif" },
    { title: "Heart Love", query: "love heart", source: "tenor", url: "https://media.giphy.com/media/26BRv0ThflsHCqDrG/giphy.gif" },
    { title: "Sad Cry", query: "sad cry", source: "giphy", url: "https://media.giphy.com/media/L95W4wv8nnb9K/giphy.gif" }
];

window.knownUsers = {};
window.groupMeta = {};
const gmKey = (roomId) => encodeURIComponent(roomId);
function emptyMeta() { return { emojis: [], stickers: [], tag: null }; }
async function loadGroupMeta(roomId, force = false) {
    if (!roomId || roomId.startsWith("observable-dm-")) return emptyMeta();
    if (!force && window.groupMeta[roomId]) return window.groupMeta[roomId];
    try {
        const snap = await getDoc(doc(db, "groupMeta", gmKey(roomId)));
        window.groupMeta[roomId] = snap.exists() ? { ...emptyMeta(), ...snap.data() } : emptyMeta();
    } catch (e) { window.groupMeta[roomId] = window.groupMeta[roomId] || emptyMeta(); }
    return window.groupMeta[roomId];
}
async function saveGroupMeta(roomId) {
    const meta = window.groupMeta[roomId];
    const me = window.currentUser;
    if (!meta || !me) return false;
    try {
        await setDoc(doc(db, "groupMeta", gmKey(roomId)), { ...meta, ownerUid: meta.ownerUid || me.uid, ownerName: meta.ownerName || me.name, updated: Date.now() });
    } catch (e) {
        window.showCustomDialog("Couldn't save", "Saving to the cloud failed. Check your Firestore rules, or the file may be too big.");
        return false;
    }
    if (drone) drone.publish({ room: SOCIAL_SYNC_ROOM, message: { type: "group-meta-update", roomId, from: me.name } });
    return true;
}
function fileToSmallDataUrl(file, size, square) {
    return new Promise((res, rej) => {
        const r = new FileReader();
        r.onerror = rej;
        r.onload = () => {
            const img = new Image();
            img.onerror = rej;
            img.onload = () => {
                const c = document.createElement("canvas");
                const sw = img.width, sh = img.height;
                if (square) {
                    const m = Math.min(sw, sh);
                    c.width = c.height = size;
                    c.getContext("2d").drawImage(img, (sw - m) / 2, (sh - m) / 2, m, m, 0, 0, size, size);
                } else {
                    const k = Math.min(1, size / Math.max(sw, sh));
                    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
                    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
                }
                res(c.toDataURL("image/webp", 0.85));
            };
            img.src = r.result;
        };
        r.readAsDataURL(file);
    });
}
function getMyTag() { try { return JSON.parse(localStorage.getItem(getAccountStorageKey("grouptag")) || "null"); } catch (e) { return null; } }
function renderTextWithEmoji(text, roomId) {
    const html = linkify(text);
    const list = window.groupMeta[roomId]?.emojis || [];
    if (!list.length) return html;
    return html.replace(/:([a-z0-9_]{2,32}):/gi, (m, n) => {
        const e = list.find(x => x.name.toLowerCase() === n.toLowerCase());
        return e ? `<img class="custom-emoji" src="${e.url}" alt=":${escapeHTML(e.name)}:" title=":${escapeHTML(e.name)}:">` : m;
    });
}
window.requestSharedGroups = function(name) {
    const box = document.getElementById("view-user-shared-groups");
    if (box) box.innerText = "Looking up shared groups…";
    if (drone && window.currentUser) drone.publish({ room: SOCIAL_SYNC_ROOM, message: { type: "groups-request", to: name, from: window.currentUser.name } });
    setTimeout(() => { const b = document.getElementById("view-user-shared-groups"); if (b && b.innerText.startsWith("Looking")) b.innerText = "Couldn't load shared groups (they may be offline)."; }, 4000);
};
window.onGroupsResponse = function(p) {
    const box = document.getElementById("view-user-shared-groups");
    if (!box || normalizeHandle(activeProfileUsername) !== normalizeHandle(p.from)) return;
    if (p.hidden) { box.innerText = "This user keeps their groups private."; return; }
    const mine = window.activeRooms.filter(r => r.type !== "dm" && (p.groups || []).includes(r.id));
    box.innerHTML = mine.length ? "<b>Groups in common:</b><br>" + mine.map(r => "• " + escapeHTML(r.name)).join("<br>") : "No groups in common.";
};
window.setGroupsPrivacy = function(v) { localStorage.setItem(getAccountStorageKey("groups-privacy"), v); };

function openGroupAssets(mode, roomId) {
    const meta = window.groupMeta[roomId] || (window.groupMeta[roomId] = emptyMeta());
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";
    const box = document.createElement("div");
    box.style.cssText = "background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--border,#333);border-radius:14px;padding:20px;max-width:440px;width:100%;max-height:86vh;overflow:auto;";
    ov.appendChild(box);
    const draw = () => {
        if (mode === "tag") {
            const t = meta.tag || {};
            box.innerHTML = `<h3 style="margin:0 0 6px;">🏷️ Group tag</h3>
                <p style="font-size:12px;opacity:.7;margin:0 0 12px;">A short name (2–4 characters) and an icon (recommended 512×512). Members can show it on their profile.</p>
                <input id="gt-text" type="text" maxlength="4" placeholder="TAG" value="${escapeHTML(t.text || "")}" style="width:100%;box-sizing:border-box;margin-bottom:10px;text-transform:uppercase;">
                <input id="gt-file" type="file" accept="image/*" style="margin-bottom:10px;">
                <div id="gt-prev" style="margin-bottom:12px;">${t.icon ? `<img src="${t.icon}" style="width:48px;height:48px;border-radius:10px;vertical-align:middle;"> <span class="msg-tag">${escapeHTML(t.text || "")}</span>` : ""}</div>
                <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="secondary-btn" data-act="close">Close</button><button type="button" class="primary-btn" data-act="save">Save tag</button></div>`;
            box.querySelector("#gt-file").onchange = async (e) => {
                const f = e.target.files[0]; if (!f) return;
                meta.tag = { ...(meta.tag || {}), icon: await fileToSmallDataUrl(f, 128, true) };
                box.querySelector("#gt-prev").innerHTML = `<img src="${meta.tag.icon}" style="width:48px;height:48px;border-radius:10px;">`;
            };
        } else {
            const key = mode === "emoji" ? "emojis" : "stickers";
            const cap = mode === "emoji" ? 25 : 12;
            box.innerHTML = `<h3 style="margin:0 0 6px;">${mode === "emoji" ? "😀 Group emojis" : "🖼️ Group stickers"} (${meta[key].length}/${cap})</h3>
                <p style="font-size:12px;opacity:.7;margin:0 0 12px;">${mode === "emoji" ? "Use them in chat by typing :name:" : "Members send them from the emoji picker → Stickers."}</p>
                <div style="display:flex;gap:8px;margin-bottom:12px;"><input id="ga-name" type="text" placeholder="name (letters/numbers/_)" style="flex:1;min-width:0;"><input id="ga-file" type="file" accept="image/*" style="max-width:130px;"></div>
                <button type="button" class="primary-btn" data-act="add" style="margin-bottom:12px;">Add</button>
                <div style="display:flex;flex-wrap:wrap;gap:8px;">${meta[key].map(x => `<div style="text-align:center;font-size:11px;"><img src="${x.url}" style="width:${mode === "emoji" ? 40 : 72}px;height:${mode === "emoji" ? 40 : 72}px;object-fit:contain;"><br>${escapeHTML(x.name)}<br><a href="#" data-act="del" data-id="${x.id}" style="color:#ff5c5c;">remove</a></div>`).join("") || "<i style='opacity:.6'>Nothing yet.</i>"}</div>
                <div style="text-align:right;margin-top:14px;"><button type="button" class="secondary-btn" data-act="close">Close</button></div>`;
        }
    };
    ov.onclick = async (ev) => {
        const act = ev.target.dataset?.act;
        if (ev.target === ov || act === "close") { ov.remove(); return; }
        if (!act) return;
        ev.preventDefault();
        if (act === "save") {
            const text = box.querySelector("#gt-text").value.trim().toUpperCase();
            if (text.length < 2 || !meta.tag?.icon) { window.showCustomDialog("Group tag", "Enter a 2–4 character name and choose an icon."); return; }
            meta.tag = { text, icon: meta.tag.icon };
            if (await saveGroupMeta(roomId)) { ov.remove(); window.showCustomDialog("Group tag saved", "Members can now wear it from Group Settings."); }
        } else if (act === "add") {
            const key = mode === "emoji" ? "emojis" : "stickers", cap = mode === "emoji" ? 25 : 12;
            const name = box.querySelector("#ga-name").value.trim().replace(/[^a-z0-9_]/gi, "").slice(0, 32);
            const f = box.querySelector("#ga-file").files[0];
            if (!f || name.length < 2) { window.showCustomDialog("Add", "Pick an image and a name with at least 2 letters/numbers."); return; }
            if (meta[key].length >= cap) { window.showCustomDialog("Limit reached", `Up to ${cap} allowed.`); return; }
            if (meta[key].some(x => x.name.toLowerCase() === name.toLowerCase())) { window.showCustomDialog("Name taken", "Pick a different name."); return; }
            meta[key].push({ id: `a${Date.now()}`, name, url: await fileToSmallDataUrl(f, mode === "emoji" ? 96 : 256, false) });
            if (await saveGroupMeta(roomId)) draw();
        } else if (act === "del") {
            const key = mode === "emoji" ? "emojis" : "stickers";
            meta[key] = meta[key].filter(x => x.id !== ev.target.dataset.id);
            if (await saveGroupMeta(roomId)) draw();
        }
    };
    draw();
    document.body.appendChild(ov);
}
window.openGroupSettings = async function() {
    const roomId = window.currentRoomId;
    const g = window.activeRooms.find(r => r.id === roomId);
    if (!g || g.type === "dm") return;
    const meta = await Promise.race([loadGroupMeta(roomId), new Promise(r => setTimeout(() => r(window.groupMeta[roomId] || emptyMeta()), 2500))]);
    const myTag = getMyTag();
    const wearing = myTag?.roomId === roomId;
    const owner = isOwnerOf(g);
    const muted = window.mutedServers.includes(roomId);
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";
    ov.innerHTML = `<div style="background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--border,#333);border-radius:14px;padding:20px;max-width:400px;width:100%;">
        <h3 style="margin:0 0 4px;">⚙️ ${escapeHTML(g.name)}</h3>
        <p style="font-size:12px;opacity:.7;margin:0 0 14px;">Owner: ${g.ownerName ? "@" + escapeHTML(g.ownerName) : "unknown"} · ${escapeHTML(g.visibility || "private")} group</p>
        <div style="display:flex;flex-direction:column;gap:8px;">
            <button type="button" class="secondary-btn" data-act="mute">${muted ? "🔔 Unmute notifications" : "🔕 Mute notifications"}</button>
            <button type="button" class="secondary-btn" data-act="copy">📋 Copy group ID</button>
            ${owner ? '<button type="button" class="secondary-btn" data-act="edit">✏️ Edit name, icon & channels</button><button type="button" class="secondary-btn" data-act="a-emoji">😀 Manage group emojis</button><button type="button" class="secondary-btn" data-act="a-sticker">🖼️ Manage group stickers</button><button type="button" class="secondary-btn" data-act="a-tag">🏷️ Set group tag</button>' : ""}
            ${meta.tag?.text ? `<button type="button" class="secondary-btn" data-act="wear">${wearing ? "🚫 Remove my tag" : `🏷️ Wear tag [${escapeHTML(meta.tag.text)}]`}</button>` : ""}
            <button type="button" class="secondary-btn" data-act="leave" style="color:#ff5c5c;">🚪 Leave group</button>
            <button type="button" class="primary-btn" data-act="close">Close</button>
        </div></div>`;
    ov.onclick = (ev) => {
        const act = ev.target.dataset?.act;
        if (act === "mute") {
            window.mutedServers = muted ? window.mutedServers.filter(x => x !== roomId) : [...window.mutedServers, roomId];
            saveAccountState();
        } else if (act === "copy") navigator.clipboard?.writeText(roomId);
        else if (act === "a-emoji") { ov.remove(); openGroupAssets("emoji", roomId); return; }
        else if (act === "a-sticker") { ov.remove(); openGroupAssets("sticker", roomId); return; }
        else if (act === "a-tag") { ov.remove(); openGroupAssets("tag", roomId); return; }
        else if (act === "wear") {
            if (wearing) localStorage.removeItem(getAccountStorageKey("grouptag"));
            else localStorage.setItem(getAccountStorageKey("grouptag"), JSON.stringify({ roomId, text: meta.tag.text }));
            afterProfileChange(window.currentUser.name);
        }
        else if (act === "edit") { ov.remove(); window.openServerEditorModal(); return; }
        else if (act === "leave") {
            if (!confirm(`Leave ${g.name}?`)) return;
            window.activeRooms = window.activeRooms.filter(r => r.id !== roomId);
            saveAccountState(); window.renderHubState(); window.openHubView();
        }
        if (act || ev.target === ov) ov.remove();
    };
    document.body.appendChild(ov);
};
const SENSITIVE_PATTERNS = [/\bkill\s+yourself\b/i, /\bkys\b/i, /\bsend\s+nudes?\b/i, /\bnudes?\b/i, /\bporn\w*\b/i, /\brape\b/i, /\bi('| a)?ll\s+kill\s+you\b/i, /\bgore\b/i, /\bsex\s*(video|tape|chat)\b/i];
const sensitiveWarned = new Set();
function isSensitiveFilterOn() { return localStorage.getItem("hubpipe_sensitive_filter") !== "off"; }
window.toggleSensitiveFilter = function() {
    localStorage.setItem("hubpipe_sensitive_filter", isSensitiveFilterOn() ? "off" : "on");
    window.showCustomDialog("Sensitive content filter", isSensitiveFilterOn() ? "Filter is ON." : "Filter is OFF.");
};
function checkSensitiveContent(authorName, text) {
    if (!isSensitiveFilterOn() || !text) return false;
    if (!SENSITIVE_PATTERNS.some(p => p.test(text))) return false;
    const h = normalizeHandle(authorName);
    if (sensitiveWarned.has(h) || isBlocked(authorName)) return true;
    sensitiveWarned.add(h);
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";
    ov.innerHTML = `<div style="background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--border,#333);border-radius:14px;padding:20px;max-width:380px;width:100%;">
        <h3 style="margin:0 0 10px;">⚠️ Sensitive content</h3>
        <p style="font-size:13px;margin:0 0 14px;">@${escapeHTML(authorName)} sent a message that may contain inappropriate content. It has been blurred. Do you want to block this person?</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="secondary-btn" data-act="no">Not now</button><button type="button" class="primary-btn" data-act="yes">Block @${escapeHTML(authorName)}</button></div></div>`;
    ov.onclick = (ev) => {
        const act = ev.target.dataset?.act;
        if (act === "yes") window.toggleBlockUser(authorName);
        if (act || ev.target === ov) ov.remove();
    };
    document.body.appendChild(ov);
    return true;
}
function getBlocked() { try { return JSON.parse(localStorage.getItem(getAccountStorageKey("blocked")) || "[]"); } catch (e) { return []; } }
function isBlocked(name) { return getBlocked().includes(normalizeHandle(name)); }
function isOwnerOf(group) {
    return !group?.ownerName || normalizeHandle(group.ownerName) === normalizeHandle(window.currentUser?.name);
}
function renameDmRoom(oldId, newId) {
    if (oldId === newId) return false;
    const r = window.activeRooms.find(x => x.id === oldId);
    if (r) r.id = newId;
    if (window.roomMessages[oldId]) {
        window.roomMessages[newId] = [...(window.roomMessages[newId] || []), ...window.roomMessages[oldId]];
        delete window.roomMessages[oldId];
    }
    if (window.currentRoomId === oldId) window.currentRoomId = newId;
    return Boolean(r);
}
function afterProfileChange(oldName) {
    const me = window.currentUser;
    if (!me) return;
    const renamed = oldName && normalizeHandle(oldName) !== normalizeHandle(me.name);
    if (renamed) {
        window.friendsList.forEach(f => renameDmRoom(getCanonicalDmRoomId(oldName, f.name), getCanonicalDmRoomId(me.name, f.name)));
        [...window.activeRooms, ...window.discoverableGroups].forEach(g => {
            if (g.ownerName && normalizeHandle(g.ownerName) === normalizeHandle(oldName)) g.ownerName = me.name;
        });
    }
    window.pendingProfileBroadcast = { oldName: oldName || me.name };
    saveAccountState();
    window.renderHubState();
    initScaledrone(me);
}
function applyProfileUpdate(oldName, u) {
    const me = window.currentUser;
    if (!me || !u?.name) return;
    window.knownUsers[normalizeHandle(u.name)] = u;
    const renamed = normalizeHandle(oldName) !== normalizeHandle(u.name);
    const f = window.friendsList.find(x => normalizeHandle(x.name) === normalizeHandle(oldName));
    if (f) {
        Object.assign(f, { name: u.name, tag: u.tag || f.tag, pfp: u.pfp || f.pfp, status: u.status, bio: u.bio, bannerColor: u.bannerColor, bannerUrl: u.bannerUrl });
        const oldId = getCanonicalDmRoomId(me.name, oldName), newId = getCanonicalDmRoomId(me.name, u.name);
        const wasCurrent = window.currentRoomId === oldId;
        if (renamed) renameDmRoom(oldId, newId);
        const dm = window.activeRooms.find(r => r.id === newId);
        if (dm) { dm.name = `@${f.name} ${f.tag}`; dm.icon = f.pfp; dm.desc = `Direct Message with @${f.name}`; }
        if (renamed && wasCurrent) window.switchRoom(newId);
    }
    if (renamed) [...window.activeRooms, ...window.discoverableGroups].forEach(g => {
        if (g.ownerName && normalizeHandle(g.ownerName) === normalizeHandle(oldName)) g.ownerName = u.name;
    });
    saveAccountState();
    window.renderHubState();
}
function linkify(text) {
    return escapeHTML(text).replace(/\b(https?:\/\/[^\s<]+)/gi, (m) => {
        const url = m.replace(/[.,!?)]+$/, ""), tail = m.slice(url.length);
        return `<a href="#" class="msg-link" data-url="${url}">${url}</a>${tail}`;
    });
}
document.addEventListener("click", (e) => {
    const a = e.target.closest?.(".msg-link");
    if (!a) return;
    e.preventDefault();
    const url = a.dataset.url.replace(/&amp;/g, "&");
    let host = url, secure = false;
    try { const u = new URL(url); host = u.hostname; secure = u.protocol === "https:"; } catch (err) {}
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";
    ov.innerHTML = `<div style="background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--border,#333);border-radius:14px;padding:20px;max-width:420px;width:100%;">
        <h3 style="margin:0 0 10px;">Are you sure?</h3>
        <p style="margin:0 0 6px;font-size:13px;">You are about to leave HubPipe and open:</p>
        <div style="font-size:13px;word-break:break-all;background:rgba(127,127,127,.15);padding:8px;border-radius:8px;">${escapeHTML(url)}</div>
        <p style="font-size:12px;margin:8px 0;opacity:.8;">Site: <b>${escapeHTML(host)}</b> · ${secure ? "🔒 Secure (https)" : "⚠️ Not secure (http)"}<br>Only continue if you trust the person who sent this link.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="secondary-btn" data-act="no">Cancel</button><button type="button" class="primary-btn" data-act="yes">Open link</button></div></div>`;
    ov.onclick = (ev) => {
        const act = ev.target.dataset?.act;
        if (act === "yes") window.open(url, "_blank", "noopener,noreferrer");
        if (act || ev.target === ov) ov.remove();
    };
    document.body.appendChild(ov);
});

function escapeHTML(str) {
    const div = document.createElement("div");
    div.innerText = str ?? "";
    return div.innerHTML;
}

function getCanonicalDmRoomId(userA, userB) {
    const a = normalizeHandle(userA);
    const b = normalizeHandle(userB);
    return "observable-dm-" + [a, b].sort().join("--");
}

function enforceCompactSettingsButton() {
    const btn = document.getElementById("profile-settings-btn");
    if (!btn) return;
    btn.style.width = "32px";
    btn.style.height = "32px";
    btn.style.minWidth = "32px";
    btn.style.padding = "4px";
    const img = btn.querySelector("img");
    if (img) {
        img.style.width = "16px";
        img.style.height = "16px";
    }
}

// ================= CUSTOM DIALOGS =================
window.showCustomDialog = function(title, message) {
    const modal = document.getElementById("custom-dialog-modal");
    const titleEl = document.getElementById("custom-dialog-title");
    const msgEl = document.getElementById("custom-dialog-message");
    if (!modal || !titleEl || !msgEl) {
        alert(`${title}\n\n${message}`);
        return;
    }
    titleEl.innerText = title;
    msgEl.innerText = message;
    modal.style.display = "flex";
};

window.closeCustomDialog = function() {
    const modal = document.getElementById("custom-dialog-modal");
    if (modal) modal.style.display = "none";
};

// ================= STORAGE & ACCOUNT STATE =================
function saveAccountState(skipCloud) {
    if (!window.currentUser) return;
    if (skipCloud !== true) pushCloudState();
    localStorage.setItem(getAccountStorageKey("rooms"), JSON.stringify(window.activeRooms));
    localStorage.setItem(getAccountStorageKey("friends"), JSON.stringify(window.friendsList));
    localStorage.setItem(getAccountStorageKey("requests"), JSON.stringify(window.incomingFriendRequests));
    localStorage.setItem(getAccountStorageKey("messages"), JSON.stringify(window.roomMessages));
    localStorage.setItem(getAccountStorageKey("muted"), JSON.stringify(window.mutedServers));
    localStorage.setItem(getAccountStorageKey("profile"), JSON.stringify({
        uid: window.currentUser.uid,
        name: window.currentUser.name,
        tag: window.currentUser.tag,
        pfp: window.currentUser.pfp,
        bio: window.currentUser.bio || "",
        status: window.currentUser.status || "Online",
        nameStyle: window.currentUser.nameStyle || "normal",
        bannerColor: window.currentUser.bannerColor || "#ff6600",
        bannerUrl: window.currentUser.bannerUrl || "",
        memberSince: window.currentUser.memberSince || new Date().toLocaleDateString()
    }));
    localStorage.setItem("hubpipe_last_active_user", JSON.stringify({
        uid: window.currentUser.uid,
        name: window.currentUser.name,
        tag: window.currentUser.tag,
        pfp: window.currentUser.pfp
    }));
    localStorage.setItem("hubpipe_shared_discover_groups", JSON.stringify(window.discoverableGroups));
    localStorage.setItem("hubpipe_group_channels", JSON.stringify(window.groupChannels));
}

function loadAccountState(userObj) {
    const handle = normalizeHandle(userObj.name || userObj.uid);
    const savedProfileRaw = localStorage.getItem(`hubpipe_${handle}_profile`);
    let savedProfile = null;
    if (savedProfileRaw) {
        try { savedProfile = JSON.parse(savedProfileRaw); } catch (e) {}
    }

    window.currentUser = {
        ...userObj,
        uid: savedProfile?.uid || userObj.uid || `user_${handle}`,
        name: savedProfile?.name || userObj.name,
        tag: savedProfile?.tag || userObj.tag || "#1000",
        pfp: savedProfile?.pfp || userObj.pfp,
        bio: savedProfile?.bio || "Messaging on HubPipe.",
        status: savedProfile?.status || "Online",
        nameStyle: savedProfile?.nameStyle || "normal",
        bannerColor: savedProfile?.bannerColor || "#ff6600",
        bannerUrl: savedProfile?.bannerUrl || "",
        memberSince: savedProfile?.memberSince || new Date().toLocaleDateString()
    };

    window.activeRooms = JSON.parse(localStorage.getItem(getAccountStorageKey("rooms")) || "[]");
    window.friendsList = JSON.parse(localStorage.getItem(getAccountStorageKey("friends")) || "[]");
    window.incomingFriendRequests = JSON.parse(localStorage.getItem(getAccountStorageKey("requests")) || "[]");
    window.roomMessages = JSON.parse(localStorage.getItem(getAccountStorageKey("messages")) || "{}");
    window.mutedServers = JSON.parse(localStorage.getItem(getAccountStorageKey("muted")) || "[]");
    window.notificationsEnabled = localStorage.getItem(getAccountStorageKey("notifs")) === "true";

    const savedLang = localStorage.getItem(getAccountStorageKey("lang")) || "en";
    const langSelect = document.getElementById("app-language-select");
    if (langSelect) langSelect.value = savedLang;
    window.applyLanguageSelection(savedLang, false);

    const savedKeybindsRaw = localStorage.getItem(getAccountStorageKey("keybinds"));
    if (savedKeybindsRaw) {
        try {
            const kb = JSON.parse(savedKeybindsRaw);
            if (kb.sidebar && document.getElementById("keybind-sidebar-input")) document.getElementById("keybind-sidebar-input").value = kb.sidebar;
            if (kb.settings && document.getElementById("keybind-settings-input")) document.getElementById("keybind-settings-input").value = kb.settings;
            if (kb.hub && document.getElementById("keybind-hub-input")) document.getElementById("keybind-hub-input").value = kb.hub;
            if (kb.discover && document.getElementById("keybind-discover-input")) document.getElementById("keybind-discover-input").value = kb.discover;
        } catch (e) {}
    }

    const savedThemeRaw = localStorage.getItem(getAccountStorageKey("theme"));
    if (savedThemeRaw) {
        try {
            const t = JSON.parse(savedThemeRaw);
            applyThemeColors(t.accent, t.sidebar, t.hubBg, t.mode || "dark");
        } catch (e) {}
    } else {
        applyThemeColors("#ff6600", "#000000", "#1c1c1c", "dark");
    }

    const savedWall = localStorage.getItem(getAccountStorageKey("wallpaper"));
    if (savedWall) {
        setHubWallpaper(savedWall);
    } else {
        const centerPane = document.querySelector(".center-pane");
        if (centerPane) centerPane.style.backgroundImage = "";
    }
}

// ================= STARTUP, SESSION PERSISTENCE & PWA =================
window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
});

window.installWebApp = async function() {
    const isFirefox = navigator.userAgent.toLowerCase().includes("firefox");
    if (isFirefox) {
        window.showCustomDialog(
            "Firefox Notice",
            "Firefox does not support downloading website as an app yet. Try Chrome, Edge, or Brave to install HubPipe as a web app."
        );
        return;
    }
    if (deferredPwaPrompt) {
        deferredPwaPrompt.prompt();
        await deferredPwaPrompt.userChoice;
        deferredPwaPrompt = null;
    } else {
        window.showCustomDialog(
            "Install HubPipe Web App",
            "Use your browser menu and select 'Install HubPipe' or 'Add to Home Screen'."
        );
    }
};

window.handleOpenInBrowser = function() {
    if (window.currentUser) {
        document.getElementById("landing-screen").classList.remove("active");
        document.getElementById("auth-screen").classList.remove("active");
        document.getElementById("chat-screen").classList.add("active");
        enforceCompactSettingsButton();
        window.openHubView();
        return;
    }

    const lastUserRaw = localStorage.getItem("hubpipe_last_active_user");
    if (lastUserRaw) {
        try {
            const lastUser = JSON.parse(lastUserRaw);
            if (lastUser?.name) {
                enterChatApp({
                    uid: lastUser.uid,
                    displayName: lastUser.name,
                    photoURL: lastUser.pfp,
                    email: ""
                }, lastUser.tag);
                return;
            }
        } catch (e) {}
    }

    window.openAuthScreen("login");
};

onAuthStateChanged(auth, (firebaseUser) => {
    const lastUserRaw = localStorage.getItem("hubpipe_last_active_user");
    if (firebaseUser && !window.currentUser && !lastUserRaw) {
        const displayName = firebaseUser.displayName || (firebaseUser.email ? firebaseUser.email.split("@")[0] : "User");
        const pfp = firebaseUser.photoURL || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(displayName)}`;
        loadAccountState({ uid: firebaseUser.uid, name: displayName, tag: "#1000", pfp });
        registerSavedAccount(window.currentUser);
        syncHeaderAndFooterProfile();
        window.renderHubState();
        initScaledrone(window.currentUser);
        pullCloudState();
    }
});

document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (t && t.id === "message-input" && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        t.form?.requestSubmit();
    }
});
document.addEventListener("input", (e) => {
    const t = e.target;
    if (t && t.id === "message-input") { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 140) + "px"; }
});

window.addEventListener("DOMContentLoaded", () => {
    const editBtn = document.getElementById("edit-server-btn");
    if (editBtn && !document.getElementById("group-settings-btn")) {
        const b = document.createElement("button");
        b.type = "button"; b.id = "group-settings-btn"; b.className = editBtn.className; b.style.display = "none";
        b.innerText = "⚙️ Group Settings"; b.onclick = () => window.openGroupSettings();
        editBtn.insertAdjacentElement("afterend", b);
    }
    setupShortcutsUI();
    const bioInp = document.getElementById("own-profile-bio");
    if (bioInp && !document.getElementById("own-groups-privacy")) {
        bioInp.insertAdjacentHTML("afterend", `<label style="font-size:12px;color:#aaaaaa;display:block;margin:10px 0 6px;">Who can see which groups we share</label><select id="own-groups-privacy" onchange="setGroupsPrivacy(this.value)"><option value="everyone">Everyone</option><option value="friends">Friends only</option><option value="nobody">Nobody (private)</option></select>`);
    }
    document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
    document.getElementById("landing-screen").classList.add("active");
    enforceCompactSettingsButton();

    const ua = navigator.userAgent;
    let os = "Windows";
    if (ua.includes("Mac")) os = "macOS";
    else if (ua.includes("Android")) os = "Android";
    else if (ua.includes("Linux")) os = "Linux";

    const titleEl = document.getElementById("os-detect-title");
    const btnEl = document.getElementById("os-download-btn");
    if (titleEl) titleEl.innerText = `Download HubPipe for your “${os}”`;
    if (btnEl) btnEl.innerText = `Downloads for [${os}]`;

    renderEmojiCategories();
    renderEmojiGrid();
    loadFullEmojiSet();
    renderGifResults(GIF_SUGGESTIONS);
});

// ================= LANDING, DOWNLOADS & REPORT =================
window.showLandingTab = function(tabName) {
    document.querySelectorAll(".landing-content").forEach(el => el.classList.remove("active"));
    const target = document.getElementById("tab-" + tabName);
    if (target) target.classList.add("active");
};

window.scrollToOsGrid = function() {
    document.getElementById("os-grid-section").scrollIntoView({ behavior: "smooth" });
};

window.openReportForm = function(prefillTarget = "") {
    window.showLandingTab("report");
    if (document.getElementById("chat-screen").classList.contains("active")) {
        document.getElementById("chat-screen").classList.remove("active");
        document.getElementById("landing-screen").classList.add("active");
    }
    const formSection = document.getElementById("report-form-section");
    const targetInput = document.getElementById("report-target");
    if (prefillTarget && targetInput) {
        targetInput.value = prefillTarget;
    }
    formSection.style.display = "block";
    formSection.scrollIntoView({ behavior: "smooth" });
};

window.handleReportSubmit = function(event) {
    event.preventDefault();
    const issueType = document.getElementById("report-type")?.value || "bug";
    const target = document.getElementById("report-target")?.value.trim() || "N/A";
    const details = document.getElementById("report-details")?.value.trim() || "";

    const subject = encodeURIComponent(`[HubPipe ${issueType.toUpperCase()} Report] ${target}`);
    const body = encodeURIComponent(
        `Issue Type: ${issueType}\nTarget / Username / Link: ${target}\nReporter: ${window.currentUser?.name || "Guest"}\n\nDetails:\n${details}`
    );

    const mailtoLink = `mailto:${REPORT_EMAIL_TARGET}?subject=${subject}&body=${body}`;
    window.open(mailtoLink, "_blank");

    window.showCustomDialog(
        "Report Sent",
        `Your report has been prepared and sent to ${REPORT_EMAIL_TARGET}.`
    );

    event.target.reset();
    document.getElementById("report-form-section").style.display = "none";
};

window.openAuthScreen = function(mode) {
    document.getElementById("landing-screen").classList.remove("active");
    document.getElementById("chat-screen").classList.remove("active");
    document.getElementById("loading-screen").classList.remove("active");
    document.getElementById("auth-screen").classList.add("active");
    window.switchAuthMode(mode);
};

window.backToLanding = function() {
    document.getElementById("auth-screen").classList.remove("active");
    document.getElementById("chat-screen").classList.remove("active");
    document.getElementById("landing-screen").classList.add("active");
};

// ================= AUTHENTICATION FLOW =================
window.handleBottomAuthClick = function(targetMode) {
    const authForm = document.getElementById("auth-form");
    if (authForm.style.display === "none") {
        window.switchAuthMode(targetMode);
        return;
    }
    if ((targetMode === "login" && !window.isSignUpMode) || (targetMode === "signup" && window.isSignUpMode)) {
        authForm.requestSubmit();
    } else {
        window.switchAuthMode(targetMode);
    }
};

window.switchAuthMode = function(mode) {
    const authForm = document.getElementById("auth-form");
    const forgotForm = document.getElementById("forgot-form");
    const inboxNotice = document.getElementById("inbox-notice");
    const setupForm = document.getElementById("final-setup-form");
    const bottomBtns = document.getElementById("auth-bottom-buttons");
    const submitBtn = document.getElementById("main-auth-submit-btn");

    authForm.style.display = "none";
    forgotForm.style.display = "none";
    inboxNotice.style.display = "none";
    setupForm.style.display = "none";
    bottomBtns.style.display = (mode === "login" || mode === "signup") ? "flex" : "none";

    const btnLogin = document.getElementById("btn-bottom-login");
    const btnSignup = document.getElementById("btn-bottom-signup");

    if (mode === "login") {
        window.isSignUpMode = false;
        authForm.style.display = "block";
        submitBtn.style.display = "none";
        document.getElementById("auth-title").innerText = "Login";
        document.getElementById("email-label").innerText = "Email or Username";
        document.getElementById("verify-group").style.display = "none";
        document.getElementById("password-verify").required = false;
        document.getElementById("login-helpers").style.display = "block";
        btnLogin.className = "pill-btn-light-orange";
        btnSignup.className = "pill-btn-orange";
    } else if (mode === "signup") {
        window.isSignUpMode = true;
        authForm.style.display = "block";
        submitBtn.style.display = "block";
        submitBtn.innerText = "Create & Verify";
        document.getElementById("auth-title").innerText = "Sign Up";
        document.getElementById("email-label").innerText = "Email";
        document.getElementById("verify-group").style.display = "block";
        document.getElementById("password-verify").required = true;
        document.getElementById("login-helpers").style.display = "none";
        btnLogin.className = "pill-btn-orange";
        btnSignup.className = "pill-btn-light-orange";
    } else if (mode === "forgot") {
        document.getElementById("auth-title").innerText = "Forgot Password?";
        forgotForm.style.display = "block";
    } else if (mode === "inbox-reset") {
        document.getElementById("auth-title").innerText = "Check your inbox";
        document.getElementById("inbox-message").innerHTML = `You should see an mail to change your password<br>if you dont see it check your spam folder.`;
        const actionBtn = document.getElementById("inbox-action-btn");
        actionBtn.innerText = "OK, Open Mail";
        actionBtn.onclick = () => window.switchAuthMode("login");
        inboxNotice.style.display = "block";
    } else if (mode === "inbox-verify") {
        document.getElementById("auth-title").innerText = "Verify Your Email";
        document.getElementById("inbox-message").innerHTML = `
            We sent a verification link to your email.<br>
            Please click the link in your email inbox (or spam folder) first,<br>
            then click below to confirm verification.
        `;
        const actionBtn = document.getElementById("inbox-action-btn");
        actionBtn.innerText = "I Clicked the Email Link";
        actionBtn.onclick = () => window.verifyEmailAndProceedToSetup();
        inboxNotice.style.display = "block";
    } else if (mode === "setup") {
        document.getElementById("auth-title").innerText = "Final Setup";
        setupForm.style.display = "block";
    }
};

window.verifyEmailAndProceedToSetup = async function() {
    const user = pendingUser || auth.currentUser;
    if (!user) {
        window.showCustomDialog("Verification Required", "Please sign up and check your email verification link first.");
        return;
    }
    try {
        await user.reload();
        if (user.emailVerified) {
            window.switchAuthMode("setup");
        } else {
            window.showCustomDialog(
                "Email Not Verified Yet",
                "Please open your email inbox/spam folder and click the verification link before continuing to Final Setup."
            );
        }
    } catch (e) {
        window.showCustomDialog("Verification Check Failed", "Could not verify email status yet. Please click the link in your email and try again.");
    }
};

function formatAuthError(err) {
    const msg = err?.message || "";
    if (
        err?.code === "auth/invalid-credential" ||
        err?.code === "auth/user-not-found" ||
        err?.code === "auth/wrong-password" ||
        msg.includes("auth/invalid-credential")
    ) {
        return "Login Failed";
    }
    return msg || "Login Failed";
}

window.handleAuth = function(event) {
    event.preventDefault();
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;

    if (window.isSignUpMode) {
        const verify = document.getElementById("password-verify").value;
        if (password !== verify) {
            window.showCustomDialog("Password Mismatch", "Passwords do not match!");
            return;
        }

        createUserWithEmailAndPassword(auth, email, password)
            .then((userCredential) => {
                pendingUser = userCredential.user;
                return sendEmailVerification(pendingUser).then(() => {
                    window.switchAuthMode("inbox-verify");
                });
            })
            .catch((err) => window.showCustomDialog("Sign Up Failed", formatAuthError(err)));
    } else {
        signInWithEmailAndPassword(auth, email, password)
            .then((userCredential) => {
                if (!userCredential.user.displayName) {
                    pendingUser = userCredential.user;
                    window.switchAuthMode("setup");
                } else {
                    enterChatApp(userCredential.user);
                }
            })
            .catch((err) => window.showCustomDialog("Login Failed", formatAuthError(err)));
    }
};

window.handleGoogleSignIn = function() {
    const provider = new GoogleAuthProvider();
    signInWithPopup(auth, provider)
        .then((result) => {
            if (!result.user.displayName) {
                pendingUser = result.user;
                window.switchAuthMode("setup");
            } else {
                enterChatApp(result.user);
            }
        })
        .catch((err) => window.showCustomDialog("Login Failed", formatAuthError(err)));
};

window.handleForgotPassword = function(event) {
    event.preventDefault();
    const email = document.getElementById("forgot-email").value.trim();
    sendPasswordResetEmail(auth, email)
        .then(() => {
            window.switchAuthMode("inbox-reset");
        })
        .catch((err) => window.showCustomDialog("Reset Failed", formatAuthError(err)));
};

window.completeFinalSetup = function(event) {
    event.preventDefault();
    const chosenUsername = document.getElementById("setup-username").value.trim().replace(/^@/, "");
    if (!chosenUsername) return;

    const user = pendingUser || auth.currentUser;
    if (!user) return;

    if (user.email && !user.emailVerified) {
        window.showCustomDialog("Verify Email First", "Please verify your email link before finishing setup.");
        return;
    }

    const avatarUrl = `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(chosenUsername)}`;
    updateProfile(user, {
        displayName: chosenUsername,
        photoURL: avatarUrl
    }).then(() => {
        pendingUser = null;
        enterChatApp(user);
    }).catch((err) => window.showCustomDialog("Setup Error", formatAuthError(err)));
};

// ================= LOADING & APP INITIALIZATION =================
function enterChatApp(user, existingTag = null) {
    const randomTag = existingTag || ("#" + Math.floor(1000 + Math.random() * 9000));
    const displayName = user.displayName || (user.email ? user.email.split("@")[0] : "User");
    const pfp = user.photoURL || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(displayName)}`;

    loadAccountState({
        uid: user.uid,
        name: displayName,
        tag: randomTag,
        pfp
    });

    registerSavedAccount(window.currentUser);
    saveAccountState();

    document.getElementById("landing-screen").classList.remove("active");
    document.getElementById("auth-screen").classList.remove("active");
    document.getElementById("loading-screen").classList.add("active");

    enforceCompactSettingsButton();
    syncHeaderAndFooterProfile();
    window.renderHubState();
    window.renderSavedAccountsList();
    initScaledrone(window.currentUser);
    pullCloudState();

    setTimeout(() => {
        document.getElementById("loading-screen").classList.remove("active");
        document.getElementById("chat-screen").classList.add("active");
        enforceCompactSettingsButton();
        window.openHubView();
    }, 700);
}

function syncOwnAvatarInPastMessages(newName, newPfp) {
    const targetHandle = normalizeHandle(newName);
    Object.keys(window.roomMessages).forEach(rId => {
        const list = window.roomMessages[rId] || [];
        list.forEach(msg => {
            if (normalizeHandle(msg.authorName) === targetHandle) {
                msg.authorPfp = newPfp;
            }
        });
    });
    if (window.currentRoomId) {
        renderSavedRoomHistory(window.currentRoomId);
    }
}

function syncHeaderAndFooterProfile() {
    if (!window.currentUser) return;
    const nameEl = document.getElementById("footer-username");
    const tagEl = document.getElementById("footer-tag");
    const pfpEl = document.getElementById("footer-pfp");

    if (nameEl) {
        nameEl.innerText = "@" + window.currentUser.name;
        nameEl.style.fontWeight = window.currentUser.nameStyle === "bold-accent" ? "800" : "700";
        nameEl.style.fontStyle = window.currentUser.nameStyle === "italic-subtle" ? "italic" : "normal";
        nameEl.style.color = window.currentUser.nameStyle === "bold-accent" ? "var(--primary)" : "";
    }
    if (tagEl) {
        tagEl.innerHTML = `${escapeHTML(window.currentUser.tag)} <span class="status-pill-tag">• ${escapeHTML(window.currentUser.status || "Online")}</span>`;
    }
    if (pfpEl) pfpEl.src = window.currentUser.pfp;

    const profName = document.getElementById("profile-username-input");
    const profPfp = document.getElementById("profile-pfp-preview");
    if (profName) profName.value = window.currentUser.name;
    if (profPfp) profPfp.src = window.currentUser.pfp;
    enforceCompactSettingsButton();
}

// ================= MULTI-ACCOUNT (UP TO 10 ACCOUNTS) =================
function registerSavedAccount(userObj) {
    if (!userObj?.name) return;
    const handle = normalizeHandle(userObj.name);
    const existingIdx = window.savedAccounts.findIndex(a => normalizeHandle(a.name) === handle);
    const entry = {
        uid: userObj.uid || `local_${handle}`,
        name: userObj.name,
        tag: userObj.tag || "#1000",
        pfp: userObj.pfp,
        status: userObj.status || "Online"
    };
    if (existingIdx !== -1) {
        window.savedAccounts[existingIdx] = entry;
    } else if (window.savedAccounts.length < MAX_SAVED_ACCOUNTS) {
        window.savedAccounts.push(entry);
    }
    localStorage.setItem("hubpipe_saved_accounts", JSON.stringify(window.savedAccounts));
    window.renderSavedAccountsList();
}

window.addSavedAccount = function() {
    if (window.savedAccounts.length >= MAX_SAVED_ACCOUNTS) {
        window.showCustomDialog("Account Limit Reached", `You can only save up to ${MAX_SAVED_ACCOUNTS} accounts.`);
        return;
    }
    if (window.currentUser) saveAccountState();
    window.openAuthScreen("login");
};

window.switchToSavedAccount = function(accountName) {
    const found = window.savedAccounts.find(a => normalizeHandle(a.name) === normalizeHandle(accountName));
    if (!found) return;
    if (window.currentUser) saveAccountState();
    loadAccountState(found);
    syncHeaderAndFooterProfile();
    window.renderHubState();
    window.renderSavedAccountsList();
    window.openHubView();
    initScaledrone(window.currentUser);
    window.showCustomDialog("Switched Account", `Now signed in as @${found.name}.`);
};

window.renderSavedAccountsList = function() {
    const listEl = document.getElementById("saved-accounts-list");
    const countEl = document.getElementById("saved-accounts-count");
    if (countEl) countEl.innerText = String(window.savedAccounts.length);
    if (!listEl) return;

    listEl.innerHTML = "";
    window.savedAccounts.forEach(acc => {
        const isCurrent = window.currentUser && normalizeHandle(window.currentUser.name) === normalizeHandle(acc.name);
        const row = document.createElement("div");
        row.className = "saved-account-row";
        row.innerHTML = `
            <span>@${escapeHTML(acc.name)} ${escapeHTML(acc.tag)} ${isCurrent ? "(Active)" : ""}</span>
            ${isCurrent ? "" : `<button type="button" class="secondary-btn" style="padding:4px 10px; font-size:12px;" onclick="switchToSavedAccount('${escapeHTML(acc.name)}')">Switch</button>`}
        `;
        listEl.appendChild(row);
    });
};

// ================= SCALEDRONE & MESSAGE HISTORY ENGINE =================
function initScaledrone(userObj) {
    if (drone) {
        try { drone.close(); } catch (e) {}
    }

    drone = new Scaledrone("XIPWg3VjezdtvgAk", {
        data: {
            name: userObj.name,
            tag: userObj.tag,
            pfp: userObj.pfp,
            status: userObj.status || "Online",
            bio: userObj.bio || "",
            bannerColor: userObj.bannerColor || "#ff6600",
            bannerUrl: (userObj.bannerUrl && userObj.bannerUrl.length < 500) ? userObj.bannerUrl : "",
            memberSince: userObj.memberSince || "",
            tagRoom: getMyTag()?.roomId || "",
            tagText: getMyTag()?.text || ""
        }
    });

    drone.on("open", error => {
        if (error) {
            console.error("Scaledrone error:", error);
            return;
        }

        const myPub = window.pendingProfileBroadcast;
        window.pendingProfileBroadcast = null;
        discoverDroneRoom = drone.subscribe(DISCOVER_SYNC_ROOM);
        discoverDroneRoom.on("data", (payload) => {
            if (payload?.type === "discover-group" && payload.group) {
                const exists = window.discoverableGroups.some(g => g.id === payload.group.id);
                if (!exists) {
                    window.discoverableGroups.unshift(payload.group);
                    localStorage.setItem("hubpipe_shared_discover_groups", JSON.stringify(window.discoverableGroups));
                    window.renderDiscoverCards();
                }
            }
        });

        if (myPub && window.currentUser) {
            const me = window.currentUser;
            drone.publish({ room: SOCIAL_SYNC_ROOM, message: { type: "profile-update", oldName: myPub.oldName, user: { name: me.name, tag: me.tag, pfp: (me.pfp || "").length < 100000 ? me.pfp : "", status: me.status || "Online", bio: me.bio || "", bannerColor: me.bannerColor, bannerUrl: (me.bannerUrl || "").length < 100000 ? me.bannerUrl : "", tagRoom: getMyTag()?.roomId || "", tagText: getMyTag()?.text || "" } } });
            if (window.currentRoomId) subscribeToRoom(window.currentRoomId);
        }
        socialDroneRoom = drone.subscribe(SOCIAL_SYNC_ROOM);
        socialDroneRoom.on("data", (payload) => {
            if (!payload || !window.currentUser) return;
            const myHandle = normalizeHandle(window.currentUser.name);

            if (payload.type === "server-update" || payload.type === "channels-update") {
                const gid = payload.group?.id || payload.roomId;
                const g = window.activeRooms.find(r => r.id === gid) || window.discoverableGroups.find(x => x.id === gid);
                if (g?.ownerName && normalizeHandle(g.ownerName) !== normalizeHandle(payload.from)) return;
            }
            if (payload.type === "groups-request" && normalizeHandle(payload.to) === myHandle) {
                const mode = localStorage.getItem(getAccountStorageKey("groups-privacy")) || "friends";
                const isFriend = window.friendsList.some(f => normalizeHandle(f.name) === normalizeHandle(payload.from));
                const ok = mode === "everyone" || (mode === "friends" && isFriend);
                drone.publish({ room: SOCIAL_SYNC_ROOM, message: { type: "groups-response", to: payload.from, from: window.currentUser.name, hidden: !ok, groups: ok ? window.activeRooms.filter(r => r.type !== "dm").map(r => r.id) : [] } });
                return;
            }
            if (payload.type === "groups-response" && normalizeHandle(payload.to) === myHandle) { window.onGroupsResponse(payload); return; }
            if (payload.type === "group-meta-update" && payload.roomId) {
                if (window.groupMeta[payload.roomId] || window.currentRoomId === payload.roomId) {
                    loadGroupMeta(payload.roomId, true).then(() => { if (window.currentRoomId === payload.roomId) { renderSavedRoomHistory(payload.roomId); renderEmojiGrid(); } });
                }
                return;
            }
            if (payload.type === "call-invite") { window.handleCallInvite(payload); return; }
            if (payload.type === "profile-update" && payload.user) {
                applyProfileUpdate(payload.oldName, payload.user);
                return;
            }
            if ((payload.type === "friend-request") && isBlocked(payload.from?.name)) return;

            if (payload.type === "friend-request" && normalizeHandle(payload.to) === myHandle) {
                const alreadyIncoming = window.incomingFriendRequests.some(r => normalizeHandle(r.name) === normalizeHandle(payload.from.name));
                const alreadyFriend = window.friendsList.some(f => normalizeHandle(f.name) === normalizeHandle(payload.from.name));
                if (!alreadyIncoming && !alreadyFriend) {
                    window.incomingFriendRequests.push(payload.from);
                    saveAccountState();
                    window.renderHubState();
                }
            } else if (payload.type === "friend-accepted" && normalizeHandle(payload.to) === myHandle) {
                const exists = window.friendsList.some(f => normalizeHandle(f.name) === normalizeHandle(payload.friend.name));
                if (!exists) {
                    window.friendsList.push(payload.friend);
                    saveAccountState();
                    window.renderHubState();
                }
            } else if (payload.type === "channels-update" && payload.roomId) {
                window.groupChannels[payload.roomId] = payload.channels || [];
                localStorage.setItem("hubpipe_group_channels", JSON.stringify(window.groupChannels));
                if (window.currentRoomId === payload.roomId) {
                    renderGroupChannelsStrip(payload.roomId, true);
                }
            } else if (payload.type === "server-update" && payload.group) {
                const idx = window.discoverableGroups.findIndex(g => g.id === payload.group.id);
                if (idx !== -1) {
                    window.discoverableGroups[idx] = { ...window.discoverableGroups[idx], ...payload.group };
                    localStorage.setItem("hubpipe_shared_discover_groups", JSON.stringify(window.discoverableGroups));
                    window.renderDiscoverCards();
                }
                const activeIdx = window.activeRooms.findIndex(r => r.id === payload.group.id);
                if (activeIdx !== -1) {
                    window.activeRooms[activeIdx] = { ...window.activeRooms[activeIdx], ...payload.group };
                    saveAccountState();
                    window.renderHubState();
                    if (window.currentRoomId === payload.group.id) {
                        window.switchRoom(payload.group.id);
                    }
                }
            }
        });
    });
}

function recordAndRenderMessage(targetRoomId, msgData, isOwnMessage = false) {
    const msgObj = {
        id: msgData.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        authorName: msgData.authorName,
        authorPfp: msgData.authorPfp,
        text: msgData.text || "",
        replyTo: msgData.replyTo || null,
        spoiler: Boolean(msgData.spoiler),
        gif: msgData.gif || null,
        imageData: msgData.imageData || null,
        fileName: msgData.fileName || null,
        fileMime: msgData.fileMime || "",
        fileUrl: msgData.fileUrl || null,
        codeText: msgData.codeText ?? null,
        fileSizeLabel: msgData.fileSizeLabel || null,
        tagText: msgData.tagText || null,
        pinned: Boolean(msgData.pinned),
        reactions: msgData.reactions || [],
        time: msgData.time
    };

    if (!window.roomMessages[targetRoomId]) {
        window.roomMessages[targetRoomId] = [];
    }
    window.roomMessages[targetRoomId].push(msgObj);

    const previewText = msgObj.spoiler
        ? "[Spoiler]"
        : (msgObj.text
            || (msgObj.gif ? "[GIF]" : null)
            || (msgObj.imageData ? `[Image: ${msgObj.fileName || "image"}]` : null)
            || (msgObj.fileName ? `[File: ${msgObj.fileName}]` : "[Media]"));

    const roomIndex = window.activeRooms.findIndex(r => r.id === targetRoomId);
    if (roomIndex !== -1) {
        const updatedRoom = window.activeRooms.splice(roomIndex, 1)[0];
        updatedRoom.desc = previewText;
        if (!isOwnMessage && targetRoomId !== window.currentRoomId) {
            updatedRoom.unreadCount = (updatedRoom.unreadCount || 0) + 1;
        }
        window.activeRooms.unshift(updatedRoom);
    } else if (!isOwnMessage && !targetRoomId.startsWith("observable-dm-")) {
        window.activeRooms.unshift({
            id: targetRoomId,
            name: targetRoomId.replace("observable-group-", ""),
            desc: previewText,
            type: "group",
            unreadCount: targetRoomId === window.currentRoomId ? 0 : 1
        });
    }

    saveAccountState();
    window.renderHubState();

    if (targetRoomId === window.currentRoomId) {
        appendMessageToLog(msgObj);
    }
}

function appendMessageToLog(msgData) {
    const messageContainer = document.getElementById("messages-log");
    if (!messageContainer) return;

    const msgRow = document.createElement("div");
    msgRow.className = "message-item-row" + (msgData.pinned ? " pinned-message" : "");
    msgRow.dataset.msgId = msgData.id;

    const spoilerClass = msgData.spoiler ? "spoiler-blur" : "";
    const spoilerClickAttr = msgData.spoiler ? ` onclick="this.classList.toggle('revealed')"` : "";

    const replyHTML = msgData.replyTo
        ? `<div class="message-reply-quote">↩ Replying to @${escapeHTML(msgData.replyTo.authorName)}: ${escapeHTML(msgData.replyTo.text)}</div>`
        : "";

    let attachmentHTML = "";
    if (msgData.gif) {
        attachmentHTML = `<img class="msg-gif ${spoilerClass}" src="${escapeHTML(msgData.gif)}" alt="GIF" onclick="if(!this.classList.contains('spoiler-blur')||this.classList.contains('revealed'))openFilePreviewById('${escapeHTML(msgData.id)}');else this.classList.add('revealed');">`;
    } else if (msgData.imageData) {
        attachmentHTML = `<img class="msg-image-attachment ${spoilerClass}" src="${escapeHTML(msgData.imageData)}" alt="${escapeHTML(msgData.fileName || "Uploaded image")}" onclick="if(!this.classList.contains('spoiler-blur')||this.classList.contains('revealed'))openFilePreviewById('${escapeHTML(msgData.id)}');else this.classList.add('revealed');">`;
    } else if (msgData.fileName && msgData.fileUrl && /^(video|audio)\//.test(msgData.fileMime || "")) {
        const tag = msgData.fileMime.startsWith("video") ? "video" : "audio";
        attachmentHTML = `<${tag} controls preload="metadata" class="msg-embed-media ${spoilerClass}" src="${escapeHTML(msgData.fileUrl)}" style="max-width:100%;max-height:320px;border-radius:10px;"></${tag}>`;
    } else if (msgData.fileName && msgData.fileUrl && (msgData.fileMime === "application/pdf" || /\.pdf$/i.test(msgData.fileName))) {
        attachmentHTML = `<iframe class="msg-embed-pdf ${spoilerClass}" src="${escapeHTML(msgData.fileUrl)}" style="width:100%;max-width:520px;height:320px;border:none;border-radius:10px;background:#fff;"></iframe>
            <div class="msg-file-card" onclick="openFilePreviewById('${escapeHTML(msgData.id)}')"><span>📄</span><span>${escapeHTML(msgData.fileName)}</span></div>`;
    } else if (msgData.fileName && msgData.codeText) {
        attachmentHTML = `<pre class="preview-code-block" style="max-height:220px;overflow:auto;max-width:100%;">${escapeHTML(msgData.codeText.slice(0, 4000))}${msgData.codeText.length > 4000 ? "\n…" : ""}</pre>
            <div class="msg-file-card" onclick="openFilePreviewById('${escapeHTML(msgData.id)}')"><span>📄</span><span>${escapeHTML(msgData.fileName)}</span></div>`;
    } else if (msgData.fileName) {
        attachmentHTML = `
            <div class="msg-file-card ${spoilerClass}" onclick="if(!this.classList.contains('spoiler-blur')||this.classList.contains('revealed'))openFilePreviewById('${escapeHTML(msgData.id)}');else this.classList.add('revealed');">
                <span>📄</span>
                <span>${escapeHTML(msgData.fileName)}${msgData.fileSizeLabel ? ` (${escapeHTML(msgData.fileSizeLabel)})` : ""}</span>
            </div>
        `;
    }

    const reactionsHTML = (msgData.reactions && msgData.reactions.length > 0)
        ? `<div class="msg-reactions-row">${msgData.reactions.map(r => `<button type="button" class="reaction-chip" onclick="toggleMessageReaction('${escapeHTML(msgData.id)}', '${escapeHTML(r)}')">${escapeHTML(r)}</button>`).join("")}</div>`
        : "";

    msgRow.innerHTML = `
        <img src="${escapeHTML(msgData.authorPfp)}" alt="Avatar" onclick="openUserProfileModal('${escapeHTML(msgData.authorName)}')">
        <div class="msg-content-block">
            <div class="msg-author-time">
                <span class="msg-name" onclick="openUserProfileModal('${escapeHTML(msgData.authorName)}')">@${escapeHTML(msgData.authorName)}</span>
                ${msgData.tagText ? `<span class="msg-tag">${escapeHTML(msgData.tagText)}</span>` : ""}
                <span class="msg-timestamp">${escapeHTML(msgData.time)}</span>
                ${msgData.pinned ? '<span style="font-size:11px; color:var(--primary);">📌 Pinned</span>' : ""}
                ${msgData.spoiler ? '<span style="font-size:11px; color:var(--text-muted);">🙈 Spoiler</span>' : ""}
            </div>
            ${replyHTML}
            ${msgData.text ? `<div class="msg-text-body ${spoilerClass}"${spoilerClickAttr}>${renderTextWithEmoji(msgData.text, window.currentRoomId)}</div>` : ""}
            ${attachmentHTML}
            ${reactionsHTML}
        </div>
    `;

    messageContainer.appendChild(msgRow);
    messageContainer.scrollTop = messageContainer.scrollHeight;
}

function renderSavedRoomHistory(roomId) {
    const messageContainer = document.getElementById("messages-log");
    if (!messageContainer) return;
    messageContainer.innerHTML = "";
    const history = window.roomMessages[roomId] || [];
    history.forEach(msgData => appendMessageToLog(msgData));
    messageContainer.scrollTop = messageContainer.scrollHeight;
}

function subscribeToRoom(roomId) {
    if (!drone) return;
    if (room) {
        try { room.unsubscribe(); } catch (e) {}
    }

    const subscribedRoomId = roomId;
    room = drone.subscribe(subscribedRoomId);

    room.on("members", members => {
        members.forEach(m => { if (m.clientData?.name) window.knownUsers[normalizeHandle(m.clientData.name)] = m.clientData; });
        if (window.currentRoomId === subscribedRoomId) {
            renderMembersSidebar(members);
        }
    });

    room.on("data", (payload, member) => {
        const authorName = member?.clientData?.name || (typeof payload === "object" && payload.senderName) || "HubPipe";
        const authorPfp = member?.clientData?.pfp || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(authorName)}`;
        const isMe = window.currentUser && normalizeHandle(authorName) === normalizeHandle(window.currentUser.name);
        if (member?.clientData?.name) window.knownUsers[normalizeHandle(authorName)] = member.clientData;
        if (!isMe && isBlocked(authorName)) return;
        if (!isMe && window.currentUser?.status === "Do Not Disturb") return;

        const textContent = typeof payload === "string" ? payload : (payload.text || "");
        const gifUrl = typeof payload === "object" ? (payload.gif || null) : null;
        const imageData = typeof payload === "object" ? (payload.imageData || null) : null;
        const fileName = typeof payload === "object" ? (payload.fileName || null) : null;
        const fileUrl = typeof payload === "object" ? (payload.fileUrl || imageData || gifUrl || null) : null;
        const fileSizeLabel = typeof payload === "object" ? (payload.fileSizeLabel || null) : null;
        const fileMime = typeof payload === "object" ? (payload.fileMime || "") : "";
        const codeText = typeof payload === "object" ? (payload.codeText ?? null) : null;
        const replyTo = typeof payload === "object" ? (payload.replyTo || null) : null;
        const spoiler = typeof payload === "object" ? Boolean(payload.spoiler) : false;
        const msgId = typeof payload === "object" && payload.id ? payload.id : null;
        const timeStr = (typeof payload === "object" && payload.time)
            ? payload.time
            : `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${new Date().toLocaleDateString()}`;

        const history = window.roomMessages[subscribedRoomId] || [];
        const alreadySaved = history.some(m =>
            (msgId && m.id === msgId) ||
            (isMe && m.text === textContent && m.gif === gifUrl && m.fileName === fileName && m.time === timeStr)
        );
        if (alreadySaved) return;

        const flagged = !isMe && checkSensitiveContent(authorName, textContent);
        recordAndRenderMessage(subscribedRoomId, {
            id: msgId || undefined,
            authorName,
            authorPfp,
            text: textContent,
            replyTo,
            spoiler: spoiler || flagged,
            gif: gifUrl,
            imageData,
            fileName,
            fileUrl,
            fileMime,
            codeText,
            fileSizeLabel,
            tagText: member?.clientData?.tagText || null,
            time: timeStr
        }, isMe);

        if (!isMe && !window.mutedServers.includes(subscribedRoomId)) {
            triggerIncomingNotification(authorName, textContent || fileName || "[Sent an attachment]");
        }
    });
}

// ================= MOBILE DRAWERS, HUB, FRIENDS & SIDEBARS =================
window.toggleMobileLeftSidebar = function() {
    const sb = document.getElementById("left-sidebar");
    const backdrop = document.getElementById("mobile-drawer-backdrop");
    sb.classList.toggle("mobile-open");
    backdrop.classList.toggle("active", sb.classList.contains("mobile-open"));
};

window.closeMobileDrawers = function() {
    document.getElementById("left-sidebar")?.classList.remove("mobile-open");
    document.getElementById("right-sidebar")?.classList.remove("mobile-open");
    document.getElementById("mobile-drawer-backdrop")?.classList.remove("active");
};

window.openHubView = function() {
    window.closeMobileDrawers();
    document.getElementById("active-chat-container").classList.remove("active");
    document.getElementById("discover-container").classList.remove("active");
    document.getElementById("hub-home-view").classList.add("active");
    document.getElementById("main-hub-top-bar").style.display = "flex";

    document.getElementById("right-sidebar-title").innerText = "List of Friends";
    document.getElementById("members-list").style.display = "none";
    document.getElementById("right-friends-list").style.display = window.friendsList.length > 0 ? "flex" : "none";
    document.getElementById("right-friends-empty").style.display = window.friendsList.length > 0 ? "none" : "flex";
};

window.toggleLeftSidebar = function() {
    const sb = document.getElementById("left-sidebar");
    const btn = sb.querySelector(".sidebar-collapse-tab");
    sb.classList.toggle("collapsed");
    btn.innerText = sb.classList.contains("collapsed") ? ">" : "<";
};

window.toggleRightSidebar = function() {
    const sb = document.getElementById("right-sidebar");
    if (window.innerWidth <= 820) {
        sb.classList.toggle("mobile-open");
        document.getElementById("mobile-drawer-backdrop")?.classList.toggle("active", sb.classList.contains("mobile-open"));
    } else {
        sb.style.display = sb.style.display === "none" ? "flex" : "none";
    }
};

function renderIncomingFriendRequests() {
    const box = document.getElementById("incoming-friend-requests-area");
    if (!box) return;
    if (!window.incomingFriendRequests || window.incomingFriendRequests.length === 0) {
        box.style.display = "none";
        box.innerHTML = "";
        return;
    }

    box.style.display = "flex";
    box.innerHTML = "";
    window.incomingFriendRequests.forEach((reqUser, idx) => {
        const card = document.createElement("div");
        card.className = "incoming-request-card";
        card.innerHTML = `
            <div><strong>@${escapeHTML(reqUser.name)}</strong> ${escapeHTML(reqUser.tag || "")} wants to be friends</div>
            <div class="incoming-request-actions">
                <button type="button" class="primary-btn" style="padding:6px 12px; font-size:12px;" onclick="decideIncomingFriendRequest(${idx}, true)">Accept</button>
                <button type="button" class="secondary-btn" style="padding:6px 12px; font-size:12px;" onclick="decideIncomingFriendRequest(${idx}, false)">Reject</button>
            </div>
        `;
        box.appendChild(card);
    });
}

window.decideIncomingFriendRequest = function(index, accepted) {
    const reqUser = window.incomingFriendRequests[index];
    if (!reqUser) return;
    window.incomingFriendRequests.splice(index, 1);

    if (accepted) {
        const exists = window.friendsList.some(f => normalizeHandle(f.name) === normalizeHandle(reqUser.name));
        if (!exists) {
            window.friendsList.push(reqUser);
        }

        const requesterHandle = normalizeHandle(reqUser.name);
        const theirFriendsKey = `hubpipe_${requesterHandle}_friends`;
        const theirFriends = JSON.parse(localStorage.getItem(theirFriendsKey) || "[]");
        const meAsFriend = {
            name: window.currentUser.name,
            tag: window.currentUser.tag,
            pfp: window.currentUser.pfp,
            status: window.currentUser.status || "Online",
            bio: window.currentUser.bio || "",
            memberSince: window.currentUser.memberSince || new Date().toLocaleDateString()
        };
        if (!theirFriends.some(f => normalizeHandle(f.name) === normalizeHandle(meAsFriend.name))) {
            theirFriends.push(meAsFriend);
            localStorage.setItem(theirFriendsKey, JSON.stringify(theirFriends));
        }

        if (socialDroneRoom && drone) {
            drone.publish({
                room: SOCIAL_SYNC_ROOM,
                message: {
                    type: "friend-accepted",
                    to: reqUser.name,
                    friend: meAsFriend
                }
            });
        }
    }

    saveAccountState();
    window.renderHubState();
};

window.renderHubState = function() {
    renderIncomingFriendRequests();

    const hasFriends = window.friendsList.length > 0;
    const groupChats = window.activeRooms.filter(r => r.type !== "dm");
    const hasGroups = groupChats.length > 0;

    document.getElementById("online-status-text").innerText = hasFriends
        ? `Online: ${window.friendsList.length}`
        : "Online: [NO FRIENDS]";
    document.getElementById("hub-pin-btn").style.display = (hasFriends || hasGroups || window.currentRoomId) ? "inline-flex" : "none";
    document.getElementById("hub-people-icon").style.display = (hasFriends || hasGroups) ? "inline-flex" : "none";

    const topFriendsSec = document.getElementById("top-friends-section");
    const topFriendsRow = document.getElementById("top-friends-row");
    topFriendsSec.style.display = hasFriends ? "block" : "none";
    topFriendsRow.innerHTML = "";

    window.friendsList.slice(0, 2).forEach((f) => {
        const dmId = getCanonicalDmRoomId(window.currentUser?.name || "me", f.name);
        const dmRoom = window.activeRooms.find(r => r.id === dmId);
        const unread = dmRoom?.unreadCount || 0;

        const chip = document.createElement("div");
        chip.className = "top-friend-chip";
        chip.dataset.username = f.name;
        chip.innerHTML = `
            <img src="${escapeHTML(f.pfp)}" alt="${escapeHTML(f.name)}">
            ${unread > 0 ? `<span class="notif-badge">${unread}</span>` : ""}
            <span>@${escapeHTML(f.nickname || f.name)}</span>
        `;
        chip.onclick = () => startDirectMessage(f);
        topFriendsRow.appendChild(chip);
    });

    const groupsEmpty = document.getElementById("sidebar-groups-empty");
    const roomsList = document.getElementById("rooms-list");
    groupsEmpty.style.display = hasGroups ? "none" : "flex";
    roomsList.innerHTML = "";

    groupChats.forEach(roomItem => {
        const card = document.createElement("div");
        card.className = "group-card-row";
        card.dataset.roomId = roomItem.id;
        if (roomItem.id === window.currentRoomId && document.getElementById("active-chat-container").classList.contains("active")) {
            card.classList.add("active");
        }
        card.innerHTML = `
            <img class="group-thumb" src="${escapeHTML(roomItem.icon || roomItem.banner || "Assets/Images/logo-orange.png")}" alt="Group">
            <div class="group-card-info">
                <div class="group-card-title">${escapeHTML(roomItem.name)}</div>
                <div class="group-card-desc">${escapeHTML(roomItem.desc)}</div>
            </div>
        `;
        card.onclick = () => window.switchRoom(roomItem.id);
        roomsList.appendChild(card);
    });

    const hubEmpty = document.getElementById("hub-friends-empty");
    const hubList = document.getElementById("hub-friends-list");
    const rightEmpty = document.getElementById("right-friends-empty");
    const rightList = document.getElementById("right-friends-list");

    hubEmpty.style.display = hasFriends ? "none" : "flex";
    if (document.getElementById("hub-home-view").classList.contains("active")) {
        rightEmpty.style.display = hasFriends ? "none" : "flex";
        rightList.style.display = hasFriends ? "flex" : "none";
    }
    hubList.innerHTML = "";
    rightList.innerHTML = "";

    window.friendsList.forEach(friend => {
        const label = friend.nickname ? `${friend.nickname} (@${friend.name})` : `@${friend.name} ${friend.tag}`;
        const rowHTML = `
            <img src="${escapeHTML(friend.pfp)}" alt="${escapeHTML(friend.name)}">
            <span>${escapeHTML(label)}</span>
        `;

        const centerRow = document.createElement("div");
        centerRow.className = "friend-list-row";
        centerRow.dataset.username = friend.name;
        centerRow.innerHTML = rowHTML;
        centerRow.onclick = () => startDirectMessage(friend);
        hubList.appendChild(centerRow);

        const rightRow = document.createElement("div");
        rightRow.className = "friend-list-row";
        rightRow.dataset.username = friend.name;
        rightRow.innerHTML = rowHTML;
        rightRow.onclick = () => startDirectMessage(friend);
        rightList.appendChild(rightRow);
    });
};

window.switchRoom = function(roomId) {
    window.closeMobileDrawers();
    window.currentRoomId = roomId;

    const targetRoom = window.activeRooms.find(r => r.id === roomId) || {
        id: roomId,
        name: roomId.replace("observable-group-", "").replace("observable-", ""),
        desc: "Hello this is a group chat Description!",
        icon: null,
        banner: null,
        type: "group"
    };
    targetRoom.unreadCount = 0;
    saveAccountState();
    window.renderHubState();

    document.getElementById("hub-home-view").classList.remove("active");
    document.getElementById("discover-container").classList.remove("active");
    document.getElementById("active-chat-container").classList.add("active");
    document.getElementById("main-hub-top-bar").style.display = "flex";

    document.getElementById("current-room-banner").src = targetRoom.icon || "Assets/Images/logo-orange.png";
    document.getElementById("current-room-title").innerText = targetRoom.name;
    document.getElementById("current-room-desc").innerText = targetRoom.desc;

    const bannerArea = document.getElementById("chat-banner-area");
    if (bannerArea) {
        bannerArea.style.backgroundImage = targetRoom.banner ? `url('${targetRoom.banner.replace(/'/g, "%27")}')` : "";
    }

    const isGroup = targetRoom.type !== "dm";
    const canEdit = isGroup && isOwnerOf(targetRoom);
    document.getElementById("add-channel-btn").style.display = canEdit ? "inline-flex" : "none";
    document.getElementById("add-voice-btn").style.display = canEdit ? "inline-flex" : "none";
    document.getElementById("edit-server-btn").style.display = canEdit ? "inline-flex" : "none";
    renderGroupChannelsStrip(roomId, isGroup);
    const gsBtn = document.getElementById("group-settings-btn");
    if (gsBtn) gsBtn.style.display = isGroup ? "inline-flex" : "none";

    window.cancelReply();
    window.clearStagedAttachment();
    renderSavedRoomHistory(roomId);
    loadGroupMeta(roomId).then(() => { if (window.currentRoomId === roomId) { renderSavedRoomHistory(roomId); renderEmojiGrid(); } });

    document.getElementById("right-sidebar-title").innerText = isGroup ? "List of Chat Members" : "Direct Message";
    document.getElementById("right-friends-empty").style.display = "none";
    document.getElementById("right-friends-list").style.display = "none";
    document.getElementById("members-list").style.display = "flex";

    renderMembersSidebar([{ clientData: window.currentUser }]);
    subscribeToRoom(roomId);
};

function startDirectMessage(friend) {
    const dmId = getCanonicalDmRoomId(window.currentUser.name, friend.name);
    if (!window.activeRooms.some(r => r.id === dmId)) {
        window.activeRooms.unshift({
            id: dmId,
            name: `@${friend.name} ${friend.tag}`,
            desc: `Direct Message with @${friend.name}`,
            icon: friend.pfp,
            type: "dm",
            unreadCount: 0
        });
        saveAccountState();
    }
    window.switchRoom(dmId);
}

// ================= GROUP CHANNELS, SERVER EDITOR, CALLS & STREAMS =================
function renderGroupChannelsStrip(roomId, isGroup) {
    const strip = document.getElementById("group-channels-strip");
    if (!strip) return;
    if (!isGroup) {
        strip.style.display = "none";
        return;
    }
    if (!window.groupChannels[roomId]) {
        window.groupChannels[roomId] = [
            { id: "general", name: "# general", kind: "text" },
            { id: "voice-lobby", name: "🔊 General Voice", kind: "voice" }
        ];
    }
    strip.style.display = "flex";
    strip.innerHTML = "";
    window.groupChannels[roomId].forEach(ch => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "channel-pill";
        btn.innerText = ch.name;
        btn.onclick = () => {
            if (["voice", "video", "stream"].includes(ch.kind)) {
                window.startCallSession(ch.name, ch.kind);
            } else if (ch.kind === "announcement") {
                window.showCustomDialog("Announcement Channel", `${ch.name}: only the group owner can post announcements here.`);
            } else {
                window.showCustomDialog("Channel Switched", `Viewing ${ch.name}`);
            }
        };
        strip.appendChild(btn);
    });
}

function broadcastChannels(roomId) {
    localStorage.setItem("hubpipe_group_channels", JSON.stringify(window.groupChannels));
    if (socialDroneRoom && drone) {
        drone.publish({
            room: SOCIAL_SYNC_ROOM,
            message: {
                type: "channels-update",
                from: window.currentUser?.name,
                roomId,
                channels: window.groupChannels[roomId] || []
            }
        });
    }
}

const CHANNEL_TYPES = {
    text: { icon: "#", label: "Text" },
    announcement: { icon: "📢", label: "Announcement (owner posts only)" },
    voice: { icon: "🔊", label: "Call" },
    video: { icon: "🎥", label: "Video Call" },
    stream: { icon: "🖥️", label: "Stream / Screen Share" }
};
function openChannelCreator(defaultKind = "text") {
    const roomId = window.currentRoomId;
    const room = window.activeRooms.find(r => r.id === roomId);
    if (!roomId || !isOwnerOf(room)) return;
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";
    ov.innerHTML = `<div style="background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--border,#333);border-radius:14px;padding:20px;max-width:380px;width:100%;">
        <h3 style="margin:0 0 12px;">Add Channel</h3>
        <label style="font-size:12px;opacity:.7;">Channel type</label>
        <select id="new-channel-kind" style="width:100%;margin:4px 0 12px;">${Object.entries(CHANNEL_TYPES).map(([k, v]) => `<option value="${k}" ${k === defaultKind ? "selected" : ""}>${v.icon} ${v.label}</option>`).join("")}</select>
        <label style="font-size:12px;opacity:.7;">Channel name</label>
        <input type="text" id="new-channel-name" placeholder="e.g. general" style="width:100%;box-sizing:border-box;margin:4px 0 14px;">
        <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="secondary-btn" data-act="no">Cancel</button><button type="button" class="primary-btn" data-act="yes">Create</button></div></div>`;
    ov.onclick = (ev) => {
        const act = ev.target.dataset?.act;
        if (act === "yes") {
            const kind = ov.querySelector("#new-channel-kind").value;
            const name = ov.querySelector("#new-channel-name").value.trim().replace(/^[#🔊📢🎥🖥️\s]+/u, "");
            if (!name) return;
            if (!window.groupChannels[roomId]) window.groupChannels[roomId] = [];
            window.groupChannels[roomId].push({ id: `ch-${Date.now()}`, name: `${CHANNEL_TYPES[kind].icon} ${name}`, kind });
            broadcastChannels(roomId);
            renderGroupChannelsStrip(roomId, true);
            ov.remove();
        } else if (act || ev.target === ov) ov.remove();
    };
    document.body.appendChild(ov);
}
window.addGroupChannel = function() { openChannelCreator("text"); };
window.addGroupVoiceChannel = function() { openChannelCreator("voice"); };

window.openServerEditorModal = function() {
    const roomId = window.currentRoomId;
    if (!roomId) return;
    const targetRoom = window.activeRooms.find(r => r.id === roomId);
    if (!targetRoom || targetRoom.type === "dm") return;
    if (!isOwnerOf(targetRoom)) { window.showCustomDialog("Not allowed", "Only the group owner can edit this group."); return; }

    pendingEditServerIconDataUrl = targetRoom.icon || null;
    document.getElementById("edit-server-name-input").value = targetRoom.name || "";
    document.getElementById("edit-server-desc-input").value = targetRoom.desc || "";
    document.getElementById("edit-server-icon-input").value = "";

    renderServerEditorChannels(roomId);
    document.getElementById("server-editor-modal").style.display = "flex";
};

window.closeServerEditorModal = function() {
    document.getElementById("server-editor-modal").style.display = "none";
    pendingEditServerIconDataUrl = null;
};

window.handleServerEditIconUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        pendingEditServerIconDataUrl = e.target.result;
    };
    reader.readAsDataURL(file);
};

function renderServerEditorChannels(roomId) {
    const list = document.getElementById("edit-server-channels-list");
    if (!list) return;
    const chans = window.groupChannels[roomId] || [];
    list.innerHTML = "";

    chans.forEach((ch, idx) => {
        const row = document.createElement("div");
        row.className = "channel-manage-row";
        row.innerHTML = `
            <span>${escapeHTML(ch.name)}</span>
            <div style="display:flex; gap:6px;">
                <button type="button" class="secondary-btn" style="padding:4px 8px; font-size:11px;" onclick="renameChannelInEditor('${escapeHTML(roomId)}', ${idx})">Rename</button>
                <button type="button" class="danger-btn" style="padding:4px 8px; font-size:11px;" onclick="deleteChannelInEditor('${escapeHTML(roomId)}', ${idx})">Delete</button>
            </div>
        `;
        list.appendChild(row);
    });
}

window.renameChannelInEditor = function(roomId, idx) {
    const chans = window.groupChannels[roomId] || [];
    if (!chans[idx]) return;
    const nextName = prompt("New channel name:", chans[idx].name);
    if (!nextName || !nextName.trim()) return;
    const prefix = chans[idx].kind === "voice" ? "🔊 " : "# ";
    const cleaned = nextName.trim().replace(/^(#|🔊)\s*/, "");
    chans[idx].name = `${prefix}${cleaned}`;
    broadcastChannels(roomId);
    renderServerEditorChannels(roomId);
    renderGroupChannelsStrip(roomId, true);
};

window.deleteChannelInEditor = function(roomId, idx) {
    const chans = window.groupChannels[roomId] || [];
    if (!chans[idx]) return;
    chans.splice(idx, 1);
    broadcastChannels(roomId);
    renderServerEditorChannels(roomId);
    renderGroupChannelsStrip(roomId, true);
};

window.saveServerEdits = function() {
    const roomId = window.currentRoomId;
    const targetRoom = window.activeRooms.find(r => r.id === roomId);
    if (!targetRoom || !isOwnerOf(targetRoom)) return;

    const newName = document.getElementById("edit-server-name-input").value.trim();
    const newDesc = document.getElementById("edit-server-desc-input").value.trim();

    if (newName) targetRoom.name = newName;
    if (newDesc) targetRoom.desc = newDesc;
    if (pendingEditServerIconDataUrl) targetRoom.icon = pendingEditServerIconDataUrl;

    const discIdx = window.discoverableGroups.findIndex(g => g.id === roomId);
    if (discIdx !== -1) {
        window.discoverableGroups[discIdx] = {
            ...window.discoverableGroups[discIdx],
            name: targetRoom.name,
            desc: targetRoom.desc,
            icon: targetRoom.icon
        };
    }

    if (socialDroneRoom && drone) {
        drone.publish({
            room: SOCIAL_SYNC_ROOM,
            message: {
                type: "server-update",
                from: window.currentUser?.name,
                group: {
                    id: targetRoom.id,
                    name: targetRoom.name,
                    desc: targetRoom.desc,
                    icon: targetRoom.icon
                }
            }
        });
    }

    saveAccountState();
    window.renderHubState();
    window.renderDiscoverCards();
    window.switchRoom(roomId);
    window.closeServerEditorModal();
    window.showCustomDialog("Settings applied!", "Server settings updated.");
};

// ================= REAL CALLS (WebRTC mesh, signalled through Scaledrone) =================
const RTC_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
let callState = { active: false, roomId: null, kind: "voice", peers: {}, local: null, screen: null, signalRoom: null, ringEl: null };

function callKindFromLabel(label = "") {
    const l = label.toLowerCase();
    if (l.includes("screen") || l.includes("stream")) return "stream";
    if (l.includes("video")) return "video";
    return "voice";
}
function ensureCallStage() {
    const bar = document.getElementById("active-call-banner");
    if (!bar) return null;
    let grid = document.getElementById("call-remote-grid");
    if (!grid) {
        grid = document.createElement("div");
        grid.id = "call-remote-grid";
        grid.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;";
        bar.appendChild(grid);
        const ctl = document.createElement("div");
        ctl.id = "call-controls";
        ctl.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;";
        ctl.innerHTML = `<button type="button" class="secondary-btn" id="call-mute-btn" onclick="toggleCallMute()">🎙️ Mute</button>
            <button type="button" class="secondary-btn" id="call-cam-btn" onclick="toggleCallCamera()">📷 Camera</button>
            <button type="button" class="secondary-btn" id="call-share-btn" onclick="toggleCallScreenShare()">🖥️ Share screen</button>`;
        bar.appendChild(ctl);
    }
    return grid;
}
function addRemoteTile(peerId, name) {
    const grid = ensureCallStage();
    if (!grid || document.getElementById("tile-" + peerId)) return document.getElementById("tile-" + peerId);
    const tile = document.createElement("div");
    tile.id = "tile-" + peerId;
    tile.style.cssText = "position:relative;min-width:160px;max-width:320px;flex:1 1 200px;background:#000;border-radius:10px;overflow:hidden;";
    tile.innerHTML = `<video autoplay playsinline style="width:100%;display:block;max-height:240px;background:#111;"></video><span style="position:absolute;left:8px;bottom:6px;font-size:12px;background:rgba(0,0,0,.6);color:#fff;padding:2px 8px;border-radius:8px;">@${escapeHTML(name || "guest")}</span>`;
    grid.appendChild(tile);
    return tile;
}
async function createPeer(peerId, name) {
    if (callState.peers[peerId]) return callState.peers[peerId];
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer = { pc, name, queue: [], videoTx: null };
    callState.peers[peerId] = peer;
    const aTrack = callState.local?.getAudioTracks()[0];
    if (aTrack) pc.addTrack(aTrack, callState.local); else pc.addTransceiver("audio", { direction: "recvonly" });
    peer.videoTx = pc.addTransceiver("video", { direction: "sendrecv" });
    const vTrack = (callState.screen || callState.local)?.getVideoTracks()[0];
    if (vTrack) peer.videoTx.sender.replaceTrack(vTrack).catch(() => {});
    pc.onicecandidate = (e) => { if (e.candidate) sendCallSignal({ sub: "ice", to: peerId, candidate: e.candidate }); };
    pc.ontrack = (e) => {
        const tile = addRemoteTile(peerId, name);
        const lb = document.getElementById("active-call-label"); if (lb) lb.innerText = "In call";
        const v = tile?.querySelector("video");
        if (v && v.srcObject !== e.streams[0]) v.srcObject = e.streams[0] || new MediaStream([e.track]);
    };
    pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState)) closePeer(peerId); };
    return peer;
}
function closePeer(peerId) {
    const p = callState.peers[peerId];
    if (p) { try { p.pc.close(); } catch (e) {} delete callState.peers[peerId]; }
    document.getElementById("tile-" + peerId)?.remove();
}
function sendCallSignal(msg) {
    if (!drone || !callState.signalRoom) return;
    drone.publish({ room: callState.signalRoom.name, message: { type: "webrtc", from: drone.clientId, name: window.currentUser?.name, ...msg } });
}
async function handleCallSignal(p) {
    if (!callState.active || !drone || p.from === drone.clientId) return;
    if (p.to && p.to !== drone.clientId) return;
    try {
        if (p.sub === "join") {
            const peer = await createPeer(p.from, p.name);
            const offer = await peer.pc.createOffer();
            await peer.pc.setLocalDescription(offer);
            sendCallSignal({ sub: "offer", to: p.from, sdp: peer.pc.localDescription });
        } else if (p.sub === "offer") {
            const peer = await createPeer(p.from, p.name);
            if (peer.pc.signalingState !== "stable") {
                if (drone.clientId < p.from) return;
                await peer.pc.setLocalDescription({ type: "rollback" });
            }
            await peer.pc.setRemoteDescription(p.sdp);
            peer.queue.splice(0).forEach(c => peer.pc.addIceCandidate(c).catch(() => {}));
            const ans = await peer.pc.createAnswer();
            await peer.pc.setLocalDescription(ans);
            sendCallSignal({ sub: "answer", to: p.from, sdp: peer.pc.localDescription });
        } else if (p.sub === "answer") {
            const peer = callState.peers[p.from];
            if (peer && peer.pc.signalingState === "have-local-offer") {
                await peer.pc.setRemoteDescription(p.sdp);
                peer.queue.splice(0).forEach(c => peer.pc.addIceCandidate(c).catch(() => {}));
            }
        } else if (p.sub === "ice") {
            const peer = callState.peers[p.from];
            if (!peer) return;
            if (peer.pc.remoteDescription) peer.pc.addIceCandidate(p.candidate).catch(() => {});
            else peer.queue.push(p.candidate);
        } else if (p.sub === "leave") {
            closePeer(p.from);
        }
    } catch (err) { console.warn("Call signal error:", err); }
}
function showCallRing(inv) {
    if (callState.active || callState.ringEl) return;
    const ov = document.createElement("div");
    callState.ringEl = ov;
    ov.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:99999;background:var(--bg-panel,#1c1c1c);color:var(--text-main,#fff);border:1px solid var(--primary,#ff6600);border-radius:14px;padding:14px 18px;display:flex;align-items:center;gap:12px;box-shadow:0 8px 30px rgba(0,0,0,.5);max-width:94vw;";
    const label = { voice: "voice call", video: "video call", stream: "screen stream" }[inv.kind] || "call";
    ov.innerHTML = `<img src="${escapeHTML(inv.from.pfp || "")}" style="width:36px;height:36px;border-radius:50%;"><span style="font-size:14px;">@${escapeHTML(inv.from.name)} is starting a ${label}…</span><button type="button" class="secondary-btn" data-act="no">Decline</button><button type="button" class="primary-btn" data-act="yes">Join</button>`;
    const close = () => { ov.remove(); callState.ringEl = null; };
    ov.onclick = (ev) => {
        const act = ev.target.dataset?.act;
        if (act === "yes") { close(); window.switchRoom(inv.roomId); window.startCallSession(`${label}`, inv.kind, inv.roomId); }
        else if (act === "no") close();
    };
    document.body.appendChild(ov);
    setTimeout(close, 30000);
}
window.handleCallInvite = function(payload) {
    const me = normalizeHandle(window.currentUser?.name);
    if (!payload?.roomId || normalizeHandle(payload.from?.name) === me || isBlocked(payload.from?.name)) return;
    if (window.currentUser?.status === "Do Not Disturb") return;
    const forMe = payload.to ? normalizeHandle(payload.to) === me : window.activeRooms.some(r => r.id === payload.roomId);
    if (forMe) { showCallRing(payload); triggerIncomingNotification(payload.from.name, "📞 Incoming call"); }
};

window.startCallSession = async function(modeLabel = "Voice Call", kindArg = null, roomIdArg = null) {
    const roomId = roomIdArg || window.currentRoomId;
    if (!roomId || !drone) { window.showCustomDialog("Call", "Open a chat first, then start a call."); return; }
    if (!navigator.mediaDevices?.getUserMedia) { window.showCustomDialog("Call unavailable", "This browser can't access your microphone or camera (HTTPS is required)."); return; }
    window.endCallSession();
    const kind = ["voice", "video", "stream"].includes(kindArg) ? kindArg : callKindFromLabel(modeLabel);
    const bar = document.getElementById("active-call-banner");
    const label = document.getElementById("active-call-label");
    const videoEl = document.getElementById("call-local-video");

    try {
        if (kind === "stream") {
            if (!navigator.mediaDevices.getDisplayMedia) throw new Error("Screen sharing isn't supported on this device.");
            callState.screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
            callState.local = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
            callState.screen.getVideoTracks()[0].onended = () => window.endCallSession();
        } else {
            callState.local = await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === "video" });
        }
    } catch (err) {
        window.showCustomDialog("Call failed", err?.message || "Couldn't access your microphone/camera. Check the browser permission.");
        return;
    }
    activeMediaStream = callState.local;
    const preview = callState.screen || callState.local;
    if (videoEl) { videoEl.srcObject = preview; videoEl.style.display = preview?.getVideoTracks().length ? "block" : "none"; }
    if (bar && label) { label.innerText = `${modeLabel} — waiting for others…`; bar.style.display = "flex"; }
    ensureCallStage();

    callState.active = true; callState.roomId = roomId; callState.kind = kind;
    const signalName = `observable-call-${roomId.replace(/^observable-/, "")}`;
    const sig = drone.subscribe(signalName);
    callState.signalRoom = sig;
    sig.on("data", (p) => { if (p?.type === "webrtc") handleCallSignal(p); });
    sig.on("open", () => {
        sendCallSignal({ sub: "join" });
        const myRoom = window.activeRooms.find(r => r.id === roomId);
        const dmFriend = myRoom?.type === "dm" ? window.friendsList.find(f => getCanonicalDmRoomId(window.currentUser.name, f.name) === roomId) : null;
        drone.publish({ room: SOCIAL_SYNC_ROOM, message: { type: "call-invite", roomId, kind, to: dmFriend?.name || null, from: { name: window.currentUser.name, pfp: window.currentUser.pfp } } });
    });
};

window.toggleCallMute = function() {
    const t = callState.local?.getAudioTracks()[0];
    if (!t) return;
    t.enabled = !t.enabled;
    const b = document.getElementById("call-mute-btn");
    if (b) b.innerText = t.enabled ? "🎙️ Mute" : "🔇 Unmute";
};
async function replaceVideoEverywhere(track) {
    for (const p of Object.values(callState.peers)) { try { await p.videoTx?.sender.replaceTrack(track); } catch (e) {} }
    const v = document.getElementById("call-local-video");
    if (v) { v.srcObject = track ? new MediaStream([track]) : null; v.style.display = track ? "block" : "none"; }
}
window.toggleCallCamera = async function() {
    if (!callState.active) return;
    const cur = callState.local?.getVideoTracks()[0];
    if (cur) { cur.stop(); callState.local.removeTrack(cur); await replaceVideoEverywhere(null); document.getElementById("call-cam-btn").innerText = "📷 Camera"; return; }
    try {
        const cam = await navigator.mediaDevices.getUserMedia({ video: true });
        const t = cam.getVideoTracks()[0];
        if (!callState.local) callState.local = new MediaStream();
        callState.local.addTrack(t);
        await replaceVideoEverywhere(t);
        document.getElementById("call-cam-btn").innerText = "📷 Camera off";
    } catch (e) { window.showCustomDialog("Camera", "Couldn't open the camera."); }
};
window.toggleCallScreenShare = async function() {
    if (!callState.active) return;
    if (callState.screen) {
        callState.screen.getTracks().forEach(t => t.stop()); callState.screen = null;
        await replaceVideoEverywhere(callState.local?.getVideoTracks()[0] || null);
        document.getElementById("call-share-btn").innerText = "🖥️ Share screen";
        return;
    }
    if (!navigator.mediaDevices.getDisplayMedia) { window.showCustomDialog("Screen share", "Screen sharing isn't supported on this device."); return; }
    try {
        callState.screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const t = callState.screen.getVideoTracks()[0];
        t.onended = () => { if (callState.screen) window.toggleCallScreenShare(); };
        await replaceVideoEverywhere(t);
        document.getElementById("call-share-btn").innerText = "⏹ Stop sharing";
    } catch (e) {}
};

window.endCallSession = function() {
    if (callState.active) sendCallSignal({ sub: "leave" });
    Object.keys(callState.peers).forEach(closePeer);
    try { callState.signalRoom?.unsubscribe(); } catch (e) {}
    callState.local?.getTracks().forEach(t => t.stop());
    callState.screen?.getTracks().forEach(t => t.stop());
    callState = { active: false, roomId: null, kind: "voice", peers: {}, local: null, screen: null, signalRoom: null, ringEl: callState.ringEl };
    activeMediaStream = null;
    const videoEl = document.getElementById("call-local-video");
    if (videoEl) { videoEl.srcObject = null; videoEl.style.display = "none"; }
    document.getElementById("call-remote-grid")?.replaceChildren();
    const bar = document.getElementById("active-call-banner");
    if (bar) bar.style.display = "none";
};

function renderMembersSidebar(members) {
    const list = document.getElementById("members-list");
    list.innerHTML = "";
    members.forEach((m, index) => {
        const name = m.clientData?.name || "Guest";
        const tag = m.clientData?.tag || "#0000";
        const pfp = m.clientData?.pfp || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`;
        const row = document.createElement("div");
        row.className = "member-item-row";
        const crownHTML = index === 0
            ? `<img src="Assets/Images/Icons/crown.png" alt="Owner" class="member-crown-icon" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline';"><span style="display:none;">👑</span>`
            : "";
        row.innerHTML = `
            <img src="${escapeHTML(pfp)}" alt="Avatar">
            <span>@${escapeHTML(name)} ${escapeHTML(tag)}${crownHTML}</span>
        `;
        row.onclick = () => window.openUserProfileModal(name);
        list.appendChild(row);
    });
}

window.handleHubSearch = function() {
    const query = document.getElementById("hub-search-input").value.toLowerCase();
    document.querySelectorAll("#hub-friends-list .friend-list-row").forEach(row => {
        row.style.display = row.innerText.toLowerCase().includes(query) ? "flex" : "none";
    });
    document.querySelectorAll("#messages-log .message-item-row").forEach(row => {
        row.style.display = row.innerText.toLowerCase().includes(query) ? "flex" : "none";
    });
};

// ================= DISCOVER GROUPS & JOINING =================
window.toggleDiscoverView = function() {
    window.closeMobileDrawers();
    const discoverPane = document.getElementById("discover-container");
    const showingDiscover = discoverPane.classList.contains("active");

    if (showingDiscover) {
        window.openHubView();
    } else {
        document.getElementById("hub-home-view").classList.remove("active");
        document.getElementById("active-chat-container").classList.remove("active");
        document.getElementById("main-hub-top-bar").style.display = "none";
        discoverPane.classList.add("active");
        window.renderDiscoverCards();
    }
};

window.joinGroupServer = function(group) {
    if (!group) return;
    if (!window.activeRooms.some(r => r.id === group.id)) {
        window.activeRooms.unshift({
            id: group.id,
            name: group.name,
            desc: group.desc,
            icon: group.icon || null,
            banner: group.banner || null,
            type: "group",
            unreadCount: 0
        });
        saveAccountState();
    }
    window.switchRoom(group.id);
};

window.renderDiscoverCards = function() {
    const searchInput = document.getElementById("discover-search");
    const query = searchInput ? searchInput.value.toLowerCase() : "";
    const grid = document.getElementById("discover-grid");
    if (!grid) return;
    grid.innerHTML = "";

    const publicGroups = window.discoverableGroups.filter(
        g => g.visibility !== "private" && (g.name.toLowerCase().includes(query) || g.desc.toLowerCase().includes(query))
    );

    if (publicGroups.length === 0) {
        grid.style.display = "flex";
        grid.style.justifyContent = "center";
        grid.style.alignItems = "center";
        grid.style.minHeight = "240px";
        grid.innerHTML = `
            <div style="color: #888888; font-size: 15px; font-weight: 600; text-align: center;">
                No public group chats created yet. Click "Create Group +" to create one!
            </div>
        `;
        return;
    }

    grid.style.display = "grid";
    publicGroups.forEach(group => {
        const isJoined = window.activeRooms.some(r => r.id === group.id);
        const card = document.createElement("div");
        card.className = "discover-preview-card";
        card.innerHTML = `
            <img class="discover-card-thumb" src="${escapeHTML(group.icon || group.banner || "Assets/Images/logo-orange.png")}" alt="Group">
            <div class="discover-card-info">
                <div class="discover-card-name">${escapeHTML(group.name)}</div>
                <div class="discover-card-desc">${escapeHTML(group.desc)}</div>
            </div>
            <button type="button" class="primary-btn" style="padding:7px 14px; font-size:12px;">${isJoined ? "Open" : "Join"}</button>
        `;
        const joinBtn = card.querySelector("button");
        joinBtn.onclick = (e) => {
            e.stopPropagation();
            window.joinGroupServer(group);
        };
        card.onclick = () => window.joinGroupServer(group);
        grid.appendChild(card);
    });
};

// ================= REPLY, SPOILER, STAGED ATTACHMENTS & MESSAGING =================
window.setReplyTarget = function(msgObj) {
    if (!msgObj) return;
    replyTargetMessage = {
        id: msgObj.id,
        authorName: msgObj.authorName,
        text: msgObj.text || msgObj.fileName || (msgObj.gif ? "[GIF]" : "[Attachment]")
    };
    const bar = document.getElementById("reply-preview-bar");
    const label = document.getElementById("reply-preview-label");
    if (bar && label) {
        label.innerText = `Replying to @${replyTargetMessage.authorName}: ${replyTargetMessage.text}`;
        bar.style.display = "flex";
    }
    document.getElementById("message-input")?.focus();
};

window.cancelReply = function() {
    replyTargetMessage = null;
    const bar = document.getElementById("reply-preview-bar");
    if (bar) bar.style.display = "none";
};

window.clearStagedAttachment = function() {
    stagedAttachment = null;
    const bar = document.getElementById("staged-attachment-bar");
    if (bar) bar.style.display = "none";
};

window.toggleSpoilerOnComposer = function() {
    markNextAsSpoiler = !markNextAsSpoiler;
    const btn = document.getElementById("spoiler-toggle-btn");
    if (btn) {
        btn.style.borderColor = markNextAsSpoiler ? "var(--primary)" : "";
        btn.style.color = markNextAsSpoiler ? "var(--primary)" : "";
    }
};

function dispatchComposedPayload(targetRoom, extraFields = {}) {
    if (!targetRoom) return;
    const now = new Date();
    const timeStr = `${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${now.toLocaleDateString()}`;
    const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const msgData = {
        id: msgId,
        authorName: window.currentUser?.name || "You",
        authorPfp: window.currentUser?.pfp || "https://api.dicebear.com/7.x/bottts/svg?seed=default",
        text: extraFields.text || "",
        replyTo: replyTargetMessage,
        spoiler: markNextAsSpoiler,
        gif: extraFields.gif || null,
        imageData: extraFields.imageData || null,
        fileName: extraFields.fileName || null,
        fileMime: extraFields.fileMime || "",
        fileUrl: extraFields.fileUrl || null,
        codeText: extraFields.codeText ?? null,
        fileSizeLabel: extraFields.fileSizeLabel || null,
        tagText: getMyTag()?.text || null,
        time: timeStr
    };

    recordAndRenderMessage(targetRoom, msgData, true);

    if (drone) {
        drone.publish({
            room: targetRoom,
            message: {
                id: msgId,
                senderName: window.currentUser?.name || "You",
                text: msgData.text || (msgData.fileName && !msgData.imageData ? `📎 ${msgData.fileName}${msgData.fileSizeLabel ? ` (${msgData.fileSizeLabel})` : ""}` : ""),
                replyTo: msgData.replyTo,
                spoiler: msgData.spoiler,
                gif: msgData.gif,
                imageData: msgData.imageData && msgData.imageData.length < 180000 ? msgData.imageData : null,
                fileName: msgData.fileName,
                fileMime: msgData.fileMime,
                fileUrl: msgData.fileUrl && msgData.fileUrl.length < 180000 ? msgData.fileUrl : null,
                codeText: msgData.codeText && msgData.codeText.length < 100000 ? msgData.codeText : null,
                fileSizeLabel: msgData.fileSizeLabel,
                time: timeStr
            }
        });
    }

    window.cancelReply();
    if (markNextAsSpoiler) {
        window.toggleSpoilerOnComposer();
    }
}

window.sendStagedAttachment = function() {
    if (!stagedAttachment || !window.currentRoomId) return;
    const caption = document.getElementById("message-input")?.value.trim() || "";
    dispatchComposedPayload(window.currentRoomId, {
        ...stagedAttachment,
        text: caption
    });
    if (document.getElementById("message-input")) {
        document.getElementById("message-input").value = "";
    }
    window.clearStagedAttachment();
};

window.sendMessage = function(event) {
    event.preventDefault();
    if (!window.currentRoomId) return;

    if (stagedAttachment) {
        window.sendStagedAttachment();
        return;
    }

    const input = document.getElementById("message-input");
    const text = input.value.trim();
    if (!text) return;

    dispatchComposedPayload(window.currentRoomId, { text });
    input.value = "";
    input.style.height = "auto";
};

window.togglePicker = function(type) {
    const picker = document.getElementById("media-picker");
    const emojiPanel = document.getElementById("emoji-picker-panel");
    const gifPanel = document.getElementById("gif-picker-panel");

    if (picker.style.display === "block" && picker.dataset.type === type) {
        picker.style.display = "none";
        return;
    }

    picker.style.display = "block";
    picker.dataset.type = type;

    if (type === "emoji") {
        emojiPanel.style.display = "block";
        gifPanel.style.display = "none";
        renderEmojiCategories();
        renderEmojiGrid();
    } else if (type === "gif") {
        emojiPanel.style.display = "none";
        gifPanel.style.display = "block";
        window.searchGifs();
    }
};

function renderEmojiCategories() {
    const tabsEl = document.getElementById("emoji-category-tabs");
    if (!tabsEl) return;
    tabsEl.innerHTML = "";

    Object.keys(EMOJI_CATEGORIES).forEach(catName => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "emoji-cat-btn" + (activeEmojiCategory === catName ? " active" : "");
        btn.innerText = catName;
        btn.onclick = () => {
            activeEmojiCategory = catName;
            renderEmojiCategories();
            renderEmojiGrid();
        };
        tabsEl.appendChild(btn);
    });
}

let EMOJI_INDEX = [];
let emojiViewMode = "std";
async function loadFullEmojiSet() {
    try {
        const r = await fetch("https://cdn.jsdelivr.net/npm/emojibase-data@15.3.2/en/compact.json");
        const data = await r.json();
        const names = { 0: "Smileys", 1: "People", 3: "Animals", 4: "Food", 5: "Travel", 6: "Activities", 7: "Objects", 8: "Symbols", 9: "Flags" };
        const cats = {};
        data.forEach(e => {
            const g = names[e.group];
            if (!g) return;
            (cats[g] = cats[g] || []).push(e.unicode);
            EMOJI_INDEX.push({ e: e.unicode, t: `${e.label} ${(e.tags || []).join(" ")}`.toLowerCase() });
        });
        Object.keys(EMOJI_CATEGORIES).forEach(k => delete EMOJI_CATEGORIES[k]);
        Object.assign(EMOJI_CATEGORIES, cats);
        if (!EMOJI_CATEGORIES[activeEmojiCategory]) activeEmojiCategory = "Smileys";
        renderEmojiCategories();
        renderEmojiGrid();
    } catch (err) { console.warn("Full emoji set unavailable, using built-in list:", err); }
}
function ensureEmojiSearchBar() {
    const grid = document.getElementById("emoji-picker-grid");
    if (!grid || document.getElementById("emoji-search-input")) return;
    const inp = document.createElement("input");
    inp.type = "text"; inp.id = "emoji-search-input"; inp.placeholder = "Search emojis (e.g. heart, cat, pizza)…"; inp.autocomplete = "off";
    inp.style.cssText = "width:100%;box-sizing:border-box;margin:0 0 8px;padding:8px 12px;border-radius:10px;";
    inp.oninput = () => renderEmojiGrid();
    grid.parentNode.insertBefore(inp, grid);
    const bar = document.createElement("div");
    bar.id = "group-assets-bar";
    bar.style.cssText = "display:flex;gap:6px;margin-bottom:8px;";
    bar.innerHTML = `<button type="button" class="secondary-btn" data-m="std" style="padding:4px 10px;font-size:12px;">😀 Emojis</button><button type="button" class="secondary-btn" data-m="groupEmoji" style="padding:4px 10px;font-size:12px;">⭐ Group emojis</button><button type="button" class="secondary-btn" data-m="stickers" style="padding:4px 10px;font-size:12px;">🖼️ Stickers</button>`;
    bar.onclick = (e) => { const m = e.target.dataset?.m; if (m) { emojiViewMode = m; renderEmojiGrid(); } };
    inp.insertAdjacentElement("beforebegin", bar);
}
function renderEmojiGrid() {
    ensureEmojiSearchBar();
    const q = (document.getElementById("emoji-search-input")?.value || "").trim().toLowerCase();
    const gridEl = document.getElementById("emoji-picker-grid");
    if (!gridEl) return;
    gridEl.innerHTML = "";

    if (emojiViewMode !== "std") {
        const meta = window.groupMeta[window.currentRoomId] || emptyMeta();
        const items = (emojiViewMode === "groupEmoji" ? meta.emojis : meta.stickers).filter(x => !q || x.name.toLowerCase().includes(q));
        if (!items.length) { gridEl.innerHTML = `<div style="grid-column:1/-1;padding:14px;font-size:13px;opacity:.7;">${emojiViewMode === "groupEmoji" ? "This group has no custom emojis yet." : "This group has no stickers yet."} The group owner can add them in Group Settings.</div>`; return; }
        items.forEach(x => {
            const item = document.createElement("div");
            item.className = "picker-item";
            item.title = x.name;
            item.innerHTML = `<img src="${x.url}" alt="${escapeHTML(x.name)}" style="width:${emojiViewMode === "groupEmoji" ? 32 : 64}px;height:${emojiViewMode === "groupEmoji" ? 32 : 64}px;object-fit:contain;">`;
            item.onclick = () => {
                if (emojiViewMode === "groupEmoji") { const input = document.getElementById("message-input"); input.value += `:${x.name}:`; input.focus(); }
                else if (window.currentRoomId) { dispatchComposedPayload(window.currentRoomId, { gif: x.url, fileName: `${x.name}.webp` }); document.getElementById("media-picker").style.display = "none"; }
            };
            gridEl.appendChild(item);
        });
        return;
    }

    const list = q
        ? (EMOJI_INDEX.length ? EMOJI_INDEX.filter(x => x.t.includes(q)).map(x => x.e) : Object.values(EMOJI_CATEGORIES).flat().filter(x => x.includes(q)))
        : (EMOJI_CATEGORIES[activeEmojiCategory] || []);
    list.forEach(em => {
        const item = document.createElement("div");
        item.className = "picker-item";
        item.innerText = em;
        item.onclick = () => {
            const input = document.getElementById("message-input");
            input.value += em;
            input.focus();
        };
        gridEl.appendChild(item);
    });
}

window.setGifSource = function(source, btnEl) {
    activeGifSource = source;
    document.querySelectorAll(".gif-source-btn").forEach(b => b.classList.remove("active"));
    if (btnEl) btnEl.classList.add("active");
    window.searchGifs();
};

let gifState = { query: "", giphyOffset: 0, tenorPos: "", done: true, loading: false, seen: new Set() };

async function fetchGifPage(query) {
    const out = [];
    if ((activeGifSource === "all" || activeGifSource === "giphy") && GIPHY_API_KEY) {
        try {
            const res = await fetch(`https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(GIPHY_API_KEY)}&q=${encodeURIComponent(query)}&limit=18&offset=${gifState.giphyOffset}`);
            const data = await res.json();
            (data.data || []).forEach(g => {
                const url = g.images?.fixed_height?.url || g.images?.downsized?.url;
                if (url) out.push({ title: g.title || query, source: "giphy", url });
            });
            gifState.giphyOffset += (data.data || []).length;
        } catch (e) {}
    }
    if ((activeGifSource === "all" || activeGifSource === "tenor") && TENOR_API_KEY && gifState.tenorPos !== "END") {
        try {
            const res = await fetch(`https://tenor.googleapis.com/v2/search?q=${encodeURIComponent(query)}&key=${encodeURIComponent(TENOR_API_KEY)}&limit=18${gifState.tenorPos ? "&pos=" + encodeURIComponent(gifState.tenorPos) : ""}`);
            const data = await res.json();
            (data.results || []).forEach(item => {
                const url = item.media_formats?.gif?.url || item.media_formats?.tinygif?.url;
                if (url) out.push({ title: item.content_description || query, source: "tenor", url });
            });
            gifState.tenorPos = data.next || "END";
        } catch (e) { gifState.tenorPos = "END"; }
    }
    return out.filter(g => !gifState.seen.has(g.url) && gifState.seen.add(g.url));
}

function showGifEndNote() {
    const grid = document.getElementById("gif-picker-grid");
    if (!grid || grid.querySelector(".gif-end-note")) return;
    const note = document.createElement("div");
    note.className = "gif-end-note";
    note.style.cssText = "grid-column:1/-1;text-align:center;padding:14px;font-size:13px;opacity:.7;";
    note.innerText = "That's all the GIFs we found…";
    grid.appendChild(note);
}

async function loadMoreGifs() {
    if (gifState.done || gifState.loading) return;
    gifState.loading = true;
    const more = await fetchGifPage(gifState.query);
    gifState.loading = false;
    if (more.length === 0) { gifState.done = true; showGifEndNote(); return; }
    renderGifResults(more, true);
}

window.searchGifs = async function() {
    const query = (document.getElementById("gif-search-input")?.value || "").trim().toLowerCase();
    gifState = { query, giphyOffset: 0, tenorPos: "", done: !query, loading: false, seen: new Set() };
    const apiResults = query ? await fetchGifPage(query) : [];

    const filteredSuggestions = GIF_SUGGESTIONS.filter(g => {
        const matchesSource = activeGifSource === "all" || g.source === activeGifSource;
        if (!matchesSource) return false;
        if (!query) return true;
        return g.title.toLowerCase().includes(query) || g.query.toLowerCase().includes(query);
    });

    renderGifResults(apiResults.length > 0 ? [...apiResults, ...filteredSuggestions] : filteredSuggestions);
    if (query && apiResults.length === 0) { gifState.done = true; showGifEndNote(); }
};

document.addEventListener("scroll", (e) => {
    const t = e.target;
    if (!t || !["gif-picker-grid", "gif-picker-panel", "media-picker"].includes(t.id)) return;
    if (t.scrollTop + t.clientHeight >= t.scrollHeight - 80) loadMoreGifs();
}, true);

function renderGifResults(items, append = false) {
    const grid = document.getElementById("gif-picker-grid");
    if (!grid) return;
    if (!append) grid.innerHTML = "";

    items.forEach(gifItem => {
        const card = document.createElement("div");
        card.className = "gif-card-option";
        card.innerHTML = `
            <img src="${escapeHTML(gifItem.url)}" alt="${escapeHTML(gifItem.title)}">
            <span class="gif-source-badge">${escapeHTML(gifItem.source)}</span>
        `;
        card.onclick = () => {
            const targetRoom = window.currentRoomId;
            if (!targetRoom) return;
            dispatchComposedPayload(targetRoom, {
                text: "",
                gif: gifItem.url,
                fileName: `${gifItem.title}.gif`,
                fileUrl: gifItem.url
            });
            document.getElementById("media-picker").style.display = "none";
        };
        grid.appendChild(card);
    });
}

function isCodeFile(fileName = "") {
    return /\.(js|ts|jsx|tsx|html|css|scss|json|py|java|c|cpp|h|cs|go|rs|php|rb|sh|sql|xml|yaml|yml|md|txt)$/i.test(fileName);
}

function isPdfFile(fileName = "", mimeType = "") {
    return mimeType === "application/pdf" || /\.pdf$/i.test(fileName);
}

window.handleFileAttachment = function(event) {
    const file = event.target.files[0];
    if (!file || !window.currentRoomId) return;

    const sizeLabel = file.size >= 1048576
        ? `${(file.size / 1048576).toFixed(2)} MB`
        : `${(file.size / 1024).toFixed(1)} KB`;
    const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(file.name);
    const codeFile = !isImage && isCodeFile(file.name);

    const reader = new FileReader();
    reader.onload = function(e) {
        const dataUrl = e.target.result;
        const finalizeStage = (codeText = null) => {
            stagedAttachment = {
                imageData: isImage ? dataUrl : null,
                fileName: file.name,
                fileMime: file.type || "",
                fileUrl: dataUrl,
                codeText,
                fileSizeLabel: sizeLabel
            };
            const bar = document.getElementById("staged-attachment-bar");
            const nameEl = document.getElementById("staged-file-name");
            const thumbEl = document.getElementById("staged-file-thumb");
            if (bar && nameEl) {
                nameEl.innerText = `${file.name} (${sizeLabel})`;
                if (thumbEl) {
                    if (isImage) {
                        thumbEl.src = dataUrl;
                        thumbEl.style.display = "block";
                    } else {
                        thumbEl.style.display = "none";
                    }
                }
                bar.style.display = "flex";
            }
        };

        if (codeFile) {
            const textReader = new FileReader();
            textReader.onload = (ev) => finalizeStage(ev.target.result || "");
            textReader.readAsText(file);
        } else {
            finalizeStage(null);
        }
    };
    reader.readAsDataURL(file);
    event.target.value = "";
};

window.openFilePreviewById = function(msgId) {
    const msgs = window.roomMessages[window.currentRoomId] || [];
    const item = msgs.find(m => m.id === msgId);
    if (!item) return;

    const modal = document.getElementById("file-preview-modal");
    const titleEl = document.getElementById("preview-modal-title");
    const bodyEl = document.getElementById("preview-modal-body");
    const actionsEl = document.getElementById("preview-modal-actions");
    if (!modal || !titleEl || !bodyEl || !actionsEl) return;

    const mediaSrc = item.imageData || item.gif || item.fileUrl;
    const name = item.fileName || (item.gif ? "Animated GIF" : "Attachment");
    titleEl.innerText = name;
    actionsEl.innerHTML = "";

    if (item.gif || item.imageData || /\.(png|jpe?g|gif|webp)$/i.test(name)) {
        bodyEl.innerHTML = `<img class="preview-media-full" src="${escapeHTML(mediaSrc)}" alt="${escapeHTML(name)}">`;
        if (mediaSrc) {
            const dlBtn = document.createElement("button");
            dlBtn.type = "button";
            dlBtn.className = "primary-btn";
            dlBtn.innerText = "Download";
            dlBtn.onclick = () => triggerDownloadUrl(mediaSrc, name);
            actionsEl.appendChild(dlBtn);
            const cpBtn = document.createElement("button");
            cpBtn.type = "button"; cpBtn.className = "secondary-btn"; cpBtn.innerText = "Copy";
            cpBtn.onclick = async () => {
                try { await navigator.clipboard.writeText(mediaSrc); cpBtn.innerText = "Copied!"; }
                catch (e) { window.showCustomDialog("Copy failed", "Your browser blocked copying."); }
            };
            actionsEl.appendChild(cpBtn);
            const shBtn = document.createElement("button");
            shBtn.type = "button"; shBtn.className = "secondary-btn"; shBtn.innerText = "Share";
            shBtn.onclick = () => {
                if (navigator.share && !mediaSrc.startsWith("data:")) navigator.share({ title: name, url: mediaSrc }).catch(() => {});
                else navigator.clipboard?.writeText(mediaSrc).then(() => { shBtn.innerText = "Link copied"; });
            };
            actionsEl.appendChild(shBtn);
        }
    } else if (isPdfFile(name, item.fileMime)) {
        bodyEl.innerHTML = mediaSrc
            ? `<iframe src="${escapeHTML(mediaSrc)}" style="width:100%; height:340px; border:none; border-radius:8px;"></iframe>`
            : `<p style="padding:12px;">PDF File: ${escapeHTML(name)} (${escapeHTML(item.fileSizeLabel || "")})</p>`;
        if (mediaSrc) {
            const dlBtn = document.createElement("button");
            dlBtn.type = "button";
            dlBtn.className = "primary-btn";
            dlBtn.innerText = "Download PDF";
            dlBtn.onclick = () => triggerDownloadUrl(mediaSrc, name);
            actionsEl.appendChild(dlBtn);
        }
    } else if (item.codeText !== null && item.codeText !== undefined || isCodeFile(name)) {
        const codeContent = item.codeText ?? "";
        bodyEl.innerHTML = `<pre class="preview-code-block">${escapeHTML(codeContent)}</pre>`;

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "secondary-btn";
        copyBtn.innerText = "Copy";
        copyBtn.onclick = () => {
            if (navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(codeContent).catch(() => {});
            }
            window.showCustomDialog("Copied", "Code copied to clipboard.");
        };

        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "primary-btn";
        dlBtn.innerText = "Download";
        dlBtn.onclick = () => {
            const blobUrl = URL.createObjectURL(new Blob([codeContent], { type: "text/plain;charset=utf-8" }));
            triggerDownloadUrl(blobUrl, name);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        };

        actionsEl.appendChild(copyBtn);
        actionsEl.appendChild(dlBtn);
    } else {
        bodyEl.innerHTML = `<p style="padding:12px;">File: <strong>${escapeHTML(name)}</strong> ${item.fileSizeLabel ? `(${escapeHTML(item.fileSizeLabel)})` : ""}</p>`;
        if (mediaSrc) {
            const dlBtn = document.createElement("button");
            dlBtn.type = "button";
            dlBtn.className = "primary-btn";
            dlBtn.innerText = "Download";
            dlBtn.onclick = () => triggerDownloadUrl(mediaSrc, name);
            actionsEl.appendChild(dlBtn);
        }
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary-btn";
    closeBtn.innerText = "Close";
    closeBtn.onclick = window.closeFilePreviewModal;
    actionsEl.appendChild(closeBtn);

    modal.style.display = "flex";
};

window.closeFilePreviewModal = function() {
    document.getElementById("file-preview-modal").style.display = "none";
};

function triggerDownloadUrl(url, fileName) {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName || "download";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

window.toggleMessageReaction = function(msgId, reactionSymbol) {
    const msgs = window.roomMessages[window.currentRoomId] || [];
    const target = msgs.find(m => m.id === msgId);
    if (!target) return;
    target.reactions = target.reactions || [];
    const existingIdx = target.reactions.indexOf(reactionSymbol);
    if (existingIdx !== -1) {
        target.reactions.splice(existingIdx, 1);
    } else {
        target.reactions.push(reactionSymbol);
    }
    saveAccountState();
    renderSavedRoomHistory(window.currentRoomId);
};

window.openReactionModal = function(msgId) {
    reactionTargetMsgId = msgId;
    const modal = document.getElementById("reaction-modal");
    const row = document.getElementById("quick-reactions-row");
    const customInput = document.getElementById("custom-reaction-input");
    if (!modal || !row) return;

    if (customInput) customInput.value = "";
    row.innerHTML = "";
    QUICK_REACTIONS.forEach(em => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "picker-item";
        btn.innerText = em;
        btn.onclick = () => {
            if (reactionTargetMsgId) {
                window.toggleMessageReaction(reactionTargetMsgId, em);
            }
            window.closeReactionModal();
        };
        row.appendChild(btn);
    });

    modal.style.display = "flex";
};

window.closeReactionModal = function() {
    document.getElementById("reaction-modal").style.display = "none";
    reactionTargetMsgId = null;
};

window.applyCustomReaction = function() {
    const val = (document.getElementById("custom-reaction-input")?.value || "").trim();
    if (!val || !reactionTargetMsgId) return;
    window.toggleMessageReaction(reactionTargetMsgId, val);
    window.closeReactionModal();
};

window.openForwardModal = function(msgId) {
    forwardTargetMsgId = msgId;
    const modal = document.getElementById("forward-modal");
    const select = document.getElementById("forward-room-select");
    if (!modal || !select) return;

    select.innerHTML = "";
    window.activeRooms.forEach(r => {
        if (r.id === window.currentRoomId) return;
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.innerText = r.name;
        select.appendChild(opt);
    });

    if (select.options.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.innerText = "No other chats available";
        select.appendChild(opt);
    }

    modal.style.display = "flex";
};

window.closeForwardModal = function() {
    document.getElementById("forward-modal").style.display = "none";
    forwardTargetMsgId = null;
};

window.confirmForwardMessage = function() {
    const destRoomId = document.getElementById("forward-room-select")?.value;
    if (!destRoomId || !forwardTargetMsgId) return;

    const msgs = window.roomMessages[window.currentRoomId] || [];
    const original = msgs.find(m => m.id === forwardTargetMsgId);
    if (!original) return;

    const now = new Date();
    const timeStr = `${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${now.toLocaleDateString()}`;
    const fwdText = original.text ? `[Forwarded] ${original.text}` : "[Forwarded Attachment]";

    recordAndRenderMessage(destRoomId, {
        authorName: window.currentUser?.name || "You",
        authorPfp: window.currentUser?.pfp || "https://api.dicebear.com/7.x/bottts/svg?seed=default",
        text: fwdText,
        gif: original.gif,
        imageData: original.imageData,
        fileName: original.fileName,
        fileMime: original.fileMime,
        fileUrl: original.fileUrl,
        codeText: original.codeText,
        fileSizeLabel: original.fileSizeLabel,
        time: timeStr
    }, true);

    if (drone) {
        drone.publish({
            room: destRoomId,
            message: {
                senderName: window.currentUser?.name || "You",
                text: fwdText,
                gif: original.gif,
                time: timeStr
            }
        });
    }

    window.closeForwardModal();
    window.showCustomDialog("Forwarded", "Message forwarded to selected chat.");
};

// ================= PINNED MESSAGES MODAL =================
window.openPinnedMessagesModal = function() {
    const modal = document.getElementById("pinned-messages-modal");
    const listEl = document.getElementById("pinned-messages-list");
    if (!modal || !listEl) return;

    const msgs = window.roomMessages[window.currentRoomId] || [];
    const pinned = msgs.filter(m => m.pinned);

    if (pinned.length === 0) {
        listEl.innerHTML = `<div class="empty-state-center" style="min-height:140px;">Empty pin — no messages pinned in this chat yet.</div>`;
    } else {
        listEl.innerHTML = pinned.map(p => `
            <div class="pinned-item-card">
                <div style="font-weight:700; margin-bottom:4px;">@${escapeHTML(p.authorName)} • <span style="font-size:11px; color:var(--text-muted);">${escapeHTML(p.time)}</span></div>
                <div>${escapeHTML(p.text || p.fileName || (p.gif ? "[GIF]" : "[Attachment]"))}</div>
            </div>
        `).join("");
    }
    modal.style.display = "flex";
};

window.closePinnedMessagesModal = function() {
    document.getElementById("pinned-messages-modal").style.display = "none";
};

// ================= USER PROFILE & OWN PROFILE CUSTOMIZER =================
window.openUserProfileModal = function(username) {
    const cleanName = (username || "").replace(/^@/, "");
    if (!cleanName) return;
    if (window.currentUser && normalizeHandle(cleanName) === normalizeHandle(window.currentUser.name)) {
        window.openOwnProfileModal();
        return;
    }

    activeProfileUsername = cleanName;
    const friend = window.friendsList.find(f => normalizeHandle(f.name) === normalizeHandle(cleanName));
    const info = friend || window.knownUsers[normalizeHandle(cleanName)] || null;
    const modal = document.getElementById("user-profile-modal");
    if (!modal) return;

    const bannerEl = document.getElementById("view-user-banner");
    const pfpEl = document.getElementById("view-user-pfp");
    const statusEl = document.getElementById("view-user-status-badge");
    const userEl = document.getElementById("view-user-username");
    const bioEl = document.getElementById("view-user-bio");
    const sinceEl = document.getElementById("view-user-since");
    const addBtn = document.getElementById("view-user-add-friend-btn");

    const pfp = info?.pfp || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(cleanName)}`;
    bannerEl.style.backgroundColor = info?.bannerColor || "var(--primary)";
    bannerEl.style.backgroundImage = info?.bannerUrl ? `url('${friend.bannerUrl.replace(/'/g, "%27")}')` : "";
    pfpEl.src = pfp;
    statusEl.innerText = info?.status || "Online";
    userEl.innerText = `@${cleanName} ${info?.tag || ""}`;
    bioEl.innerText = info?.bio || "HubPipe member.";
    let tagEl = document.getElementById("view-user-tag");
    if (!tagEl) { tagEl = document.createElement("div"); tagEl.id = "view-user-tag"; userEl.insertAdjacentElement("afterend", tagEl); }
    tagEl.innerHTML = "";
    if (info?.tagText && info?.tagRoom) {
        const room = info.tagRoom;
        loadGroupMeta(room).then(m => {
            if (normalizeHandle(activeProfileUsername) !== normalizeHandle(cleanName)) return;
            tagEl.innerHTML = `<span class="msg-tag" title="Group tag">${m.tag?.icon ? `<img src="${m.tag.icon}" style="width:16px;height:16px;border-radius:4px;vertical-align:middle;margin-right:4px;">` : ""}${escapeHTML(info.tagText)}</span>`;
        });
    }
    let sgEl = document.getElementById("view-user-shared-groups");
    if (!sgEl) { sgEl = document.createElement("div"); sgEl.id = "view-user-shared-groups"; sgEl.style.cssText = "font-size:12px;margin-top:10px;opacity:.85;"; bioEl.insertAdjacentElement("afterend", sgEl); }
    window.requestSharedGroups(cleanName);
    sinceEl.innerText = `Member since: ${info?.memberSince || "Nov 2026"}`;
    if (addBtn) {
        addBtn.style.display = friend ? "none" : "inline-flex";
    }

    let blk = document.getElementById("view-user-block-btn");
    if (!blk && addBtn) {
        blk = document.createElement("button");
        blk.type = "button"; blk.id = "view-user-block-btn"; blk.className = "secondary-btn";
        addBtn.parentNode.appendChild(blk);
    }
    if (blk) {
        blk.innerText = isBlocked(cleanName) ? "Unblock" : "Block";
        blk.onclick = () => window.toggleBlockUser(cleanName);
    }
    modal.style.display = "flex";
};

window.toggleBlockUser = function(name) {
    const h = normalizeHandle(name);
    let list = getBlocked();
    if (list.includes(h)) list = list.filter(x => x !== h);
    else {
        list.push(h);
        window.friendsList = window.friendsList.filter(f => normalizeHandle(f.name) !== h);
        window.incomingFriendRequests = window.incomingFriendRequests.filter(f => normalizeHandle(f.name) !== h);
    }
    localStorage.setItem(getAccountStorageKey("blocked"), JSON.stringify(list));
    saveAccountState();
    window.renderHubState();
    window.closeUserProfileModal();
    window.showCustomDialog(list.includes(h) ? "User blocked" : "User unblocked", list.includes(h) ? `@${name} can no longer message you or send friend requests.` : `@${name} was unblocked.`);
};

window.closeUserProfileModal = function() {
    document.getElementById("user-profile-modal").style.display = "none";
    activeProfileUsername = null;
};

window.addFriendFromProfile = function() {
    if (!activeProfileUsername) return;
    const candidate = {
        name: activeProfileUsername,
        tag: "#" + Math.floor(1000 + Math.random() * 9000),
        pfp: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(activeProfileUsername)}`,
        status: "Online",
        bio: "HubPipe friend",
        memberSince: new Date().toLocaleDateString()
    };
    window.closeUserProfileModal();
    sendFriendRequestToUser(candidate);
};

window.reportUserFromProfile = function() {
    const target = activeProfileUsername ? `@${activeProfileUsername}` : "";
    window.closeUserProfileModal();
    window.openReportForm(target);
};

window.openOwnProfileModal = function() {
    if (!window.currentUser) return;
    document.getElementById("own-status-select").value = window.currentUser.status || "Online";
    document.getElementById("own-profile-username").value = window.currentUser.name || "";
    document.getElementById("own-name-style").value = window.currentUser.nameStyle || "normal";
    document.getElementById("own-profile-bio").value = window.currentUser.bio || "";
    document.getElementById("own-banner-color").value = window.currentUser.bannerColor || "#ff6600";
    document.getElementById("own-banner-url").value = window.currentUser.bannerUrl || "";

    const prev = document.getElementById("own-banner-preview");
    prev.style.backgroundColor = window.currentUser.bannerColor || "#ff6600";
    prev.style.backgroundImage = window.currentUser.bannerUrl ? `url('${window.currentUser.bannerUrl.replace(/'/g, "%27")}')` : "";

    const gp = document.getElementById("own-groups-privacy");
    if (gp) gp.value = localStorage.getItem(getAccountStorageKey("groups-privacy")) || "friends";
    document.getElementById("own-profile-modal").style.display = "flex";
};

window.closeOwnProfileModal = function() {
    document.getElementById("own-profile-modal").style.display = "none";
};

window.handleOwnBannerFileUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const urlInput = document.getElementById("own-banner-url");
        urlInput.value = e.target.result;
        document.getElementById("own-banner-preview").style.backgroundImage = `url('${e.target.result.replace(/'/g, "%27")}')`;
    };
    reader.readAsDataURL(file);
    event.target.value = "";
};

window.saveOwnProfileCustomization = function() {
    if (!window.currentUser) return;
    const oldName = window.currentUser.name;
    const newName = (document.getElementById("own-profile-username").value || "").trim().replace(/^@/, "");
    if (newName && normalizeHandle(newName) !== normalizeHandle(oldName)) {
        const idx = window.savedAccounts.findIndex(a => normalizeHandle(a.name) === normalizeHandle(oldName));
        if (idx !== -1) {
            window.savedAccounts[idx].name = newName;
            localStorage.setItem("hubpipe_saved_accounts", JSON.stringify(window.savedAccounts));
        }
        window.currentUser.name = newName;
    }

    window.currentUser.status = document.getElementById("own-status-select").value;
    window.currentUser.nameStyle = document.getElementById("own-name-style").value;
    window.currentUser.bio = document.getElementById("own-profile-bio").value.trim();
    window.currentUser.bannerColor = document.getElementById("own-banner-color").value;
    window.currentUser.bannerUrl = document.getElementById("own-banner-url").value.trim();

    syncHeaderAndFooterProfile();
    syncOwnAvatarInPastMessages(window.currentUser.name, window.currentUser.pfp);
    registerSavedAccount(window.currentUser);
    afterProfileChange(oldName);
    window.closeOwnProfileModal();
    window.showCustomDialog("Settings applied!", "Your profile customization has been saved.");
};

// ================= MODALS: GROUP, FRIEND REQUEST, SETTINGS =================
function sendFriendRequestToUser(candidate) {
    const targetHandle = normalizeHandle(candidate.name);
    const requesterPayload = {
        name: window.currentUser.name,
        tag: window.currentUser.tag,
        pfp: window.currentUser.pfp,
        status: window.currentUser.status || "Online",
        bio: window.currentUser.bio || "",
        memberSince: window.currentUser.memberSince || new Date().toLocaleDateString()
    };

    const targetReqKey = `hubpipe_${targetHandle}_requests`;
    const existingReqs = JSON.parse(localStorage.getItem(targetReqKey) || "[]");
    if (!existingReqs.some(r => normalizeHandle(r.name) === normalizeHandle(requesterPayload.name))) {
        existingReqs.push(requesterPayload);
        localStorage.setItem(targetReqKey, JSON.stringify(existingReqs));
    }

    if (socialDroneRoom && drone) {
        drone.publish({
            room: SOCIAL_SYNC_ROOM,
            message: {
                type: "friend-request",
                to: candidate.name,
                from: requesterPayload
            }
        });
    }

    if (normalizeHandle(window.currentUser.name) === targetHandle) {
        window.incomingFriendRequests = existingReqs;
        saveAccountState();
        window.renderHubState();
    } else {
        window.showCustomDialog("Friend Request Sent", `Friend request sent to @${candidate.name}. They can accept or reject it on their Hub.`);
    }
}

window.openCreateModal = function(tab) {
    document.getElementById("create-modal").style.display = "flex";
    window.switchModalTab(tab);
};

window.closeModal = function() {
    document.getElementById("create-modal").style.display = "none";
    document.getElementById("modal-input").value = "";
    document.getElementById("modal-desc-input").value = "";
    const iconInput = document.getElementById("group-banner-input");
    const bannerInput = document.getElementById("group-header-banner-input");
    if (iconInput) iconInput.value = "";
    if (bannerInput) bannerInput.value = "";
    pendingGroupIconDataUrl = null;
    pendingGroupBannerDataUrl = null;
};

window.switchModalTab = function(tab) {
    window.currentModalTab = tab;
    document.getElementById("modal-tab-group").classList.toggle("active", tab === "group");
    document.getElementById("modal-tab-dm").classList.toggle("active", tab === "dm");

    const descInput = document.getElementById("modal-desc-input");
    const bannerWrap = document.getElementById("group-banner-upload-wrap");

    if (tab === "dm") {
        document.getElementById("modal-heading").innerText = "Add Friend +";
        document.getElementById("modal-input").placeholder = "Enter friend username (e.g. Tommy456)";
        descInput.style.display = "none";
        if (bannerWrap) bannerWrap.style.display = "none";
    } else {
        document.getElementById("modal-heading").innerText = "Create Group +";
        document.getElementById("modal-input").placeholder = "Group Chat Name";
        descInput.style.display = "block";
        if (bannerWrap) bannerWrap.style.display = "block";
    }
};

window.handleGroupBannerUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) { pendingGroupIconDataUrl = e.target.result; };
    reader.readAsDataURL(file);
};

window.handleGroupHeaderBannerUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) { pendingGroupBannerDataUrl = e.target.result; };
    reader.readAsDataURL(file);
};

window.createNewChat = function() {
    const inputVal = document.getElementById("modal-input").value.trim().replace(/^@/, "");
    const descVal = document.getElementById("modal-desc-input").value.trim();
    const visibility = document.getElementById("group-visibility-select")?.value || "public";
    if (!inputVal) return;

    if (window.currentModalTab === "dm") {
        pendingFriendCandidate = {
            name: inputVal,
            tag: "#" + Math.floor(1000 + Math.random() * 9000),
            pfp: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(inputVal)}`,
            status: "Online",
            bio: "HubPipe friend",
            memberSince: new Date().toLocaleDateString()
        };
        window.closeModal();
        sendFriendRequestToUser(pendingFriendCandidate);
        pendingFriendCandidate = null;
        return;
    }

    const roomId = `observable-group-${inputVal.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}`;
    const newGroupObj = {
        id: roomId,
        name: inputVal,
        desc: descVal || "Hello this is a Group Chat Description!",
        ownerName: window.currentUser?.name,
        icon: pendingGroupIconDataUrl || null,
        banner: pendingGroupBannerDataUrl || null,
        visibility,
        type: "group",
        unreadCount: 0
    };

    window.activeRooms.unshift(newGroupObj);
    if (visibility === "public") {
        window.discoverableGroups.unshift(newGroupObj);
        if (isCloudUid(window.currentUser?.uid)) setDoc(doc(db, "discoverGroups", String(newGroupObj.id)), JSON.parse(JSON.stringify(newGroupObj))).catch(e => console.warn("Discover save failed:", e));
        if (discoverDroneRoom && drone) {
            drone.publish({
                room: DISCOVER_SYNC_ROOM,
                message: { type: "discover-group", group: newGroupObj }
            });
        }
    }
    saveAccountState();

    window.closeModal();
    window.renderDiscoverCards();
    window.switchRoom(roomId);
};

window.respondToFriendRequestPrompt = function(accepted) {
    document.getElementById("friend-request-prompt-modal").style.display = "none";
    if (accepted && pendingFriendCandidate) {
        const exists = window.friendsList.some(f => normalizeHandle(f.name) === normalizeHandle(pendingFriendCandidate.name));
        if (!exists) {
            window.friendsList.push(pendingFriendCandidate);
            saveAccountState();
            window.renderHubState();
        }
    }
    pendingFriendCandidate = null;
};

window.openProfileModal = function() {
    document.getElementById("profile-modal").style.display = "flex";
};

window.closeProfileModal = function() {
    document.getElementById("profile-modal").style.display = "none";
};

window.switchSettingsCategory = function(categoryName, btnEl) {
    document.querySelectorAll(".settings-cat-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".settings-cat-panel").forEach(p => p.classList.remove("active"));
    if (btnEl) btnEl.classList.add("active");
    const targetPanel = document.getElementById("settings-cat-" + categoryName);
    if (targetPanel) targetPanel.classList.add("active");
};

window.handleCustomAvatarUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        document.getElementById("profile-pfp-preview").src = e.target.result;
    };
    reader.readAsDataURL(file);
};

window.saveProfileChanges = function() {
    const newName = document.getElementById("profile-username-input").value.trim().replace(/^@/, "");
    const newPfp = document.getElementById("profile-pfp-preview").src;

    if (newName && window.currentUser) {
        const oldName = window.currentUser.name;
        if (normalizeHandle(newName) !== normalizeHandle(oldName)) {
            const idx = window.savedAccounts.findIndex(a => normalizeHandle(a.name) === normalizeHandle(oldName));
            if (idx !== -1) {
                window.savedAccounts[idx].name = newName;
                localStorage.setItem("hubpipe_saved_accounts", JSON.stringify(window.savedAccounts));
            }
        }
        window.currentUser.name = newName;
        window.currentUser.pfp = newPfp;
        syncHeaderAndFooterProfile();
        syncOwnAvatarInPastMessages(newName, newPfp);
        registerSavedAccount(window.currentUser);
        if (!newPfp.startsWith("data:") && auth.currentUser) {
            updateProfile(auth.currentUser, { displayName: newName, photoURL: newPfp }).catch(() => {});
        }
        afterProfileChange(oldName);
    }

    const kb = {
        sidebar: document.getElementById("keybind-sidebar-input")?.value || "Ctrl+B",
        settings: document.getElementById("keybind-settings-input")?.value || "Ctrl+,",
        hub: document.getElementById("keybind-hub-input")?.value || "Ctrl+H",
        discover: document.getElementById("keybind-discover-input")?.value || "Ctrl+D"
    };
    localStorage.setItem(getAccountStorageKey("keybinds"), JSON.stringify(kb));

    const lang = document.getElementById("app-language-select")?.value || "en";
    localStorage.setItem(getAccountStorageKey("lang"), lang);
    window.applyLanguageSelection(lang, false);

    const accent = document.getElementById("theme-accent-picker").value;
    const sidebar = document.getElementById("theme-sidebar-picker").value;
    const hubBg = document.getElementById("theme-bg-picker").value;
    const currentMode = document.documentElement.getAttribute("data-theme") || "dark";
    applyThemeColors(accent, sidebar, hubBg, currentMode);
    localStorage.setItem(getAccountStorageKey("theme"), JSON.stringify({ accent, sidebar, hubBg, mode: currentMode }));
    saveAccountState();

    window.closeProfileModal();
    window.showCustomDialog("Settings applied!", "Your settings have been saved.");
};

window.logOutApp = function() {
    if (window.currentUser) saveAccountState();
    localStorage.removeItem("hubpipe_last_active_user");
    signOut(auth).catch(() => {}).finally(() => {
        window.currentUser = null;
        window.activeRooms = [];
        window.friendsList = [];
        window.incomingFriendRequests = [];
        window.roomMessages = {};
        document.getElementById("chat-screen").classList.remove("active");
        document.getElementById("profile-modal").style.display = "none";
        window.openAuthScreen("login");
    });
};

window.deleteAccountApp = function() {
    if (confirm("Are you absolutely sure you want to delete your HubPipe Account? This cannot be undone.")) {
        if (auth.currentUser) {
            deleteUser(auth.currentUser).then(() => {
                localStorage.clear();
                window.showCustomDialog("Account Deleted", "Account completely deleted.");
                location.reload();
            }).catch(err => window.showCustomDialog("Error", "Please re-authenticate before deleting your account: " + err.message));
        }
    }
};

// ================= THEMES, LIGHT/DARK MODE, WALLPAPER, KEYBINDS, LANGUAGE & DND =================
function updateLightDarkButtonLabel(mode) {
    const btn = document.getElementById("light-dark-toggle-btn");
    if (!btn) return;
    btn.innerText = mode === "light" ? "🌙 Dark Mode" : "☀️ Light Mode";
}

window.toggleLightDarkMode = function() {
    const currentMode = document.documentElement.getAttribute("data-theme") || "dark";
    if (currentMode === "dark") {
        window.applyThemePreset("#ff6600", "#ffffff", "#f3f4f6", "light");
    } else {
        window.applyThemePreset("#ff6600", "#000000", "#1c1c1c", "dark");
    }
};

function applyThemeColors(accent, sidebar, hubBg, mode = "dark") {
    document.documentElement.setAttribute("data-theme", mode);
    updateLightDarkButtonLabel(mode);
    const isGrad = typeof accent === "string" && accent.includes("gradient");
    const solid = isGrad ? ((accent.match(/#[0-9a-fA-F]{3,8}/) || ["#ff6600"])[0]) : accent;
    document.documentElement.style.setProperty("--primary", solid);
    document.documentElement.style.setProperty("--primary-hover", solid);
    document.documentElement.style.setProperty("--primary-gradient", isGrad ? accent : "none");
    document.documentElement.style.setProperty("--bg-sidebar", sidebar);
    document.documentElement.style.setProperty("--bg-hub", hubBg);

    const accentPicker = document.getElementById("theme-accent-picker");
    const sidebarPicker = document.getElementById("theme-sidebar-picker");
    const bgPicker = document.getElementById("theme-bg-picker");
    if (accentPicker && accent && accent.startsWith("#")) accentPicker.value = accent;
    if (sidebarPicker && sidebar && sidebar.startsWith("#")) sidebarPicker.value = sidebar;
    if (bgPicker && hubBg && hubBg.startsWith("#")) bgPicker.value = hubBg;
}

window.applyThemePreset = function(accent, sidebar, hubBg, mode = "dark") {
    applyThemeColors(accent, sidebar, hubBg, mode);
    pushCloudState();
    localStorage.setItem(getAccountStorageKey("theme"), JSON.stringify({ accent, sidebar, hubBg, mode }));
};

window.applyGradientTheme = function(gradientCss, sidebar, hubBg) {
    applyThemeColors(gradientCss, sidebar, hubBg, "dark");
    localStorage.setItem(getAccountStorageKey("theme"), JSON.stringify({ accent: gradientCss, sidebar, hubBg, mode: "dark" }));
    pushCloudState();
};

window.previewCustomTheme = function() {
    const accent = document.getElementById("theme-accent-picker").value;
    const sidebar = document.getElementById("theme-sidebar-picker").value;
    const hubBg = document.getElementById("theme-bg-picker").value;
    const isLight = parseInt(hubBg.replace("#", ""), 16) > 0x888888;
    applyThemeColors(accent, sidebar, hubBg, isLight ? "light" : "dark");
};

window.resetDefaultTheme = function() {
    window.applyThemePreset("#ff6600", "#000000", "#1c1c1c", "dark");
    localStorage.removeItem(getAccountStorageKey("wallpaper"));
    const centerPane = document.querySelector(".center-pane");
    if (centerPane) centerPane.style.backgroundImage = "";
    window.showCustomDialog("Settings applied!", "Theme and wallpaper reset to default.");
};

function setHubWallpaper(url) {
    const centerPane = document.querySelector(".center-pane");
    if (centerPane) {
        centerPane.style.backgroundImage = `url('${url.replace(/'/g, "%27")}')`;
        centerPane.style.backgroundSize = "cover";
        centerPane.style.backgroundPosition = "center";
    }
}

window.applyCustomWallpaper = function() {
    const url = document.getElementById("wallpaper-url-input").value.trim();
    if (!url) return;
    setHubWallpaper(url);
    localStorage.setItem(getAccountStorageKey("wallpaper"), url);
    window.showCustomDialog("Settings applied!", "Custom wallpaper applied!");
};

window.handleWallpaperUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const dataUrl = e.target.result;
        setHubWallpaper(dataUrl);
        try { localStorage.setItem(getAccountStorageKey("wallpaper"), dataUrl); } catch (err) {}
        window.showCustomDialog("Settings applied!", "Uploaded wallpaper applied!");
    };
    reader.readAsDataURL(file);
    event.target.value = "";
};

window.applyLanguageSelection = function(langCode, showDialog = true) {
    const dict = TRANSLATIONS[langCode] || TRANSLATIONS.en;
    document.documentElement.lang = langCode;
    document.documentElement.dir = langCode === "ar" ? "rtl" : "ltr";

    const hubHeading = document.querySelector(".hub-main-heading");
    const friendsHeading = document.querySelector(".hub-sub-heading");
    const addFriendBtn = document.querySelector(".add-friend-wide-pill");
    const actionBtns = document.querySelectorAll(".get-started-row .green-action-btn");
    const settingsHeader = document.querySelector("#profile-modal .settings-modal-header h3");

    if (hubHeading) hubHeading.innerText = dict.hub;
    if (friendsHeading) friendsHeading.innerText = dict.friends;
    if (addFriendBtn) addFriendBtn.innerText = dict.addFriend;
    if (actionBtns[0]) actionBtns[0].innerText = dict.joinOrCreate;
    if (actionBtns[1]) actionBtns[1].innerText = dict.discover;
    if (settingsHeader) settingsHeader.innerText = dict.settings;

    if (window.currentUser) {
        localStorage.setItem(getAccountStorageKey("lang"), langCode);
    }
    if (showDialog) {
        window.showCustomDialog("Language Updated", `App language set to ${langCode.toUpperCase()}.`);
    }
};

const EXTRA_SHORTCUTS = [
    { id: "focus", label: "Focus message box", def: "Ctrl+/", run: () => document.getElementById("message-input")?.focus() },
    { id: "emoji", label: "Open emoji picker", def: "Ctrl+E", run: () => window.togglePicker("emoji") },
    { id: "gif", label: "Open GIF picker", def: "Ctrl+G", run: () => window.togglePicker("gif") },
    { id: "list", label: "Show shortcut list", def: "Ctrl+K", run: () => window.openShortcutList() }
];
const DEFAULT_CORE = { "keybind-sidebar-input": "Ctrl+B", "keybind-settings-input": "Ctrl+,", "keybind-hub-input": "Ctrl+H", "keybind-discover-input": "Ctrl+D" };
function getExtraBinds() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(getAccountStorageKey("keybinds-extra")) || "{}"); } catch (e) {}
    return EXTRA_SHORTCUTS.map(x => ({ ...x, combo: saved[x.id] || x.def }));
}
function comboFromEvent(e) {
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
    const p = [];
    if (e.ctrlKey || e.metaKey) p.push("Ctrl");
    if (e.altKey) p.push("Alt");
    if (e.shiftKey) p.push("Shift");
    p.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
    return p.join("+");
}
window.openShortcutList = function() {
    const core = [["Toggle left sidebar", "keybind-sidebar-input"], ["Open settings", "keybind-settings-input"], ["Go to Hub home", "keybind-hub-input"], ["Toggle Discover", "keybind-discover-input"]]
        .map(([l, id]) => [l, document.getElementById(id)?.value || DEFAULT_CORE[id]]);
    const rows = [...core, ...getExtraBinds().map(x => [x.label, x.combo])];
    window.showCustomDialog("Keyboard shortcuts", rows.map(([l, c]) => `${c}   —   ${l}`).join("\n") + "\n\nEdit them in Settings → Keybinds.");
};
function setupShortcutsUI() {
    const panel = document.getElementById("settings-cat-keybinds");
    if (!panel || panel.dataset.ready) return;
    panel.dataset.ready = "1";
    const lbl = 'font-size:12px; color:#aaaaaa; display:block; margin-bottom:6px;';
    getExtraBinds().forEach(x => {
        panel.insertAdjacentHTML("beforeend", `<label style="${lbl}">${x.label} Keybind</label><input type="text" id="keybind-extra-${x.id}" value="${x.combo}">`);
    });
    panel.insertAdjacentHTML("afterbegin", '<p style="font-size:12px;opacity:.7;margin:0 0 10px;">Click a box and press the new key combination to change it. Press Esc to cancel, Backspace to reset to default.</p>');
    panel.insertAdjacentHTML("beforeend", '<div style="display:flex;gap:8px;margin-top:8px;"><button type="button" class="secondary-btn" onclick="openShortcutList()">View all shortcuts</button><button type="button" class="secondary-btn" onclick="resetAllShortcuts()">Reset to defaults</button></div>');
    panel.querySelectorAll("input[id^='keybind-']").forEach(inp => {
        inp.readOnly = true;
        inp.addEventListener("keydown", (e) => {
            e.preventDefault(); e.stopPropagation();
            if (e.key === "Escape") { inp.blur(); return; }
            if (e.key === "Backspace") {
                inp.value = DEFAULT_CORE[inp.id] || EXTRA_SHORTCUTS.find(x => "keybind-extra-" + x.id === inp.id)?.def || inp.value;
            } else {
                const c = comboFromEvent(e);
                if (!c) return;
                const clash = [...panel.querySelectorAll("input[id^='keybind-']")].find(o => o !== inp && o.value.toLowerCase() === c.toLowerCase());
                if (clash) { window.showCustomDialog("Shortcut in use", `${c} is already assigned. Pick another combination.`); return; }
                inp.value = c;
            }
            if (inp.id.startsWith("keybind-extra-")) {
                const saved = {};
                EXTRA_SHORTCUTS.forEach(x => { saved[x.id] = document.getElementById("keybind-extra-" + x.id).value; });
                localStorage.setItem(getAccountStorageKey("keybinds-extra"), JSON.stringify(saved));
            }
            inp.blur();
        });
    });
}
window.resetAllShortcuts = function() {
    Object.entries(DEFAULT_CORE).forEach(([id, v]) => { const el = document.getElementById(id); if (el) el.value = v; });
    EXTRA_SHORTCUTS.forEach(x => { const el = document.getElementById("keybind-extra-" + x.id); if (el) el.value = x.def; });
    localStorage.removeItem(getAccountStorageKey("keybinds-extra"));
    window.showCustomDialog("Shortcuts reset", "Core shortcuts return to default after you press Save in settings.");
};
document.addEventListener("keydown", (e) => {
    if (e.target?.id?.startsWith("keybind-")) return;
    if (!window.currentUser) return;
    getExtraBinds().forEach(x => { if (matchesKeybind(e, x.combo)) { e.preventDefault(); x.run(); } });
});

function matchesKeybind(event, comboStr) {
    if (!comboStr) return false;
    const parts = comboStr.toLowerCase().split("+").map(s => s.trim());
    const needsCtrl = parts.includes("ctrl") || parts.includes("control");
    const needsShift = parts.includes("shift");
    const needsAlt = parts.includes("alt");
    const keyPart = parts.find(p => !["ctrl", "control", "shift", "alt"].includes(p));
    if (!keyPart) return false;
    return (
        (event.ctrlKey || event.metaKey) === needsCtrl &&
        event.shiftKey === needsShift &&
        event.altKey === needsAlt &&
        event.key.toLowerCase() === keyPart.toLowerCase()
    );
}

document.addEventListener("keydown", (e) => {
    if (!document.getElementById("chat-screen")?.classList.contains("active")) return;
    const sidebarBind = document.getElementById("keybind-sidebar-input")?.value || "Ctrl+B";
    const settingsBind = document.getElementById("keybind-settings-input")?.value || "Ctrl+,";
    const hubBind = document.getElementById("keybind-hub-input")?.value || "Ctrl+H";
    const discoverBind = document.getElementById("keybind-discover-input")?.value || "Ctrl+D";

    if (matchesKeybind(e, sidebarBind)) {
        e.preventDefault();
        window.toggleLeftSidebar();
    } else if (matchesKeybind(e, settingsBind)) {
        e.preventDefault();
        window.openProfileModal();
    } else if (matchesKeybind(e, hubBind)) {
        e.preventDefault();
        window.openHubView();
    } else if (matchesKeybind(e, discoverBind)) {
        e.preventDefault();
        window.toggleDiscoverView();
    }
});

window.handleNotificationAudioImport = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        customNotifAudioUrl = e.target.result;
        try { localStorage.setItem("hubpipe_custom_notif_audio", customNotifAudioUrl); } catch (err) {}
        window.showCustomDialog("Notification Audio", `Imported "${file.name}" for notifications.`);
    };
    reader.readAsDataURL(file);
    event.target.value = "";
};

function playNotificationSound() {
    if (window.currentUser?.status === "Do Not Disturb") return;
    const enabled = document.getElementById("notif-sound-enabled")?.checked !== false;
    if (!enabled) return;
    if (customNotifAudioUrl) {
        const audio = new Audio(customNotifAudioUrl);
        audio.play().catch(() => {});
        return;
    }
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = 660;
        gain.gain.value = 0.06;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.14);
    } catch (e) {}
}

window.requestMediaPermission = async function(kind, checkbox) {
    if (!checkbox.checked) return;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: kind === "audio",
            video: kind === "video"
        });
        stream.getTracks().forEach(t => t.stop());
        window.showCustomDialog("Permission Granted", `${kind === "audio" ? "Microphone" : "Camera"} access enabled.`);
    } catch (err) {
        checkbox.checked = false;
        window.showCustomDialog("Permission Denied", `Could not access ${kind === "audio" ? "microphone" : "camera"}.`);
    }
};

window.toggleNotificationsPreference = function(checkbox) {
    if (checkbox.checked) {
        if (!("Notification" in window)) {
            checkbox.checked = false;
            return;
        }
        Notification.requestPermission().then(permission => {
            window.notificationsEnabled = permission === "granted";
            checkbox.checked = window.notificationsEnabled;
            localStorage.setItem(getAccountStorageKey("notifs"), String(window.notificationsEnabled));
        });
    } else {
        window.notificationsEnabled = false;
        localStorage.setItem(getAccountStorageKey("notifs"), "false");
    }
};

function triggerIncomingNotification(senderName, messageText) {
    playNotificationSound();
    if (
        window.currentUser?.status !== "Do Not Disturb" &&
        window.notificationsEnabled &&
        "Notification" in window &&
        Notification.permission === "granted" &&
        document.hidden
    ) {
        new Notification(`New message from @${senderName}`, {
            body: messageText,
            icon: "Assets/Images/logo-orange.png"
        });
    }
}

// ================= RIGHT-CLICK CONTEXT MENUS =================
function positionContextMenu(menuEl, pageX, pageY) {
    menuEl.style.display = "block";
    const maxLeft = window.innerWidth - menuEl.offsetWidth - 12;
    const maxTop = window.innerHeight - menuEl.offsetHeight - 12;
    menuEl.style.left = `${Math.max(8, Math.min(pageX, maxLeft))}px`;
    menuEl.style.top = `${Math.max(8, Math.min(pageY, maxTop))}px`;
}

document.addEventListener("contextmenu", (e) => {
    const msgRow = e.target.closest(".message-item-row");
    const serverRow = e.target.closest(".group-card-row");
    const friendRow = e.target.closest(".friend-list-row, .top-friend-chip");

    const msgMenu = document.getElementById("message-context-menu");
    const friendMenu = document.getElementById("friend-context-menu");
    const serverMenu = document.getElementById("server-context-menu");

    if (friendMenu) friendMenu.style.display = "none";
    if (serverMenu) serverMenu.style.display = "none";
    if (msgMenu) msgMenu.style.display = "none";

    if (msgRow && msgMenu) {
        e.preventDefault();
        const msgId = msgRow.dataset.msgId;
        const msgs = window.roomMessages[window.currentRoomId] || [];
        activeContextMessage = msgs.find(m => m.id === msgId) || null;
        const delBtn = document.getElementById("ctx-delete-message-btn");
        if (delBtn && activeContextMessage) {
            const isOwn = window.currentUser && normalizeHandle(activeContextMessage.authorName) === normalizeHandle(window.currentUser.name);
            delBtn.style.display = isOwn ? "block" : "none";
        }
        positionContextMenu(msgMenu, e.pageX, e.pageY);
    } else if (serverRow && serverMenu) {
        e.preventDefault();
        const roomId = serverRow.dataset.roomId;
        activeContextServer = window.activeRooms.find(r => r.id === roomId) || {
            id: roomId,
            name: serverRow.querySelector(".group-card-title")?.innerText || "Group Chat",
            desc: serverRow.querySelector(".group-card-desc")?.innerText || ""
        };
        const muteItem = serverMenu.querySelector('[onclick*="mute"]');
        if (muteItem) {
            muteItem.innerText = window.mutedServers.includes(activeContextServer.id) ? "Unmute Server" : "Mute Server";
        }
        positionContextMenu(serverMenu, e.pageX, e.pageY);
    } else if (friendRow && friendMenu) {
        e.preventDefault();
        activeContextFriend = friendRow.dataset.username || "Friend";
        positionContextMenu(friendMenu, e.pageX, e.pageY);
    }
});

document.addEventListener("click", (e) => {
    const friendMenu = document.getElementById("friend-context-menu");
    const serverMenu = document.getElementById("server-context-menu");
    const msgMenu = document.getElementById("message-context-menu");
    if (friendMenu && !e.target.closest("#friend-context-menu")) friendMenu.style.display = "none";
    if (serverMenu && !e.target.closest("#server-context-menu")) serverMenu.style.display = "none";
    if (msgMenu && !e.target.closest("#message-context-menu")) msgMenu.style.display = "none";
});

window.executeMessageContextAction = function(action) {
    const msgMenu = document.getElementById("message-context-menu");
    if (msgMenu) msgMenu.style.display = "none";
    if (!activeContextMessage) return;

    const msgs = window.roomMessages[window.currentRoomId] || [];
    const idx = msgs.findIndex(m => m.id === activeContextMessage.id);

    switch (action) {
        case "open": {
            window.openFilePreviewById(activeContextMessage.id);
            break;
        }
        case "reply": {
            window.setReplyTarget(activeContextMessage);
            break;
        }
        case "forward": {
            window.openForwardModal(activeContextMessage.id);
            break;
        }
        case "copy": {
            const copyVal = activeContextMessage.text || activeContextMessage.codeText || activeContextMessage.fileName || activeContextMessage.gif || "";
            if (copyVal && navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(copyVal).catch(() => {});
            }
            break;
        }
        case "react": {
            window.openReactionModal(activeContextMessage.id);
            break;
        }
        case "pin": {
            if (idx !== -1) {
                msgs[idx].pinned = !msgs[idx].pinned;
                saveAccountState();
                renderSavedRoomHistory(window.currentRoomId);
            }
            break;
        }
        case "delete": {
            if (idx !== -1) {
                const isOwn = window.currentUser && normalizeHandle(msgs[idx].authorName) === normalizeHandle(window.currentUser.name);
                if (!isOwn) {
                    window.showCustomDialog("Permission Denied", "You can only delete your own messages.");
                    break;
                }
                msgs.splice(idx, 1);
                saveAccountState();
                renderSavedRoomHistory(window.currentRoomId);
            }
            break;
        }
    }

    activeContextMessage = null;
};

window.executeContextAction = function(action) {
    const friendMenu = document.getElementById("friend-context-menu");
    if (friendMenu) friendMenu.style.display = "none";
    if (!activeContextFriend) return;

    const friendObj = window.friendsList.find(f => normalizeHandle(f.name) === normalizeHandle(activeContextFriend));

    switch (action) {
        case "profile":
            window.openUserProfileModal(activeContextFriend);
            break;
        case "call":
            if (friendObj) startDirectMessage(friendObj);
            window.startCallSession(`📞 Voice Call with @${activeContextFriend}`);
            break;
        case "videocall":
            if (friendObj) startDirectMessage(friendObj);
            window.startCallSession(`🎥 Video Call with @${activeContextFriend}`);
            break;
        case "stream":
            if (friendObj) startDirectMessage(friendObj);
            window.startCallSession(`🖥️ Screen Stream with @${activeContextFriend}`);
            break;
        case "report":
            window.openReportForm(`@${activeContextFriend}`);
            break;
        case "block":
            window.friendsList = window.friendsList.filter(f => normalizeHandle(f.name) !== normalizeHandle(activeContextFriend));
            saveAccountState();
            window.renderHubState();
            window.showCustomDialog("Blocked", `Blocked @${activeContextFriend}.`);
            break;
        case "nickname": {
            const nick = prompt(`Enter nickname for @${activeContextFriend}:`, friendObj?.nickname || "");
            if (nick !== null && friendObj) {
                friendObj.nickname = nick.trim();
                saveAccountState();
                window.renderHubState();
            }
            break;
        }
        case "pin": {
            if (friendObj) {
                window.friendsList = [friendObj, ...window.friendsList.filter(f => normalizeHandle(f.name) !== normalizeHandle(activeContextFriend))];
                saveAccountState();
                window.renderHubState();
            }
            break;
        }
        case "invite":
            window.showCustomDialog("Invited", `Invited @${activeContextFriend} to the active group chat.`);
            break;
        case "ignore":
            window.showCustomDialog("Ignored", `Ignored messages from @${activeContextFriend}.`);
            break;
        case "mute":
            window.showCustomDialog("Muted", `Muted notifications from @${activeContextFriend}.`);
            break;
    }

    activeContextFriend = null;
};

window.executeServerContextAction = function(action) {
    const serverMenu = document.getElementById("server-context-menu");
    if (serverMenu) serverMenu.style.display = "none";
    if (!activeContextServer) return;

    const target = activeContextServer;

    switch (action) {
        case "invite": {
            const inviteCode = target.id.replace(/^observable-group-/, "");
            const inviteLink = `${window.location.origin}${window.location.pathname}?invite=${encodeURIComponent(inviteCode)}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(inviteLink).catch(() => {});
            }
            window.showCustomDialog("Invite Link Copied", `Invite link for "${target.name}" copied to clipboard:\n${inviteLink}`);
            break;
        }
        case "add-channel":
            window.switchRoom(target.id);
            window.addGroupChannel();
            break;
        case "add-voice":
            window.switchRoom(target.id);
            window.addGroupVoiceChannel();
            break;
        case "mark-read": {
            const foundRoom = window.activeRooms.find(r => r.id === target.id);
            if (foundRoom) foundRoom.unreadCount = 0;
            saveAccountState();
            window.renderHubState();
            break;
        }
        case "mute": {
            const idx = window.mutedServers.indexOf(target.id);
            if (idx === -1) {
                window.mutedServers.push(target.id);
                window.showCustomDialog("Muted", `Muted "${target.name}".`);
            } else {
                window.mutedServers.splice(idx, 1);
                window.showCustomDialog("Unmuted", `Unmuted "${target.name}".`);
            }
            saveAccountState();
            break;
        }
        case "edit":
            window.switchRoom(target.id);
            window.openServerEditorModal();
            break;
        case "leave": {
            if (!confirm(`Leave "${target.name}"?`)) break;
            window.activeRooms = window.activeRooms.filter(r => r.id !== target.id);
            saveAccountState();
            if (window.currentRoomId === target.id) {
                window.openHubView();
            }
            window.renderHubState();
            break;
        }
    }

    activeContextServer = null;
};
