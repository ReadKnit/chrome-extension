// Content script injected into all frames, active strictly inside hidden
// offscreen reader frames created by `rendering.js`. Notifies the parent
// offscreen document when ready, on load, and on DOM mutations or resource
// fetches, then serializes and returns the rendered document when requested.
// Timeouts live in `rendering.js` (`clock.js`) because Chrome throttles timers
// inside hidden frames. Exits immediately on all regular tabs and frames.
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
