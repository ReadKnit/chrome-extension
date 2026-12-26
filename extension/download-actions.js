import { h } from './dom.js';
import { ICONS, toolButton } from './icons.js';

export function downloadActions(onCancel, ...buttons) {
  const cancel = h('button.cancel', { onclick: () => confirmMode(true) }, 'Cancel');
  const controls = h('span.fetch-controls', cancel, buttons);
  const keep = toolButton({ name: 'Keep downloading', icon: ICONS.dismiss, onclick: () => confirmMode(false) });
  const confirm = toolButton({
    name: 'Confirm cancellation', icon: ICONS.check, className: '.destructive',
    onclick: () => {
      confirmMode(false);
      onCancel();
    },
  });
  const prompt = h('span.fetch-confirm', {
    inert: true, role: 'group', 'aria-label': 'Cancel download?',
    onkeydown: (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      confirmMode(false);
    },
  }, h('strong', 'Cancel download?'), keep, confirm);
  let unlock;

  function confirmMode(asking) {
    controls.inert = asking;
    prompt.inert = !asking;
    // A second tap at the same position must not confirm cancellation.
    clearTimeout(unlock);
    confirm.disabled = true;
    if (asking) unlock = setTimeout(() => { confirm.disabled = false; }, 280);
    (asking ? keep : cancel).focus({ preventScroll: true });
  }

  function update({ state, cancelling, exporting }, title) {
    const busy = state === 'fetching';
    cancel.hidden = !busy;
    cancel.disabled = cancelling;
    cancel.title = exporting ? 'Cancel the export only' : title;
    const question = exporting ? 'Cancel export?' : 'Cancel download?';
    prompt.firstElementChild.textContent = question;
    prompt.setAttribute('aria-label', question);
    if (controls.inert && (!busy || cancel.disabled)) confirmMode(false);
  }
  const element = h('span.fetch-actions', {
    // A second click during the slide must leave Escape working on the focused button.
    onmousedown: (event) => {
      if (!prompt.inert && !event.target.closest('button')) event.preventDefault();
    },
  }, controls, prompt);
  return { element, update };
}
