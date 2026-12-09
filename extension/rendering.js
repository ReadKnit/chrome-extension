// Reads pages in the state their scripts leave them in. Most sites fill in
// their content after the page has loaded, so a page is read after its
// scripts have run. The page is loaded in a frame of the engine's offscreen
// document, which is not visible, with the user's cookies (or without them,
// depending on the setting). rendered-page.js, in the frame, reports when
// the page has loaded and each time it changes, and returns the page on
// request. The page is requested once it has loaded and stopped changing:
// no change to its content and no new download for a moment. The service
// worker allows the site's pages to load in those frames (background.js).
// A page that does not return in time is read as the server sent it.
//
// Every wait is timed by clock.js, in a worker. Chrome throttles the timers
// of a page that is not visible, and the offscreen document and its frames
// are never visible. Throttled waits would slow every page a fetch reads.

/** The time a page may take to load and settle, in ms. */
const TIMEOUT = 45_000;
/** The time to wait for a page to load, once its script is running, and then to settle, in ms. */
const LOAD = 15_000;
const SETTLE = 20_000;
/** The time a page must stay unchanged to count as settled, in ms. */
const QUIET = 800;

/** The prefix of the frame names by which rendered-page.js recognizes the engine's frames. */
const FRAME_PREFIX = 'readknit-render-';

let frames = 0;
/** The frames that are loading, keyed by name */
const loading = new Map();

let clock = null;
let timers = 0;
/** The callback of each clock timer, keyed by the timer's number */
const ringing = new Map();

/** Calls `ring` after `ms`, timed by the clock. Returns a function that
 * cancels the timer. */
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

/** Returns the page at `url` in the state its scripts leave it in. Returns
 * `html`, the page as the server sent it, when the rendered page does not
 * arrive. When `stopped` aborts, the frame is removed immediately. */
export function rendered(url, html, stopped) {
  if (frames === 0) {
    window.addEventListener('message', received);
  }
  const name = `${FRAME_PREFIX}${++frames}`;
  return new Promise((resolve) => {
    const element = document.createElement('iframe');
    element.name = name;
    // Scripts run as they do on the site, but the page cannot open windows,
    // navigate away from the frame, or download.
    element.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    element.allow = "autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'";
    Object.assign(element.style, {
      position: 'absolute', left: '-20000px', top: '0', width: '1280px', height: '2000px', border: '0',
    });
    /** The function that cancels each running wait */
    const waits = { all: null, load: null, settle: null, quiet: null };
    const wait = (which, ms, then) => {
      waits[which]?.();
      waits[which] = after(ms, then);
    };
    let asked = false;
    /** Requests the page's current state. The page answers once. */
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
