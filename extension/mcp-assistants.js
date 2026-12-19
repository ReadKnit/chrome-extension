// A remembered default uses the short command. Other profiles must stay explicit.
export function assistantSetups({ profile, defaultProfile }, os) {
  const args = ['mcp', '--chrome'];
  if (!defaultProfile) {
    if (!/^[0-9a-f]{32}$/i.test(profile)) throw new Error('Invalid Chrome profile ID.');
    args.push(profile);
  }
  const server = ['rknit', ...args].join(' ');
  const json = JSON.stringify({ mcpServers: { readknit: { command: 'rknit', args } } }, null, 2);

  const cli = (id, app, prefix, check) => ({
    id, app, heading: 'Run once in Terminal',
    instructions: `With ${app} installed, run this command to add ReadKnit to your user settings.`,
    snippet: prefix + ' ' + server,
    after: `Start a new ${app} session. Keep Chrome open and sharing enabled.`,
    check, verify: 'Run this in Terminal and look for readknit.',
  });
  const file = (id, app, path, after) => ({
    id, app, heading: 'Edit your MCP configuration',
    instructions: `Open ${path}. For a new file, use the full example. For an existing file, merge the readknit entry into mcpServers and keep your other settings.`,
    snippet: json, after,
    verify: 'Try a prompt below in a new chat. Approve access to the ReadKnit tools if prompted.',
  });

  return {
    Claude: [
      cli('claude-code', 'Claude Code', 'claude mcp add --scope user --transport stdio readknit --', 'claude mcp list'),
      file('claude-desktop', 'Claude Desktop', os === 'mac'
        ? '~/Library/Application Support/Claude/claude_desktop_config.json'
        : '~/.config/Claude/claude_desktop_config.json',
      'Save the file, fully quit Claude Desktop, then reopen it.'),
    ],
    Codex: [
      cli('codex-cli', 'Codex CLI', 'codex mcp add readknit --', 'codex mcp list'),
      {
        id: 'codex-config', app: 'Codex · config.toml', heading: 'Edit your Codex configuration',
        instructions: 'Add this section to ~/.codex/config.toml. If a readknit section already exists, update it in place.',
        snippet: `[mcp_servers.readknit]\ncommand = "rknit"\nargs = ${JSON.stringify(args)}`,
        after: 'Save the file and start a new Codex session.',
        verify: 'Check the MCP server list in Codex for readknit.',
      },
    ],
    Gemini: [{
      ...file('gemini-cli', 'Gemini CLI', '~/.gemini/settings.json', 'Save the file and start a new Gemini CLI session.'),
      check: 'gemini mcp list', verify: 'Run this in Terminal and look for readknit.',
    }],
    Grok: [cli('grok-build', 'Grok Build CLI', 'grok mcp add readknit --', 'grok mcp doctor readknit')],
    Cursor: [file('cursor', 'Cursor', '~/.cursor/mcp.json', 'Save the file and open a new Agent chat in Cursor.')],
    Other: [{
      id: 'other', app: 'Other', heading: 'Add a local server using stdio',
      instructions: 'Name the server readknit. If your client has separate fields, enter rknit as the command and each remaining word as a separate argument.',
      snippet: server,
      after: 'Your app launches the server. In Terminal this command waits for requests until you press Ctrl+C.',
      verify: 'Check that readknit appears in your client’s MCP tools list.',
    }],
  };
}
