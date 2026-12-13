// Captures script-rendered HTML by loading pages inside hidden sandboxed
// iframes in the offscreen engine document (with the user's cookies; response
// headers are relaxed for these frames by `background.js`). `rendered-page.js`
// signals load and DOM/resource activity; once quiet, it returns the rendered
// HTML, falling back to raw server HTML on timeout.
//
// Timeouts run in `clock.js` (a Web Worker) so Chrome's hidden-page timer
// throttling never slows page captures.

/** Maximum overall time allowed for a page to load and settle (ms). */
const TIMEOUT = 45_000;
/** Timeouts for initial load and post-load settling after `rendered-page.js` starts (ms). */
const LOAD = 15_000;
const SETTLE = 20_000;
/** Idle period without DOM mutations or resource fetches required to consider a page settled (ms). */
const QUIET = 800;

/** Frame-name prefix used by `rendered-page.js` to identify offscreen reader frames. */
const FRAME_PREFIX = 'readknit-render-';

let frames = 0;
/** Active reader frames keyed by frame name. */
const loading = new Map();

let clock = null;
let timers = 0;
/** Pending timer callbacks keyed by numeric timer ID. */
const ringing = new Map();

/** Runs `ring` after `ms` milliseconds via `clock.js`; returns a cancel function. */
function after(ms, ring) {
  clock ??= Object.assign(new Worker(new URL('./clock.js', import.meta.url)), {
    onmessage: ({ data: id }) => {
      const rung = ringing.get(id);
      ringing.delete(id);
      rung?.();
    },
  });
  const id = ++timers;
  ringing.set(id, ring);
  clock.postMessage({ set: id, ms });
  return () => {
    if (ringing.delete(id)) {
      clock.postMessage({ clear: id });
    }
  };
}

function received(event) {
  const data = event.data ?? {};
  const name = data.readknitReady ?? data.readknitLoaded ?? data.readknitChanged ?? data.readknitRendered;
  const frame = loading.get(name);
  if (!frame || event.source !== frame.element.contentWindow) {
    return;
  }
  if (data.readknitReady) {
    frame.ready();
  } else if (data.readknitLoaded) {
    frame.settle();
  } else if (data.readknitChanged) {
    frame.changed();
  } else if (typeof data.html === 'string') {
    frame.done(data.html);
  }
}

/** Renders `url` inside a hidden iframe and resolves with the post-script HTML.
 * Falls back to `html` (the raw server response) on timeout, and cleans up
 * immediately if `stopped` aborts. */
export function rendered(url, html, stopped) {
  if (frames === 0) {
    window.addEventListener('message', received);
  }
  const name = `${FRAME_PREFIX}${++frames}`;
  return new Promise((resolve) => {
    const element = document.createElement('iframe');
    element.name = name;
    // Allow site scripts to run normally, while blocking popups, top navigation, and downloads.
    element.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    element.allow = "autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'";
    Object.assign(element.style, {
      position: 'absolute', left: '-20000px', top: '0', width: '1280px', height: '2000px', border: '0',
    });
    /** Cancel callbacks for active timers. */
    const waits = { all: null, load: null, settle: null, quiet: null };
    const wait = (which, ms, then) => {
      waits[which]?.();
      waits[which] = after(ms, then);
    };
    let asked = false;
    /** Requests the serialized DOM from the iframe once. */
    const ask = () => {
      if (!asked) {
        asked = true;
        element.contentWindow?.postMessage({ readknitSend: name }, '*');
      }
    };
    const frame = {
      element,
      ready: () => {
        if (!waits.load && !waits.settle) {
          wait('load', LOAD, frame.settle);
        }
      },
      settle: () => {
        if (!waits.settle) {
          waits.load?.();
          wait('settle', SETTLE, ask);
          wait('quiet', QUIET, ask);
        }
      },
      changed: () => {
        if (waits.settle && !asked) {
          wait('quiet', QUIET, ask);
        }
      },
      done: (page) => {
        Object.values(waits).forEach((stop) => stop?.());
        stopped?.removeEventListener('abort', gone);
        loading.delete(name);
        element.remove();
        resolve(page);
      },
    };
    const gone = () => frame.done(html);
    wait('all', TIMEOUT, gone);
    stopped?.addEventListener('abort', gone);
    loading.set(name, frame);
    element.src = url;
    document.body.append(element);
  });
}
