import { commandRow, mcpExample } from './mcp-example.js';
import { mcpPicker } from './mcp-picker.js';
import { DEBUG_BUILD, courtesy, setCourtesy } from './debugging.js';
import { h, fill, count, sheet } from './dom.js';
import { ICONS } from './icons.js';
import {
  describeInterval, forgetBooks, isMuted, nextCheckOf, readPreferences,
  resetPreferences, setBookPreferences, saveSettings, siteCssOf, siteOf, siteOfAddress,
} from './preferences.js';
import { detailsOf, sourceOf } from './books.js';
import { engine, request } from './messages.js';
import { addPlugin, isSecure, optionsFrom, readPlugin, readPlugins, removePlugin, resetPluginOptions, setPluginEnabled } from './plugins.js';
import { PLUGINS_REPOSITORY, providedPlugins } from './plugin-repository.js';
import { PLUGINS_UPDATE } from './plugin-storage.js';

export const SETTINGS_TITLE = 'Settings: content updates, reading, MCP library sharing, and export plugins';

let available = null;
function mark(button) {
  button.classList.toggle('marked', Boolean(available));
  button.title = available ? `${SETTINGS_TITLE}. Version ${available.version} of ReadKnit's plugins is available.` : SETTINGS_TITLE;
}
function marked(record) {
  available = record?.available ?? null;
  document.querySelectorAll('button[data-opens="settings"]').forEach(mark);
}
chrome.storage.local.get(PLUGINS_UPDATE).then(({ [PLUGINS_UPDATE]: record }) => marked(record));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && PLUGINS_UPDATE in changes) {
    marked(changes[PLUGINS_UPDATE].newValue);
  }
});

export function markingUpdates(button) {
  button.dataset.opens = 'settings';
  mark(button);
  return button;
}

const when = (seconds) => new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function intervalField(hours, name) {
  const inDays = !hours || hours % 24 === 0;
  const amount = h('input.interval-amount', {
    type: 'number', min: 1, step: 1, value: String(hours ? (inDays ? hours / 24 : hours) : 1), 'aria-label': `${name}: how many`,
  });
  const unit = h('select.interval-unit', { 'aria-label': `${name}: hours or days` },
    h('option', { value: '1', selected: !inDays }, 'hours'),
    h('option', { value: '24', selected: inDays }, 'days'));
  return {
    element: h('span.interval', amount, unit),
    set disabled(disabled) {
      amount.disabled = disabled;
      unit.disabled = disabled;
    },
    value() {
      const n = Number(amount.value);
      if (!Number.isInteger(n) || n < 1) {
        amount.focus();
        throw new Error(`${name}: enter a whole number of ${unit.selectedOptions[0].text} (1 or more).`);
      }
      return n * Number(unit.value);
    },
  };
}


function siteList(sites, { addLabel, removeLabel, suggestions }) {
  const list = h('ul.site-list');
  const field = h('input', { placeholder: 'example.com', list: suggestions.id, 'aria-label': addLabel });
  const message = h('p.error', { hidden: true });
  const draw = () => fill(list, sites.length
    ? sites.map((site) => h('li', h('span.site-name', {}, site),
      h('button.small', { type: 'button', 'aria-label': `${removeLabel} ${site}`, onclick: () => { sites.splice(sites.indexOf(site), 1); draw(); } }, removeLabel)))
    : h('li.hint', {}, 'None'));
  const add = () => {
    const site = siteOfAddress(field.value);
    message.hidden = Boolean(site);
    if (!site) {
      message.textContent = 'Enter a domain such as example.com, or a URL on that site.';
      return;
    }
    if (!sites.includes(site)) {
      sites.push(site);
      sites.sort();
    }
    field.value = '';
    draw();
  };
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      add();
    }
  });
  draw();
  return {
    element: h('div', list, h('div.add-row', field, h('button', { type: 'button', onclick: add }, addLabel)), message),
    sites: () => sites,
  };
}

function siteStyles(css, suggestions) {
  const entries = h('div.site-styles');
  const add = (site = '', text = '') => {
    const siteField = h('input', { value: site, placeholder: 'example.com', list: suggestions.id, 'aria-label': 'Site' });
    const editor = h('textarea.css', { spellcheck: false, value: text, placeholder: 'body { font-size: 1.1em; }', 'aria-label': 'CSS for the site' });
    const entry = h('div.site-style',
      h('div.add-row', siteField, h('button.small', { type: 'button', onclick: () => entry.remove() }, 'Remove')),
      editor);
    entries.append(entry);
    return siteField;
  };
  Object.entries(css).sort(([a], [b]) => a.localeCompare(b)).forEach(([site, text]) => add(site, text));
  return {
    element: h('div', entries, h('button', { type: 'button', onclick: () => add().focus() }, 'Add Site')),
    css() {
      const kept = {};
      for (const entry of entries.children) {
        const [siteField, editor] = entry.querySelectorAll('input, textarea');
        if (!siteField.value.trim() && !editor.value.trim()) {
          continue;
        }
        const site = siteOfAddress(siteField.value);
        if (!site) {
          siteField.focus();
          throw new Error(`Site Styles: “${siteField.value}” is not a valid site. Enter a domain such as example.com.`);
        }
        if (site in kept) {
          siteField.focus();
          throw new Error(`Site Styles: ${site} is listed more than once. Combine its CSS into a single entry.`);
        }
        if (editor.value.trim()) {
          kept[site] = editor.value;
        }
      }
      return kept;
    },
  };
}


function advanced() {
  const message = h('p.error', { hidden: true });
  const action = (label, { asks, does, destructive = false }) => {
    const button = h(destructive ? 'button.destructive' : 'button', {
      type: 'button',
      onclick: async () => {
        if (!confirm(await asks())) {
          return;
        }
        button.disabled = true;
        message.hidden = true;
        try {
          await does();
          location.reload();
        } catch (error) {
          message.textContent = `${label}: ${error.message}`;
          message.hidden = false;
          button.disabled = false;
        }
      },
    }, label);
    return button;
  };
  const deleteAll = async (everything, then = async () => {}) => {
    if (everything) await configureMcp(false);
    await engine('deleteAll', { everything });
    await forgetBooks();
    await then();
  };
  const resetSettings = async () => {
    await configureMcp(false);
    await resetPreferences();
    await resetPluginOptions();
    localStorage.clear();
  };
  return [
    h('h3', {}, 'Advanced'),
    h('div.reset-row',
      h('div', {},
        h('strong', {}, 'Reset All Settings'),
        h('p.meta', {}, 'Restores defaults for source watch schedules, muted sites, export format options, concurrent downloads, reading tools, and Speak settings. Keeps your books, custom CSS, and plugins.')),
      action('Reset All Settings', {
        asks: async () => 'Reset all settings to their defaults?\n\nYour books, custom CSS, and plugins will be kept.',
        does: resetSettings,
      })),
    h('div.danger-zone', { role: 'group', 'aria-label': 'Danger zone' },
      h('p.danger-title', {}, 'Danger zone'),
      h('div.reset-row',
        h('div', {},
          h('strong', {}, 'Delete All Content'),
          h('p.meta', {}, 'Deletes all books in the active library, including their chapters and images. This cannot be undone. Exported files and your settings are not affected.')),
        action('Delete All Content…', {
          destructive: true,
          asks: async () => `Delete every book in the library?\n\nThis cannot be undone. Exported files will not be affected.`,
          does: () => deleteAll(false),
        })),
      h('div.reset-row',
        h('div', {},
          h('strong', {}, 'Reset Everything'),
          h('p.meta', {}, 'Returns ReadKnit to its freshly installed state. Deletes all books, resets all settings, turns off library sharing, and removes custom CSS, added plugins, and cached tokenizers. This cannot be undone.')),
        action('Reset Everything…', {
          destructive: true,
          asks: async () => `Reset everything? This deletes every book in the library, your settings, custom CSS, added plugins, and cached tokenizers.\n\nThis cannot be undone.`,
          does: () => deleteAll(true, async () => {
            await chrome.storage.local.clear();
            localStorage.clear();
            await chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' });
          }),
        }))),
    message,
  ];
}


async function configureMcp(enabled) {
  const message = { to: 'background', command: 'mcp', enabled };
  const response = enabled === undefined ? await request(message) : await chrome.runtime.sendMessage(message);
  if (response?.error || !response) throw new Error(response?.error || 'MCP is unavailable.');
  return response;
}

async function mcpPane() {
  const { os } = await chrome.runtime.getPlatformInfo();
  const platform = { mac: 'macOS', linux: 'Linux' }[os];
  if (!platform) return h('section.settings-pane', h('h2', {}, 'MCP'),
    h('p.meta', {}, 'MCP sharing is supported on macOS and Linux.'));
  const status = h('p.error.library-status', { role: 'alert', hidden: true });
  const assistant = h('div');
  const label = h('span', { 'aria-live': 'polite' }, 'Disabled');
  const scope = h('div');
  const toggle = h('input.switch', {
    type: 'checkbox', 'aria-label': 'Share the library with ReadKnit on this computer',
    onchange: () => refresh(toggle.checked),
  });

  async function refresh(enabled) {
    toggle.disabled = true;
    status.hidden = true;
    scope.onchange = null;
    fill(scope);
    fill(assistant);
    let connected = false;
    try {
      const state = await configureMcp(enabled);
      connected = state.enabled;
      if (!connected) {
        fill(assistant, h('p.meta', 'Then enable sharing above to review your books and see the command for your assistant.'));
        return;
      }
      fill(assistant,
        h('h3', 'Connect your assistant once'),
        h('p.meta', 'Add this as a local MCP server in your assistant’s settings. If it asks for separate fields, use rknit as the command and the remaining words as arguments.'),
        commandRow('rknit mcp --chrome ' + state.profile, 'MCP server command'),
        h('p.meta', 'This command uses your Chrome profile ID. Your assistant starts the server as needed. Keep Chrome open and sharing enabled. If you run it directly in Terminal, it waits silently for requests. Press Ctrl+C to stop it.'),
        mcpExample(state.profile, scope));
      const [{ books }, preferences, { mcpSharing = { selected: false } }] =
        await Promise.all([engine('state'), readPreferences(), chrome.storage.local.get('mcpSharing')]);
      fill(scope, mcpPicker(books, preferences, mcpSharing, toggle));
    } catch (error) {
      status.hidden = false;
      status.textContent = (connected ? 'Sharing is on, but the book list could not load. ' : 'Could not connect to ReadKnit. ') + error.message;
    } finally {
      toggle.checked = connected;
      label.textContent = connected ? 'Enabled' : 'Disabled';
      toggle.disabled = false;
    }
  }
  await refresh();
  const example = (tool, prompt) => h('li', h('code', tool), h('p.meta', '“' + prompt + '”'));
  return h('section.settings-pane',
    h('h2', 'MCP'),
    h('h3', 'Share Library on ' + platform),
    h('p.meta', 'Local MCP clients can list, search and read checked books, including pages saved while signed in. All books are selected the first time. ReadKnit remembers your selection when you disable sharing. Changes apply immediately.'),
    h('div.watch-row', h('label.toggle', toggle, label)),
    status, scope,
    h('h3', 'Set up Chrome once'),
    h('p.meta', 'Before enabling sharing, run these commands in Terminal. The first installs rknit and can be run again to update it.'),
    commandRow('cargo install rknit', 'installation command'),
    h('p.meta', 'Register the extension with Chrome. Repeat this only if the extension ID or the location of rknit changes.'),
    commandRow('rknit share --extension ' + chrome.runtime.id, 'registration command'),
    assistant,
    h('h3', 'Try asking your assistant'),
    h('p.meta', 'Once connected, ask in plain language. Your assistant uses these read-only tools.'),
    h('ul.mcp-examples',
      example('list_documents', 'Which books can you see in my ReadKnit library?'),
      example('get_document', 'Show me the table of contents of the most recently saved book.'),
      example('read_section', 'Summarize the first section of that book in three bullet points.'),
      example('search', 'Search my books for ‘climate change’ and list the matching chapters.')));
}

const KINDS = { media: 'Media', json: 'JSON data', text: 'Text' };

function approve(slot, metadata, dependencies) {
  return new Promise((resolve) => {
    const fields = dependencies.map((dependency) => {
      const { source } = dependency;
      const kind = KINDS[dependency.type] ?? dependency.type;
      if ('url' in source) {
        return { dependency, address: () => source.url, element: h('li', {}, `${kind} from `, h('code', {}, source.url)) };
      }
      if ('user_selected_url' in source) {
        const input = h('input', { type: 'url', placeholder: 'https://', 'aria-label': `${dependency.id}: ${source.user_selected_url}` });
        return { dependency, address: () => input.value.trim(), element: h('li', {}, h('label.field', {}, `${kind}: ${source.user_selected_url}`, input)) };
      }
      const select = h('select', { 'aria-label': `${dependency.id}: option from ${source.options_from_website}`, disabled: true },
        h('option', { value: '' }, 'Loading options…'));
      optionsFrom(source.options_from_website).then(
        (options) => {
          fill(select, options.length ? options.map((option) => h('option', { value: option }, option)) : h('option', { value: '' }, 'No options found on this page'));
          select.disabled = options.length === 0;
        },
        (error) => fill(select, h('option', { value: '' }, `Couldn't load options: ${error.message}`)),
      );
      return {
        dependency,
        address: () => select.value,
        element: h('li', {}, h('label.field', {}, `${kind} from `, h('code', {}, source.options_from_website), select)),
      };
    });
    const problem = h('p.error', { hidden: true });
    const done = (addresses) => {
      fill(slot);
      slot.hidden = true;
      resolve(addresses);
    };
    fill(slot,
      h('p', {}, h('strong', {}, `${metadata.name} ${metadata.version}`), ' requests permission to download the following data assets:'),
      h('ul.plugin-approvals', fields.map((field) => field.element)),
      problem,
      h('div.add-row',
        h('button', {
          type: 'button',
          onclick: () => {
            const unset = fields.find((field) => !isSecure(field.address()));
            if (unset) {
              problem.textContent = `Enter an https:// URL for ${unset.dependency.id}.`;
              problem.hidden = false;
              return;
            }
            done(Object.fromEntries(fields.map((field) => [field.dependency.id, field.address()])));
          },
        }, 'Approve and Add'),
        h('button', { type: 'button', onclick: () => done(null) }, 'Cancel')));
    slot.hidden = false;
  });
}

function pluginsPane() {
  const list = h('ul.plugin-list');
  const approval = h('div.plugin-approval', { hidden: true });
  const status = h('p.plugin-status', { hidden: true });
  const say = (text, { error = false, working = false } = {}) => {
    status.className = error ? 'error plugin-status' : 'meta plugin-status';
    fill(status, working ? h('span.spinner') : null, text);
    status.hidden = !text;
  };
  const draw = async () => {
    try {
      const plugins = await readPlugins();
      fill(list, plugins.length ? plugins.map(row) : h('li.hint', {}, 'None'));
    } catch (error) {
      say(`Couldn't load plugins: ${error.message}`, { error: true });
    }
  };
  const row = ({ metadata, enabled, shipped = false, addresses = {} }) => {
    const toggle = h('input.switch', {
      type: 'checkbox',
      checked: enabled,
      'aria-label': `Enable ${metadata.name}`,
      onchange: async () => {
        await setPluginEnabled({ metadata, shipped }, toggle.checked);
        await draw();
      },
    });
    const downloads = (metadata.approved_deps ?? []).map(({ id }) => addresses[id]);
    return h('li.plugin',
      metadata.icon ? h('img.plugin-icon', { src: metadata.icon, alt: '' }) : h('span.plugin-icon'),
      h('span.plugin-text',
        h('span.plugin-name', {}, metadata.name, ' ', h('span.plugin-version', {}, metadata.version)),
        h('span.plugin-desc', {}, metadata.description),
        downloads.length ? h('span.plugin-desc', {}, `Downloaded: ${downloads.join(', ')}`) : null),
      h('label.toggle', {}, toggle, 'Enabled'),
      shipped ? h('span.plugin-shipped', {}, 'Built in') : h('button.small', {
        type: 'button',
        'aria-label': `Remove ${metadata.name}`,
        onclick: async () => {
          await removePlugin(metadata.id);
          say(`Removed ${metadata.name}.`);
          await draw();
        },
      }, 'Remove'));
  };
  const addButton = h('button', { type: 'button', onclick: () => fileInput.click() }, 'Add Plugin…');
  const add = async (files) => {
    addButton.disabled = true;
    const said = [];
    let failed = false;
    for (const file of files) {
      say(`Reading ${file.name}…`, { working: true });
      try {
        const source = await file.text();
        const { metadata, manifest, dependencies } = await readPlugin(source);
        let addresses = {};
        if (dependencies.length) {
          say('');
          addresses = await approve(approval, metadata, dependencies);
          if (addresses === null) {
            said.push(`Canceled adding ${metadata.name}.`);
            continue;
          }
          say(`Downloading assets for ${metadata.name}…`, { working: true });
        }
        const replaced = await addPlugin(source, metadata, manifest, addresses);
        said.push(replaced
          ? `Replaced ${replaced.name} ${replaced.version} with ${metadata.name} ${metadata.version}.`
          : `Added ${metadata.name} ${metadata.version}.`);
      } catch (error) {
        failed = true;
        said.push(`Couldn't add ${file.name}: ${error.message}`);
      }
    }
    say(said.join(' '), { error: failed });
    await draw();
    addButton.disabled = false;
  };
  const fileInput = h('input', {
    type: 'file',
    accept: '.js,text/javascript',
    multiple: true,
    hidden: true,
    'aria-label': 'Plugin scripts',
    onchange: () => {
      const files = [...(fileInput.files ?? [])];
      fileInput.value = '';
      if (files.length) add(files);
    },
  });
  const updates = h('div.plugin-updates');
  const asked = async (command) => {
    const answer = await chrome.runtime.sendMessage({ to: 'background', command });
    if (answer?.error) {
      throw new Error(answer.error);
    }
    return answer.record;
  };
  const checkButton = h('button.small', {
    type: 'button',
    onclick: async () => {
      drawUpdates({ ...shown, working: `Checking ${PLUGINS_REPOSITORY}…` });
      try {
        drawUpdates(await asked('checkPlugins'));
      } catch (error) {
        drawUpdates({ ...shown, error: error.message });
      }
    },
  }, 'Check for Updates');
  const updateButton = h('button.small.primary', {
    type: 'button',
    onclick: async () => {
      drawUpdates({ ...shown, working: `Updating to version ${shown.available.version}…` });
      try {
        drawUpdates(await asked('updatePlugins'));
        await draw();
      } catch (error) {
        drawUpdates({ ...shown, error: error.message });
      }
    },
  }, 'Update');
  let shown = {};
  const drawUpdates = (record = {}) => {
    shown = { ...record, working: undefined };
    const { working = null, version = null, available = null, checkedAt = null, error = null } = record;
    checkButton.disabled = updateButton.disabled = Boolean(working);
    fill(updates,
      h('p.meta', {},
        working ? h('span.spinner') : null,
        working ?? (version ? `ReadKnit's built-in plugins are at version ${version}.` : null),
        !working && checkedAt ? ` Last checked ${new Date(checkedAt * 1000).toLocaleString()}${available || error ? '' : ' — up to date'}.` : null,
        !working && error ? h('span.error', {}, ` ${error}`) : null,
        ' ',
        checkButton),
      available ? h('div.plugin-update',
        h('p', {}, h('strong', {}, `Version ${available.version} is available`), ` from ${PLUGINS_REPOSITORY}. Changes:`),
        available.changes.map((entry) => h('div', {},
          available.changes.length > 1 ? h('p.meta', {}, entry.version) : null,
          h('ul', {}, entry.changes.map((line) => h('li', {}, line))))),
        updateButton) : null);
  };
  Promise.all([chrome.storage.local.get(PLUGINS_UPDATE), providedPlugins()])
    .then(([{ [PLUGINS_UPDATE]: record }, { version }]) => drawUpdates({ ...record, version }));
  draw();
  return h('section.settings-pane',
    h('h2', {}, 'Plugins'),
    h('p.meta', {}, 'Export formats are powered by plugins. Each plugin runs in a sandbox that can access only the book being exported and the data assets you approve—never the web, your library, or Chrome APIs. ReadKnit\'s built-in formats ship as plugins; when updates are available on GitHub, they appear here with their changelog and install only when you click Update. Disabling a plugin hides it from Export until re-enabled. An added plugin with the same ID as a built-in format overrides that format while enabled; any other appears under its chosen group or under Plugins.'),
    updates,
    list,
    approval,
    h('div.add-row', addButton, fileInput),
    status);
}

function debuggingPane() {
  const kept = courtesy();
  const toggle = (name, label) => {
    const input = h('input.switch', {
      type: 'checkbox', checked: kept[name], 'aria-label': label,
      onchange: () => {
        kept[name] = input.checked;
        setCourtesy(kept);
      },
    });
    return h('div.watch-row', h('label.toggle', {}, input, label));
  };
  return h('section.settings-pane',
    h('h2', {}, 'Debugging'),
    h('p.meta', {}, 'This is an unpacked development build of ReadKnit. Chrome Web Store builds always enforce both safeguards and do not include this tab.'),
    toggle('robots', 'Respect robots.txt rules'),
    h('p.meta', {}, 'Applies to automated discovery and background checks: sitemaps, followed links, and scheduled source checks.'),
    toggle('refusals', 'Honor Retry-After delays and stop after repeated refusals'),
    h('p.meta', {}, 'Retries wait for the duration requested in a Retry-After header, and fetching stops for any site that returns five consecutive 403 or 429 responses.'));
}

export async function openSettings({ pane = 'sources', sites = [] } = {}) {
  if (available && pane === 'sources') {
    pane = 'plugins';
  }
  const { sources, autoHideTitleBar } = await readPreferences();
  const autoHide = h('input.switch', { type: 'checkbox', checked: autoHideTitleBar });
  const suggestions = h('datalist', { id: 'library-sites' }, sites.map((site) => h('option', { value: site })));
  const message = h('p.error.settings-message', { hidden: true });
  const say = (text) => {
    message.textContent = text;
    message.hidden = !text;
  };
  const actions = h('div.sheet-actions');

  const watchToggle = h('input.switch', { type: 'checkbox', checked: sources.watchHours > 0, 'aria-label': 'Check sources for new pages' });
  const interval = intervalField(sources.watchHours, 'Default interval');
  interval.disabled = !watchToggle.checked;
  watchToggle.addEventListener('change', () => { interval.disabled = !watchToggle.checked; });
  const muted = siteList([...sources.muted], { addLabel: 'Mute', removeLabel: 'Unmute', suggestions });
  const styles = siteStyles(sources.css, suggestions);

  const panes = {
    sources: {
      title: 'Content Updates',
      icon: ICONS.watch,
      element: h('section.settings-pane',
        h('h2', {}, 'Content Updates'),
        h('h3', {}, 'Watch for New Pages'),
        h('p.meta', {}, 'Automatically check each book\'s source for new pages after the configured interval has passed since its last fetch or check (for example, a daily check runs at 11 PM for a book fetched at 11 PM). A badge showing the new-page count appears beside the book in the library—click it to refetch. Books with a custom interval keep their own schedule.'),
        h('div.watch-row', h('label.toggle', {}, watchToggle, 'Check sources'), interval.element),
        h('h3', {}, 'Muted Sources'),
        h('p.meta', {}, 'Books from muted sites are excluded from the default watch schedule until unmuted. Per-book watch intervals still apply.'),
        muted.element,
        h('h3', {}, 'Site Styles'),
        h('p.meta', {}, 'Additional CSS applied on top of the built-in reader stylesheet for all books from a site (and its subdomains), used in chapter previews and styled export formats. A book\'s own Custom CSS overrides this.'),
        styles.element,
        advanced(),
        suggestions),
    },
    reading: {
      title: 'Reading',
      icon: ICONS.text,
      element: h('section.settings-pane',
        h('h2', 'Reading'),
        h('label.toggle', autoHide, 'Automatically hide the title bar'),
        h('p.meta', 'Scroll down to hide the title bar. Scroll up or move the pointer to the top of the reader to show it. It stays visible on touch-only devices.')),
    },
    mcp: {
      title: 'MCP',
      icon: ICONS.library,
      element: h('div'),
    },
    plugins: {
      title: 'Plugins',
      icon: ICONS.plugin,
      element: pluginsPane(),
    },
    ...(DEBUG_BUILD ? { debugging: { title: 'Debugging', icon: ICONS.settings, element: debuggingPane() } } : {}),
  };
  const tabs = h('div.settings-tabs', { role: 'tablist', 'aria-label': 'Settings' });
  const content = h('div.settings-content', { role: 'tabpanel' });
  const choose = (name) => {
    pane = name;
    fill(tabs, Object.entries(panes).map(([key, { title, icon }]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(key === pane), onclick: () => choose(key),
    }, h('span.tool-icon', { innerHTML: icon }), title)));
    content.setAttribute('aria-label', panes[pane].title);
    if (name === 'mcp' && !panes.mcp.element.childNodes.length) {
      const slot = panes.mcp.element;
      fill(slot, h('p.meta', 'Checking access…'));
      mcpPane().then((panel) => fill(slot, panel)).catch((error) => fill(slot, h('p.error', error.message)));
    }
    fill(content, panes[pane].element);
    content.scrollTop = 0;
  };

  const save = async () => {
    say('');
    let next;
    try {
      next = {
        watchHours: watchToggle.checked ? interval.value() : 0,
        muted: muted.sites(),
        css: styles.css(),
      };
    } catch (error) {
      choose('sources');
      say(error.message);
      return;
    }
    await saveSettings(next, autoHide.checked);
    done(true);
  };
  fill(actions,
    h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'),
    h('button.primary', { type: 'button', onclick: save }, 'Save'));
  const { done, show } = sheet('settings-sheet',
    tabs,
    content,
    h('footer.settings-footer', message, actions));
  choose(pane);
  return show();
}


export async function editBookDetails(book) {
  const titleField = h('input', { value: book.title, 'aria-label': 'Title' });
  const authorField = h('input', { value: book.author, 'aria-label': 'Author' });
  const message = h('p.error', { hidden: true });
  const save = async () => {
    const details = { ...detailsOf(book), title: titleField.value.trim(), author: authorField.value.trim() };
    if (!details.title) {
      titleField.focus();
      return;
    }
    if (details.title !== book.title || details.author !== book.author) {
      try {
        await engine('update', { id: book.id, details });
      } catch (error) {
        message.textContent = `Couldn't save details: ${error.message}`;
        message.hidden = false;
        return;
      }
    }
    done(true);
  };
  const { done, show } = sheet('sheet',
    h('h2.sheet-title', {}, 'Details'),
    h('label.field', { onkeydown: (event) => event.key === 'Enter' && save() }, 'Title', titleField),
    h('label.field', { onkeydown: (event) => event.key === 'Enter' && save() }, 'Author', authorField),
    message,
    h('div.sheet-actions',
      h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'),
      h('button.primary', { type: 'button', onclick: save }, 'Save')));
  const shown = show();
  titleField.focus();
  return shown;
}

export async function editBookCss(book) {
  const { books, sources } = await readPreferences();
  const site = siteOf(book);
  const siteCss = siteCssOf(site, sources);
  const editor = h('textarea.css', {
    spellcheck: false,
    value: books[book.id]?.css ?? '',
    placeholder: siteCss ? `Leave empty to use the site CSS configured for ${site} in Settings:\n\n${siteCss}` : '',
    'aria-label': 'Custom CSS',
  });
  const { done, show } = sheet('sheet',
    h('h2.sheet-title', {}, 'Custom CSS'),
    h('p.meta', {}, `${book.title}: applied on top of the built-in reader stylesheet in chapter previews and styled export formats.${siteCss ? ` Overrides the site CSS configured for ${site} in Settings.` : ''}`),
    editor,
    h('div.sheet-actions',
      h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'),
      h('button.primary', {
        type: 'button',
        onclick: async () => {
          await setBookPreferences(book.id, { css: editor.value.trim() ? editor.value : null });
          done(true);
        },
      }, 'Save')));
  return show();
}

export async function editBookWatch(book) {
  let preferences = await readPreferences();
  const site = siteOf(book);
  const own = preferences.books[book.id]?.watchHours;
  const hasSource = Boolean(sourceOf(book));
  const defaultText = isMuted(site, preferences.sources)
    ? `Use default: never (${site} is muted)`
    : `Use default: ${describeInterval(preferences.sources.watchHours)}`;
  const choice = (value, label, name, ...more) => h('label.toggle', {},
    h('input', {
      type: 'radio', name: 'watch', value, 'aria-label': name, checked: value === (own === undefined ? 'default' : own ? 'own' : 'never'), disabled: !hasSource,
    }),
    label, ...more);
  const interval = intervalField(own || preferences.sources.watchHours || 24, 'Interval');
  const choices = h('div.watch-choices',
    choice('default', defaultText, defaultText),
    choice('own', 'Every', 'Custom interval', interval.element),
    choice('never', 'Never', 'Never'));
  const mode = () => choices.querySelector('input:checked')?.value ?? 'default';
  const syncInterval = () => { interval.disabled = !hasSource || mode() !== 'own'; };
  choices.addEventListener('change', syncInterval);
  syncInterval();

  const found = h('div.watch-found');
  const message = h('p.error', { hidden: true });
  const checkButton = h('button', { type: 'button', disabled: !hasSource }, 'Check Now');
  const drawFound = () => {
    const record = preferences.watched[book.id];
    const next = nextCheckOf(book, preferences);
    fill(found,
      h('p.meta', {}, record
        ? `Last checked ${when(record.checkedAt)}: ${record.error ? `check failed (${record.error})` : record.newPages.length ? `${count(record.newPages.length, 'new page')}` : 'no new pages'}.`
        : 'Not checked yet.'),
      h('p.meta', {}, next ? `Next check ${when(next)}.` : 'No check is scheduled.'));
  };
  drawFound();
  checkButton.addEventListener('click', async () => {
    checkButton.disabled = true;
    message.hidden = true;
    fill(found, h('p.working', {}, h('span.spinner'), `Checking ${sourceOf(book).address}…`));
    const answer = await chrome.runtime.sendMessage({ to: 'background', command: 'checkSource', id: book.id });
    if (answer?.error) {
      message.textContent = answer.error;
      message.hidden = false;
    }
    preferences = await readPreferences();
    drawFound();
    checkButton.disabled = false;
  });

  const { done, show } = sheet('sheet',
    h('h2.sheet-title', {}, 'Watch for New Pages'),
    h('p.meta', {}, hasSource
      ? `${book.title}: checks ${sourceOf(book).address} for new pages once the interval has elapsed since the last fetch or check.`
      : `${book.title} has no saved source URL, so it cannot be watched for new pages.`),
    choices,
    h('div.watch-status', found, checkButton),
    message,
    h('div.sheet-actions',
      h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'),
      h('button.primary', {
        type: 'button',
        disabled: !hasSource,
        onclick: async () => {
          let watchHours;
          try {
            watchHours = { default: null, never: 0, own: mode() === 'own' ? interval.value() : 0 }[mode()];
          } catch (error) {
            message.textContent = error.message;
            message.hidden = false;
            return;
          }
          await setBookPreferences(book.id, { watchHours });
          done(true);
        },
      }, 'Save')));
  return show();
}
