// How the popup and the library page call the engine: with a message to its
// offscreen document, which is started first if it is not running. A page's
// messages are sent one at a time, in the order requested, so "Uncheck All"
// and the boxes checked after it reach the engine in that order. When the
// engine fails, the error is thrown with its message, and its code when it
// has one. The engine and the service worker accept these messages only
// from the extension's own pages (`isOwn`).

let asked = Promise.resolve();

/** Returns whether a message comes from the extension's own pages, judging
 * by its sender. An extension script in a web page sends that page's URL
 * and origin, never the extension's. */
export const isOwn = (sender) => [sender.origin, sender.url].every((from) => from === undefined || from.startsWith(location.origin));

async function send(command, details) {
  const started = await chrome.runtime.sendMessage({ to: 'background', command: 'startEngine' });
  if (started?.error) {
    throw new Error(started.error);
  }
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (answer?.error) {
    throw Object.assign(new Error(answer.error), { code: answer.code });
  }
  return answer?.value;
}

export function engine(command, details = {}) {
  const answer = asked.then(() => send(command, details));
  asked = answer.catch(() => {});
  return answer;
}

/** Returns the engine's answer to `command`. The command is sent
 * immediately, outside the page's message queue. Use it for a long read
 * that later messages must not wait for (the preview a plugin lays out). */
export const engineApart = (command, details = {}) => send(command, details);

/** Calls `refresh` when the engine reports a change. Changes that arrive
 * while it is refreshing cause one more refresh. */
export function onEngineChange(refresh) {
  let refreshing = null;
  let again = false;
  const run = () => {
    refreshing = Promise.resolve(refresh()).catch(() => {}).finally(() => {
      refreshing = null;
      if (again) {
        again = false;
        run();
      }
    });
  };
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'changed') {
      return;
    }
    if (refreshing) {
      again = true;
    } else {
      run();
    }
  });
}
