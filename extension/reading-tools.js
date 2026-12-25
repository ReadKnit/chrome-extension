import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';

const KEY = 'readingTools';

const THEMES = {
  light: {
    name: 'Light', scheme: 'light', page: '#ffffff', text: '#232428', link: '#394bb2', panel: '#f5f5f8', line: '#e1e1e8',
  },
  paper: {
    name: 'Paper', scheme: 'light', page: '#faf5e9', text: '#302b24', link: '#405398', panel: '#f0e9da', line: '#d9cfbc',
  },
  sepia: {
    name: 'Sepia', scheme: 'light', page: '#eddbbc', text: '#493322', link: '#813d13', panel: '#e3cfae', line: '#c4a47c',
  },
  sage: {
    name: 'Sage', scheme: 'light', page: '#dfece3', text: '#233b33', link: '#126257', panel: '#cfdfd5', line: '#a7c4b4',
  },
  dusk: {
    name: 'Dusk', scheme: 'dark', page: '#26364e', text: '#e0e7f1', link: '#9edaff', panel: '#30435e', line: '#506784',
  },
  dark: {
    name: 'Dark', scheme: 'dark', page: '#1c1c1e', text: '#e5e5ea', link: '#b1bcff', panel: '#2b2b2e', line: '#515156',
  },
  system: { name: 'Match System', scheme: 'light dark', swatch: 'linear-gradient(90deg, #ffffff 50%, #1c1c1e 50%)' },
};

const FONTS = {
  inter: { name: 'Inter', family: '"Inter Variable", system-ui, sans-serif' },
  serif: { name: 'Serif', family: 'Georgia, "Times New Roman", serif' },
  literata: { name: 'Literata', family: '"Literata Variable", Georgia, serif' },
};

const WIDTHS = {
  narrow: { name: 'Narrow column', sample: 'Narrow', css: 'body { max-width: 40em; margin: 0 auto; padding-inline: 5%; }' },
  wide: { name: 'Full width', css: 'body { max-width: none; }' },
};

const SIZES = { least: 0.6, most: 2.5, step: 0.1 };

const DEFAULTS = { theme: 'system', font: 'serif', width: 'narrow', size: 1, mode: 'single' };

function readSettings() {
  const stored = localStorage.getItem(KEY);
  let settings;
  try {
    settings = { ...DEFAULTS, ...JSON.parse(stored ?? '{}') };
  } catch {
    // A damaged preference must not prevent opening the library or popup.
    return { ...DEFAULTS };
  }
  if (['round', 'sans', 'mono'].includes(settings.font)) settings.font = 'inter';
  if (settings.font === 'lindsay') settings.font = 'literata';
  if (!Object.hasOwn(FONTS, settings.font)) settings.font = DEFAULTS.font;
  if (!Object.hasOwn(THEMES, settings.theme)) settings.theme = DEFAULTS.theme;
  const zoom = localStorage.getItem('previewZoom');
  if (zoom && !stored) settings.size = Number(zoom);
  return settings;
}

function applyTheme({ theme }) {
  const root = document.documentElement;
  const { scheme, page, text, link } = THEMES[theme];
  root.style.colorScheme = scheme;
  if (page) root.dataset.readingTheme = theme;
  else delete root.dataset.readingTheme;
  root.style.setProperty('--page', page ?? '');
  root.style.setProperty('--ink', text ?? '');
  root.style.setProperty('--page-link', link ?? '');
}

// The library can show settings or the welcome screen without an open book.
export function followReadingTheme(currentTools) {
  applyTheme(readSettings());
  window.addEventListener('storage', event => {
    if (event.key !== KEY && event.key !== null) return;
    const settings = readSettings();
    applyTheme(settings);
    const tools = currentTools?.();
    tools?.update(settings);
  });
}

export class ReadingTools {
  constructor(changed) {
    this.changed = changed;
    this.settings = readSettings();
    this.element = h('div.reading-tools', { id: 'reading-tools', role: 'group', 'aria-label': 'Reading tools', popover: 'auto' });
    this.refresh();
  }

  set(name, value) {
    const settings = { ...this.settings, [name]: value };
    localStorage.setItem(KEY, JSON.stringify(settings));
    if (name === 'theme') applyTheme(settings);
    this.update(settings);
  }

  update(settings) {
    this.settings = settings;
    const buttons = () => Array.from(this.element.querySelectorAll('button'));
    const focused = buttons().indexOf(document.activeElement);
    this.refresh();
    buttons()[focused]?.focus({ preventScroll: true });
    this.changed();
  }

  get theme() {
    return THEMES[this.settings.theme];
  }

  get colorScheme() {
    return this.theme.scheme;
  }

  get css() {
    const theme = this.theme;
    const font = FONTS[this.settings.font];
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
    // The base stylesheet already supplies Serif. Leave custom body fonts intact.
    if (font !== FONTS.serif) rules.push(`body { font-family: ${font.family}; }`);
    rules.push(WIDTHS[this.settings.width]?.css ?? '');
    return rules.join('\n');
  }

  refresh() {
    const { size } = this.settings;
    const choice = (name, value, label, content) => h('button.tool.icon-only', {
      type: 'button',
      title: label,
      'aria-label': label,
      'aria-pressed': String(this.settings[name] === value),
      onclick: () => this.set(name, value),
    }, content);
    const setting = (title, ...buttons) => h('div.tool-set', h('span.tool-label', {}, title), h('div.tool-group', buttons));
    const choices = (name, title, options, face) => setting(title,
      Object.entries(options).map(([key, option]) => choice(name, key, option.name, face(option))));
    const sized = (by) => this.set('size', Math.round(Math.min(SIZES.most, Math.max(SIZES.least, size + by)) * 10) / 10);
    fill(this.element,
      h('div.reading-heading', 'Reading tools',
        h('button', { type: 'button', onclick: () => this.element.hidePopover() }, 'Done')),
      choices('theme', 'Theme', THEMES, ({ page, swatch }) => h('span.swatch', { style: { background: page ?? swatch } })),
      choices('font', 'Font', FONTS, ({ family, name }) => h('span.sample', { style: { fontFamily: family } }, name)),
      choices('width', 'Width', WIDTHS, ({ sample, name }) => sample ?? name),
      setting('Text zoom',
        toolButton({ name: 'Zoom out', icon: ICONS.zoomOut, disabled: size <= SIZES.least, onclick: () => sized(-SIZES.step) }),
        h('button.tool.size-value', {
          type: 'button', title: 'Reset text zoom to 100%', 'aria-label': `Text zoom ${Math.round(size * 100)}%, click to reset to 100%`, onclick: () => this.set('size', 1),
        }, `${Math.round(size * 100)}%`),
        toolButton({ name: 'Zoom in', icon: ICONS.zoomIn, disabled: size >= SIZES.most, onclick: () => sized(SIZES.step) })));
  }
}
