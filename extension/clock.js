// Dedicated timer worker. Chrome aggressively throttles timers in hidden pages
// (down to once per second, and eventually once per minute). Because the
// offscreen engine document and its hidden rendering iframes are never visible,
// page-settle timeouts run in this worker so they fire on schedule.
//
// `{ set, ms }` schedules timer `set` to fire after `ms` milliseconds, replacing
// any existing timer with the same ID and posting the ID back when it expires.
// `{ clear }` cancels timer `clear`.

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
