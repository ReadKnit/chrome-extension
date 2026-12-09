// Picking links in a page. While picking is on, the element under the
// pointer that contains links is highlighted. A click selects it, and a
// second click deselects it, instead of following its links. Each change
// sends the HTML of the selected elements to the engine, which adds their
// links where the user is adding links in New Book. A banner shows
// instructions and what was picked. The popup closes while the user picks,
// and shows the picked links in the list when it opens again. The popup
// injects this script. Picking is turned on and off with
// `window.__readknitSetPicking`.

(() => {
  if (window.__readknitSetPicking) {
    return;
  }
  const HIGHLIGHTED = '_readknit_highlighted';
  const SELECTED = '_readknit_selected';
  let picking = false;

  const style = document.createElement('style');
  style.textContent = `
    .${HIGHLIGHTED} { transition: all 300ms ease-in-out; background: #fff2ac !important; color: #0a0a0a !important; opacity: 0.4; }
    .${SELECTED} { transition: all 300ms ease-in-out; background: #fff2ac !important; color: #0a0a0a !important; opacity: 1; }
    .${SELECTED} a { color: #0a0a0a !important; }
  `;
  document.documentElement.append(style);

  const banner = document.createElement('div');
  banner.setAttribute('style', [
    'position: fixed', 'z-index: 2147483647', 'top: 12px', 'left: 50%', 'transform: translateX(-50%)',
    'background: #1d1d1f', 'color: #fff', 'font: 13px/1.4 -apple-system, system-ui, sans-serif',
    'padding: 8px 12px', 'border-radius: 8px', 'box-shadow: 0 4px 16px rgb(0 0 0 / 0.3)',
    'display: flex', 'gap: 10px', 'align-items: center',
  ].join(';'));
  const bannerText = document.createElement('span');
  const done = document.createElement('button');
  done.textContent = 'Done';
  done.setAttribute('style', 'font: inherit; border: none; border-radius: 6px; padding: 3px 10px; background: #0a64d8; color: #fff; cursor: pointer');
  done.addEventListener('click', (event) => {
    event.stopPropagation();
    window.__readknitSetPicking(false);
  });
  banner.append(bannerText, done);
  const say = (text) => {
    bannerText.textContent = text;
  };

  /** Returns whether `target` can be picked: only an element that contains
   * links, and only while picking is on. */
  const canPick = (target) => picking && target instanceof Element && !banner.contains(target)
    && !['html', 'body'].includes(target.tagName.toLowerCase()) && target.querySelector('a');

  async function reportSelection() {
    const selected = [...document.querySelectorAll(`.${SELECTED}`)];
    const answer = await chrome.runtime.sendMessage({
      type: 'picked',
      url: location.href,
      html: selected.map((element) => `<div>${element.outerHTML}</div>`).join(''),
    });
    const count = answer?.value?.count ?? 0;
    if (selected.length) {
      say(count ? `${count} page${count === 1 ? '' : 's'} picked. Open ReadKnit again to see ${count === 1 ? 'it' : 'them'} in the list.` : 'That part of the page holds no links to pages. Pick another.');
    }
  }

  document.addEventListener('mouseover', (event) => {
    if (canPick(event.target)) {
      event.stopPropagation();
      event.target.classList.add(HIGHLIGHTED);
    }
  }, true);

  document.addEventListener('mouseout', (event) => {
    if (event.target instanceof Element) {
      event.target.classList.remove(HIGHLIGHTED);
    }
  }, true);

  document.addEventListener('click', (event) => {
    if (!canPick(event.target)) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const target = event.target;
    if (target.classList.contains(SELECTED)) {
      target.classList.remove(SELECTED);
    } else {
      const ancestor = target.closest(`.${SELECTED}`);
      if (ancestor) {
        ancestor.classList.remove(SELECTED);
      } else {
        // A picked element replaces the picked elements inside it.
        target.querySelectorAll(`.${SELECTED}`).forEach((child) => child.classList.remove(SELECTED));
      }
      target.classList.add(SELECTED);
    }
    reportSelection();
  }, true);

  window.__readknitSetPicking = (on) => {
    picking = on;
    if (on) {
      // Picking starts with nothing picked. What was picked before is already in
      // the list.
      document.querySelectorAll(`.${SELECTED}`).forEach((element) => element.classList.remove(SELECTED));
      say('Click the part of the page that links to the pages you want to add.');
      document.documentElement.append(banner);
    } else {
      banner.remove();
      document.querySelectorAll(`.${HIGHLIGHTED}`).forEach((element) => element.classList.remove(HIGHLIGHTED));
    }
  };
})();
