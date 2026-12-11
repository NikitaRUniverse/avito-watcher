const listEl = document.getElementById("searchList");
const addBtn = document.getElementById("addSearch");
const checkAllBtn = document.getElementById("checkAll");
const openOptionsBtn = document.getElementById("openOptions");
const masterToggle = document.getElementById("masterToggle");
const statusEl = document.getElementById("status");
const releaseBanner = document.getElementById("releaseBanner");

let statusTimer = null;

function showStatus(message) {
  statusEl.textContent = message;
  statusEl.classList.add("show");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => statusEl.classList.remove("show"), 2500);
}

function urgencyBadge(search) {
  const { low, high } = search.thresholds || {};
  const parts = [`≤${low} ₽ 🚀`, `≤${high} ₽ 💡`, `>${high} ₽ 🐌`];
  return parts.join(" · ");
}

function renderSearch(search) {
  const card = document.createElement("div");
  card.className = "search-card";

  const row = document.createElement("div");
  row.className = "row";
  row.innerHTML = `<label class="switch small" title="Отслеживать этот поиск">
      <input type="checkbox" class="search-toggle">
      <span class="slider"></span>
    </label>
    <span class="name"></span>
    <button class="btn ghost small" data-action="edit">Настроить</button>
    <button class="btn small" data-action="check">▶</button>`;
  row.querySelector(".name").textContent = search.name || "Без названия";
  const toggle = row.querySelector(".search-toggle");
  toggle.checked = search.enabled !== false;
  toggle.onclick = e => e.stopPropagation();
  toggle.addEventListener("change", async () => {
    await browser.runtime.sendMessage({ type: "setSearchEnabled", searchId: search.id, enabled: toggle.checked });
    showStatus(toggle.checked ? "Поиск включён" : "Поиск выключен");
    render();
  });
  if (search.enabled === false) card.classList.add("disabled");

  const urlEl = document.createElement("div");
  urlEl.className = "url";
  urlEl.textContent = search.url || "";
  urlEl.title = search.url || "";

  const meta = document.createElement("div");
  meta.className = "meta";
  const urgency = document.createElement("span");
  urgency.className = "badge";
  urgency.textContent = urgencyBadge(search);
  meta.append(urgency);

  card.append(row, urlEl, meta);

  row.querySelector('[data-action="check"]').onclick = () => {
    browser.runtime.sendMessage({ type: "manualCheck", searchId: search.id });
    showStatus("Проверяю…");
  };
  row.querySelector('[data-action="edit"]').onclick = () => {
    browser.runtime.sendMessage({ type: "editSearch", searchId: search.id });
  };

  return card;
}

async function render() {
  const searches = await getSearches();
  listEl.innerHTML = "";

  if (!searches.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Нет сохранённых поисков";
    listEl.appendChild(empty);
    return;
  }

  for (const search of searches) {
    listEl.appendChild(renderSearch(search));
  }
}

addBtn.onclick = () => {
  browser.runtime.sendMessage({ type: "addSearch" });
};

checkAllBtn.onclick = () => {
  browser.runtime.sendMessage({ type: "checkAll" });
  showStatus("Проверяю все поиски…");
};

openOptionsBtn.onclick = () => {
  browser.runtime.openOptionsPage();
};

// Master toggle.
masterToggle.addEventListener("change", async () => {
  const enabled = masterToggle.checked;
  await browser.runtime.sendMessage({ type: "setEnabled", enabled });
  showStatus(enabled ? "Отслеживание включено" : "Отслеживание выключено");
  render();
});

async function loadMasterToggle() {
  masterToggle.checked = await browser.runtime.sendMessage({ type: "getEnabled" });
}

async function showReleaseBanner() {
  const installed = browser.runtime.getManifest().version;
  const latest = await getLatestRelease();
  if (isNewerRelease(latest, installed)) {
    releaseBanner.classList.remove("hidden");
  }
}

render();
loadMasterToggle();
showReleaseBanner();
browser.storage.onChanged.addListener(changes => {
  if (changes[ENABLED_KEY]) masterToggle.checked = !!changes[ENABLED_KEY].newValue;
  render();
});