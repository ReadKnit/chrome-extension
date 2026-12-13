// Fetches pages, images, feeds, and sitemaps for the engine using extension
// host permissions with `credentials: 'include'` so signed-in pages load as
// the user sees them without opening any tabs or windows. HTML responses are
// rendered in a hidden frame (`rendering.js`) so site scripts run before
// capture; non-HTML resources are returned as received.

import { rendered } from './rendering.js';
import { courtesy } from './debugging.js';

/** Per-request network timeout in milliseconds. */
const TIMEOUT = 60_000;

/** `localStorage` key for the global concurrent download limit (including page
 * rendering) shared across all active fetches. Defaults to 6 (matching standard
 * per-origin browser concurrency) until customized in New Book. */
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

/** Active loader queues (`{ waiting, stopped, held }`) with prefetched URLs
 * waiting to start. Served round-robin so concurrent fetches progress fairly.
 * `held` maps rate-limited origins to the timestamp when requests may resume. */
const queues = new Set();
let running = 0;

/** Dispatches queued downloads up to the `downloadsAtATime()` limit. */
function next() {
  while (running < downloadsAtATime()) {
    const [queue] = queues;
    if (!queue) {
      return;
    }
    queues.delete(queue);
    // Pick the first queued URL whose origin is not currently on hold.
    const at = queue.stopped.aborted ? -1 : queue.waiting.findIndex(({ url }) => !(queue.held.get(siteOf(url)) > Date.now()));
    if (at < 0) {
      continue;
    }
    const [{ url, settle }] = queue.waiting.splice(at, 1);
    // Re-append at the tail for round-robin fairness across loaders.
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

/** Returns the origin of `url` (used as the site key for rate-limit holds). */
function siteOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** Parses a `Retry-After` header (delta seconds or HTTP date) into seconds to
 * wait, or returns undefined if absent or invalid. */
function retryAfter(response) {
  const asked = response.headers.get('retry-after');
  if (asked === null) {
    return undefined;
  }
  const seconds = /^\s*\d+\s*$/.test(asked) ? Number(asked) : (Date.parse(asked) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

/** Fetches `url` with cookies and timeout. Throws a failure tagged with either
 * a transient error code or the HTTP `status` and parsed `retryAfter` delay. */
async function request(url, stopped) {
  let response;
  try {
    response = await fetch(url, {
      credentials: 'include', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), stopped]),
    });
  } catch (error) {
    // Network failure or request timeout before any HTTP response arrived.
    throw failure(`Couldn't download ${url}: ${error.message}`, { code: 'transient' });
  }
  if (!response.ok) {
    throw failure(`HTTP error with code ${response.status} for ${url}`, { status: response.status, retryAfter: retryAfter(response) });
  }
  return response;
}

const isPage = (response) => /^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') ?? '');

/** Downloads `url`, rendering HTML responses in a hidden frame (`rendering.js`)
 * and returning the raw `Response` for all other content types. */
async function download(url, stopped) {
  const response = await request(url, stopped);
  if (!isPage(response)) {
    return { response };
  }
  return { html: await rendered(response.url, await response.text(), stopped) };
}

/** Creates a loader scoped to a single engine call:
 * - URLs announced via `willDownload` prefetch through the shared concurrency pool.
 * - Unannounced URLs are fetched on demand when requested by the engine.
 * - `abort()` cancels in-flight downloads and drops queued ones when the call stops.
 * - `hold(site, seconds)` pauses queued requests for `site` for `seconds`, or
 *   drops them when `seconds` is null (after repeated refusals).
 * - `courtesy` exposes the active crawler-courtesy settings. */
export function loaderFor() {
  const started = new Map();
  const stopping = new AbortController();
  const stopped = stopping.signal;
  const queue = { waiting: [], stopped, held: new Map() };

  /** Consumes a prefetched promise for `url`, or fetches it now. Each entry is
   * consumed once so retries issue a fresh request. */
  const downloaded = (url) => {
    const answer = started.get(url);
    started.delete(url);
    return answer ?? download(url, stopped);
  };

  return {
    courtesy: courtesy(),
    hold(site, seconds) {
      if (seconds === null) {
        // Engine stopped requesting this origin after repeated refusals; drop queued URLs.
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
          // Suppress unhandled rejections if the fetch aborts before the engine awaits this URL.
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
