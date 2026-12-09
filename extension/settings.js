// Settings, in a window with a pane for each tab:
// - Content Updates: how often the books' sources are checked for new pages
//   by default, the sites excluded from that, and each site's default CSS.
//   Under Advanced are the resets: ReadKnit's settings, its books, or
//   everything.
// - MCP: how an assistant accesses the books. It has the library shared
//   with ReadKnit on this computer, and the command its MCP client runs.
// - Plugins: the export formats written by others. A plugin is added from
//   its script once its dependencies are approved, and can be enabled,
//   disabled and removed.
// This file also has the dialogs for a book's own settings: its title and
// author, its Custom CSS, and how often its source is checked.

import { DEBUG_BUILD, courtesy, setCourtesy } from './debugging.js';
import { h, fill, count, sheet } from './dom.js';
import { ICONS } from './icons.js';
import {
  describeInterval, forgetBooks, isLibraryShared, isMuted, libraryShared, libraryUnshared, nextCheckOf, readPreferences,
  resetWatching, setBookPreferences, setSourcePreferences, siteCssOf, siteOf, siteOfAddress,
} from './preferences.js';
import { INSTALL_COMMAND, assistantCommand, shareCommand } from './shared-library.js';
import { detailsOf, sourceOf } from './books.js';
import { engine } from './messages.js';
import { addPlugin, isSecure, optionsFrom, readPlugin, readPlugins, removePlugin, resetPluginOptions, setPluginEnabled } from './plugins.js';
import { PLUGINS_REPOSITORY, PLUGINS_UPDATE, providedPlugins } from './plugin-repository.js';

/** The tooltip of the Settings button, wherever the button is. */
export const SETTINGS_TITLE = 'Settings: an assistant\'s way to the books over MCP, how sources are watched and styled, and plugins';

/** The later version of ReadKnit's plugins that is available to install, if
 * any. While there is one, the buttons that open Settings are marked, and
 * their tooltips say so. */
let available = null;
function mark(button) {
  button.classList.toggle('marked', Boolean(available));
  button.title = available ? `${SETTINGS_TITLE}. Version ${available.version} of ReadKnit's plugins is available` : SETTINGS_TITLE;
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

/** Returns `button`, which opens Settings, registered to be marked when an
 * update is available. */
export function markingUpdates(button) {
  button.dataset.opens = 'settings';
  mark(button);
  return button;
}

/** Returns a time formatted for the user: "8 Dec 2026, 23:00". */
const when = (seconds) => new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Returns a field for how often something is checked: a number of hours
 * or days. `value()` returns the hours, or throws the reason the field has
 * no valid value. */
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
        throw new Error(`${name}: enter a whole number of ${unit.selectedOptions[0].text}, 1 or more.`);
      }
      return n * Number(unit.value);
    },
  };
}

// The Sources pane

/** Returns an editable list of sites, to which the user adds a site by
 * typing it. `sites()` returns the list. */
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
      message.textContent = 'Enter a site, as example.com or an address on it.';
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

/** Returns the editor of each site's default CSS. `css()` returns
 * `{ site: css }`, or throws the reason it cannot be saved. */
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
          throw new Error(`Site Styles: “${siteField.value}” is not a site; enter one as example.com.`);
        }
        if (site in kept) {
          siteField.focus();
          throw new Error(`Site Styles: ${site} is there twice; keep its CSS in one place.`);
        }
        if (editor.value.trim()) {
          kept[site] = editor.value;
        }
      }
      return kept;
    },
  };
}

// Advanced

/** Returns the resets, under Content Updates: restore ReadKnit's settings
 * to their defaults, delete its books, or restore everything to its state
 * at installation. Each asks for confirmation before it runs. The page is
 * reloaded afterwards, so that it shows what is actually stored. */
function advanced() {
  const message = h('p.error', { hidden: true });
  const action = (label, { asks, does, destructive = false }) => {
    const button = h(destructive ? 'button.destructive' : 'button', {
      type: 'button',
      onclick: async () => {
        // The shared library's books are deleted too. The confirmation says so.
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
  /** Deletes the books. If some books of a shared library could not be deleted, throws after the rest is done. */
  const deleteAll = async (everything, then = async () => {}) => {
    const { failed } = await engine('deleteAll', { everything });
    await forgetBooks();
    await then();
    if (failed) {
      throw new Error(`the rest is done, but the books of ReadKnit's library on this computer couldn't be deleted (${failed}). Read this page again to go on.`);
    }
  };
  const resetSettings = async () => {
    await resetWatching();
    await resetPluginOptions();
    // What every page stores about its use: the number of parallel downloads,
    // the formats last exported, and how a book is shown and read aloud.
    localStorage.clear();
  };
  const books = async () => (await isLibraryShared()
    ? 'every book, those of ReadKnit\'s library on this computer too, which the Mac app and rknit also work on'
    : 'every book in the library');
  return [
    h('h3', {}, 'Advanced'),
    h('div.reset-row',
      h('div', {},
        h('strong', {}, 'Reset All Settings'),
        h('p.meta', {}, 'Sets back how often sources are checked (the default, each book\'s own interval and the muted sources), what you set of the export formats\' options, how many downloads run at once, and how books are shown and read aloud. Your books, your CSS and your plugins stay.')),
      action('Reset All Settings', {
        asks: async () => 'Reset all settings to how they come?\n\nYour books, your CSS and your plugins stay.',
        does: resetSettings,
      })),
    h('div.danger-zone', { role: 'group', 'aria-label': 'Danger zone' },
      h('p.danger-title', {}, 'Danger zone'),
      h('div.reset-row',
        h('div', {},
          h('strong', {}, 'Delete All Content'),
          h('p.meta', {}, 'Deletes every book in the library, with its chapters and images. This can\'t be undone. Files you exported stay where they are, and your settings stay.')),
        action('Delete All Content…', {
          destructive: true,
          asks: async () => `Delete ${await books()}?\n\nThis can't be undone. Files you exported stay where they are.`,
          does: () => deleteAll(false),
        })),
      h('div.reset-row',
        h('div', {},
          h('strong', {}, 'Reset Everything'),
          h('p.meta', {}, 'Leaves ReadKnit as it was when it was installed: every book deleted, every setting set back, and your CSS for sites and books, the plugins you added, the tokenizers you downloaded and the sharing of the library removed. This can\'t be undone.')),
        action('Reset Everything…', {
          destructive: true,
          asks: async () => `Reset everything? This deletes ${await books()}, your settings, your CSS, the plugins you added and the tokenizers you downloaded.\n\nThis can't be undone.`,
          does: () => deleteAll(true, async () => {
            await chrome.storage.local.clear();
            localStorage.clear();
            await chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' });
          }),
        }))),
    message,
  ];
}

// The MCP pane

/** Returns the MCP pane: how an assistant accesses the books. Access goes
 * through ReadKnit's MCP server on this computer, which works on its
 * library file. The pane is therefore where the library is shared with
 * ReadKnit on this computer, which moves the browser's books into that
 * file. It also shows the command that an assistant's client runs, with
 * the file it names. Sharing takes effect immediately, like a change to a
 * plugin. */
function mcpPane() {
  const status = h('p.library-status', { hidden: true });
  const say = (text, { error = false, working = false } = {}) => {
    status.className = error ? 'error library-status' : 'meta library-status';
    fill(status, working ? h('span.spinner') : null, text);
    status.hidden = !text;
  };
  const assistant = h('div');
  /** Draws the command that an assistant's client runs, once there is a shared library for it. */
  const drawAssistant = async () => {
    try {
      const path = await engine('sharedLibraryPath');
      fill(assistant, path === null
        ? h('p.meta', {}, 'Once the library is shared, the command an assistant\'s MCP client runs shows here, with the library file it works on.')
        : [
          h('p.meta', {}, 'Have the assistant\'s MCP client run this command. It names the library file this browser shares: without --library, rknit works on the library it finds itself, which may be another, and the assistant would not see these books.'),
          h('code.command', {}, assistantCommand(path)),
        ]);
    } catch (error) {
      fill(assistant, h('p.error', {}, error.message));
    }
  };
  const toggle = h('input.switch', {
    type: 'checkbox',
    disabled: true,
    'aria-label': 'Share the library with ReadKnit on this computer',
    onchange: async () => {
      toggle.disabled = true;
      try {
        if (toggle.checked) {
          say('Sharing the library…', { working: true });
          const { moved, failed } = await engine('shareLibrary');
          await libraryShared(moved, !failed);
          const books = Object.keys(moved).length;
          if (failed) {
            throw new Error(`${books ? `${count(books, 'book')} moved to the shared library, and the next` : 'A book'} couldn't be: ${failed}`);
          }
          say(`The books are kept in ReadKnit's library on this computer${books ? `: ${count(books, 'book')} of this browser moved there` : ''}.`);
        } else {
          await engine('unshareLibrary');
          await libraryUnshared();
          say('The books are kept in this browser again. Those of the shared library stay in it.');
        }
      } catch (error) {
        say(error.message, { error: true });
      }
      toggle.checked = await isLibraryShared();
      toggle.disabled = false;
      await drawAssistant();
    },
  });
  isLibraryShared().then((shared) => {
    toggle.checked = shared;
    toggle.disabled = false;
  });
  drawAssistant();
  return h('section.settings-pane',
    h('h2', {}, 'MCP'),
    h('p.meta', {}, 'An assistant lists, searches and reads your books, those fetched here with your sign-ins too, through ReadKnit\'s MCP server, which works on the library of ReadKnit on this computer: the one the Mac app and rknit on the command line work on. ReadKnit keeps its books in this browser, where the extension alone reaches them, until the library is shared: then they are kept in that library instead, and a book any of them fetched is in all of them. Pages are still fetched here, and exports are still written here.'),
    h('h3', {}, 'Share the Library with ReadKnit on This Computer'),
    h('p.meta', {}, '1. In a terminal, install ReadKnit with cargo, which comes with Rust (',
      h('a', { href: 'https://rustup.rs', target: '_blank', rel: 'noreferrer' }, 'rustup.rs'), ' installs it); skip this when the rknit command is there already:'),
    h('code.command', {}, INSTALL_COMMAND),
    h('p.meta', {}, '2. Let this browser run it for the extension (in a browser other than Chrome, add --browser chromium, edge or brave):'),
    h('code.command', {}, shareCommand()),
    h('p.meta', {}, '3. Share the library: the books of this browser are moved into it. Turned off, the books stay in the shared library, and this browser keeps its own again.'),
    h('div.watch-row', h('label.toggle', {}, toggle, 'Share the library')),
    status,
    h('h3', {}, 'Connect an Assistant'),
    assistant);
}

// The Plugins pane

/** The user-facing name of what a plugin dependency downloads, by type. */
const KINDS = { media: 'Media', json: 'JSON data', text: 'Text' };

/** Asks the user, in `slot`, to approve the dependencies of the plugin with
 * `metadata` (`dependencies`, as `readPlugin` lists them). Each asset is
 * shown with its type and its origin. Where the plugin asks for a URL, the
 * user enters one. Where it asks the user to pick among a page's links,
 * the user picks one. Resolves with the URL of each asset, keyed by
 * approval id, once approved, or with null when cancelled. */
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
      const select = h('select', { 'aria-label': `${dependency.id}: one of what ${source.options_from_website} lists`, disabled: true },
        h('option', { value: '' }, 'Reading the page…'));
      optionsFrom(source.options_from_website).then(
        (options) => {
          fill(select, options.length ? options.map((option) => h('option', { value: option }, option)) : h('option', { value: '' }, 'The page lists none'));
          select.disabled = options.length === 0;
        },
        (error) => fill(select, h('option', { value: '' }, `Couldn't read the page: ${error.message}`)),
      );
      return {
        dependency,
        address: () => select.value,
        element: h('li', {}, h('label.field', {}, `${kind}, one of those `, h('code', {}, source.options_from_website), ' lists', select)),
      };
    });
    const problem = h('p.error', { hidden: true });
    const done = (addresses) => {
      fill(slot);
      slot.hidden = true;
      resolve(addresses);
    };
    fill(slot,
      h('p', {}, h('strong', {}, `${metadata.name} ${metadata.version}`), ' asks to download, as data it reads:'),
      h('ul.plugin-approvals', fields.map((field) => field.element)),
      problem,
      h('div.add-row',
        h('button', {
          type: 'button',
          onclick: () => {
            const unset = fields.find((field) => !isSecure(field.address()));
            if (unset) {
              problem.textContent = `Give ${unset.dependency.id} an https address.`;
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

/** Returns the Plugins pane. It lists the plugins the extension ships
 * (built in), then the added ones. Each has its icon, name, version and
 * description, and what it downloads. A plugin is enabled or disabled
 * here, and an added one can be removed. Add Plugin reads the selected
 * scripts, one plugin each, and the engine validates them. The user is
 * asked to approve each plugin's dependencies before the plugin is stored
 * and its assets are downloaded. Each change takes effect immediately,
 * like a tokenizer's download. */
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
      say(`Couldn't read the plugins: ${error.message}`, { error: true });
    }
  };
  const row = ({ metadata, enabled, shipped = false, addresses = {} }) => {
    const toggle = h('input.switch', {
      type: 'checkbox',
      checked: enabled,
      'aria-label': `Enable ${metadata.name}`,
      onchange: async () => {
        await setPluginEnabled({ metadata, shipped }, toggle.checked);
        // An added plugin with a shipped plugin's id replaces it only while it is enabled.
        await draw();
      },
    });
    // The origin of each asset, in the order the plugin names them.
    const downloads = (metadata.approved_deps ?? []).map(({ id }) => addresses[id]);
    return h('li.plugin',
      metadata.icon ? h('img.plugin-icon', { src: metadata.icon, alt: '' }) : h('span.plugin-icon'),
      h('span.plugin-text',
        h('span.plugin-name', {}, metadata.name, ' ', h('span.plugin-version', {}, metadata.version)),
        h('span.plugin-desc', {}, metadata.description),
        downloads.length ? h('span.plugin-desc', {}, `Downloaded: ${downloads.join(', ')}`) : null),
      h('label.toggle', {}, toggle, 'Enabled'),
      // A shipped plugin can only be disabled. It stays listed, to be enabled again.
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
  /** Adds the plugin of each of `files` in turn, once its dependencies are
   * approved, and reports the result for each. */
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
            said.push(`Didn't add ${metadata.name}.`);
            continue;
          }
          say(`Downloading what ${metadata.name} depends on…`, { working: true });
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
  // ReadKnit's own plugins: the version in use, and the later version their
  // repository has, with its changes. It is installed when the user requests
  // it.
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
        working ?? (version ? `ReadKnit's own plugins are version ${version}.` : null),
        !working && checkedAt ? ` Checked ${new Date(checkedAt * 1000).toLocaleString()}${available || error ? '' : ': there is no later version'}.` : null,
        !working && error ? h('span.error', {}, ` ${error}`) : null,
        ' ',
        checkButton),
      available ? h('div.plugin-update',
        h('p', {}, h('strong', {}, `Version ${available.version} is available`), ` from ${PLUGINS_REPOSITORY}. It changes:`),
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
    h('p.meta', {}, 'Export formats are plugins: each a script ReadKnit runs in a sandbox, where it reaches nothing but the book it exports and what you approve it download, as data: not the web, your library or the extension. ReadKnit\'s own formats are plugins it comes with; when their repository has a later version, it is shown here with what it changes, and taken when you choose Update. One you turn off leaves Export until you turn it on again. A plugin you add of a format\'s id writes that format in its place while it is enabled; any other is listed in Export in the group it names, or under Plugins.'),
    updates,
    list,
    approval,
    h('div.add-row', addButton, fileInput),
    status);
}

/** Returns the Debugging pane, which only an unpacked copy has
 * (debugging.js): which of a site's requests to automated clients a read
 * respects. Each setting is stored when it is changed. */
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
    h('p.meta', {}, 'This copy of ReadKnit was loaded unpacked, to work on it. One from the Chrome Web Store keeps to both of these, and has no such settings.'),
    toggle('robots', 'Keep to a site\'s robots.txt'),
    h('p.meta', {}, 'For what no one chose page by page: a sitemap\'s pages, the pages followed from a page\'s links, and a watched book\'s check on its interval.'),
    toggle('refusals', 'Wait as a site asks, and stop asking one that keeps refusing'),
    h('p.meta', {}, 'A download is tried again after the wait its site asks for (Retry-After), and a site that refuses five downloads in a row (403 or 429) is asked for no more in that fetch.'));
}

/** Opens Settings at `pane`: "sources" (Content Updates), "mcp", "plugins",
 * or, in an unpacked copy, "debugging". `sites` are the library's sites,
 * which are suggested where a site is typed. Resolves with true once
 * saved. */
export async function openSettings({ pane = 'sources', sites = [] } = {}) {
  // When the Settings button is marked for an update, Settings opens at Plugins.
  if (available && pane === 'sources') {
    pane = 'plugins';
  }
  const { sources } = await readPreferences();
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
        h('p.meta', {}, 'Each book\'s source is checked for pages the book doesn\'t have yet, once the interval has passed since the book was last fetched or checked: every day is 11 PM for a book fetched at 11 PM, and 1 AM for one fetched at 1 AM. Their number shows beside the book in the library, and clicking it fetches them. A book whose own interval is set from its menu in the library keeps it.'),
        h('div.watch-row', h('label.toggle', {}, watchToggle, 'Check sources'), interval.element),
        h('h3', {}, 'Muted Sources'),
        h('p.meta', {}, 'Books from these sites are left out of the default interval until you unmute them. A book\'s own interval still applies.'),
        muted.element,
        h('h3', {}, 'Site Styles'),
        h('p.meta', {}, 'CSS on top of the reader stylesheet for every book from a site (its subdomains too): in the preview, and in what the export formats that style a book write. A book\'s own Custom CSS takes its place.'),
        styles.element,
        advanced(),
        suggestions),
    },
    mcp: {
      title: 'MCP',
      icon: ICONS.library,
      element: mcpPane(),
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
    await setSourcePreferences(next);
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

// A book's own settings

/** Edits the title and author of `book`. They are saved as typed, and
 * Return also saves them. Resolves with true once saved. */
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
        message.textContent = `Couldn't save the details: ${error.message}`;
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

/** Edits the Custom CSS of `book`. It is applied on top of the reader
 * stylesheet in the book's preview and EPUB, instead of its site's CSS.
 * Resolves with true once saved. */
export async function editBookCss(book) {
  const { books, sources } = await readPreferences();
  const site = siteOf(book);
  const siteCss = siteCssOf(site, sources);
  const editor = h('textarea.css', {
    spellcheck: false,
    value: books[book.id]?.css ?? '',
    placeholder: siteCss ? `Empty, the CSS set for ${site} in Settings applies:\n\n${siteCss}` : '',
    'aria-label': 'Custom CSS',
  });
  const { done, show } = sheet('sheet',
    h('h2.sheet-title', {}, 'Custom CSS'),
    h('p.meta', {}, `${book.title}: applied on top of the built-in reader stylesheet, in the preview and in what the export formats that style a book write.${siteCss ? ` It takes the place of the CSS set for ${site} in Settings.` : ''}`),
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

/** Edits how often the source of `book` is checked for new pages: at the
 * default interval, at its own interval, or never. The dialog also shows
 * when the source was last checked, what the check found, and Check Now.
 * Resolves with true once saved. */
export async function editBookWatch(book) {
  let preferences = await readPreferences();
  const site = siteOf(book);
  const own = preferences.books[book.id]?.watchHours;
  const hasSource = Boolean(sourceOf(book));
  const defaultText = isMuted(site, preferences.sources)
    ? `Use the default: never, ${site} is muted`
    : `Use the default: ${describeInterval(preferences.sources.watchHours)}`;
  const choice = (value, label, name, ...more) => h('label.toggle', {},
    h('input', {
      type: 'radio', name: 'watch', value, 'aria-label': name, checked: value === (own === undefined ? 'default' : own ? 'own' : 'never'), disabled: !hasSource,
    }),
    label, ...more);
  const interval = intervalField(own || preferences.sources.watchHours || 24, 'Interval');
  const choices = h('div.watch-choices',
    choice('default', defaultText, defaultText),
    choice('own', 'Every', 'Its own interval', interval.element),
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
        ? `Last checked ${when(record.checkedAt)}: ${record.error ? `couldn't check (${record.error})` : record.newPages.length ? `${count(record.newPages.length, 'new page')}` : 'nothing new'}.`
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
      ? `${book.title}: its source, ${sourceOf(book).address}, is checked for pages the book doesn't have yet, once the interval has passed since it was last fetched or checked.`
      : `${book.title} doesn't say where its pages came from, so its source can't be checked.`),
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
