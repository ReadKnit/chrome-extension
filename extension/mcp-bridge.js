import { mcpAccess, sharedCollections } from './mcp-sharing.js';

async function sharedRead(engine, query) {
  const { allowed } = await mcpAccess(query.method, query.collection);
  const collections = query.method === 'list_collections';
  const result = await engine('mcpRead', {
    query: collections ? { method: 'list_documents' } : query, allowed,
  });
  // Don't send a pending read after the user narrows access.
  const { allowed: current, bookPreferences } = await mcpAccess(query.method, query.collection);
  const visible = current && new Set(current);
  if (visible && (!allowed || allowed.some((id) => !visible.has(id)))) {
    throw new Error('Library sharing changed. Try again.');
  }
  if (result === undefined) throw new Error('The browser library is unavailable.');
  return collections ? sharedCollections(result, bookPreferences) : result;
}

export function mcpBridge(engine) {
  let port;
  let defaultProfile = false;
  let collections = false;
  let pending = Promise.resolve();

  const newProfile = () => crypto.randomUUID().replaceAll('-', '');

  function connect(profile, probe = false) {
    return new Promise((resolve, reject) => {
      const host = chrome.runtime.connectNative('org.readknit.library');
      const timer = setTimeout(() => {
        host.disconnect();
        reject(new Error('ReadKnit did not start. Update rknit and register the host again.'));
      }, 5000);
      host.onDisconnect.addListener(() => {
        clearTimeout(timer);
        const reason = chrome.runtime.lastError?.message;
        if (port === host) port = null;
        reject(new Error(reason || 'The ReadKnit host disconnected.'));
      });
      host.onMessage.addListener(async ({ ready, defaultProfile: remembered, protocol, capabilities, id, query }) => {
        if (ready) {
          clearTimeout(timer);
          if (probe) host.disconnect();
          else {
            port = host;
            defaultProfile = remembered === true;
            collections = protocol === 1 && Array.isArray(capabilities) && capabilities.includes('collections');
          }
          resolve();
          return;
        }
        if (probe || port !== host || !query) return;
        let reply;
        try {
          const result = await sharedRead(engine, query);
          reply = { id, result };
          if (query.collection != null) {
            if (query.method === 'list_documents') reply.listedCollection = query.collection;
            else reply.collection = query.collection;
          }
        } catch (error) {
          reply = { id, error: error.message };
        }
        if (port === host) host.postMessage(reply);
      });
      host.postMessage(probe ? { profile } : { profile, remember: true, protocol: 1 });
    });
  }

  async function configure(enabled, checkHost) {
    const stored = await chrome.storage.local.get(['mcpProfile', 'mcpEnabled']);
    const profile = stored.mcpProfile ?? newProfile();
    if (enabled === false) {
      port?.disconnect();
      port = null;
      await chrome.storage.local.remove('mcpEnabled');
    } else if (!port && (enabled || stored.mcpEnabled)) {
      try {
        await connect(profile);
        await chrome.storage.local.set({ mcpProfile: profile, mcpEnabled: true });
      } catch (error) {
        port?.disconnect();
        port = null;
        await chrome.storage.local.remove('mcpEnabled');
        throw error;
      }
    } else if (!port && checkHost) {
      // Never bind the user's saved profile or accept queries just to test registration.
      await connect(newProfile(), true);
    }
    return { enabled: Boolean(port), profile, defaultProfile: Boolean(port && defaultProfile),
      collections: Boolean(port && collections) };
  }

  return (enabled, checkHost = false) => {
    pending = pending.catch(() => {}).then(() => configure(enabled, checkHost));
    return pending;
  };
}
