import { h, fill, sheet } from './dom.js';
import { svg } from './icons.js';
import { menu, SEPARATOR } from './menu.js';
import { organize } from './preferences.js';
import { ancestors, normalize, parseFilter, suggestions } from './filters.js';

const folderIcon = svg('<path d="M1.5 4V3h5l1.5 2h6.5v8h-13z"/>');
const more = svg('<path d="M3 8h.1M8 8h.1M13 8h.1"/>', 2.8);
const filterIcon = svg('<path d="M2 5h3m3 0h6M2 11h6m3 0h3"/><circle cx="6.5" cy="5" r="1.5"/><circle cx="9.5" cy="11" r="1.5"/>');

function edit(title, fields, apply, label = 'Save') {
  const error = h('p.error', { role: 'alert' });
  const submit = h('button.primary', { type: 'submit' }, label);
  const { done, show } = sheet('sheet.organize', h('form', { onsubmit: async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await apply();
      done(true);
    } catch (problem) {
      error.textContent = problem.message;
      submit.disabled = false;
    }
  } }, h('h2', {}, title), fields, error,
  h('div.sheet-actions', h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'), submit)));
  return show();
}

function parentPicker(folders, selected, except) {
  return h('select', { 'aria-label': 'Collection' },
    h('option', { value: '' }, 'Library'),
    folders.filter((item) => !ancestors(folders, item.id).some((folder) => folder.id === except))
      .map(({ id }) => h('option', { value: id, selected: id === selected },
        ancestors(folders, id).reverse().map((item) => item.name).join(' / '))));
}

function collection(folders, current, parent = '') {
  const name = h('input', { required: true, value: current?.name ?? '', maxLength: 60, placeholder: 'Collection name' });
  const picker = parentPicker(folders, current?.parent ?? parent, current?.id);
  return edit(current ? 'Edit collection' : 'New collection', [
    h('label', 'Name', name), h('label', 'Inside', picker),
  ], () => organize(({ folders }) => {
    const title = name.value.trim();
    if (!title || title.includes(',') || folders.some((item) => item.id !== current?.id && normalize(item.name) === normalize(title))) {
      throw new Error('Choose a unique name without commas.');
    }
    const record = { name: title, parent: picker.value };
    if (current && ancestors(folders, picker.value).some((entry) => entry.id === current.id)) {
      throw new Error('A collection cannot contain itself.');
    }
    if (current) Object.assign(folders.find((entry) => entry.id === current.id), record);
    else folders.push({ ...record, id: crypto.randomUUID() });
  }));
}

export function organizeBook(book, preferences) {
  const record = preferences.books[book.id] ?? {};
  const picker = parentPicker(preferences.folders, record.folder);
  const tags = h('input', { value: record.topics?.join(', ') ?? '', placeholder: 'css, java' });
  const known = new Set(Object.values(preferences.books).flatMap((item) => item.topics ?? []));
  return edit('Organize book', [
    h('p', {}, book.title), h('label', 'Collection', picker),
    h('label', 'Topics', tags), h('span.meta', {}, 'Separate topics with commas.'),
    h('div.topic-choices', [...known].map((topic) => h('button.small', { type: 'button', onclick: () => {
      const topics = new Set(tags.value.split(',').map(normalize).filter(Boolean));
      if (!topics.delete(topic)) topics.add(topic);
      tags.value = [...topics].join(', ');
    } }, topic))),
  ], () => organize(({ books }) => {
    const item = books[book.id] ??= {};
    item.folder = picker.value;
    item.topics = [...new Set(tags.value.split(',').map(normalize).filter(Boolean))];
  }));
}

export function autocomplete(input, preferences) {
  const list = h('datalist', { id: crypto.randomUUID() });
  input.setAttribute('list', list.id);
  const update = () => fill(list, suggestions(input.value, preferences()).map((value) => h('option', { value })));
  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  return list;
}

export class Organization {
  constructor(page) {
    this.page = page;
    this.button = h('button.foot-button', { title: 'Collections and filters', 'aria-label': 'Collections and filters',
      innerHTML: filterIcon, onclick: () => this.options() });
    this.completions = autocomplete(page.searchField, () => page.preferences);
  }

  options() {
    const page = this.page;
    const { folders, filters, books } = page.preferences;
    const topics = new Set(Object.values(books).flatMap((book) => book.topics ?? []));
    const append = (value) => page.search([page.query.trim(), value].filter(Boolean).join(', '));
    const { left, bottom } = this.button.getBoundingClientRect();
    menu.open([
      { label: 'New collection…', act: () => collection(folders) },
      { label: 'Save filter…', act: () => this.save() },
      ...(Object.keys(filters).length ? [{ label: 'Manage filters…', act: () => this.manage() }] : []),
      { label: 'Clear filters', disabled: !page.query, act: () => page.search('') },
      ...Object.keys(filters).map((key) => ({ label: '@' + key, title: filters[key], act: () => page.search('@' + key) })),
      ...folders.map(({ name }) => ({ label: 'collection: ' + name, act: () => append('collection: ' + name) })),
      ...[...topics].sort().map((name) => ({ label: 'topic: ' + name, act: () => append('topic: ' + name) })),
      SEPARATOR, { label: 'Show reading tips', disabled: !page.screen || !page.rowOf(page.route), act: () => page.showTips(true) },
    ], { x: left, y: bottom + 4, name: 'Collections and filters' });
  }

  manage() {
    const { filters } = this.page.preferences;
    const rows = h('div.filter-list');
    const { done, show } = sheet('sheet.organize', h('h2', {}, 'Saved filters'), rows,
      h('div.sheet-actions', h('button', { onclick: () => done(true) }, 'Done')));
    for (const [name, expression] of Object.entries(filters)) {
      const row = h('div.saved-filter', h('span', {}, h('strong', {}, '@' + name), h('p.meta', {}, expression)),
        h('button.small', { onclick: async () => {
          try {
            await organize(({ filters }) => {
              delete filters[name];
              for (const [other, query] of Object.entries(filters)) {
                if (query.split(',').some((part) => normalize(part) === '@' + name)) throw new Error('Used by @' + other);
              }
            });
            row.remove();
          } catch (error) {
            row.append(h('span.error', {}, error.message));
          }
        } }, 'Remove'));
      rows.append(row);
    }
    return show();
  }

  save() {
    const name = h('input', { placeholder: 'filter_name', required: true });
    const expression = h('input', { value: this.page.query, placeholder: 'collection: Full Stack, topic: css, java', required: true });
    return edit('Save filter', [
      h('label', 'Name', name), h('label', 'Search', expression), autocomplete(expression, () => this.page.preferences),
      h('p.meta', {}, 'Combine @saved filters, topics, collections and text. Match any topic in any selected collection.'),
    ], async () => {
      const key = normalize(name.value.replace(/^@/, ''));
      const query = expression.value.trim();
      if (!/^[\p{L}\p{N}_-]+$/u.test(key) || !query) throw new Error('Use letters, numbers, underscores or hyphens for the name.');
      await organize(({ filters }) => {
        if (Object.hasOwn(filters, key) || key === '__proto__') throw new Error('Choose another name.');
        filters[key] = query;
        parseFilter('@' + key, filters);
      });
      this.page.search('@' + key);
    });
  }

  folderMenu(event, folder) {
    event.preventDefault();
    const { folders } = this.page.preferences;
    menu.open([
      { label: 'New subcollection…', act: () => collection(folders, null, folder.id) },
      { label: 'Edit collection…', act: () => collection(folders, folder) },
      { label: 'Filter by collection', act: () => this.page.search('collection: ' + folder.name) },
      { label: 'Remove collection…', destructive: true, act: () => {
        if (!confirm('Move contents up one level and remove “' + folder.name + '”?')) return;
        organize((data) => {
          data.folders = data.folders.filter((item) => item.id !== folder.id);
          for (const item of data.folders) if (item.parent === folder.id) item.parent = folder.parent;
          for (const book of Object.values(data.books)) if (book.folder === folder.id) book.folder = folder.parent;
        });
      } },
    ], { x: event.clientX, y: event.clientY, name: 'Collection' });
  }

  tree(sorted) {
    const { folders, books } = this.page.preferences;
    const matching = Boolean(this.page.query);
    const visible = new Set(sorted.flatMap((book) => ancestors(folders, books[book.id]?.folder).map((item) => item.id)));
    const order = [];
    const folderIds = new Set(folders.map((item) => item.id));
    const byParent = new Map();
    for (const book of sorted) {
      const folder = books[book.id]?.folder;
      const parent = folderIds.has(folder) ? folder : '';
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(book);
    }
    const branch = (parent, depth) => {
      const nodes = [];
      for (const folder of folders.filter((item) => item.parent === parent)) {
        if (matching && !visible.has(folder.id)) continue;
        const open = matching || !folder.collapsed;
        const title = h('div.collection-row', { style: { paddingLeft: Math.min(depth, 5) * 12 + 'px' },
          oncontextmenu: (event) => this.folderMenu(event, folder) },
        h('button.folder-name', { 'aria-expanded': String(open), onclick: () => organize(({ folders }) => {
          folders.find((item) => item.id === folder.id).collapsed = open;
        }) }, h('span.disclosure', {}, open ? '⌄' : '›'), h('span.foot-icon', { innerHTML: folderIcon }), h('span', {}, folder.name)),
        h('button.foot-button', { title: 'Collection options', 'aria-label': 'Options for ' + folder.name, innerHTML: more,
          onclick: (event) => this.folderMenu(event, folder) }));
        this.draggable(title, { folder: folder.id, parent });
        nodes.push(title);
        if (open) nodes.push(...branch(folder.id, depth + 1));
      }
      for (const book of byParent.get(parent) ?? []) {
        order.push(book.id);
        const row = this.page.bookRow(book);
        row.style.paddingLeft = 8 + Math.min(depth, 5) * 12 + 'px';
        nodes.push(row);
      }
      return nodes;
    };
    const root = h('div.root-drop', {}, 'Library');
    this.draggable(root, { root: true, parent: '' });
    const result = branch('', 0);
    this.page.order = order;
    return [root, ...result];
  }

  draggable(row, item) {
    if (!item.root) {
      row.draggable = true;
      row.ondragstart = (event) => {
        if (event.target.closest('input')) return event.preventDefault();
        this.drag = item;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', row.innerText);
        row.classList.add('moving');
      };
      row.ondragend = () => this.end();
    }
    const zone = (event) => {
      const y = (event.clientY - row.getBoundingClientRect().top) / row.offsetHeight;
      if (item.root || (item.folder && (!this.drag.folder || (y >= 0.25 && y <= 0.75)))) return 'inside';
      return y < 0.5 ? 'before' : 'after';
    };
    row.ondragover = (event) => {
      if (!this.drag || this.drag === item || (this.drag.folder && item.book)) return;
      event.preventDefault();
      row.dataset.drop = zone(event);
    };
    row.ondragleave = (event) => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    };
    row.ondrop = async (event) => {
      if (!this.drag || !row.dataset.drop) return;
      event.preventDefault();
      const from = this.drag;
      const placement = zone(event);
      const parent = placement === 'inside' ? item.folder || '' : item.parent;
      try {
        await organize(({ books, folders }) => {
          if (parent && !folders.some((entry) => entry.id === parent)) throw new Error('The destination was removed.');
          if (from.folder) {
            if (ancestors(folders, parent).some((entry) => entry.id === from.folder)) throw new Error('A collection cannot contain itself.');
            const source = folders.findIndex((entry) => entry.id === from.folder);
            if (source < 0) throw new Error('The collection was removed.');
            const [entry] = folders.splice(source, 1);
            entry.parent = parent;
            const index = placement === 'inside' ? folders.length : folders.findIndex((entry) => entry.id === item.folder);
            folders.splice(index + Number(placement === 'after'), 0, entry);
          } else {
            // Preserve the visible ordering when switching from an automatic
            // sort. Keep hidden siblings in the list when a filter is active.
            const order = this.page.query || !item.book ? this.page.sortedBooks(parseFilter('')).map((book) => book.id) : this.page.order;
            const ids = order
              .filter((id) => id !== from.book && (books[id]?.folder || '') === parent);
            const index = item.book ? ids.indexOf(item.book) + Number(placement === 'after') : ids.length;
            ids.splice(index, 0, from.book);
            ids.forEach((id, rank) => Object.assign(books[id] ??= {}, { rank, folder: parent }));
          }
          const destination = folders.find((entry) => entry.id === parent);
          if (destination) destination.collapsed = false;
        });
        if (from.book) this.page.setSort('manual', false);
        this.page.say('');
      } catch (error) {
        this.page.say(error.message);
      } finally {
        this.end();
      }
    };
  }

  end() {
    this.drag = null;
    this.page.refreshSidebar();
  }
}
