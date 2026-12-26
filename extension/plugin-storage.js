// Keep the service worker independent of plugin-version.js. Its JSON module
// import can prevent Chromium from restarting the worker after suspension.
export const PLUGINS_UPDATE = 'pluginsUpdate';
export const PLUGINS_SOURCE = 'pluginsRepository';

export const PLUGINS = 'plugins';
export const SHIPPED_OFF = 'pluginsOff';
export const OPTIONS = 'pluginOptions';

export function readPluginSettings() {
  return chrome.storage.local.get([PLUGINS, SHIPPED_OFF, OPTIONS]);
}

export async function optionsSet() {
  const { [OPTIONS]: options = {} } = await chrome.storage.local.get(OPTIONS);
  return options;
}

export async function setPluginOptions(options) {
  await chrome.storage.local.set({ [OPTIONS]: { ...await optionsSet(), ...options } });
}
