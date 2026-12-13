// Renders manifest-declared option controls beneath a selected format in the
// Export dialog (`plugin-manifest.js`):
// - `number` / `string`: labeled text or number input;
// - `bool`: checkbox toggle;
// - `tokenizer`: preset/cached selector, custom Hugging Face/URL input, and file import.
// Controls initialize to the last saved value, falling back to manifest defaults.

import { h, fill } from './dom.js';
import { engine } from './messages.js';
import { APPROXIMATE, typeOf } from './plugin-manifest.js';

const CUSTOM = '__custom__';

const formatSize = (bytes) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1_000))} KB`);

/** Builds a labeled `<input>` control for a number or string option. */
function typed(field, declared, set, properties) {
  const input = h('input', { ...properties, required: Boolean(field.required), value: String(set ?? declared.default ?? '') });
  return {
    element: h(`label.field.option-${properties.type}`, {}, field.desc, input),
    value: () => input.value,
    render: (busy) => { input.disabled = busy; },
  };
}

/** Control builders by field type; each returns `{ element, value(), render(busy) }`. */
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

/** Tokenizer picker supporting presets, cached/imported files, and custom
 * Hugging Face repositories or URLs (downloaded to OPFS on demand or upfront). */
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
      placeholder: 'Hugging Face org/model (e.g. jinaai/jina-embeddings-v3) or tokenizer URL',
      oninput: () => {
        this.custom = this.customInput.value.trim();
        form.render();
      },
    });
    this.customRow = h('label.field', {}, 'Custom Hugging Face repository or URL', this.customInput);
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

  /** Active tokenizer specifier: a preset/cached ID or custom repo/URL. */
  get spec() {
    return this.selected === CUSTOM ? this.custom : this.selected;
  }

  value() {
    if (!this.spec) {
      throw new Error('Choose a tokenizer preset or enter a Hugging Face repository or URL.');
    }
    return this.spec;
  }

  /** True if exporting will require downloading the selected tokenizer first. */
  get needsDownload() {
    const entry = this.form.tokenizers.find((each) => each.id === this.selected);
    return Boolean((entry && !entry.builtin && !entry.cached) || (this.selected === CUSTOM && this.custom));
  }

  /** Switches to the built-in approximate estimator (no download required). */
  useApproximate() {
    this.selected = APPROXIMATE;
  }

  download() {
    const { spec } = this;
    if (!spec || spec === APPROXIMATE) return;
    this.form.working(`Downloading ${spec} into browser storage…`, async () => {
      this.form.tokenizers = await engine('pullTokenizer', { spec });
      if (this.form.tokenizers.some((each) => each.id === spec)) {
        this.selected = spec;
      }
      return `Downloaded and cached ${spec} in browser storage.`;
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
    // Fall back to the custom input if a previously saved tokenizer is no longer listed.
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
      h('option', { value: CUSTOM, selected: this.selected === CUSTOM }, 'Custom Hugging Face org/model or URL…'));
    this.select.disabled = busy;
    this.customRow.hidden = this.selected !== CUSTOM;
    this.customInput.disabled = busy;

    const entry = tokenizers.find((each) => each.id === this.selected);
    const importButton = h('button.small', { type: 'button', disabled: busy, onclick: () => this.fileInput.click() }, 'Import File…');
    if (entry) {
      const cacheRow = h('div.tokenizer-actions');
      if (entry.builtin) {
        cacheRow.append(h('span.badge.ok', {}, 'Ready offline — no download needed'));
      } else if (entry.cached) {
        cacheRow.append(
          h('span.badge.ok', {}, `Cached in browser storage (${formatSize(entry.cached_bytes || entry.size_bytes)})`),
          h('button.small', { type: 'button', disabled: busy, onclick: () => this.remove(entry.id) }, 'Remove Cached File'),
        );
      } else {
        cacheRow.append(
          h('span.badge', {}, `${formatSize(entry.size_bytes)} — downloads on first use`),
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

/** Option fieldset rendered beneath a catalog format in `ExportForm`. */
export class PluginOptions {
  constructor({ manifest, options }, form) {
    this.manifest = manifest;
    /** Rendered field controllers keyed by option name. */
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

  /** Collects current form values keyed by option name; throws if required input is missing. */
  get values() {
    return Object.fromEntries([...this.fields].map(([name, field]) => [name, field.value()]));
  }

  /** True if any tokenizer field requires a download before export. */
  get needsDownload() {
    return [...this.fields.values()].some((field) => field.needsDownload);
  }

  /** Switches every tokenizer field in this group to the approximate estimator. */
  useApproximate() {
    this.fields.forEach((field) => field.useApproximate?.());
  }

  render(busy) {
    this.fields.forEach((field) => field.render(busy));
  }
}
