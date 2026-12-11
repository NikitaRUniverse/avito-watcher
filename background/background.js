const CHECK_ALARM_PREFIX = "check_";
const PAGE_LOAD_TIMEOUT_MS = 20000;

// Guards against duplicate delivery:
// - inFlight: prevents overlapping checks of the same search (check-then-write race).
// - deliveredThisRun: session-level set of item IDs already reported, so the same
//   listing is never sent twice even if lastItems write races or gets reset.
const inFlight = new Set();
const deliveredThisRun = new Set();

// --- Lifecycle -------------------------------------------------------------

browser.runtime.onInstalled.addListener(async () => {
  await migrate();
  updateBrowserActionIcon(await getEnabled());
  await scheduleAll();
  checkAll();
  checkForRelease();
});

browser.runtime.onStartup.addListener(async () => {
  updateBrowserActionIcon(await getEnabled());
  await scheduleAll();
  checkAll();
  checkForRelease();
});

// Periodically look for a newer release on GitHub.
async function checkForRelease() {
  const installed = browser.runtime.getManifest().version;
  const latest = await getLatestRelease();
  if (isNewerRelease(latest, installed)) {
    try {
      await browser.notifications.create({
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title: "Доступна новая версия",
        message: `Вышла версия ${latest.replace(/^v/i, "")} расширения Avito Watcher. Откройте страницу релизов на GitHub.`
      });
    } catch (e) {
      /* ignore */
    }
  }
}

browser.storage.onChanged.addListener(changes => {
  if (changes[SEARCHES_KEY]) scheduleAll();
  if (changes[ENABLED_KEY]) {
    const enabled = changes[ENABLED_KEY].newValue;
    updateBrowserActionIcon(enabled);
    if (enabled) {
      // Turning on: run checks immediately, then schedule timers.
      scheduleAll().then(checkAll);
    } else {
      clearAllAlarms();
    }
  }
});

// Switch the toolbar icon to grayscale when tracking is disabled.
async function updateBrowserActionIcon(enabled) {
  const suffix = enabled ? "" : "-gray";
  try {
    await browser.browserAction.setIcon({
      path: {
        "16": `icons/icon-16${suffix}.png`,
        "32": `icons/icon-32${suffix}.png`
      }
    });
  } catch (e) {
    console.error("Failed to update browser action icon:", e);
  }
}

async function migrate() {
  const { [SEARCHES_KEY]: searches, [TELEGRAM_KEY]: telegram } =
    await browser.storage.local.get([SEARCHES_KEY, TELEGRAM_KEY]);
  if (searches === undefined) await saveSearches([]);
  if (telegram === undefined) await saveTelegram(defaultTelegram());
}

// --- Alarms ----------------------------------------------------------------

async function scheduleAll() {
  const enabled = await getEnabled();
  if (!enabled) return;

  const searches = await getSearches();

  for (const search of searches) {
    const name = CHECK_ALARM_PREFIX + search.id;
    await browser.alarms.clear(name);
    // Disabled searches get no timer.
    if (search.enabled === false) continue;
    const minutes = jitteredInterval(search);
    browser.alarms.create(name, { periodInMinutes: minutes });
  }

  // Drop alarms for searches that no longer exist or are disabled.
  const existing = await browser.alarms.getAll();
  for (const alarm of existing) {
    if (alarm.name.startsWith(CHECK_ALARM_PREFIX)) {
      const id = alarm.name.slice(CHECK_ALARM_PREFIX.length);
      const search = searches.find(s => s.id === id);
      if (!search || search.enabled === false) {
        await browser.alarms.clear(alarm.name);
      }
    }
  }
}

// Computes the actual interval (minutes) for a search, applying the random
// jitter range when enabled. Always at least 1 minute.
function jitteredInterval(search) {
  const base = Math.max(1, search.interval || 1);
  const jitter = search.jitter || {};
  if (jitter.enabled === false) return base;
  const back = Math.max(0, Number(jitter.back) || 0) / 100;
  const forward = Math.max(0, Number(jitter.forward) || 0) / 100;
  const min = Math.max(1, base * (1 - back));
  const max = base * (1 + forward);
  return Math.round((min + Math.random() * (max - min)) * 100) / 100;
}

async function clearAllAlarms() {
  const existing = await browser.alarms.getAll();
  for (const alarm of existing) {
    if (alarm.name.startsWith(CHECK_ALARM_PREFIX)) {
      await browser.alarms.clear(alarm.name);
    }
  }
}

browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name.startsWith(CHECK_ALARM_PREFIX)) {
    const id = alarm.name.slice(CHECK_ALARM_PREFIX.length);
    checkSearch(id, false);
  }
});

// --- Messages --------------------------------------------------------------

browser.runtime.onMessage.addListener(msg => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "manualCheck") {
    checkSearch(msg.searchId, true);
  } else if (msg.type === "checkAll") {
    checkAll();
  } else if (msg.type === "addSearch" || msg.type === "editSearch") {
    browser.runtime.openOptionsPage();
  } else if (msg.type === "setEnabled") {
    saveEnabled(msg.enabled);
    // Reply with the resulting state.
    return getEnabled();
  } else if (msg.type === "getEnabled") {
    return getEnabled();
  } else if (msg.type === "setSearchEnabled") {
    return (async () => {
      await setSearchEnabled(msg.searchId, msg.enabled);
      // Run the check only if the extension itself is currently enabled.
      if (msg.enabled && (await getEnabled())) checkSearch(msg.searchId, false);
      return true;
    })();
  } else if (msg.type === "testTelegram") {
    // Returning a Promise lets the caller await the result.
    return (async () => {
      const tg = await getTelegram();
      if (!tg.enabled || !tg.botToken || !normalizeChatIds(tg.chatIds).length) return false;
      return sendTelegramText(tg, "Avito Watcher — тестовое сообщение ✅");
    })();
  }
});

async function checkAll() {
  if (!(await getEnabled())) return;
  const searches = await getSearches();
  // Run checks sequentially so overlapping invocations can't double-report.
  for (const search of searches) {
    // Only enabled searches are part of the global "check all".
    if (search.enabled === false) continue;
    await checkSearch(search.id, false);
  }
}

async function setSearchEnabled(id, enabled) {
  const searches = await getSearches();
  const search = searches.find(s => s.id === id);
  if (!search) return;
  search.enabled = enabled;
  await saveSearches(searches);
  await scheduleAll();
}

// --- Checking --------------------------------------------------------------

async function checkSearch(id, manual) {
  // Prevent overlapping runs for the same search.
  if (inFlight.has(id)) return;
  inFlight.add(id);
  try {
    await runCheck(id, manual);
  } finally {
    inFlight.delete(id);
  }
}

async function runCheck(id, manual) {
  const searches = await getSearches();
  const search = searches.find(s => s.id === id);
  if (!search) return;

  let items;
  try {
    items = await scrapeItems(search.url, search.checkLimit || 5);
  } catch (e) {
    console.error("Avito check failed:", e);
    if (manual) notify("Проверка не удалась", search.url, search.name);
    return;
  }

  if (!items.length) {
    if (manual) notify("Объявления не найдены (проблема с разметкой страницы или соединением)", search.url, search.name);
    return;
  }

  const lastItems = search.lastItems || [];
  const detectedIds = items.map(i => i.id).filter(Boolean);
  // Already browser-notified across ALL searches (persisted) and this session.
  const reported = await getReportedItems();
  // Items whose Telegram message was already successfully sent.
  const telegramSent = await getTelegramSentItems();

  // Items never seen before and not already browser-notified.
  const newItems = items.filter(
    item =>
      item.id &&
      !lastItems.includes(item.id) &&
      !reported.has(item.id) &&
      !deliveredThisRun.has(item.id) &&
      !isExcludedByKeywords(item.title, search.excludeKeywords) &&
      matchesRequiredKeywords(item.title, search.requireKeywords)
  );

  // Items that were browser-notified before but whose Telegram message has not
  // been successfully delivered yet (e.g. send failed). Retry them now.
  const pendingTelegram = items.filter(
    item =>
      item.id &&
      reported.has(item.id) &&
      !telegramSent.has(item.id) &&
      !isExcludedByKeywords(item.title, search.excludeKeywords) &&
      matchesRequiredKeywords(item.title, search.requireKeywords)
  );

  // Update the seen-IDs set (bounded to avoid unbounded growth).
  search.lastItems = [...new Set([...detectedIds, ...lastItems])].slice(0, LAST_ITEMS_CAP);
  await saveSearches(searches);

  if (newItems.length) {
    // Mark as browser-notified BEFORE sending, so a re-run never re-notifies.
    for (const item of newItems) deliveredThisRun.add(item.id);
    await addReportedItems(newItems.map(i => i.id));
    // Browser notification for the newly found items.
    notify(`Новых объявлений: ${newItems.length}`, search.url, search.name);

    // Optionally open listing pages of items that meet the chosen urgency.
    const toOpen = newItems.filter(item => shouldOpenListing(item, search));
    for (const item of toOpen) {
      browser.tabs.create({ url: item.url, active: false }).catch(() => {});
    }
  } else if (manual && !pendingTelegram.length) {
    notify("Новых объявлений нет", search.url, search.name);
  }

  // Deliver to Telegram: new items plus pending retries.
  const toDeliver = [...newItems, ...pendingTelegram];
  if (toDeliver.length) {
    await deliverNewItems(toDeliver, search);
  }
}

// Returns true if the title contains any of the keywords as a whole word.
function isExcludedByKeywords(title, keywords = []) {
  if (!title || !keywords.length) return false;
  const lower = title.toLowerCase();
  // Match keywords as whole words on word boundaries.
  return keywords.some(keyword => {
    if (!keyword) return false;
    const k = keyword.toLowerCase();
    // Escape regex special characters.
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-zа-яё0-9])${escaped}([^a-zа-яё0-9]|$)`, "i").test(lower);
  });
}

// Returns true if the title contains ALL of the required keywords as whole
// words. An empty list means no restriction.
function matchesRequiredKeywords(title, keywords = []) {
  if (!title || !keywords.length) return true;
  const lower = title.toLowerCase();
  return keywords.every(keyword => {
    if (!keyword) return true;
    const k = keyword.toLowerCase();
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-zа-яё0-9])${escaped}([^a-zа-яё0-9]|$)`, "i").test(lower);
  });
}

// Returns true if a detected item's listing page should be auto-opened, based
// on the search's openMode and the item's price urgency.
function shouldOpenListing(item, search) {
  const mode = search.openMode || "none";
  if (mode === "none" || !item.url) return false;
  const urgency = classifyUrgency(parsePrice(item.price), search.thresholds);
  const key = urgency ? urgency.key : null;
  if (mode === "urgent") return key === "urgent";
  if (mode === "urgentCurious") return key === "urgent" || key === "curious";
  if (mode === "all") return true;
  return false;
}

async function deliverNewItems(items, search) {
  const mainTg = await getTelegram();
  const chatIds = normalizeChatIds(mainTg.chatIds);
  const mainConfigured = mainTg.enabled && mainTg.botToken && chatIds.length;

  const ownBot = search.ownBot || {};
  // Own bot reuses the same recipient chat IDs from the main settings.
  const ownConfigured = ownBot.enabled && ownBot.botToken && chatIds.length;
  const ownTg = { botToken: ownBot.botToken, chatIds };

  // If no bot at all is configured, nothing to send via Telegram.
  if (!mainConfigured && !ownConfigured) return;

  const sentIds = [];
  for (const item of items) {
    const urgency = classifyUrgency(parsePrice(item.price), search.thresholds);
    const message = buildItemMessage(item, search, urgency);

    let delivered = false;
    if (ownConfigured) {
      const ok = await sendTelegramText(ownTg, message);
      if (ok) delivered = true;
      // If skipMainBot is set, this search should not notify the main bot.
      if (ownBot.skipMainBot) {
        if (ok) sentIds.push(item.id);
        continue;
      }
    }

    if (mainConfigured) {
      const ok = await sendTelegramText(mainTg, message);
      if (ok) delivered = true;
    }

    // Mark as telegram-sent only if at least one configured bot delivered it.
    if (delivered) sentIds.push(item.id);
  }

  if (sentIds.length) {
    await addTelegramSentItems(sentIds);
  }
}

function buildItemMessage(item, search, urgency) {
  const emoji = urgency ? urgency.emoji : "🏷";
  const price = parsePrice(item.price);
  const priceText =
    price != null ? `${price.toLocaleString("ru-RU")} ₽` : item.price ? item.price : "Цена не указана";
  const title = item.title || "Без названия";
  const itemUrl = item.url || search.url;
  const searchName = search.name || "Без названия";

  return [
    `${emoji} <a href="${itemUrl}">${escapeHtml(title)}</a>`,
    `💰 ${priceText}`,
    `🔍 <a href="${search.url}">${escapeHtml(searchName)}</a>`
  ].join("\n");
}

// Sends a message to every chat ID in tg.chatIds. Returns true if at least
// one recipient received it.
async function sendTelegramText(tg, text) {
  const chatIds = normalizeChatIds(tg.chatIds);
  if (!tg.botToken || !chatIds.length) return false;

  let anyDelivered = false;
  for (const chatId of chatIds) {
    const url = `https://api.telegram.org/bot${tg.botToken}/sendMessage`;
    const body = {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    };
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error("Telegram send failed:", res.status, err);
      } else {
        anyDelivered = true;
      }
    } catch (e) {
      console.error("Telegram network error:", e);
    }
  }
  return anyDelivered;
}

/**
 * Opens a hidden tab and waits for the content script to report items.
 * The message listener is attached BEFORE creating the tab so that a fast
 * content script response can never be missed.
 */
function scrapeItems(url, checkLimit) {
  return new Promise((resolve, reject) => {
    let tab;

    const cleanup = () => {
      clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(onMessage);
      if (tab && tab.id) {
        browser.tabs.remove(tab.id).catch(() => {});
      }
    };

    const onMessage = (msg, sender) => {
      if (msg && msg.type === "avitoItems" && sender.tab && sender.tab.id === tab.id) {
        cleanup();
        resolve(msg.items.slice(0, checkLimit));
      }
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for page content"));
    }, PAGE_LOAD_TIMEOUT_MS);

    browser.runtime.onMessage.addListener(onMessage);

    browser.tabs.create({ url, active: false }).then(
      created => {
        tab = created;
      },
      err => {
        cleanup();
        reject(err);
      }
    );
  });
}

// --- Notifications ---------------------------------------------------------

let notifyClickHandler = null;

function notify(message, url, title) {
  browser.notifications.create({
    type: "basic",
    iconUrl: "icons/icon-128.png",
    title: title || "Avito Watcher",
    message
  });

  if (notifyClickHandler) {
    browser.notifications.onClicked.removeListener(notifyClickHandler);
  }

  notifyClickHandler = () => {
    browser.tabs.create({ url }).catch(() => {});
    browser.notifications.onClicked.removeListener(notifyClickHandler);
    notifyClickHandler = null;
  };
  browser.notifications.onClicked.addListener(notifyClickHandler);
}