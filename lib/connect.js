// "Connect to Claude": adds WA Connector's MCP server to Claude Desktop's config, and builds the Claude Code command.
const fs = require('node:fs');
const path = require('node:path');

// Where Claude Desktop keeps its config. The Microsoft Store build may keep it in its package folder instead.
function configPaths(env = process.env) {
  const out = [];
  const pk = path.join(env.LOCALAPPDATA || '', 'Packages');
  try {
    for (const d of fs.readdirSync(pk)) if (/^Claude_/i.test(d)) {
      const p = path.join(pk, d, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json');
      if (fs.existsSync(p)) out.push(p);
    }
  } catch {}
  out.push(path.join(env.APPDATA || '', 'Claude', 'claude_desktop_config.json'));
  return out;
}

// exe + shim path. Packaged: the installed WA Connector.exe runs the shim from inside app.asar.
function serverEntry({ packaged, execPath, resourcesPath, appDir }) {
  return packaged
    ? { command: execPath, args: [path.join(resourcesPath, 'app.asar', 'mcp', 'shim.js')], env: { ELECTRON_RUN_AS_NODE: '1' } }
    : { command: execPath, args: [path.join(appDir, 'mcp', 'shim.js')], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Status per config file: 'connected' | 'outdated' (points elsewhere, e.g. an old install) | 'missing'.
function status(entry, paths = configPaths()) {
  return paths.map((file) => {
    let cur;
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers?.['wa-connector']; } catch {}
    return { file, state: !cur ? 'missing' : same(cur, entry) ? 'connected' : 'outdated' };
  });
}

// Adds or updates mcpServers['wa-connector'] in every Claude config that exists (or creates the standard one).
// Keeps every other key, and writes a one-time backup next to the file first.
function connect(entry, paths = configPaths()) {
  const existing = paths.filter((p) => fs.existsSync(p));
  const targets = existing.length ? existing : [paths.at(-1)];
  for (const file of targets) {
    let cfg = {};
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      try { cfg = raw.trim() ? JSON.parse(raw) : {}; } catch { throw new Error(`Claude's config file is not valid JSON, so WA Connector left it alone: ${file}`); }
      if (!fs.existsSync(file + '.bak-wa-connector')) fs.writeFileSync(file + '.bak-wa-connector', raw);
    } else fs.mkdirSync(path.dirname(file), { recursive: true });
    cfg.mcpServers = { ...(cfg.mcpServers || {}), 'wa-connector': entry };
    fs.writeFileSync(file + '.tmp', JSON.stringify(cfg, null, 2));
    fs.renameSync(file + '.tmp', file);
  }
  return targets;
}

function disconnect(paths = configPaths()) {
  for (const file of paths.filter((p) => fs.existsSync(p))) {
    let cfg; try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!cfg.mcpServers?.['wa-connector']) continue;
    delete cfg.mcpServers['wa-connector'];
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  }
}

const q = (s) => `"${s}"`;
const claudeCodeCommand = (entry) => `claude mcp add wa-connector --scope user -e ELECTRON_RUN_AS_NODE=1 -- ${q(entry.command)} ${entry.args.map(q).join(' ')}`;

module.exports = { configPaths, serverEntry, status, connect, disconnect, claudeCodeCommand };
