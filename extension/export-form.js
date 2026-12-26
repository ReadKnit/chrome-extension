import { h, fill, sheet } from './dom.js';
import { ICONS, toolButton } from './icons.js';
import { engine } from './messages.js';
import { NOT_DOWNLOADED } from './tokenizers.js';
import { setPluginOptions } from './plugin-storage.js';
import { fieldsOf, optionsOf } from './plugin-manifest.js';
import { PluginOptions } from './plugin-options.js';
import { EXPORT_GROUPS, primaryExportButtonLabel, readFormats, saveFormats } from './exports.js';

export class ExportForm {
  constructor(catalog, reserved, changed) {
    this.changed = changed;
    this.catalog = catalog;
    this.options = new Map();
    this.reserved = reserved;
    this.selectedFormats = new Set(readFormats());
    this.status = '';
    this.isError = false;
    this.errorCode = null;
    this.busy = false;
    this.element = h('div.export-form');
  }

  async load({ compact = false } = {}) {
    try {
      this.tokenizers = await engine('listTokenizers');
    } catch (error) {
      this.tokenizers = [];
      this.status = "Couldn't load tokenizers: " + error.message;
      this.isError = true;
    }
    this.statusLine = h('p.meta.export-status', { role: 'status' });
    this.groupCheckboxes = new Map();
    this.formatCheckboxes = new Map();
    if (compact) this.compact();
    else this.build();
    this.render();
  }

  say(status, isError = false, code = null) {
    this.status = status;
    this.isError = isError;
    this.errorCode = code;
    this.render();
  }

  optionsFor(chosen) {
    const options = {};
    for (const id of chosen) {
      const fields = this.options.get(id);
      if (fields) options[id] = optionsOf(fields.manifest, fields.values);
    }
    return options;
  }

  async save(chosen) {
    try {
      const options = this.optionsFor(chosen);
      if (Object.keys(options).length) await setPluginOptions(options);
      saveFormats([...this.selectedFormats]);
      return chosen;
    } catch (error) {
      this.say(error.message, true);
      return null;
    }
  }

  async working(doing, work) {
    this.busy = true;
    this.say(doing);
    try {
      this.say(await work());
    } catch (error) {
      this.say(error.message, true, error.code ?? null);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  choose(ids, chosen) {
    for (const id of ids) {
      if (chosen) {
        this.selectedFormats.add(id);
      } else {
        this.selectedFormats.delete(id);
      }
    }
    this.say('');
  }

  checkbox(item) {
    const box = h('input', {
      type: 'checkbox', 'aria-label': item.label,
      onchange: () => this.choose([item.id], box.checked),
    });
    this.formatCheckboxes.set(item.id, box);
    if (fieldsOf(item.manifest).length) this.options.set(item.id, new PluginOptions(item, this));
    return box;
  }

  compact() {
    const ids = this.catalog.map(({ id }) => id);
    this.total = h('span.meta');
    fill(this.element,
      h('div.outline-bar', h('strong', 'Export formats'), this.total, h('span.spacer'),
        h('button.small', { onclick: () => this.choose(ids, true) }, 'Select all'),
        h('button.small', { onclick: () => this.choose(ids, false) }, 'Clear')),
      h('div.format-grid', this.catalog.map(item => {
        const name = item.label.replace(/ \(\.[^)]*\)$/, '');
        const row = h('div.format-choice', h('label', { title: item.label + ' — ' + item.description },
          this.checkbox(item), item.icon ? h('img.export-format-icon', { src: item.icon, alt: '' }) : null,
          h('span', name)));
        const options = this.options.get(item.id);
        if (options) row.append(toolButton({
          name: name + ' settings', icon: ICONS.settings,
          onclick: () => {
            const { show, done } = sheet('sheet.export-sheet',
              h('h2.sheet-title', item.label), options.element, this.statusLine,
              h('div.sheet-actions', h('button.primary', { onclick: () => done() }, 'Done')));
            show().then(() => this.element.append(this.statusLine));
          },
        }));
        return row;
      })), this.statusLine);
  }

  build() {
    this.selectAllInput = h('input', {
      type: 'checkbox',
      'aria-label': 'Select All',
      onchange: () => this.choose(this.catalog.map((item) => item.id), this.selectAllInput.checked),
    });

    fill(this.element,
      h('div.export-form-head',
        h('p.meta', {}, 'Choose one or more formats. Multiple formats, multi-file formats, and multi-book exports are bundled into one .zip archive. Your selection is remembered for next time.'),
        h('label.export-select-all',
          this.selectAllInput,
          h('span.export-select-all-label', {}, 'Select All'),
          h('span.meta', {}, 'All formats (.zip)'))),
      h('div.export-groups', {}, this.groups()),
      this.statusLine);
  }

  groups() {
    return EXPORT_GROUPS.map((group) => {
      const items = this.catalog.filter((item) => item.group === group.id);
      if (!items.length) {
        return null;
      }
      const groupBox = h('input', {
        type: 'checkbox',
        'aria-label': `Select all ${group.title}`,
        onchange: () => this.choose(items.map((item) => item.id), groupBox.checked),
      });
      const chosenCount = h('span.export-group-hint');
      this.groupCheckboxes.set(group.id, { box: groupBox, items, chosenCount });
      const rows = items.flatMap((item) => {
        const box = this.checkbox(item);
        const row = h('label.export-format-row',
          box,
          item.icon ? h('img.export-format-icon', { src: item.icon, alt: '' }) : null,
          h('span.export-format-text',
            h('span.export-format-title', {}, item.label),
            h('span.export-format-desc', {}, item.description)));
        const options = this.options.get(item.id);
        if (!options) return [row];
        return [row, options.element];
      });
      return h('section.export-group',
        h('label.export-group-head',
          groupBox,
          h('span.export-group-title', {}, group.title),
          chosenCount),
        h('div.export-group-items', rows),
        group.id === 'embedding' ? this.reserved.map(({ site, file }) => h('p.meta.reservation', {},
          `${site} declared a reservation against AI training or data mining (in ${file}) when these pages were downloaded. Please check what is permitted before sending content to a model.`)) : null);
    });
  }

  render() {
    const { busy, catalog, selectedFormats } = this;
    const chosen = catalog.filter(({ id }) => selectedFormats.has(id)).map(({ id }) => id);
    if (this.total) {
      this.total.textContent = chosen.length + ' of ' + catalog.length;
    } else {
      this.selectAllInput.checked = chosen.length > 0 && chosen.length === catalog.length;
      this.selectAllInput.indeterminate = chosen.length > 0 && chosen.length < catalog.length;
      this.selectAllInput.disabled = busy || !catalog.length;
    }
    for (const { box, items, chosenCount } of this.groupCheckboxes.values()) {
      const count = items.filter((item) => selectedFormats.has(item.id)).length;
      chosenCount.textContent = `${count} of ${items.length}`;
      box.checked = count === items.length && items.length > 0;
      box.indeterminate = count > 0 && count < items.length;
      box.disabled = busy;
    }
    for (const [id, box] of this.formatCheckboxes) {
      box.checked = selectedFormats.has(id);
      box.disabled = busy;
    }

    for (const [id, options] of this.options) {
      options.element.hidden = !selectedFormats.has(id);
      options.render(busy);
    }

    this.statusLine.className = this.isError ? 'error export-status' : 'meta export-status';
    fill(this.statusLine,
      busy ? h('span.spinner') : null,
      this.status,
      this.isError && this.errorCode === NOT_DOWNLOADED
        ? h('button.small', {
          type: 'button',
          onclick: () => {
            for (const id of chosen) this.options.get(id)?.useApproximate();
            this.say('');
          },
        }, 'Use Approximate Instead')
        : null);
    this.statusLine.hidden = !this.status && !busy;
    this.changed(chosen);
  }
}

export async function chooseExport(catalog, books, reserved) {
  const actions = h('div.sheet-actions');
  const form = new ExportForm(catalog, reserved, renderActions);
  function renderActions(chosen) {
    const formats = chosen.length;
    const label = primaryExportButtonLabel({
      formats: chosen, catalog, needsTokenizerDownload: chosen.some((id) => form.options.get(id)?.needsDownload),
    });
    const together = [books > 1 ? `${books} books` : null, formats > 1 ? `${formats} formats` : null].filter(Boolean);
    fill(actions,
      together.length ? h('span.meta.sheet-note', {}, `${together.join(', ')}, saved as one .zip`) : null,
      h('button', { type: 'button', disabled: form.busy, onclick: () => done(null) }, 'Cancel'),
      h('button.primary', {
        type: 'button',
        disabled: form.busy || formats === 0,
        onclick: async () => {
          if (await form.save(chosen)) done(chosen);
        },
      }, label));
  }
  await form.load();
  const { done, show } = sheet('sheet.export-sheet',
    h('h2.sheet-title', {}, books > 1 ? `Export ${books} Books` : 'Export'),
    form.element,
    actions);
  return show();
}
