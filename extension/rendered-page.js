(() => {
  const engine = chrome.runtime.getURL('').replace(/\/$/, '');
  const name = window.name;
  if (window === top || location.ancestorOrigins?.[0] !== engine || !name.startsWith('readknit-render-')) {
    return;
  }
  const tell = (what) => parent.postMessage({ [what]: name }, engine);
  const changes = new MutationObserver(() => tell('readknitChanged'));
  const downloads = new PerformanceObserver(() => tell('readknitChanged'));
  let sent = false;
  addEventListener('message', (event) => {
    if (sent || event.source !== parent || event.origin !== engine || event.data?.readknitSend !== name) {
      return;
    }
    sent = true;
    changes.disconnect();
    downloads.disconnect();
    const serialize = globalThis.__readknitSerializeHtml ?? ((node) => node.outerHTML);
    const page = document.contentType === 'text/html'
      ? `<!DOCTYPE html>\n${serialize(document.documentElement)}`
      : new XMLSerializer().serializeToString(document);
    parent.postMessage({ readknitRendered: name, html: page }, engine);
  });
  changes.observe(document, { subtree: true, childList: true, characterData: true });
  downloads.observe({ type: 'resource' });
  tell('readknitReady');
  if (document.readyState === 'complete') {
    tell('readknitLoaded');
  } else {
    addEventListener('load', () => tell('readknitLoaded'), { once: true });
  }
})();
