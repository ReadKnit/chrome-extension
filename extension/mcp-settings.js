import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';
import { askBackground } from './messages.js';
import { assistantSetups } from './mcp-assistants.js';
import { mcpPicker } from './mcp-picker.js';
import { readPreferences } from './preferences.js';

export function configureMcp(enabled) {
  return askBackground('mcp', { enabled, checkHost: enabled === undefined });
}

function copyRow(content, name) {
  const status = h('span', { role: 'status' });
  let timer;
  const copy = toolButton({
    name: 'Copy ' + name, icon: ICONS.copy,
    onclick: async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(content.textContent);
        status.textContent = 'Copied';
      } catch {
        status.textContent = 'Select the text and copy it manually.';
      }
      timer = setTimeout(() => { status.textContent = ''; }, 2500);
    },
  });
  return h('div.command-row', content, status, copy);
}

function commandRow(text, name) {
  return copyRow(h('code.command', text), name);
}

function step(title, ...content) {
  return h('li', h('div', h('h3', title), ...content));
}

function setup(retry, reason) {
  return h('div.mcp-setup',
    h('h3', 'Connect Chrome to ReadKnit'),
    h('p.meta', 'Chrome couldn’t reach ReadKnit. Use Terminal to set up the connection.'),
    h('ol.mcp-steps',
      step('Install ReadKnit',
        h('p.meta', 'Skip this step if rknit is installed. Otherwise, choose Homebrew or Cargo.'),
        h('p.meta', 'With Homebrew, skip the trust command if your version doesn’t support it.'),
        commandRow('brew tap readknit/tap\nbrew trust --formula readknit/tap/rknit\nbrew install readknit/tap/rknit', 'Homebrew commands'),
        h('p.meta', 'Or install with Cargo and a C compiler.'),
        commandRow('cargo install rknit', 'Cargo command')),
      step('Register this extension',
        h('p.meta', 'Repeat only if the extension ID or the location of rknit changes.'),
        commandRow('rknit share --extension ' + chrome.runtime.id, 'registration command')),
      step('Check the connection',
        h('p.meta', 'Sharing stays off until you enable it.'),
        retry, reason && h('p.error', { role: 'alert' }, reason))));
}

const examples = {
  list_collections: () => 'Which collections contain shared books?',
  list_documents: () => 'Which books have I shared with you?',
  get_document: (title) => 'Show me the outline of ' + title + '.',
  read_section: (title) => 'Summarize the first section of ' + title + '.',
  search: () => 'Find passages about climate change in my books.',
};

function toolSettings(methods, disabled, changed) {
  const error = h('p.error', { role: 'alert', hidden: true });
  const controls = h('fieldset.mcp-tools', h('legend', 'Allowed tools'));
  for (const method of methods) {
    const box = h('input', { type: 'checkbox', checked: !disabled.includes(method) });
    box.onchange = async () => {
      controls.disabled = true;
      error.hidden = true;
      try {
        const next = box.checked ? disabled.filter((name) => name !== method) : [...disabled, method];
        await chrome.storage.local.set({ mcpDisabled: next });
        disabled = next;
        changed(next);
      } catch (reason) {
        box.checked = !box.checked;
        error.textContent = reason.message;
        error.hidden = false;
      } finally {
        controls.disabled = false;
      }
    };
    controls.append(h('label', box, h('code', method)));
  }
  controls.append(error);
  return controls;
}

function assistantPicker(setups, saved, onChoice) {
  const names = Object.keys(setups);
  const choices = Object.values(setups).flat();
  let current = choices.find(({ id }) => id === saved) ?? choices[0];
  const buttons = h('div.mcp-assistants', { role: 'group', 'aria-label': 'Assistant' });
  const select = h('select', { onchange: () => choose(choices.find(({ id }) => id === select.value)) });
  const app = h('label.mcp-app', 'App', select);
  const guide = h('div.mcp-guide', { 'aria-live': 'polite' });
  const error = h('p.error', { role: 'alert', hidden: true });

  function render() {
    const name = names.find((name) => setups[name].includes(current));
    const variants = setups[name];
    for (const button of buttons.children) {
      button.setAttribute('aria-pressed', String(button.textContent === name));
    }
    app.hidden = variants.length === 1;
    fill(select, variants.map(({ id, app }) => h('option', { value: id }, app)));
    select.value = current.id;
    const heading = app.hidden && name !== 'Other' ? current.app + ' · ' + current.heading : current.heading;
    fill(guide,
      h('strong', heading),
      h('p.meta', current.instructions),
      commandRow(current.snippet, current.app + ' setup'),
      h('p.meta', current.after),
      h('details',
        h('summary', h('span.tool-icon', { innerHTML: ICONS.chevron }), 'Check the connection'),
        h('p.meta', current.verify),
        current.check ? commandRow(current.check, 'verification command') : null,
        h('p.meta', 'Keep Chrome open and sharing enabled. If the app can’t find rknit, run ',
          h('code', 'command -v rknit'), ' in Terminal and use the full path it prints.')));
    onChoice(name);
  }

  async function choose(next) {
    if (next === current) return;
    current = next;
    error.hidden = true;
    render();
    try {
      await chrome.storage.local.set({ mcpAssistant: next.id });
    } catch (reason) {
      error.textContent = 'Could not remember this assistant. ' + reason.message;
      error.hidden = false;
    }
  }

  for (const name of names) {
    buttons.append(h('button', {
      type: 'button', onclick: () => {
        if (!setups[name].includes(current)) choose(setups[name][0]);
      },
    }, name));
  }
  render();
  return h('div.mcp-connect',
    h('p.meta', 'Choose where you use your assistant. Set up each app once for this Chrome profile.'),
    buttons, app, guide, error);
}

async function sharingSteps(state, toggle, os, books) {
  const [preferences, { mcpSharing = { selected: false }, mcpDisabled = [], mcpAssistant }] =
    await Promise.all([readPreferences(), chrome.storage.local.get(['mcpSharing', 'mcpDisabled', 'mcpAssistant'])]);
  const prompts = h('div');
  const methods = Object.keys(examples).filter((name) => state.collections || name !== 'list_collections');
  let selected;
  let disabled = mcpDisabled;
  function showExamples() {
    const enabled = methods.filter((name) => !disabled.includes(name));
    if (!selected || !enabled.length) {
      fill(prompts, h('p.meta', 'Select a book and a tool in step 1 to see example prompts.'));
      return;
    }
    const title = selected.title || 'my most recently saved book';
    fill(prompts, h('ul.mcp-examples', enabled.map((name) =>
      h('li', h('code', name), copyRow(h('span.prompt', examples[name](title)), name + ' prompt')))));
  }
  const picker = mcpPicker(books, preferences, mcpSharing, toggle, (book) => {
    selected = book;
    showExamples();
  });
  const tools = toolSettings(methods, disabled, (next) => {
    disabled = next;
    showExamples();
  });
  const heading = h('span');
  const connect = assistantPicker(assistantSetups(state, os), mcpAssistant, (name) => {
    heading.textContent = 'Try asking ' + (name === 'Other' ? 'your assistant' : name);
  });
  return h('ol.mcp-steps',
    step('Select books', picker, tools, state.collections ? null :
      h('p.meta', 'This host hasn’t confirmed collection support. Assistants may ignore collection filters. Use the checkboxes above to limit which books they can read.')),
    step('Connect your assistant', connect),
    step(heading, prompts));
}

export async function mcpPane(getBooks) {
  const { os } = await chrome.runtime.getPlatformInfo();
  if (os !== 'mac' && os !== 'linux') return h('section.settings-pane', h('h2', 'MCP'),
    h('p.meta', 'MCP sharing is supported on macOS and Linux.'));

  const label = h('span', { 'aria-live': 'polite' });
  const toggle = h('input.switch', {
    type: 'checkbox', 'aria-label': 'Share the library with ReadKnit on this computer',
    onchange: () => refresh(toggle.checked),
  });
  const control = h('label.toggle', label, toggle);
  const content = h('div');
  const retry = h('button.primary', { type: 'button', onclick: () => refresh() }, 'Check again');

  async function refresh(enabled) {
    const retrying = retry.isConnected;
    toggle.disabled = retry.disabled = true;
    retry.textContent = 'Checking…';
    try {
      const state = await configureMcp(enabled);
      control.hidden = false;
      toggle.checked = state.enabled;
      label.textContent = state.enabled ? 'Enabled' : 'Disabled';
      fill(content);
      if (state.enabled) {
        try {
          fill(content, await sharingSteps(state, toggle, os, getBooks()));
        } catch (error) {
          fill(content, h('p.error', { role: 'alert' }, 'Sharing is on, but the book list could not load. ' + error.message));
        }
      }
    } catch (error) {
      toggle.checked = false;
      control.hidden = true;
      fill(content, setup(retry, retrying || enabled ? error.message : null));
    } finally {
      toggle.disabled = retry.disabled = false;
      retry.textContent = 'Check again';
      if (retrying) (control.hidden ? retry : toggle).focus();
    }
  }

  await refresh();
  return h('section.settings-pane.mcp-pane',
    h('div.mcp-heading', h('h2', 'MCP'), control),
    h('p.meta', 'AI assistants can list, search and read the books you choose to share.'),
    content);
}
