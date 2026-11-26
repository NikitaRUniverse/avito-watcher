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

  const collectItems = () =>
    [...document.querySelectorAll(ITEM_SELECTOR)]
      .map(el => {
        const link = el.querySelector('[data-marker="item-title"]');
        const priceMeta = el.querySelector('meta[itemprop="price"]');
        const priceEl = el.querySelector('[data-marker="item-price"]');
        const url = link ? link.href : null;
        return {
          id: listingIdFromUrl(url) || el.getAttribute("data-item-id"),
          title: link
            ? link.innerText.trim()
            : el.querySelector("h3")?.innerText?.trim(),
          url,
          price: priceMeta
            ? priceMeta.getAttribute("content")
            : priceEl
              ? priceEl.innerText.trim()
              : null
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