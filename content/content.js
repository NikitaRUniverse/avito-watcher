(() => {
  const ITEM_SELECTOR = '[data-marker="item"]';
  const MAX_WAIT_MS = 15000;

  // Extract a stable listing ID from the item URL. The path always ends with
  // the numeric listing id, e.g. "xbox_series_x_8554682823". Query params
  // (like the changing "context") are ignored so dedup stays stable.
  const listingIdFromUrl = url => {
    if (!url) return null;
    const clean = url.split(/[?#]/)[0];
    const m = clean.match(/(?:^|[_-])(\d{4,})$/);
    return m ? m[1] : null;
  };

  // Extract the price from an item element. Tries several known selectors and
  // finally falls back to scanning the card's text for a "₽"-suffixed number,
  // to survive Avito markup changes.
  const extractPrice = el => {
    const candidates = [
      () => el.querySelector('meta[itemprop="price"]')?.getAttribute("content"),
      () => el.querySelector('[itemprop="price"]')?.getAttribute("content"),
      () => el.querySelector('[data-marker="item-price"]')?.innerText,
      () => el.querySelector('[data-marker*="price"]')?.innerText,
      () => el.querySelector('[itemprop="price"]')?.textContent,
      () => el.querySelector(".price")?.innerText
    ];
    for (const get of candidates) {
      const value = get();
      if (value && /\d/.test(value)) return value.trim();
    }
    // Fallback: scan the card text for a number followed by the ₽ symbol.
    const text = el.innerText || "";
    const m = text.match(/(\d[\d\s\u00a0]*)\s*₽/);
    if (m) return m[1];
    return null;
  };

  const collectItems = () =>
    [...document.querySelectorAll(ITEM_SELECTOR)]
      .map(el => {
        const link = el.querySelector('[data-marker="item-title"]');
        const url = link ? link.href : null;
        return {
          id: listingIdFromUrl(url) || el.getAttribute("data-item-id"),
          title: link
            ? link.innerText.trim()
            : el.querySelector("h3")?.innerText?.trim(),
          url,
          price: extractPrice(el)
        };
      })
      .filter(item => item.id);

  const sendItems = () => {
    const items = collectItems();
    if (items.length) {
      browser.runtime.sendMessage({ type: "avitoItems", items });
    }
  };

  // Items may already be present, or may be rendered dynamically by Avito's
  // JS. Send right away if present, otherwise watch the DOM for them.
  if (collectItems().length) {
    sendItems();
    return;
  }

  const observer = new MutationObserver(() => {
    if (collectItems().length) {
      observer.disconnect();
      sendItems();
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), MAX_WAIT_MS);
})();