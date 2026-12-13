// Content script injected by the popup for Pick in Page. While active,
// hovering highlights containers with links; clicking toggles selection
// instead of navigating, sends the selected HTML to the engine for link
// extraction, and displays a floating status banner. Controlled via
// `window.__readknitSetPicking(on)`.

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

  /** Returns true if `target` is a selectable container holding at least one link. */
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
      say(count ? `${count} ${count === 1 ? 'page' : 'pages'} picked. Reopen ReadKnit to review ${count === 1 ? 'it' : 'them'} in the list.` : 'No page links were found in that section. Click another area.');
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
        // Selecting an outer container supersedes any selected descendants.
        target.querySelectorAll(`.${SELECTED}`).forEach((child) => child.classList.remove(SELECTED));
      }
      target.classList.add(SELECTED);
    }
    reportSelection();
  }, true);

  window.__readknitSetPicking = (on) => {
    picking = on;
    if (on) {
      // Start fresh each time picking activates; previously picked links are already in the list.
      document.querySelectorAll(`.${SELECTED}`).forEach((element) => element.classList.remove(SELECTED));
      say('Click the section of the page containing the links you want to add.');
      document.documentElement.append(banner);
    } else {
      banner.remove();
      document.querySelectorAll(`.${HIGHLIGHTED}`).forEach((element) => element.classList.remove(HIGHLIGHTED));
    }
  };
})();
