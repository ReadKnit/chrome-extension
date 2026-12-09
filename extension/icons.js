// The icons of the toolbars over a book, drawn in the text color, and their
// buttons. A button shows only its icon, and its name on hover.

import { h } from './dom.js';

/** Returns an SVG icon made of `paths`, drawn with lines `stroke` wide. */
export const svg = (paths, stroke = 1.5) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const ICONS = {
  back: svg('<path d="M10 3 5 8l5 5"/>'),
  forward: svg('<path d="m6 3 5 5-5 5"/>'),
  refetch: svg('<path d="M13.2 8.6A5.2 5.2 0 1 1 11.6 4"/><path d="M12.6 1.8v2.9H9.7"/>'),
  export: svg('<path d="M8 2.2v7.6"/><path d="m4.8 6.8 3.2 3.2 3.2-3.2"/><path d="M2.8 11.2v1.6a1 1 0 0 0 1 1h8.4a1 1 0 0 0 1-1v-1.6"/>'),
  chapters: svg('<circle cx="3" cy="4.5" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="11.5" r=".9" fill="currentColor" stroke="none"/><path d="M6 4.5h7.5M6 8h7.5M6 11.5h7.5"/>'),
  settings: svg('<path stroke-width="1.25" d="M6.63 3.51 L6.91 1.49 L9.09 1.49 L9.37 3.51 L10.21 3.85 L11.83 2.63 L13.37 4.17 L12.15 5.79 L12.49 6.63 L14.51 6.91 L14.51 9.09 L12.49 9.37 L12.15 10.21 L13.37 11.83 L11.83 13.37 L10.21 12.15 L9.37 12.49 L9.09 14.51 L6.91 14.51 L6.63 12.49 L5.79 12.15 L4.17 13.37 L2.63 11.83 L3.85 10.21 L3.51 9.37 L1.49 9.09 L1.49 6.91 L3.51 6.63 L3.85 5.79 L2.63 4.17 L4.17 2.63 L5.79 3.85Z"/><circle cx="8" cy="8" r="2"/>'),
  text: svg('<path d="m1.8 13 3.8-9.5L9.4 13M3.1 9.9h5M10.2 13l2.4-6 2.4 6M11 11.1h3.2"/>'),
  dismiss: svg('<path d="m5 5 6 6M11 5l-6 6"/>'),
  close: svg('<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>'),
  minus: svg('<path d="M3.5 8h9"/>'),
  plus: svg('<path d="M3.5 8h9M8 3.5v9"/>'),
  speak: svg('<path d="M2.5 6.2h2.3L8.2 3.3v9.4L4.8 9.8H2.5z"/><path d="M10.6 5.6a3.4 3.4 0 0 1 0 4.8M12.4 3.8a6 6 0 0 1 0 8.4"/>'),
  play: svg('<path fill="currentColor" d="M5 3.2v9.6L12.6 8z"/>'),
  pause: svg('<path d="M5.5 3.5v9M10.5 3.5v9"/>'),
  previous: svg('<path d="M4 3.5v9"/><path fill="currentColor" d="M12.5 3.5v9L6.2 8z"/>'),
  next: svg('<path d="M12 3.5v9"/><path fill="currentColor" d="M3.5 3.5v9L9.8 8z"/>'),
  chevron: svg('<path d="m4 6 4 4 4-4"/>'),
  author: svg('<circle cx="8" cy="5.4" r="2.7"/><path d="M2.8 13.6a5.2 5.2 0 0 1 10.4 0"/>'),
  day: svg('<rect x="2.3" y="3.3" width="11.4" height="10.2" rx="1.8"/><path d="M2.3 6.7h11.4M5.4 1.9v2.6M10.6 1.9v2.6"/>'),
  link: svg('<path d="M9.2 2.8h4v4M13.2 2.8 7.6 8.4"/><path d="M11.6 9.4v2.8a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h2.8"/>'),
  watch: svg('<circle cx="8" cy="8" r="5.8"/><path d="M8 4.6V8l2.3 1.4"/>'),
  library: svg('<path d="M3.2 2.6v10.6M6.6 2.6v10.6M9.7 4.2l2.9 9M1.8 13.4h12.4"/>'),
  plugin: svg('<path d="M6 2v3.5M10 2v3.5M4 5.5h8v2.5a4 4 0 0 1-8 0zM8 12v2.5"/>'),
  sidebar: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25"/><path d="M6.25 2.75v10.5"/>'),
};

/** Returns a toolbar button: its icon, its accessible name (`name`), and a
 * tooltip that describes what it does (`title`, or otherwise its name). */
export function toolButton({ name, icon, className = '', ...properties }) {
  return h(`button.tool.icon-only${className}`, { type: 'button', 'aria-label': name, title: name, ...properties },
    h('span.tool-icon', { innerHTML: icon }));
}
