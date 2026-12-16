// Reader preview controls (theme, font, column width, and text size) shown in
// a collapsible bar beneath the book toolbar. Settings persist in `localStorage`
// and apply across all books in the preview without modifying exported files.

import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';

const KEY = 'readingTools';

/** Preview themes, each defining its CSS `color-scheme` and palette. `system`
 * follows the OS light/dark appearance. */
const THEMES = {
  light: { name: 'Light', scheme: 'light', swatch: '#ffffff', page: '#ffffff', text: '#1d1d1f' },
  paper: {
    name: 'Paper', scheme: 'light', swatch: '#faf7f0', page: '#faf7f0', text: '#26221c', link: '#2f45b5', panel: '#f0ebdf', line: '#dfd8c8',
  },
  sepia: {
    name: 'Sepia', scheme: 'light', swatch: '#efe6d0', page: '#f4ecd8', text: '#4b3a2a', link: '#8a4b0f', panel: '#eadfc6', line: '#cdbb98',
  },
  dusk: {
    name: 'Dusk', scheme: 'dark', swatch: '#2c2e35', page: '#2c2e35', text: '#dddee4', link: '#aab4ff', panel: '#363841', line: '#454752',
  },
  dark: { name: 'Dark', scheme: 'dark', swatch: '#1c1c1e', page: '#1c1c1e', text: '#e5e5ea' },
  system: { name: 'Match System', scheme: 'light dark', swatch: 'linear-gradient(90deg, #ffffff 50%, #1c1c1e 50%)' },
};

const FONTS = {
  original: { name: 'Book default', family: null, sample: 'inherit' },
  sans: { name: 'Sans-serif', family: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif' },
  serif: { name: 'Serif', family: '"Iowan Old Style", "Palatino Linotype", Georgia, "Times New Roman", serif' },
  mono: { name: 'Monospace', family: 'ui-monospace, Menlo, Consolas, monospace' },
};

const WIDTHS = {
  narrow: { name: 'Narrow column', css: 'body { max-width: 40em; margin: 0 auto; padding-inline: 5%; }' },
  wide: { name: 'Full width', css: 'body { max-width: none; }' },
};

const SIZES = { least: 0.6, most: 2.5, step: 0.1 };

const DEFAULTS = { theme: 'system', font: 'original', width: 'narrow', size: 1 };

/** Renders a minimalist horizontal-lines SVG icon for column-width buttons. */
const lines = (left, right) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${[3, 6.5, 10, 13.5]
  .map((y) => `<rect x="${left}" y="${y - 0.75}" width="${right - left}" height="1.5" rx="0.75" fill="currentColor"/>`).join('')}</svg>`;

export class ReadingTools {
  /** Invokes `changed` when a setting updates and `toggled` when the bar opens or closes. */
  constructor(changed, toggled) {
    this.changed = changed;
    this.toggled = toggled;
    this.settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    // Migrate legacy `previewZoom` preference if present.
    const zoom = localStorage.getItem('previewZoom');
    if (zoom && !localStorage.getItem(KEY)) {
      this.settings.size = Number(zoom);
    }
    this.open = false;
    this.element = h('div.reading-tools', { id: 'reading-tools', role: 'group', 'aria-label': 'Reading tools', inert: true });
    this.refresh();
  }

  set(name, value) {
    this.settings[name] = value;
    localStorage.setItem(KEY, JSON.stringify(this.settings));
    this.refresh();
    this.changed();
  }

  toggle(open = !this.open) {
    this.open = open;
    this.element.classList.toggle('open', open);
    this.element.inert = !open;
    this.toggled();
  }

  /** CSS `color-scheme` applied to the preview iframe. */
  get colorScheme() {
    return THEMES[this.settings.theme]?.scheme ?? 'light dark';
  }

  /** Stylesheet snippet injected into the preview iframe after the chapter's CSS. */
  get css() {
    const theme = THEMES[this.settings.theme] ?? THEMES.system;
    const font = FONTS[this.settings.font] ?? FONTS.original;
    const rules = [`html { color-scheme: ${this.colorScheme}; zoom: ${this.settings.size}; }`];
    if (theme.page) {
      rules.push(`html { background: ${theme.page}; color: ${theme.text}; }`);
    }
    if (theme.link) {
      rules.push(`:root { --rk-accent: ${theme.link}; }`, `a { color: ${theme.link}; }`,
        `code, samp, tt, pre, th { background-color: ${theme.panel}; }`,
        `pre code { background-color: transparent; }`,
        `hr, blockquote, pre, kbd, th, td { border-color: ${theme.line}; }`,
        `.source_host, .credits { color: ${theme.text}; opacity: 0.7; }`);
    }
    if (font.family) {
      rules.push(`body { font-family: ${font.family}; }`);
    }
    rules.push(WIDTHS[this.settings.width]?.css ?? '');
    return rules.join('\n');
  }

  refresh() {
    const { size } = this.settings;
    // Uniform-size toggle button for a single option.
    const choice = (name, value, label, content) => h('button.tool.icon-only', {
      type: 'button',
      title: label,
      'aria-label': label,
      'aria-pressed': String(this.settings[name] === value),
      onclick: () => this.set(name, value),
    }, content);
    // Labeled capsule group for one setting.
    const setting = (title, ...buttons) => h('div.tool-set', h('span.tool-label', {}, title), h('div.tool-group', buttons));
    // Builds a labeled option group using `face` to render each button's content.
    const choices = (name, title, options, face) => setting(title,
      Object.entries(options).map(([key, option]) => choice(name, key, option.name, face(option))));
    const sized = (by) => this.set('size', Math.round(Math.min(SIZES.most, Math.max(SIZES.least, size + by)) * 10) / 10);
    fill(this.element,
      choices('theme', 'Theme', THEMES, ({ swatch }) => h('span.swatch', { style: { background: swatch } })),
      choices('font', 'Font', FONTS, ({ family }) => h('span.sample', { style: { fontFamily: family ?? 'inherit' } }, 'Aa')),
      setting('Width', Object.entries(WIDTHS).map(([key, { name }]) => choice('width', key, name,
        h('span.tool-icon', { innerHTML: key === 'narrow' ? lines(4, 12) : lines(1, 15) })))),
      setting('Size',
        toolButton({ name: 'Smaller text', icon: ICONS.minus, disabled: size <= SIZES.least, onclick: () => sized(-SIZES.step) }),
        h('button.tool.size-value', {
          type: 'button', title: 'Reset text size to 100%', 'aria-label': `Text size ${Math.round(size * 100)}%, click to reset to 100%`, onclick: () => this.set('size', 1),
        }, `${Math.round(size * 100)}%`),
        toolButton({ name: 'Larger text', icon: ICONS.plus, disabled: size >= SIZES.most, onclick: () => sized(SIZES.step) })));
  }
}
