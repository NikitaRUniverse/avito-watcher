// Element helpers
const $ = id => document.getElementById(id);
const hide = el => el.classList.add("hidden");
const show = el => el.classList.remove("hidden");

let toastTimer = null;
function toast(message, isOk = true) {
  const t = $("toast");
  t.textContent = message;
  t.className = "toast show " + (isOk ? "ok" : "err");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3000);
}

// --- Master switch ---------------------------------------------------------

async function loadMasterToggle() {
  const enabled = await getEnabled();
  $("masterToggle").checked = enabled;
  $("masterToggleLabel").textContent = enabled ? "Отслеживание включено" : "Отслеживание выключено";
}

function wireMasterToggle() {
  $("masterToggle").addEventListener("change", async () => {
    const enabled = $("masterToggle").checked;
    await saveEnabled(enabled);
    loadMasterToggle();
  });
  browser.storage.onChanged.addListener(changes => {
    if (changes[ENABLED_KEY]) loadMasterToggle();
  });
}

// --- Telegram --------------------------------------------------------------

async function loadTelegram() {
  const tg = await getTelegram();
  $("tgEnabled").checked = tg.enabled;
  $("tgToken").value = tg.botToken || "";
  $("tgChatId").value = (tg.chatIds || []).join(", ");
  toggleTgFields();
}

function toggleTgFields() {
  if ($("tgEnabled").checked) show($("tgFields"));
  else hide($("tgFields"));
}

async function saveTelegramForm() {
  await saveTelegram({
    enabled: $("tgEnabled").checked,
    botToken: $("tgToken").value.trim(),
    chatIds: normalizeChatIds($("tgChatId").value)
  });
}

$("tgEnabled").addEventListener("change", toggleTgFields);
$("tgTest").addEventListener("click", async () => {
  await saveTelegramForm();
  const ok = await browser.runtime.sendMessage({ type: "testTelegram" });
  if (ok) toast("Тестовое сообщение отправлено ✅");
  else toast("Не удалось отправить. Проверьте токен и chat ID.", false);
});

// --- Search list -----------------------------------------------------------

async function renderSearches(activeId = null) {
  const searches = await getSearches();
  const list = $("searchList");
  list.innerHTML = "";
  $("noSearches").style.display = searches.length ? "none" : "block";

  for (const search of searches) {
    const row = document.createElement("div");
    row.className = "search-row" + (activeId === search.id ? " active" : "");
    row.draggable = true;

    // Drag handle (three bars) for reordering.
    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.textContent = "⋮⋮";
    handle.title = "Перетащите для изменения порядка";
    // Clicking/dragging the handle must not open the editor.
    handle.onclick = e => e.stopPropagation();
    handle.onmousedown = e => e.stopPropagation();

    // Per-search enable/disable toggle.
    const toggle = document.createElement("label");
    toggle.className = "search-toggle-label";
    toggle.innerHTML = `<input type="checkbox" class="search-toggle"><span class="switch"></span>`;
    toggle.querySelector("input").checked = search.enabled !== false;
    toggle.querySelector("input").addEventListener("change", async e => {
      e.stopPropagation();
      const enabled = toggle.querySelector("input").checked;
      await browser.runtime.sendMessage({ type: "setSearchEnabled", searchId: search.id, enabled });
      await renderSearches(activeId);
    });
    toggle.addEventListener("click", e => e.stopPropagation());
    if (search.enabled === false) row.classList.add("disabled");

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = search.name || "Без названия";

    const url = document.createElement("span");
    url.className = "url";
    url.textContent = search.url || "";

    const del = document.createElement("button");
    del.className = "delete";
    del.textContent = "✕";
    del.title = "Удалить";
    del.onclick = async e => {
      e.stopPropagation();
      await deleteSearch(search.id);
    };

    // Drag-and-drop reorder handlers.
    row.addEventListener("dragstart", e => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", search.id);
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => row.classList.remove("dragging"));
    row.addEventListener("dragover", e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
    row.addEventListener("drop", async e => {
      e.preventDefault();
      row.classList.remove("drag-over");
      const draggedId = e.dataTransfer.getData("text/plain");
      if (!draggedId || draggedId === search.id) return;
      await reorderSearch(draggedId, search.id);
    });

    row.append(handle, toggle, name, url, del);
    row.onclick = () => openEditor(search);
    list.appendChild(row);
  }
}

// Move the search with `draggedId` to immediately before the search with `targetId`.
async function reorderSearch(draggedId, targetId) {
  const searches = await getSearches();
  const dragged = searches.find(s => s.id === draggedId);
  const targetIdx = searches.findIndex(s => s.id === targetId);
  if (!dragged || targetIdx === -1) return;

  const filtered = searches.filter(s => s.id !== draggedId);
  const newIdx = filtered.findIndex(s => s.id === targetId);
  filtered.splice(newIdx, 0, dragged);
  await saveSearches(filtered);
  await renderSearches();
}

async function deleteSearch(id) {
  if (!confirm("Удалить этот поиск?")) return;
  const searches = await getSearches();
  await saveSearches(searches.filter(s => s.id !== id));
  hide($("editor"));
  await renderSearches();
  toast("Поиск удалён");
}

// --- Editor ----------------------------------------------------------------

const NAME_EXAMPLES = [
  "Xbox Series X",
  "Nintendo 2DS",
  "Meta Quest 3",
  "Диск Rayman Lum'o'Grams",
  "Винил Stardew Valley",
  "Tamagotchi Paradise",
  "Thinkpad T43",
  "Last Dinosaurs CD",
  "GameBoy Advance",
  "LEGO CyberMaster"
];

function setRandomNamePlaceholder() {
  const example = NAME_EXAMPLES[Math.floor(Math.random() * NAME_EXAMPLES.length)];
  $("edName").placeholder = "Например: " + example;
}

function updatePreview() {
  const low = Number($("edLow").value) || 0;
  const high = Number($("edHigh").value) || 0;
  const fmt = n => n.toLocaleString("ru-RU") + " ₽";
  $("lowPreview").textContent = fmt(low);
  $("midPreview").textContent = fmt(low + 1);
  $("highPreview").textContent = fmt(high);
  $("notPreview").textContent = fmt(high);
}

function toggleOwnBotFields() {
  if ($("edOwnBot").checked) show($("edOwnBotFields"));
  else hide($("edOwnBotFields"));
}

function toggleJitterFields() {
  if ($("edJitter").checked) show($("edJitterFields"));
  else hide($("edJitterFields"));
}

// Tracks whether the currently open editor has unsaved changes.
let editorDirty = false;

function confirmDiscard() {
  if (!editorDirty || $("editor").classList.contains("hidden")) return true;
  return confirm("Есть несохранённые изменения. Продолжить и потерять их?");
}

function openEditor(search) {
  // Ask before switching away from a search with unsaved changes.
  if (!confirmDiscard()) return;

  editorDirty = false;
  $("editorTitle").textContent = search.id ? "Редактирование поиска" : "Новый поиск";
  $("edId").value = search.id || "";
  $("edName").value = search.name || "";
  setRandomNamePlaceholder();
  $("edUrl").value = search.url || "";
  $("edInterval").value = search.interval || 2;
  $("edCheckLimit").value = search.checkLimit || 5;
  const jitter = search.jitter || {};
  $("edJitter").checked = jitter.enabled !== false;
  $("edJitterBack").value = jitter.back ?? 30;
  $("edJitterForward").value = jitter.forward ?? 30;
  toggleJitterFields();
  // Quote multi-word phrases so they round-trip back into the field correctly.
  $("edExcludeKeywords").value = (search.excludeKeywords || [])
    .map(k => (k.includes(" ") ? `"${k}"` : k))
    .join(", ");
  $("edRequireKeywords").value = (search.requireKeywords || [])
    .map(k => (k.includes(" ") ? `"${k}"` : k))
    .join(", ");
  $("edLow").value = search.thresholds?.low ?? 20000;
  $("edHigh").value = search.thresholds?.high ?? 40000;
  $("edOpenMode").value = search.openMode || "none";

  const ownBot = search.ownBot || {};
  $("edOwnBot").checked = !!ownBot.enabled;
  $("edOwnBotToken").value = ownBot.botToken || "";
  $("edSkipMainBot").checked = !!ownBot.skipMainBot;
  toggleOwnBotFields();

  show($("editor"));
  updatePreview();
  $("editor").scrollIntoView({ behavior: "smooth", block: "start" });
}

function openNewSearch() {
  openEditor({
    id: "",
    name: "",
    url: "",
    interval: 2,
    checkLimit: 5,
    thresholds: { low: 20000, high: 40000 }
  });
}

async function saveEditor() {
  const id = $("edId").value;
  const name = $("edName").value.trim() || "Без названия";
  const url = $("edUrl").value.trim();
  const interval = Math.max(1, Number($("edInterval").value) || 2);
  const checkLimit = Math.min(50, Math.max(1, Number($("edCheckLimit").value) || 5));
  const low = Number($("edLow").value) || 0;
  const high = Number($("edHigh").value) || 0;
  const jitter = {
    enabled: $("edJitter").checked,
    back: Math.max(0, Math.min(90, Number($("edJitterBack").value) || 0)),
    forward: Math.max(0, Math.min(90, Number($("edJitterForward").value) || 0))
  };
  const openMode = $("edOpenMode").value;

  const excludeKeywords = parseKeywordList($("edExcludeKeywords").value);
  const requireKeywords = parseKeywordList($("edRequireKeywords").value);

  const ownBot = {
    enabled: $("edOwnBot").checked,
    botToken: $("edOwnBotToken").value.trim(),
    skipMainBot: $("edSkipMainBot").checked
  };

  if (!url) {
    toast("Укажите ссылку на поиск", false);
    return;
  }

  const searches = await getSearches();
  if (id) {
    const idx = searches.findIndex(s => s.id === id);
    if (idx === -1) return;
    searches[idx] = {
      ...searches[idx],
      name,
      url,
      interval,
      jitter,
      checkLimit,
      thresholds: { low, high },
      openMode,
      ownBot,
      excludeKeywords,
      requireKeywords
    };
  } else {
    searches.push(defaultSearch({ name, url, interval, jitter, checkLimit, thresholds: { low, high }, openMode, ownBot, excludeKeywords, requireKeywords }));
  }

  await saveSearches(searches);
  editorDirty = false;
  hide($("editor"));
  await renderSearches();
  toast("Сохранено");
}

// --- Backup / restore ------------------------------------------------------

async function exportData() {
  const searches = await getSearches();
  const telegram = await getTelegram();
  const reportedItems = [...(await getReportedItems())];
  const telegramSentItems = [...(await getTelegramSentItems())];
  const payload = { version: 2, exportedAt: new Date().toISOString(), searches, telegram, reportedItems, telegramSentItems };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  const pad = n => String(n).padStart(2, "0");
  const d = new Date();
  const stamp =
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

  const a = document.createElement("a");
  a.href = url;
  a.download = `avito-watcher-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast("Настройки экспортированы");
}

async function importData(file) {
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch (e) {
    toast("Файл повреждён: не JSON", false);
    return;
  }

  if (!Array.isArray(payload.searches)) {
    toast("Некорректный файл: нет поля searches", false);
    return;
  }

  // Normalize entries to current shape.
  const searches = payload.searches.map(s => {
    const ownBot = s.ownBot || {};
    return defaultSearch({
      id: s.id || uid(),
      name: s.name,
      // Preserve the enabled/disabled state across import.
      enabled: s.enabled !== false,
      url: s.url,
      interval: s.interval,
      checkLimit: s.checkLimit,
      thresholds: s.thresholds,
      // Preserve jitter settings across import (defaults for old backups).
      jitter: {
        enabled: s.jitter ? s.jitter.enabled !== false : true,
        back: s.jitter?.back ?? 30,
        forward: s.jitter?.forward ?? 30
      },
      ownBot: {
        enabled: !!ownBot.enabled,
        botToken: ownBot.botToken || "",
        skipMainBot: !!ownBot.skipMainBot
      },
      excludeKeywords: Array.isArray(s.excludeKeywords) ? s.excludeKeywords : [],
      requireKeywords: Array.isArray(s.requireKeywords) ? s.requireKeywords : [],
      openMode: ["none", "urgent", "urgentCurious", "all"].includes(s.openMode) ? s.openMode : "none",
      lastItems: Array.isArray(s.lastItems) ? s.lastItems : []
    });
  });
  const telegram =
    payload.telegram && typeof payload.telegram === "object"
      ? {
          enabled: !!payload.telegram.enabled,
          botToken: payload.telegram.botToken || "",
          // Support old backups that had a single chatId.
          chatIds: normalizeChatIds(payload.telegram.chatIds ?? payload.telegram.chatId)
        }
      : defaultTelegram();

  await saveSearches(searches);
  await saveTelegram(telegram);
  if (Array.isArray(payload.reportedItems)) {
    await setReportedItems(payload.reportedItems);
  }
  if (Array.isArray(payload.telegramSentItems)) {
    await setTelegramSentItems(payload.telegramSentItems);
  }
  loadTelegram();
  await renderSearches();
  toast("Настройки импортированы");
  // Run a check of all searches right after restoring settings.
  browser.runtime.sendMessage({ type: "checkAll" });
}

// --- Wire up ---------------------------------------------------------------

$("addSearch").addEventListener("click", openNewSearch);
$("editorSave").addEventListener("click", saveEditor);
$("editorCancel").addEventListener("click", () => hide($("editor")));
$("edLow").addEventListener("input", updatePreview);
$("edHigh").addEventListener("input", updatePreview);
$("edOwnBot").addEventListener("change", toggleOwnBotFields);
$("edJitter").addEventListener("change", toggleJitterFields);

// Mark the editor as having unsaved changes on any field edit.
const editorEl = $("editor");
editorEl.addEventListener("input", () => { editorDirty = true; });
editorEl.addEventListener("change", () => { editorDirty = true; });

$("exportData").addEventListener("click", exportData);
$("importData").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", e => {
  if (e.target.files.length) importData(e.target.files[0]);
  e.target.value = "";
});

// Show the extension version in the footer.
$("appVersion").textContent = browser.runtime.getManifest().version;

async function showReleaseBanner() {
  const installed = browser.runtime.getManifest().version;
  const latest = await getLatestRelease();
  if (isNewerRelease(latest, installed)) {
    $("releaseBanner").classList.remove("hidden");
  }
}

loadMasterToggle();
wireMasterToggle();
loadTelegram();
renderSearches();
showReleaseBanner();