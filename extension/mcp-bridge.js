import { mcpAccess } from './mcp-sharing.js';

export async function sharedRead(engine, query) {
  const allowed = await mcpAccess();
  const result = await engine('mcpRead', { query, allowed });
  // Don't send a pending read after the user narrows access.
  const current = await mcpAccess();
  const visible = current && new Set(current);
  if (visible && (!allowed || allowed.some((id) => !visible.has(id)))) {
    throw new Error('Library sharing changed. Try again.');
  }
  if (result === undefined) throw new Error('The browser library is unavailable.');
  return result;
}

export function mcpBridge(engine) {
  let port;
  let pending = Promise.resolve();

  function connect(profile) {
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
      host.onMessage.addListener(async ({ ready, id, query }) => {
        if (ready) {
          clearTimeout(timer);
          port = host;
          resolve();
          return;
        }
        if (port !== host || !query) return;
        let reply;
        try {
          const result = await sharedRead(engine, query);
          reply = { id, result };
        } catch (error) {
          reply = { id, error: error.message };
        }
        if (port === host) host.postMessage(reply);
      });
      host.postMessage({ profile });
    });
  }

  async function configure(enabled) {
    const stored = await chrome.storage.local.get(['mcpProfile', 'mcpEnabled']);
    const profile = stored.mcpProfile ?? crypto.randomUUID().replaceAll('-', '');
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
    }
    return { enabled: Boolean(port), profile };
  }

  return (enabled) => {
    pending = pending.catch(() => {}).then(() => configure(enabled));
    return pending;
  };
}
