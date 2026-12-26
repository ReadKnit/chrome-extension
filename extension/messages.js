import { startEngine } from './start-engine.js';
import { serial } from './serial.js';
import { sendExport } from './export-job.js';

const enqueue = serial();

export const isOwn = (sender) => [sender.origin, sender.url].every((from) => from === undefined || from.startsWith(location.origin));

// Startup and quick snapshots have a shorter deadline than export stages.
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

async function request({ signal, ...message }) {
  const { to, command } = message;
  const snapshot = to === 'engine' && ['state', 'session', 'fetches', 'fetchLinks'].includes(command);
  if (to === 'engine' && !snapshot) {
    await withinDeadline(startEngine(), 'library engine during startup');
  }
  const exporting = ['exportBooks', 'download', 'submitPages', 'answerDuplicate'].includes(command);
  const work = exporting ? sendExport(message, signal)
    : snapshot ? startEngine(message) : chrome.runtime.sendMessage(message);
  const bounded = snapshot || command === 'open' || (command === 'mcp' && message.checkHost);
  const answer = bounded ? await withinDeadline(work, `${to} (${command})`) : await work;
  if (!answer) {
    const target = to === 'engine' ? 'library engine' : 'background worker';
    throw new Error(`The ${target} disconnected. Reopen ReadKnit to check the result.`);
  }
  if (answer.error) throw Object.assign(new Error(answer.error), { code: answer.code });
  return answer;
}

export function askBackground(command, details = {}) {
  return request({ ...details, to: 'background', command });
}

export async function engineApart(command, details = {}) {
  const answer = await request({ ...details, to: 'engine', command });
  return answer.value;
}

export function engine(command, details) {
  if (command === 'exportBooks') return engineApart(command, details);
  return enqueue(() => engineApart(command, details));
}

export function onEngineChange(refresh) {
  let refreshing, pending;
  async function run(message) {
    try {
      await refresh(message);
    } finally {
      const next = pending;
      pending = null;
      refreshing = next && run(next);
    }
  }
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'changed') return;
    if (!refreshing) refreshing = run(message);
    // A queued library reload also picks up the latest progress.
    else if (!pending || pending.refetches) pending = message;
  });
  return () => refreshing;
}
