import { startEngine } from './start-engine.js';

let asked = Promise.resolve();

export const isOwn = (sender) => [sender.origin, sender.url].every((from) => from === undefined || from.startsWith(location.origin));

// Bound startup and quick snapshots only. Fetches and exports can take much longer.
async function withinDeadline(work, description) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(
          `No reply from the ${description}. Try again or reload ReadKnit in Chrome’s extensions page.`,
        )), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function request(message) {
  return withinDeadline(chrome.runtime.sendMessage(message), `${message.to} (${message.command})`);
}

async function send(command, details) {
  await withinDeadline(startEngine(), 'library engine during startup');
  const message = { to: 'engine', command, ...details };
  const answer = ['state', 'open', 'session'].includes(command)
    ? await request(message) : await chrome.runtime.sendMessage(message);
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

export const engineApart = (command, details = {}) => send(command, details);

export function onEngineChange(refresh) {
  let refreshing = null;
  let again = false;
  const run = async () => {
    try {
      await refresh();
    } finally {
      refreshing = null;
      if (again) {
        again = false;
        refreshing = run();
      }
    }
  };
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'changed') {
      return;
    }
    if (refreshing) {
      again = true;
    } else {
      refreshing = run();
    }
  });
  return () => refreshing;
}
