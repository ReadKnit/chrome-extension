// A plugin's options, as Export shows them under the plugin's format while
// the format is selected. They are the fields that the plugin's manifest
// declares (plugin-manifest.js), group by group. Each field is drawn
// according to its type, the same way for every plugin:
// - a number or text: an input field labelled with its `desc`;
// - true or false: a checkbox;
// - a tokenizer: one of those the extension lists, downloaded once into its
//   OPFS, or imported from a file.
// Each field shows the value the user last set, or otherwise the default
// that the manifest declares.

import { h, fill } from './dom.js';
import { engine } from './messages.js';
import { APPROXIMATE, typeOf } from './plugin-manifest.js';

const CUSTOM = '__custom__';

const formatSize = (bytes) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1_000))} KB`);

/** Returns an input field for a number or for text. `value()` returns what
 * is typed. */
function typed(field, declared, set, properties) {
  const input = h('input', { ...properties, required: Boolean(field.required), value: String(set ?? declared.default ?? '') });
  return {
    element: h(`label.field.option-${properties.type}`, {}, field.desc, input),
    value: () => input.value,
    render: (busy) => { input.disabled = busy; },
  };
}

/** The field builders, by type. Each `(field, declared, set, form)` returns
 * `{ element, value(), render(busy) }`. `set` is the value the user last
 * set for the field. */
const FIELDS = {
  number: (field, declared, set) => typed(field, declared, set, { type: 'number', min: declared.min, max: declared.max, step: 1 }),
  string: (field, declared, set) => typed(field, declared, set, { type: 'text', minLength: declared.minLength, maxLength: declared.maxLength }),
  bool(field, declared, set) {
    const input = h('input', { type: 'checkbox', checked: Boolean(set ?? declared.default) });
    return {
      element: h('label.toggle', {}, input, field.desc),
      value: () => input.checked,
      render: (busy) => { input.disabled = busy; },
    };
  },
  tokenizer: (field, declared, set, form) => new TokenizerField(field, set ?? declared.default ?? APPROXIMATE, form),
};

/** A field that selects the tokenizer to count with. It is either one the
 * extension lists (the estimate, its presets, and those downloaded or
 * imported), or one named by a HuggingFace model or a URL. A named
 * tokenizer is downloaded into OPFS when it is first used in an export, or
 * immediately. */
class TokenizerField {
  constructor(field, set, form) {
    this.form = form;
    this.selected = set;
    this.custom = '';
    this.select = h('select.candidates', {
      onchange: () => {
        this.selected = this.select.value;
        form.say('');
      },
    });
    this.customInput = h('input', {
      placeholder: 'HuggingFace org/model (e.g. jinaai/jina-embeddings-v3) or tokenizer URL',
      oninput: () => {
        this.custom = this.customInput.value.trim();
        form.render();
      },
    });
    this.customRow = h('label.field', {}, 'Custom HuggingFace repository or URL', this.customInput);
    this.details = h('div.tokenizer-details');
    this.fileInput = h('input', {
      type: 'file',
      accept: '.json,.tiktoken',
      hidden: true,
      onchange: () => {
        const file = this.fileInput.files?.[0];
        this.fileInput.value = '';
        if (file) this.import(file);
      },
    });
    this.element = h('div.option-tokenizer', h('label.field', {}, field.desc, this.select), this.customRow, this.details, this.fileInput);
  }

  /** The selected tokenizer: the id of a listed one, or what the user typed. */
  get spec() {
    return this.selected === CUSTOM ? this.custom : this.selected;
  }

  value() {
    if (!this.spec) {
      throw new Error('Choose a tokenizer preset or enter a HuggingFace repository.');
    }
    return this.spec;
  }

  /** Whether exporting must first download the selected tokenizer. */
  get needsDownload() {
    const entry = this.form.tokenizers.find((each) => each.id === this.selected);
    return Boolean((entry && !entry.builtin && !entry.cached) || (this.selected === CUSTOM && this.custom));
  }

  /** Selects the estimate, which needs no download. */
  useApproximate() {
    this.selected = APPROXIMATE;
  }

  download() {
    const { spec } = this;
    if (!spec || spec === APPROXIMATE) return;
    this.form.working(`Downloading ${spec} into browser OPFS…`, async () => {
      this.form.tokenizers = await engine('pullTokenizer', { spec });
      if (this.form.tokenizers.some((each) => each.id === spec)) {
        this.selected = spec;
      }
      return `Cached ${spec} offline in browser storage.`;
    });
  }

  remove(id) {
    this.form.working('', async () => {
      this.form.tokenizers = await engine('deleteTokenizer', { id });
      if (!this.form.tokenizers.some((each) => each.id === this.selected)) {
        this.selected = APPROXIMATE;
      }
      return `Removed cached tokenizer ${id}.`;
    });
  }

  import(file) {
    this.form.working(`Importing ${file.name}…`, async () => {
      const result = await engine('importTokenizer', { filename: file.name, text: await file.text() });
      this.form.tokenizers = result.tokenizers;
      this.selected = result.imported.id;
      return `Imported and cached ${result.imported.label} in browser storage.`;
    });
  }

  render(busy) {
    const { tokenizers } = this.form;
    // A tokenizer that is no longer listed (its cache was removed, or it was
    // never downloaded) is treated as one the user named.
    if (this.selected !== CUSTOM && !tokenizers.some((each) => each.id === this.selected)) {
      this.custom = this.selected;
      this.customInput.value = this.custom;
      this.selected = CUSTOM;
    }
    fill(this.select,
      tokenizers.map((each) => {
        const badge = each.builtin ? 'Built-in' : each.cached ? 'Cached' : formatSize(each.size_bytes);
        return h('option', { value: each.id, selected: each.id === this.selected }, `${each.label} [${badge}]`);
      }),
      h('option', { value: CUSTOM, selected: this.selected === CUSTOM }, 'Custom HuggingFace org/model or URL…'));
    this.select.disabled = busy;
    this.customRow.hidden = this.selected !== CUSTOM;
    this.customInput.disabled = busy;

    const entry = tokenizers.find((each) => each.id === this.selected);
    const importButton = h('button.small', { type: 'button', disabled: busy, onclick: () => this.fileInput.click() }, 'Import File…');
    if (entry) {
      const cacheRow = h('div.tokenizer-actions');
      if (entry.builtin) {
        cacheRow.append(h('span.badge.ok', {}, 'Ready offline — zero download'));
      } else if (entry.cached) {
        cacheRow.append(
          h('span.badge.ok', {}, `Cached in OPFS (${formatSize(entry.cached_bytes || entry.size_bytes)})`),
          h('button.small', { type: 'button', disabled: busy, onclick: () => this.remove(entry.id) }, 'Remove Cache'),
        );
      } else {
        cacheRow.append(
          h('span.badge', {}, `${formatSize(entry.size_bytes)} download on first use`),
          h('button.small', { type: 'button', disabled: busy, onclick: () => this.download() }, 'Download Now'),
        );
      }
      cacheRow.append(importButton);
      fill(this.details, entry.models?.length ? h('span.meta', {}, `Models: ${entry.models.join(', ')}`) : null, cacheRow);
    } else {
      fill(this.details, h('div.tokenizer-actions',
        h('button.small', { type: 'button', disabled: busy || !this.custom, onclick: () => this.download() }, 'Download & Verify'),
        importButton));
    }
  }
}

/** The options of the format `item` of Export's catalog. `manifest` is the
 * plugin's manifest and `options` is what the user last set. `form` is the
 * Export form that shows them. It provides the status message, the busy
 * state, and the tokenizers it listed. */
export class PluginOptions {
  constructor({ manifest, options }, form) {
    this.manifest = manifest;
    /** The drawn fields, keyed by name */
    this.fields = new Map();
    this.element = h('div.plugin-options', manifest.options.map((group) => h('fieldset.option-group',
      group.group ? h('legend', {}, group.group) : null,
      group.fields.map((field) => {
        const [type, declared] = typeOf(field);
        const drawn = FIELDS[type](field, declared, options[field.name], form);
        this.fields.set(field.name, drawn);
        return drawn.element;
      }))));
  }

  /** The value of each option, keyed by name, as typed and selected. Throws
   * the reason an option is not set. */
  get values() {
    return Object.fromEntries([...this.fields].map(([name, field]) => [name, field.value()]));
  }

  /** Whether exporting must first download a selected tokenizer. */
  get needsDownload() {
    return [...this.fields.values()].some((field) => field.needsDownload);
  }

  /** Selects the estimate for every tokenizer option. */
  useApproximate() {
    this.fields.forEach((field) => field.useApproximate?.());
  }

  render(busy) {
    this.fields.forEach((field) => field.render(busy));
  }
}
