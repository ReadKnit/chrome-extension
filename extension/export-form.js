// Export format selection form and modal dialog (`chooseExport`). Lists
// enabled plugins grouped by manifest category (`Reading`,
// `Embedding / LLM-Friendly`, `PKB`, `Supported Cloud Docs`, and `Plugins`
// for ungrouped plugins) with per-group and global Select All checkboxes,
// plugin icons, and manifest-declared options (`plugin-options.js`),
// pre-populated with the last saved selection and option values.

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

/** Message displayed in Export when all plugins are disabled. */
export const NO_PLUGIN = 'No export plugins are enabled. Enable at least one in Settings → Plugins.';

export class ExportForm {
  /** Initializes the form from the persisted format selection. Invokes
   * `changed` whenever selection or busy state updates; call `load()` to
   * populate the plugin catalog and tokenizers. */
  constructor({ changed = () => {}, reserved = [] } = {}) {
    this.changed = changed;
    this.catalog = [];
    /** Monotonic catalog load counter so overlapping reloads keep the latest. */
    this.catalogReads = 0;
    /** Cached/preset tokenizers available for tokenizer-type options. */
    this.tokenizers = [];
    /** Active `PluginOptions` instances keyed by format ID. */
    this.options = new Map();
    /** AI/data-mining reservation notices (`[{ site, file }]`) recorded on exported books. */
    this.reserved = reserved;
    this.selectedFormats = new Set(readLocalExportConfig().formats);
    this.status = '';
    this.isError = false;
    /** Optional machine-readable code for the displayed error status. */
    this.errorCode = null;
    this.busy = false;
    this.element = h('div.export-form');
  }

  /** Fetches the catalog of currently enabled export plugins. */
  static async catalog() {
    return catalogOf(await enabledPlugins());
  }

  /** Reloads the enabled plugin catalog, keeping the latest response when
   * reloads overlap. */
  async readCatalog() {
    const read = ++this.catalogReads;
    const catalog = await ExportForm.catalog();
    if (read === this.catalogReads) {
      this.catalog = catalog;
    }
  }

  /** Loads the plugin catalog and available tokenizers, builds the form, and
   * surfaces any tokenizer-loading error. */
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

  /** Refreshes the format list after plugin changes while preserving selection
   * and option values. */
  async reload() {
    await this.readCatalog();
    if (this.groupsBox) {
      this.drawGroups();
      this.render();
    }
  }

  /** Selected format IDs present in the active catalog, in catalog order. */
  get chosen() {
    return this.catalog.filter((f) => this.selectedFormats.has(f.id)).map((f) => f.id);
  }

  /** `PluginOptions` controllers for the currently selected formats. */
  get chosenOptions() {
    return this.chosen.map((id) => this.options.get(id)).filter(Boolean);
  }

  /** True if any selected format requires downloading a tokenizer first. */
  get needsTokenizerDownload() {
    return this.chosenOptions.some((options) => options.needsDownload);
  }

  /** Primary action button label reflecting the active selection. */
  get exportLabel() {
    return primaryExportButtonLabel({
      formats: this.chosen, catalog: this.catalog, needsTokenizerDownload: this.needsTokenizerDownload,
    });
  }

  /** Updates the inline status line (optionally styled as an error with `code`). */
  say(status, isError = false, code = null) {
    this.status = status;
    this.isError = isError;
    this.errorCode = code;
    this.render();
  }

  /** Validates and persists the format selection and per-plugin options for
   * selected formats. Returns the saved config, or null on validation error.
   * Disabled plugins remain checked in storage so re-enabling restores them. */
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

  /** Runs async `work` while disabling form controls and showing `doing`. */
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

  /** Adds (`chosen: true`) or removes (`chosen: false`) format IDs from the selection. */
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

  /** Returns (reusing if unchanged) the `PluginOptions` controller for `item`,
   * or null if the plugin declares no options. */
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

  /** Renders non-empty format groups with per-group Select All checkboxes, or
   * the empty-state notice when all plugins are disabled. */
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

/** Opens the centered Export modal for one or more `books`, displaying any
 * AI/data-mining `reserved` notices under the Embedding group. Resolves with
 * the saved export config, or null if canceled via Cancel, Escape, or backdrop. */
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
