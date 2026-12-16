// Messaging helper for calling the background engine from the popup and
// library pages. Starts the offscreen engine document on demand and queues
// commands per page in strict FIFO order (so "Deselect All" followed by
// checkbox clicks arrive in order). Engine errors are rethrown with their
// message and optional `code`. Both the engine and service worker accept
// commands only from the extension's own pages (`isOwn`).

let asked = Promise.resolve();

/** Returns true if the message sender belongs to the extension's own pages.
 * Content scripts injected into web pages report the web page's origin and URL,
 * never the extension's. */
export const isOwn = (sender) => [sender.origin, sender.url].every((from) => from === undefined || from.startsWith(location.origin));

async function send(command, details) {
  const started = await chrome.runtime.sendMessage({ to: 'background', command: 'startEngine' });
  if (started?.error) {
    throw new Error(started.error);
  }
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (!answer) throw new Error('The library engine disconnected. Reopen ReadKnit to check the result.');
  if (answer.error) {
    throw Object.assign(new Error(answer.error), { code: answer.code });
  }
  return answer?.value;
}

export function engine(command, details = {}) {
  const answer = asked.then(() => send(command, details));
  asked = answer.catch(() => {});
  return answer;
}

/** Sends `command` to the engine immediately, bypassing the per-page FIFO
 * queue. Use this for slow read-only operations (such as plugin-rendered
 * chapter previews) that should not block other commands. */
export const engineApart = (command, details = {}) => send(command, details);

/** Invokes `refresh` whenever the engine broadcasts a state change. If
 * additional changes arrive during a refresh, schedules one trailing refresh. */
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
