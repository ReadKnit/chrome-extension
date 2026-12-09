// A content script that is injected into every frame, and is active only in
// the frames where the engine loads pages to read them (rendering.js). It
// tells the engine that the page's script is running, when the page has
// loaded, and each time the page changes (its content, or a new download).
// It sends the page back in its current state when the engine requests it.
// The engine times the waits (rendering.js), because Chrome throttles
// timers here, in a frame that is not visible. In any other frame, the
// script does nothing.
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
    const page = document.contentType === 'text/html'
      ? `<!DOCTYPE html>\n${document.documentElement.outerHTML}`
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
