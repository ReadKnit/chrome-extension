// Filters resolve to a reviewed snapshot. Keep the authority in the native
// library so it also applies to requests when the browser isn't running.
import { h, fill, count } from './dom.js';
import { engine } from './messages.js';
import { matches, parseFilter } from './filters.js';
import { readPreferences } from './preferences.js';
import { autocomplete } from './organization.js';

export async function mcpAccess() {
  const [scope, preferences, { books }] = await Promise.all([engine('mcpAccess'), readPreferences(), engine('state')]);
  const status = h('strong', { role: 'status' });
  const field = h('input', { 'aria-label': 'MCP filter', placeholder: '@research, topic: rust', value: scope?.[0] ?? '' });
  const results = h('div.mcp-preview');
  const notice = h('span.error', { role: 'alert' });
  const controls = h('div.sheet-actions');
  const list = (items) => h('ul', items.map((book) => h('li', {}, book.title)));
  const active = h('details');
  const show = (policy) => {
    const allowed = policy && new Set(policy[1]);
    status.textContent = !allowed ? 'All current and future books shared'
      : allowed.size ? count(allowed.size, 'book') + ' shared · read only' : 'MCP access paused';
    active.hidden = !allowed?.size;
    if (allowed?.size) fill(active, h('summary', {}, 'Shared books'), list(books.filter((book) => allowed.has(book.id))));
  };
  show(scope);
  let revision = 0;
  const clear = () => {
    revision++;
    fill(results);
    notice.textContent = '';
  };
  field.addEventListener('input', clear);
  async function change(action, filter = '', ids = []) {
    clear();
    controls.inert = true;
    try {
      show(await engine('mcpAccess', { action, filter, ids }));
      field.value = filter;
    } catch (error) {
      notice.textContent = 'Could not confirm MCP access. Reopen Settings to check. ' + error.message;
    } finally {
      controls.inert = false;
    }
  }
  async function preview() {
    clear();
    const token = revision;
    const query = field.value.trim();
    try {
      const data = await readPreferences();
      const filter = parseFilter(query, data.filters);
      if (!filter.topic.size && !filter.collection.size && !filter.text) throw new Error('Enter a filter to preview.');
      const state = await engine('state');
      const hits = filter.text ? new Set((await engine('search', { query: filter.text, all: true })).map((hit) => hit.document_id)) : null;
      if (revision !== token) return;
      const selected = state.books.filter((book) => matches(book, data, filter) && (!hits || hits.has(book.id)));
      fill(results, list(selected), selected.length ? h('button.primary', {
        type: 'button', onclick: () => change('restrict', query, selected.map((book) => book.id)),
      }, 'Share only ' + count(selected.length, 'book')) : 'No matches. Current access is unchanged.');
    } catch (error) {
      if (revision === token) notice.textContent = error.message;
    }
  }
  field.onkeydown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      preview();
    }
  };
  fill(controls,
    h('button', { type: 'button', onclick: () => change('restrict') }, 'Pause access'),
    h('button', { type: 'button', onclick: () => {
      if (confirm('Allow all MCP clients to read, edit and delete every current and future book?')) change('allowAll');
    } }, 'Share all…'),
    h('button', { type: 'button', onclick: preview }, 'Preview filter'));
  return h('section.mcp-access', status, active,
    h('p.meta', {}, 'Applies immediately to every MCP client using this file. Use the same updated rknit for the host and server. Older servers ignore filters.'),
    h('p.meta', {}, 'Preview a search, topic, collection or @filter. Only the approved books are shared. Reapply after changing a filter or adding books.'),
    field, autocomplete(field, () => preferences), controls, results, notice);
}
