// Keep the service worker independent of plugin-version.js. Its JSON module
// import can prevent Chromium from restarting the worker after suspension.
export const PLUGINS_UPDATE = 'pluginsUpdate';
export const PLUGINS_SOURCE = 'pluginsRepository';
