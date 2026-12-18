import { h } from './dom.js';
import { ICONS, toolButton } from './icons.js';
import { sharedRead } from './mcp-bridge.js';
import { engine } from './messages.js';

export function commandRow(text, name) {
  const status = h('span', { role: 'status' });
  const code = h('code.command', text);
  let timer;
  const copy = toolButton({
    name: 'Copy ' + name, icon: ICONS.copy,
    onclick: async () => {
      clearTimeout(timer);
      const icon = copy.querySelector('.tool-icon');
      try {
        await navigator.clipboard.writeText(text);
        icon.innerHTML = ICONS.check;
        status.textContent = 'Copied';
      } catch {
        const selection = window.getSelection();
        selection.selectAllChildren(code);
        status.textContent = 'Press Ctrl+C or ⌘C to copy';
      }
      timer = setTimeout(() => {
        icon.innerHTML = ICONS.copy;
        status.textContent = '';
      }, 2500);
    },
  });
  return h('div.command-row', code, status, copy);
}

function terminalExample(profile) {
  if (!/^[0-9a-f]{32}$/.test(profile)) throw new Error('Invalid Chrome profile ID.');
  return `python3 - <<'PY'
import json, subprocess

with subprocess.Popen(
    ["rknit", "mcp", "--chrome", "${profile}"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
) as server:
    def send(method, params, request_id=None):
        msg = {"jsonrpc": "2.0", "method": method, "params": params}
        if request_id is not None:
            msg["id"] = request_id
        print(json.dumps(msg), file=server.stdin, flush=True)
        if request_id is not None:
            for line in server.stdout:
                reply = json.loads(line)
                if reply.get("id") == request_id:
                    if "error" in reply:
                        raise SystemExit(reply["error"])
                    return reply["result"]
            raise SystemExit("ReadKnit disconnected")

    send("initialize", {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "preview", "version": "1"}
    }, 1)
    send("notifications/initialized", {})
    result = send("tools/call", {"name": "list_documents", "arguments": {}}, 2)
    text = result["content"][0]["text"]
    if result.get("isError"):
        raise SystemExit(text)
    print(json.dumps(json.loads(text), indent=2, ensure_ascii=False))
PY`;
}

export function mcpExample(profile, scope) {
  const output = h('pre.mcp-result', { hidden: true, 'aria-label': 'Shared books as JSON' });
  let revision = 0;
  scope.onchange = () => {
    revision++;
    output.hidden = true;
    output.textContent = '';
  };
  const run = h('button', {
    type: 'button',
    onclick: async () => {
      const start = revision;
      run.disabled = true;
      try {
        const books = await sharedRead(engine, { method: 'list_documents' });
        if (start === revision) output.textContent = JSON.stringify(books, null, 2);
      } catch (error) {
        if (start === revision) output.textContent = error.message;
      } finally {
        output.hidden = start !== revision;
        run.disabled = false;
      }
    },
  }, 'Run list_documents');
  return h('div.mcp-example',
    h('h3', 'See what your assistant can read'),
    h('p.meta', 'Preview the shared book metadata here. An empty list [] means no books are shared.'),
    run, output,
    h('details', h('summary', 'Test the MCP connection in Terminal'),
      h('p.meta', 'With Chrome open and sharing enabled, paste this whole example into Terminal. It uses Python 3 to start the server, list shared books and exit.'),
      commandRow(terminalExample(profile), 'Terminal example')));
}
