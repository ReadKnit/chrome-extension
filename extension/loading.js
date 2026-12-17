import { rendered } from './rendering.js';
import { courtesy } from './debugging.js';

const TIMEOUT = 60_000;

const SIDE_BY_SIDE = 'downloadsAtATime';
export const DOWNLOADS_AT_A_TIME = { least: 1, most: 12, unset: 6 };

export function downloadsAtATime() {
  const kept = Number(localStorage.getItem(SIDE_BY_SIDE));
  const { least, most, unset } = DOWNLOADS_AT_A_TIME;
  return Number.isInteger(kept) && kept >= least && kept <= most ? kept : unset;
}

export function setDownloadsAtATime(number) {
  localStorage.setItem(SIDE_BY_SIDE, String(number));
}

const queues = new Set();
let running = 0;

function next() {
  while (running < downloadsAtATime()) {
    const [queue] = queues;
    if (!queue) {
      return;
    }
    queues.delete(queue);
    const at = queue.stopped.aborted ? -1 : queue.waiting.findIndex(({ url }) => !(queue.held.get(siteOf(url)) > Date.now()));
    if (at < 0) {
      continue;
    }
    const [{ url, settle }] = queue.waiting.splice(at, 1);
    if (queue.waiting.length) {
      queues.add(queue);
    }
    running += 1;
    const answer = download(url, queue.stopped);
    settle(answer);
    answer.catch(() => {}).finally(() => {
      running -= 1;
      next();
    });
  }
}

const failure = (message, details) => Object.assign(new Error(message), details);

function siteOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function retryAfter(response) {
  const asked = response.headers.get('retry-after');
  if (asked === null) {
    return undefined;
  }
  const seconds = /^\s*\d+\s*$/.test(asked) ? Number(asked) : (Date.parse(asked) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

async function request(url, stopped) {
  let response;
  try {
    response = await fetch(url, {
      credentials: 'include', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), stopped]),
    });
  } catch (error) {
    throw failure(`Couldn't download ${url}: ${error.message}`, { code: 'transient' });
  }
  if (!response.ok) {
    throw failure(`HTTP error with code ${response.status} for ${url}`, { status: response.status, retryAfter: retryAfter(response) });
  }
  return response;
}

const isPage = (response) => /^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') ?? '');

async function download(url, stopped) {
  const response = await request(url, stopped);
  if (!isPage(response)) {
    return { response };
  }
  return { html: await rendered(response.url, await response.text(), stopped) };
}

export function loaderFor() {
  const started = new Map();
  const stopping = new AbortController();
  const stopped = stopping.signal;
  const queue = { waiting: [], stopped, held: new Map() };

  const downloaded = (url) => {
    const answer = started.get(url);
    started.delete(url);
    return answer ?? download(url, stopped);
  };

  return {
    courtesy: courtesy(),
    hold(site, seconds) {
      if (seconds === null) {
        queue.waiting = queue.waiting.filter(({ url }) => siteOf(url) !== site);
        return;
      }
      queue.held.set(site, Date.now() + seconds * 1000);
      setTimeout(() => {
        if (queue.waiting.length && !stopped.aborted) {
          queues.add(queue);
          next();
        }
      }, seconds * 1000);
    },
    abort() {
      queue.waiting.length = 0;
      queues.delete(queue);
      started.clear();
      stopping.abort();
    },
    willDownload(urls) {
      for (const url of urls) {
        if (!started.has(url)) {
          const answer = new Promise((settle) => queue.waiting.push({ url, settle }));
          answer.catch(() => {});
          started.set(url, answer);
        }
      }
      if (queue.waiting.length) {
        queues.add(queue);
      }
      next();
    },
    page: async (url) => {
      const { html, response } = await downloaded(url);
      return html ?? response.text();
    },
    file: async (url) => {
      const { html, response } = await downloaded(url);
      return html === undefined ? new Uint8Array(await response.arrayBuffer()) : new TextEncoder().encode(html);
    },
  };
}
