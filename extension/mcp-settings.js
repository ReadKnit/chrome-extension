import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';
import { engine, request } from './messages.js';
import { mcpPicker } from './mcp-picker.js';
import { readPreferences } from './preferences.js';

export async function configureMcp(enabled) {
  const message = { to: 'background', command: 'mcp', enabled, checkHost: enabled === undefined };
  const response = enabled === undefined ? await request(message) : await chrome.runtime.sendMessage(message);
  if (response?.error || !response) throw new Error(response?.error || 'MCP is unavailable.');
  return response;
}

function commandRow(text, name) {
  const status = h('span', { role: 'status' });
  let timer;
  const copy = toolButton({
    name: 'Copy ' + name, icon: ICONS.copy,
    onclick: async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = 'Copied';
      } catch {
        status.textContent = 'Select the command and copy it manually.';
      }
      timer = setTimeout(() => { status.textContent = ''; }, 2500);
    },
  });
  return h('div.command-row', h('code.command', text), status, copy);
}

function step(title, ...content) {
  return h('li', h('div', h('h3', title), ...content));
}

function setup(retry, reason) {
  return h('div.mcp-setup',
    h('h3', 'Connect Chrome to ReadKnit'),
    h('p.meta', 'Chrome couldn’t reach ReadKnit. Run these commands in Terminal once to set up the connection.'),
    h('ol.mcp-steps',
      step('Install ReadKnit',
        h('p.meta', 'Skip this step if rknit is already installed. Run it again to update.'),
        commandRow('cargo install rknit', 'installation command')),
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

function toolSettings(disabled, changed) {
  const error = h('p.error', { role: 'alert', hidden: true });
  const controls = h('fieldset.mcp-tools', h('legend', 'Allowed tools'));
  for (const method of Object.keys(examples)) {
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

async function sharingSteps({ profile, defaultProfile }, toggle) {
  const [{ books }, preferences, { mcpSharing = { selected: false }, mcpDisabled = [] }] =
    await Promise.all([engine('state'), readPreferences(), chrome.storage.local.get(['mcpSharing', 'mcpDisabled'])]);
  const prompts = h('div');
  let selected;
  let disabled = mcpDisabled;
  function showExamples() {
    const enabled = Object.keys(examples).filter((name) => !disabled.includes(name));
    if (!selected || !enabled.length) {
      fill(prompts, h('p.meta', 'Select a book and a tool in step 1 to see example prompts.'));
      return;
    }
    const title = selected.title || 'my most recently saved book';
    fill(prompts, h('ul.mcp-examples', enabled.map((name) =>
      h('li', h('code', name), h('p', '“' + examples[name](title) + '”')))));
  }
  const picker = mcpPicker(books, preferences, mcpSharing, toggle, (book) => {
    selected = book;
    showExamples();
  });
  const tools = toolSettings(disabled, (next) => {
    disabled = next;
    showExamples();
  });
  return h('ol.mcp-steps',
    step('Select books', picker, tools),
    step('Connect your assistant',
      h('p.meta', 'Copy this command into your assistant’s local MCP server settings. ',
        defaultProfile ? 'ReadKnit remembers this profile.' : 'The ID selects this profile.'),
      commandRow(defaultProfile ? 'rknit mcp --chrome' : 'rknit mcp --chrome ' + profile, 'MCP server command'),
      h('p.meta', 'Keep Chrome open while you use your assistant. Running this command in Terminal starts a server that waits for requests. Press Ctrl+C to stop it.')),
    step('Try asking your assistant', prompts));
}

export async function mcpPane() {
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
          fill(content, await sharingSteps(state, toggle));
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
