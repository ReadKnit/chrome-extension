import { h, fill, count, setProgress } from './dom.js';
import { chaptersIn } from './books.js';
import { svg } from './icons.js';
import { downloadActions } from './download-actions.js';
import { engine } from './messages.js';

const ARROW = svg('<path d="M2 8h12M9 3l5 5-5 5"/>');

function linkRow(label, url) {
  return h('div.page-link', h('span', label), /^https?:\/\//i.test(url)
    ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url)
    : h('span', url));
}

function pageLinks(id) {
  const current = h('div.processing');
  const history = h('div.processed');
  const details = h('details.page-links', { ontoggle: () => update(job) },
    h('summary', 'Progress details'), h('div.fetch-log', current, history));
  let job;
  let outlineOnly = false;
  let shown;
  let loading = false;
  let pending = false;

  async function showOutline({ bookId, replacing, readSoFar, failedPages }) {
    // An in-place update still points at the original book until it commits.
    if (bookId == null || replacing) {
      fill(current, 'This download started without page tracking.');
      return;
    }
    const key = `${bookId}:${readSoFar}`;
    if (shown === key) return;
    const { sections } = await engine('outline', { id: bookId });
    const failed = new Set(failedPages);
    fill(current, 'Showing the book’s outline. Live link history is unavailable for this download.');
    fill(history, Array.from(chaptersIn(sections), ({ chapter: { source_url } }) =>
      linkRow(failed.has(source_url) ? 'Failed' : 'Chapter', source_url)));
    shown = key;
  }

  async function update(fetch) {
    job = fetch;
    if (!details.open) return;
    if (loading) {
      pending = true;
      return;
    }
    loading = true;
    try {
      do {
        pending = false;
        const links = outlineOnly ? undefined : await engine('fetchLinks', { id, offset: history.childElementCount });
        if (links === undefined) {
          outlineOnly = true;
          await showOutline(job);
          continue;
        }
        if (!links) {
          fill(current, 'Page history is no longer available.');
          return;
        }
        fill(current, links.current ? linkRow('Processing', links.current)
          : links.total ? null : 'No pages processed yet.');
        for (const { url, failed } of links.processed) {
          history.append(linkRow(failed ? 'Failed' : 'Processed', url));
        }
        pending ||= history.childElementCount < links.total;
      } while (pending && details.open && details.isConnected);
    } catch (error) {
      fill(current, h('span.error', error.message));
    } finally {
      loading = false;
    }
  }
  return { details, update };
}

// Keep the disclosure, its scroll position and focused controls across progress events.
export function fetchCard(id, ask, openLibrary) {
  const title = h('strong.fetch-title');
  const saved = h('span.ok', 'Saved to library.');
  const bar = h('progress', { max: 1, 'aria-label': 'Download progress' });
  const counter = h('p.meta');
  const percent = h('span.percent');
  let links;
  const notices = h('div.fetch-notices');
  const dismiss = h('button', { onclick: () => ask('dismissFetch', { id }) }, 'Dismiss');
  const show = h('button.show-book', 'Show in library', h('span.tool-icon', { innerHTML: ARROW }));
  const actions = downloadActions(() => ask('cancelFetch', { id }), dismiss, show);
  const item = h('article.fetch-item', { 'data-fetch': id },
    h('div.fetch-info', title, h('div.fetch-count', saved, counter, bar, percent), notices),
    actions.element);

  function update(fetch) {
    const { state, bookId, replacing, failures } = fetch;
    const busy = state === 'fetching';
    const cancelled = state === 'cancelled';
    const partial = bookId !== null && !replacing;
    if (title.textContent !== fetch.title) title.textContent = fetch.title;
    saved.hidden = state !== 'done' || fetch.exportOnly;
    bar.hidden = percent.hidden = !busy;
    setProgress(bar, fetch.fraction);
    percent.textContent = Math.floor(fetch.fraction * 100) + '%';
    counter.textContent = fetch.progressText;
    counter.hidden = !busy && fetch.progressText === 'Starting…';
    actions.update(fetch, replacing ? 'Cancel and keep the original book' : partial
      ? 'Cancel and keep chapters already downloaded' : 'Cancel without creating a book');
    dismiss.hidden = busy;
    // Merge and Replace keep the saved book readable until the update commits.
    show.disabled = bookId == null;
    show.hidden = fetch.exportOnly || (!busy && show.disabled);
    show.title = show.disabled ? 'Available after the first chapter is saved.'
      : busy && replacing ? 'Read the saved version while the update downloads.' : '';
    show.onclick = () => openLibrary(bookId, { reveal: true });
    fill(notices,
      cancelled ? h('p.meta', replacing ? 'Canceled. The original book was kept.' : partial
        ? 'Canceled — downloaded chapters were kept; remaining pages are marked missing.'
        : 'Canceled — no book was created.') : null,
      fetch.reason ? h('p.error', fetch.reason) : null,
      fetch.filename ? h('p.ok', 'Saved to Downloads: ' + fetch.filename) : null,
      failures.length ? h('p.warning', { title: failures.slice(0, 20).join('\n') }, `${count(failures.length, 'item')} couldn't be downloaded`) : null);
    if (busy) {
      if (!links) {
        links = pageLinks(id);
        notices.before(links.details);
      }
      links.update(fetch);
    } else if (links) {
      links.details.remove();
      links = null;
    }
  }
  return { item, update };
}
