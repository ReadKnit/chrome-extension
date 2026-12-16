// First-use help lives in the layout of the controls it explains. There is no
// backdrop, focus trap, viewport positioning or sequence of steps to complete.
import { h } from './dom.js';
import { ICONS } from './icons.js';

export const grip = () => h('span.grip', { 'aria-hidden': 'true', title: 'Drag to reorder or press Alt + ↑ or ↓' }, '⋮⋮');

// A redraw can replace the list while help is visible. Keep the same note and
// dismiss button until the user hides it or leaves this screen.
let note;
function show(name, ...content) {
  localStorage.setItem('guide.' + name, 'done');
  const close = h('button.quiet.hide-tips', {
    type: 'button', title: 'Hide tips (Esc)', 'aria-label': 'Hide tips', innerHTML: ICONS.close,
    onclick: hide,
  });
  note = h('aside.guide.' + name, { 'aria-label': name === 'capture' ? 'Page tips' : 'Reading tips' }, ...content, close);
  document.addEventListener('keydown', escape);
}

function escape(event) {
  if (event.key === 'Escape') hide();
}

function hide() {
  if (!note) return;
  note.remove();
  note = null;
  document.querySelectorAll('.guide-label').forEach((label) => label.remove());
  document.removeEventListener('keydown', escape);
}

export function captureTips(outline, replay = false) {
  if (!note && !replay && localStorage.getItem('guide.capture')) return;
  const multiple = Boolean(outline.querySelector('input:enabled'));
  if (note && note.classList.contains('multiple') !== multiple) hide();
  if (!note) {
    show('capture', h('div',
      multiple ? h('div', {}, 'Checked pages become chapters. This page is always included.') : null,
      h('div.row-key',
        multiple ? h('span', grip(), 'Drag to reorder') : null,
        h('span', 'Hover a row and click', h('span.plus-key', { innerHTML: ICONS.plus }), 'to add a link.'))));
    note.classList.toggle('multiple', multiple);
  }
  outline.after(note);
}

export function readingTips(screen, row, replay = false) {
  if (!row || !screen) return hide();
  if (note && note.dataset.book !== row.dataset.book) hide();
  if (!note && !replay && localStorage.getItem('guide.library')) return;
  if (!note) {
    show('library', h('span', {}, 'Right-click a book to organize it.'));
    note.dataset.book = row.dataset.book;
  }
  row.after(note);
  if (replay) note.scrollIntoView({ block: 'nearest' });

  // Name the actual buttons, so using them works exactly as usual.
  if (!screen.toolbar.querySelector('.guide-label')) {
    for (const [button, label] of [
      [screen.refetchButton, 'Refetch'], [screen.speakButton, 'Listen'],
      [screen.toolsButton, 'Font & color'], [screen.settingsButton, 'Settings'],
    ]) button.append(h('span.guide-label', {}, label));
    screen.chapterLabel.before(h('span.guide-label', {}, 'Chapters'));
  }
}
