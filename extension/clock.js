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
