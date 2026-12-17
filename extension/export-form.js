import { h, fill, sheet } from './dom.js';
import { engine } from './messages.js';
import { NOT_DOWNLOADED } from './tokenizers.js';
import { catalogOf, enabledPlugins, setPluginOptions } from './plugins.js';
import { fieldsOf, optionsOf } from './plugin-manifest.js';
import { PluginOptions } from './plugin-options.js';
import {
  EXPORT_GROUPS,
  primaryExportButtonLabel,
  readLocalExportConfig,
  writeLocalExportConfig,
} from './exports.js';

export const NO_PLUGIN = 'No export plugins are enabled. Enable at least one in Settings → Plugins.';

export class ExportForm {
  constructor({ changed = () => {}, reserved = [] } = {}) {
    this.changed = changed;
    this.catalog = [];
    this.catalogReads = 0;
    this.tokenizers = [];
    this.options = new Map();
    this.reserved = reserved;
    this.selectedFormats = new Set(readLocalExportConfig().formats);
    this.status = '';
    this.isError = false;
    this.errorCode = null;
    this.busy = false;
    this.element = h('div.export-form');
  }

  static async catalog() {
    return catalogOf(await enabledPlugins());
  }

  async readCatalog() {
    const read = ++this.catalogReads;
    const catalog = await ExportForm.catalog();
    if (read === this.catalogReads) {
      this.catalog = catalog;
    }
  }

  async load() {
    let failure = null;
    const [, tokenizers] = await Promise.all([
      this.readCatalog(),
      engine('listTokenizers').catch((error) => {
        failure = error;
        return [];
      }),
    ]);
    this.tokenizers = tokenizers;
    this.build();
    this.render();
    if (failure) {
      this.say(`Couldn't load tokenizers: ${failure.message}`, true);
    }
    return this;
  }

  async reload() {
    await this.readCatalog();
    if (this.groupsBox) {
      this.drawGroups();
      this.render();
    }
  }

  get chosen() {
    return this.catalog.filter((f) => this.selectedFormats.has(f.id)).map((f) => f.id);
  }

  get chosenOptions() {
    return this.chosen.map((id) => this.options.get(id)).filter(Boolean);
  }

  get needsTokenizerDownload() {
    return this.chosenOptions.some((options) => options.needsDownload);
  }

  get exportLabel() {
    return primaryExportButtonLabel({
      formats: this.chosen, catalog: this.catalog, needsTokenizerDownload: this.needsTokenizerDownload,
    });
  }

  say(status, isError = false, code = null) {
    this.status = status;
    this.isError = isError;
    this.errorCode = code;
    this.render();
  }

  async save() {
    try {
      const set = this.chosen
        .filter((id) => this.options.has(id))
        .map((id) => [id, optionsOf(this.options.get(id).manifest, this.options.get(id).values)]);
      for (const [id, options] of set) {
        await setPluginOptions(id, options);
      }
      return writeLocalExportConfig({ configured: true, formats: [...this.selectedFormats] });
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

  build() {
    this.selectAllInput = h('input', {
      type: 'checkbox',
      'aria-label': 'Select All',
      onchange: () => this.choose(this.catalog.map((item) => item.id), this.selectAllInput.checked),
    });

    this.groupsBox = h('div.export-groups');
    this.drawGroups();

    this.statusLine = h('p.meta.export-status');
    fill(this.element,
      h('div.export-form-head',
        h('p.meta', {}, 'Choose one or more formats. Multiple formats, multi-file formats, and multi-book exports are bundled into one .zip archive. Your selection is remembered for next time.'),
        h('label.export-select-all',
          this.selectAllInput,
          h('span.export-select-all-label', {}, 'Select All'),
          h('span.meta', {}, 'All formats (.zip)'))),
      this.groupsBox,
      this.statusLine);
  }

  drawnOptions(item) {
    const drawn = this.options.get(item.id);
    if (drawn && JSON.stringify(drawn.manifest.options) === JSON.stringify(item.manifest.options)) {
      return drawn;
    }
    this.options.delete(item.id);
    if (fieldsOf(item.manifest).length) {
      this.options.set(item.id, new PluginOptions(item, this));
    }
    return this.options.get(item.id) ?? null;
  }

  drawGroups() {
    this.groupCheckboxes = new Map();
    this.formatCheckboxes = new Map();
    if (!this.catalog.length) {
      fill(this.groupsBox, h('p.hint', {}, NO_PLUGIN));
      return;
    }
    const groups = EXPORT_GROUPS.map((group) => {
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
        const box = h('input', {
          type: 'checkbox',
          'aria-label': item.label,
          onchange: () => this.choose([item.id], box.checked),
        });
        this.formatCheckboxes.set(item.id, box);
        const row = h('label.export-format-row',
          box,
          item.icon ? h('img.export-format-icon', { src: item.icon, alt: '' }) : null,
          h('span.export-format-text',
            h('span.export-format-title', {}, item.label),
            h('span.export-format-desc', {}, item.description)));
        return [row, this.drawnOptions(item)?.element];
      });
      return h('section.export-group',
        h('label.export-group-head',
          groupBox,
          h('span.export-group-title', {}, group.title),
          chosenCount),
        h('div.export-group-items', rows),
        group.id === 'embedding' ? this.reserved.map(({ site, file }) => h('p.meta.reservation', {},
          `${site} declared a reservation against AI training or data mining (in ${file}) when these pages were fetched. Please check what is permitted before sending content to a model.`)) : null);
    });
    fill(this.groupsBox, groups);
  }

  render() {
    if (!this.selectAllInput) {
      return;
    }
    const { busy, catalog, selectedFormats } = this;
    const chosen = this.chosen;
    this.selectAllInput.checked = chosen.length > 0 && chosen.length === catalog.length;
    this.selectAllInput.indeterminate = chosen.length > 0 && chosen.length < catalog.length;
    this.selectAllInput.disabled = busy || !catalog.length;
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
            this.chosenOptions.forEach((options) => options.useApproximate());
            this.say('');
          },
        }, 'Use Approximate Instead')
        : null);
    this.statusLine.hidden = !this.status && !busy;
    this.changed();
  }
}

export async function chooseExport({ books = 1, reserved = [] } = {}) {
  const actions = h('div.sheet-actions');
  const form = new ExportForm({ changed: () => renderActions(), reserved });
  function renderActions() {
    const formats = form.chosen.length;
    const together = [books > 1 ? `${books} books` : null, formats > 1 ? `${formats} formats` : null].filter(Boolean);
    fill(actions,
      together.length ? h('span.meta.sheet-note', {}, `${together.join(', ')}, saved as one .zip`) : null,
      h('button', { type: 'button', disabled: form.busy, onclick: () => done(null) }, 'Cancel'),
      h('button.primary', {
        type: 'button',
        disabled: form.busy || formats === 0,
        onclick: async () => {
          const config = await form.save();
          if (config) done(config);
        },
      }, form.exportLabel));
  }
  await form.load();
  const { done, show } = sheet('sheet.export-sheet',
    h('h2.sheet-title', {}, books > 1 ? `Export ${books} Books` : 'Export'),
    form.element,
    actions);
  return show();
}
