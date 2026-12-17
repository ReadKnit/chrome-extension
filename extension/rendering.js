const TIMEOUT = 45_000;
const LOAD = 15_000;
const SETTLE = 20_000;
const QUIET = 800;

const FRAME_PREFIX = 'readknit-render-';

let frames = 0;
const loading = new Map();

let clock = null;
let timers = 0;
const ringing = new Map();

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

export function rendered(url, html, stopped) {
  if (frames === 0) {
    window.addEventListener('message', received);
  }
  const name = `${FRAME_PREFIX}${++frames}`;
  return new Promise((resolve) => {
    const element = document.createElement('iframe');
    element.name = name;
    element.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    element.allow = "autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'";
    Object.assign(element.style, {
      position: 'absolute', left: '-20000px', top: '0', width: '1280px', height: '2000px', border: '0',
    });
    const waits = { all: null, load: null, settle: null, quiet: null };
    const wait = (which, ms, then) => {
      waits[which]?.();
      waits[which] = after(ms, then);
    };
    let asked = false;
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
