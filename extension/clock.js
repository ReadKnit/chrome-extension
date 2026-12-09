// Timers that run in a separate worker. Chrome throttles the timers of a
// page that is not visible: to one wake-up per second and, after a while,
// one per minute. The engine's offscreen document and the frames it loads
// pages in are never visible. The waits that decide when a page has been
// read therefore run here, where a timer fires when it is due.
//
// `{set, ms}` sets timer `set` to fire in `ms`, replacing it if it is
// already set. When it fires, its number is posted back. `{clear}` stops
// timer `clear`.

const timers = new Map();

onmessage = ({ data: { set, ms, clear } }) => {
  const id = set ?? clear;
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (set !== undefined) {
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      postMessage(id);
    }, ms));
  }
};
