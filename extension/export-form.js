// The form for choosing export formats. It lists the formats that the
// enabled plugins write, grouped as their manifests specify (`Reading`,
// `Embedding / LLM-Friendly`, `PKB`, `Supported Cloud Docs`, and `Plugins`
// for a plugin that names no group). Each format has its plugin's icon.
// Each group has a Select All checkbox, and one more covers every format.
// Under a selected format, the form shows the options that its plugin's
// manifest declares (plugin-options.js).
//
// Export shows this form each time, in a dialog in the middle of the window
// (`chooseExport`). The form starts with the stored selection and with the
// last values set for each plugin's options.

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

/** The message Export shows while every plugin is disabled. */
export const NO_PLUGIN = 'No plugin is enabled to export with. Enable one in Settings → Plugins.';

export class ExportForm {
  /** Creates a form that shows the stored selection. `changed` is called when
   * the selection, or what the form is doing, changes. `load()` fills the
   * form in. */
  constructor({ changed = () => {}, reserved = [] } = {}) {
    this.changed = changed;
    this.catalog = [];
    /** The number of times the formats were read. The result of the last read is the one used. */
    this.catalogReads = 0;
    /** The tokenizers the extension lists, for the options that select one */
    this.tokenizers = [];
    /** The drawn options of the formats that declare any, keyed by format id */
    this.options = new Map();
    /** The sites of the exported books that reserved their pages from AI
     * uses when they were fetched: `[{site, file}]`, as the books store them */
    this.reserved = reserved;
    this.selectedFormats = new Set(readLocalExportConfig().formats);
    this.status = '';
    this.isError = false;
    /** The code of the error shown in the status, when it has one */
    this.errorCode = null;
    this.busy = false;
    this.element = h('div.export-form');
  }

  /** Returns the formats Export lists: those that the enabled plugins write. */
  static async catalog() {
    return catalogOf(await enabledPlugins());
  }

  /** Reads the formats Export lists again. When reads overlap, the result of
   * the one started last is used, so a plugin enabled while the form loads
   * stays listed. */
  async readCatalog() {
    const read = ++this.catalogReads;
    const catalog = await ExportForm.catalog();
    if (read === this.catalogReads) {
      this.catalog = catalog;
    }
  }

  /** Reads the formats Export lists and the tokenizers the extension lists,
   * then draws the form. Shows an error if the tokenizers cannot be read. */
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
      this.say(`Couldn't list the tokenizers: ${failure.message}`, true);
    }
    return this;
  }

  /** Lists the formats again, from the plugins enabled now. Keeps the
   * selection and the option values. */
  async reload() {
    await this.readCatalog();
    if (this.groupsBox) {
      this.drawGroups();
      this.render();
    }
  }

  /** The ids of the selected formats, in the catalog's order. */
  get chosen() {
    return this.catalog.filter((f) => this.selectedFormats.has(f.id)).map((f) => f.id);
  }

  /** The drawn options of the selected formats. */
  get chosenOptions() {
    return this.chosen.map((id) => this.options.get(id)).filter(Boolean);
  }

  /** Whether exporting must first download a selected tokenizer. */
  get needsTokenizerDownload() {
    return this.chosenOptions.some((options) => options.needsDownload);
  }

  /** The label of a button that exports the selection. */
  get exportLabel() {
    return primaryExportButtonLabel({
      formats: this.chosen, catalog: this.catalog, needsTokenizerDownload: this.needsTokenizerDownload,
    });
  }

  /** Shows `status`. Pass `isError` for an error, and its `code` when it has one. */
  say(status, isError = false, code = null) {
    this.status = status;
    this.isError = isError;
    this.errorCode = code;
    this.render();
  }

  /** Stores the selection for the next Export. For each selected format, it
   * also stores the values of its plugin's options, once each value is valid
   * for its field. Returns the selection. If it cannot be stored, shows why
   * and returns null. A selected format whose plugin is disabled stays
   * selected, for when the plugin is enabled again. The export skips it. */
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

  /** Runs `work` with the form disabled. Shows `doing` while it runs, then its result. */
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

  /** Selects `ids`, or deselects them when `chosen` is false. */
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
        h('p.meta', {}, 'Choose a single format, or select multiple formats to bundle them into one .zip archive. Your selection is remembered for one-click export.'),
        h('label.export-select-all',
          this.selectAllInput,
          h('span.export-select-all-label', {}, 'Select All'),
          h('span.meta', {}, 'All formats (.zip)'))),
      this.groupsBox,
      this.statusLine);
  }

  /** Returns the drawn options of the format `item`: the options it declares.
   * Their values are kept while the declared options stay the same. Returns
   * nothing for a format that declares no options. */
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

  /** Draws the groups of the catalog's formats, each with its Select All. A
   * group with no format is omitted. When every plugin is disabled, the form
   * says so. */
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
          `${site} reserved its pages from AI training or data mining (its ${file}) when they were fetched. What a model may be given of them is for you to check.`)) : null);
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

/** Shows Export's dialog in the middle of the window, with the formats last
 * selected. Its button exports them for the book, or for the `books`
 * selected as one .zip. `reserved` lists the sites that reserved their
 * pages from AI uses when they were fetched. They are shown under the
 * formats written for a model. Resolves with the selection, which is stored
 * for the next time, or with null when the user cancels with Cancel,
 * Escape, or a click outside the dialog. */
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
