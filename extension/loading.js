// Downloads what the engine reads during a fetch: the pages of a book, their
// images, and the feeds and sitemaps that are searched for a table of
// contents. Every download is a request made by the extension. Its host
// permissions let the request carry the user's cookies, so pages behind a
// sign-in arrive as the user sees them, without a tab or a window.
// A page (HTML) is then loaded again to run its scripts, and read in the
// state they leave it in (rendering.js). Anything else is read as received.

import { rendered } from './rendering.js';
import { courtesy } from './debugging.js';

/** The time a page or a file may take before it counts as failed, in ms. */
const TIMEOUT = 60_000;

/** The storage key of the number of downloads that run at the same time,
 * including a page's rendering, across all fetches. It is the value of New
 * Book's field, stored where every page of the extension reads it. Until it
 * is set, the number is the number of requests a browser makes to one site
 * at a time. */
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

/** The loaders that have downloads they were notified of and have not
 * started. Each is `{waiting, stopped, held}`. They are served in turn: one
 * download from each, then again, so that parallel fetches all progress.
 * `held` maps each site the loader was told to hold to the time when it may
 * be requested again. */
const queues = new Set();
let running = 0;

/** Starts waiting downloads while fewer than `downloadsAtATime()` are
 * running. */
function next() {
  while (running < downloadsAtATime()) {
    const [queue] = queues;
    if (!queue) {
      return;
    }
    queues.delete(queue);
    // Take the queue's first download whose site is not held. A queue with no
    // such download waits for the hold to end.
    const at = queue.stopped.aborted ? -1 : queue.waiting.findIndex(({ url }) => !(queue.held.get(siteOf(url)) > Date.now()));
    if (at < 0) {
      continue;
    }
    const [{ url, settle }] = queue.waiting.splice(at, 1);
    // The queue's next download comes after the next download of the others.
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

/** Returns the site of `url` as the engine identifies it: its origin. */
function siteOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** Returns the number of seconds a `Retry-After` header asks to wait. The
 * header is a number of seconds, or a date, which is measured from now.
 * Returns undefined when the server sent none. */
function retryAfter(response) {
  const asked = response.headers.get('retry-after');
  if (asked === null) {
    return undefined;
  }
  const seconds = /^\s*\d+\s*$/.test(asked) ? Number(asked) : (Date.parse(asked) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

/** Returns the response for `url` once it arrives. Throws a failure that
 * has the engine's code, or the HTTP status and the wait the server
 * requested. */
async function request(url, stopped) {
  let response;
  try {
    response = await fetch(url, {
      credentials: 'include', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), stopped]),
    });
  } catch (error) {
    // The request received no response: a network error or a timeout.
    throw failure(`${url} could not be downloaded: ${error.message}`, { code: 'transient' });
  }
  if (!response.ok) {
    throw failure(`HTTP error with code ${response.status} for ${url}`, { status: response.status, retryAfter: retryAfter(response) });
  }
  return response;
}

const isPage = (response) => /^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') ?? '');

/** Downloads `url`. Returns a page in the state its scripts leave it in, or
 * the response for anything else. */
async function download(url, stopped) {
  const response = await request(url, stopped);
  if (!isPage(response)) {
    return { response };
  }
  return { html: await rendered(response.url, await response.text(), stopped) };
}

/** Returns a loader for one call of the engine.
 * - The downloads it is notified of start immediately, a few in parallel
 *   across all loaders. Each is returned when the engine requests it.
 * - A download it was not notified of is requested when the engine
 *   requests it.
 * - `abort()` stops the running downloads and starts no more. The call the
 *   loader served is cancelled.
 * - `hold(site, seconds)` is the engine reporting that the site asked to
 *   wait, or, with no seconds, that it keeps refusing. The site's downloads
 *   that have not started wait that long, or are dropped.
 * - `courtesy` is what the read respects. */
export function loaderFor() {
  const started = new Map();
  const stopping = new AbortController();
  const stopped = stopping.signal;
  const queue = { waiting: [], stopped, held: new Map() };

  /** Returns the result for `url`, from a download started earlier or now.
   * A result is returned once: a second request, such as a retry, downloads
   * the URL again. */
  const downloaded = (url) => {
    const answer = started.get(url);
    started.delete(url);
    return answer ?? download(url, stopped);
  };

  return {
    courtesy: courtesy(),
    hold(site, seconds) {
      if (seconds === null) {
        // The engine will request none of them, so they are dropped.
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
          // The engine sees a failure when it requests the URL. If it stops first, the failure is ignored.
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
