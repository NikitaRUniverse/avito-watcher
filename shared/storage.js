// Shared data model and helpers.
// Loaded in background, popup and options pages (Firefox provides `browser`).

const URGENCY = {
  URGENT:    { key: "urgent",    label: "Срочно",    emoji: "🚀" },
  CURIOUS:   { key: "curious",   label: "Любопытно", emoji: "💡" },
  NOT_URGENT: { key: "notUrgent", label: "Не срочно", emoji: "🐌" }
};

const SEARCHES_KEY = "searches";
const TELEGRAM_KEY = "telegram";
const REPORTED_KEY = "reportedItems";
const TELEGRAM_SENT_KEY = "telegramSentItems";
const ENABLED_KEY = "enabled";
const LAST_RELEASE_KEY = "lastReleaseCheck";
const DEFAULT_URL = "https://www.avito.ru/all/bytovaya_elektronika?cd=1&q=quest&s=104";
const LAST_ITEMS_CAP = 300;
const REPORTED_ITEMS_CAP = 2000;
const TELEGRAM_SENT_CAP = 2000;
const GITHUB_REPO = "NikitaRUniverse/avito-watcher";
const GITHUB_RELEASES_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const RELEASE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // every 12 hours

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function defaultSearch(overrides = {}) {
  return {
    id: uid(),
    name: "",
    enabled: true,
    url: DEFAULT_URL,
    interval: 2,
    // Randomize the actual check interval by this percentage around the base
    // interval, to avoid a rigid schedule that could look like automated
    // requests and get the IP blocked.
    jitter: { enabled: true, back: 30, forward: 30 },
    checkLimit: 5,
    thresholds: { low: 20000, high: 40000 },
    // Whether to auto-open the listing page on detection, by urgency.
    // one of: "none" | "urgent" | "urgentCurious" | "all"
    openMode: "none",
    // Per-search bot: when enabled, sends notifications via its own bot token.
    // It uses the same recipient chat IDs as the main Telegram settings.
    // skipMainBot: when enabled, suppresses the main bot for this search.
    ownBot: { enabled: false, botToken: "", skipMainBot: false },
    // Array of keywords/phrases; an item whose title contains any of them as a
    // whole word is ignored.
    excludeKeywords: [],
    // Array of keywords/phrases that must ALL be present in the title (as whole
    // words) for the item to be kept.
    requireKeywords: [],
    lastItems: [],
    ...overrides
  };
}

// Parse a comma-separated keyword/filter list. A phrase of several words is
// wrapped in quotes:  S, "Xbox Series S", цветной
function parseKeywordList(raw) {
  if (raw == null) return [];
  const matches = String(raw).match(/"[^"]*"|[^,]+/g) || [];
  return [
    ...new Set(
      matches
        .map(k => k.trim().replace(/^"|"$/g, ""))
        .filter(Boolean)
    )
  ];
}

function defaultTelegram() {
  return { enabled: false, botToken: "", chatIds: [] };
}

// Normalize chat IDs: accepts an array or a string (comma/whitespace/newline
// separated). Returns a deduplicated array of trimmed non-empty strings.
function normalizeChatIds(value) {
  if (value == null) return [];
  const arr = Array.isArray(value) ? value : String(value).split(/[\s,;\n]+/);
  return [...new Set(arr.map(v => String(v).trim()).filter(Boolean))];
}

async function getSearches() {
  const { [SEARCHES_KEY]: searches = [] } = await browser.storage.local.get(SEARCHES_KEY);
  return searches;
}

async function saveSearches(searches) {
  await browser.storage.local.set({ [SEARCHES_KEY]: searches });
}

async function getTelegram() {
  const { [TELEGRAM_KEY]: telegram = defaultTelegram() } = await browser.storage.local.get(TELEGRAM_KEY);
  return telegram;
}

async function saveTelegram(telegram) {
  await browser.storage.local.set({ [TELEGRAM_KEY]: telegram });
}

// Global master switch. Defaults to enabled.
async function getEnabled() {
  const { [ENABLED_KEY]: enabled = true } = await browser.storage.local.get(ENABLED_KEY);
  return enabled;
}

async function saveEnabled(enabled) {
  await browser.storage.local.set({ [ENABLED_KEY]: !!enabled });
}

// --- Release check ---------------------------------------------------------

// Returns the newest release tag ("v1.3.0") that is newer than the installed
// version, or null if up to date. Caches the result to avoid hammering GitHub.
async function getLatestRelease() {
  const now = Date.now();
  const last = await browser.storage.local.get(LAST_RELEASE_KEY);
  if (last && last[LAST_RELEASE_KEY] && now - last[LAST_RELEASE_KEY].ts < RELEASE_CHECK_INTERVAL_MS) {
    return last[LAST_RELEASE_KEY].tag || null;
  }
  try {
    const res = await fetch(GITHUB_RELEASES_URL);
    if (!res.ok) return null;
    const data = await res.json();
    const tag = data && data.tag_name ? data.tag_name : null;
    if (!tag) return null;
    await browser.storage.local.set({ [LAST_RELEASE_KEY]: { ts: now, tag } });
    return tag;
  } catch (e) {
    return null;
  }
}

// Returns true if the given GitHub release tag is newer than the current
// installed version.
function isNewerRelease(tag, currentVersion) {
  if (!tag) return false;
  const normalize = s => String(s).replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  const a = normalize(tag);
  const b = normalize(currentVersion);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

// Global, persisted set of listing IDs already reported to the user, shared
// across all searches. Prevents the same listing being reported twice even if
// it matches several saved searches.
async function getReportedItems() {
  const { [REPORTED_KEY]: reported = [] } = await browser.storage.local.get(REPORTED_KEY);
  return new Set(reported);
}

async function addReportedItems(ids) {
  const reported = await getReportedItems();
  for (const id of ids) reported.add(id);
  // Bound the array to avoid unbounded growth.
  const arr = [...reported].slice(-REPORTED_ITEMS_CAP);
  await browser.storage.local.set({ [REPORTED_KEY]: arr });
}

async function setReportedItems(ids) {
  const arr = [...new Set(ids)].slice(-REPORTED_ITEMS_CAP);
  await browser.storage.local.set({ [REPORTED_KEY]: arr });
}

// Set of listing IDs whose Telegram message was successfully delivered.
// Used to retry sending when a message failed (e.g. VPN blocked the request).
async function getTelegramSentItems() {
  const { [TELEGRAM_SENT_KEY]: sent = [] } = await browser.storage.local.get(TELEGRAM_SENT_KEY);
  return new Set(sent);
}

async function addTelegramSentItems(ids) {
  const sent = await getTelegramSentItems();
  for (const id of ids) sent.add(id);
  const arr = [...sent].slice(-TELEGRAM_SENT_CAP);
  await browser.storage.local.set({ [TELEGRAM_SENT_KEY]: arr });
}

async function setTelegramSentItems(ids) {
  const arr = [...new Set(ids)].slice(-TELEGRAM_SENT_CAP);
  await browser.storage.local.set({ [TELEGRAM_SENT_KEY]: arr });
}

// Parse a price string ("20 000 ₽", "20000", "20000.5") into a number.
function parsePrice(str) {
  if (str == null) return null;
  const n = Number(String(str).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : null;
}

// Classify urgency by price and per-search thresholds.
// price <= low  -> urgent
// low < price <= high -> curious
// price > high  -> not urgent
function classifyUrgency(price, thresholds = {}) {
  const low = thresholds.low ?? 20000;
  const high = thresholds.high ?? 40000;
  if (price == null) return null;
  if (price <= low) return URGENCY.URGENT;
  if (price <= high) return URGENCY.CURIOUS;
  return URGENCY.NOT_URGENT;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}