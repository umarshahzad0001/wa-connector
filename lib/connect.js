// "Connect to Claude": adds WA Connector's MCP server to Claude Desktop's config, builds the Claude Code
// command, and reports what Claude Desktop did with it (Diagnose).
const fs = require('node:fs');
const path = require('node:path');

const KEY = 'wa-connector';
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const subdirs = (dir, re) => { try { return fs.readdirSync(dir).filter((d) => re.test(d)).map((d) => path.join(dir, d)); } catch { return []; } };
const storePkgs = (env) => subdirs(path.join(env.LOCALAPPDATA || '', 'Packages'), /^Claude_/i);

// Every folder where a Claude Desktop install or profile keeps its config:
// the classic %APPDATA%\Claude, the Microsoft Store build's private copy, and extra account profiles.
function claudeDirs(env = process.env) {
  return [
    path.join(env.APPDATA || '', 'Claude'),
    ...storePkgs(env).map((p) => path.join(p, 'LocalCache', 'Roaming', 'Claude')),
    ...subdirs(env.LOCALAPPDATA || '', /^ClaudeProfile-/i),
  ];
}

// Config files to write: one per Claude folder that exists. With no Claude folder yet, the classic one.
function configPaths(env = process.env) {
  const found = claudeDirs(env).filter(exists);
  return (found.length ? found : [claudeDirs(env)[0]]).map((d) => path.join(d, 'claude_desktop_config.json'));
}

// Where Claude Desktop writes its logs (it has moved between versions and builds).
function logDirs(env = process.env) {
  return [
    path.join(env.LOCALAPPDATA || '', 'Claude', 'logs'),
    path.join(env.APPDATA || '', 'Claude', 'logs'),
    ...storePkgs(env).flatMap((p) => [path.join(p, 'LocalCache', 'Local', 'Claude', 'logs'), path.join(p, 'LocalCache', 'Roaming', 'Claude', 'logs')]),
    ...subdirs(env.LOCALAPPDATA || '', /^ClaudeProfile-/i).map((d) => path.join(d, 'logs')),
  ].filter(exists);
}

// exe + shim path. Packaged: the installed WA Connector.exe runs the shim from inside app.asar.
function serverEntry({ packaged, execPath, resourcesPath, appDir }) {
  return packaged
    ? { command: execPath, args: [path.join(resourcesPath, 'app.asar', 'mcp', 'shim.js')], env: { ELECTRON_RUN_AS_NODE: '1' } }
    : { command: execPath, args: [path.join(appDir, 'mcp', 'shim.js')], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const readEntry = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers?.[KEY]; } catch { return undefined; } };

// Status per config file: 'connected' | 'outdated' (points elsewhere, e.g. an old install) | 'missing'.
function status(entry, paths = configPaths()) {
  return paths.map((file) => { const cur = readEntry(file); return { file, state: !cur ? 'missing' : same(cur, entry) ? 'connected' : 'outdated' }; });
}

// Adds or updates the entry in every given config. Keeps every other key; one-time backup next to the file.
function connect(entry, paths = configPaths()) {
  for (const file of paths) {
    let cfg = {};
    if (exists(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      try { cfg = raw.trim() ? JSON.parse(raw) : {}; } catch { throw new Error(`Claude's config file is not valid JSON, so WA Connector left it alone: ${file}`); }
      if (!exists(file + '.bak-wa-connector')) fs.writeFileSync(file + '.bak-wa-connector', raw);
    } else fs.mkdirSync(path.dirname(file), { recursive: true });
    cfg.mcpServers = { ...(cfg.mcpServers || {}), [KEY]: entry };
    fs.writeFileSync(file + '.tmp', JSON.stringify(cfg, null, 2));
    fs.renameSync(file + '.tmp', file);
  }
  return paths;
}

function disconnect(paths = configPaths()) {
  for (const file of paths.filter(exists)) {
    let cfg; try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!cfg.mcpServers?.[KEY]) continue;
    delete cfg.mcpServers[KEY];
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  }
}

// Last lines of a file that match, without reading huge logs whole (main.log grows to many MB).
function lastMatches(file, re, max) {
  let buf;
  try {
    const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const len = Math.min(size, 2 * 1024 * 1024);
    buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
  } catch { return []; }
  return buf.toString('utf8').split(/\r?\n/).filter((l) => re.test(l)).slice(-max).map((l) => l.slice(0, 220));
}

// Plain-text report: which Claude folders exist, whether each config has the entry, and what the logs say.
// Paths and log lines only: no tokens, no messages.
function diagnose(entry, { env = process.env, claudeExe = null } = {}) {
  const out = [];
  out.push(`Claude Desktop: ${claudeExe || 'not running (or not found)'}${claudeExe && /WindowsApps/i.test(claudeExe) ? ' [Microsoft Store build]' : ''}`);
  out.push('', 'Config folders:');
  for (const d of claudeDirs(env)) {
    if (!exists(d)) { out.push(`  - ${d}: not present`); continue; }
    const f = path.join(d, 'claude_desktop_config.json');
    const cur = exists(f) ? readEntry(f) : undefined;
    out.push(`  - ${f}: ${!exists(f) ? 'no config file' : !cur ? 'no wa-connector entry' : same(cur, entry) ? 'entry OK' : 'entry points elsewhere: ' + cur.command}`);
  }
  out.push(`  Connector program: ${exists(entry.command) ? 'found' : 'MISSING'} ${entry.command}`);
  const logs = logDirs(env);
  out.push('', logs.length ? 'Claude logs:' : 'Claude logs: none found');
  for (const d of logs) {
    out.push(`  ${d}`);
    const main = lastMatches(path.join(d, 'main.log'), /^\d{4}-.*(wa-connector|polic(y|ies).*mcp|mcp.*(disabled|blocked|not allowed))/i, 8).filter((l) => !/UtilityProcess/.test(l));
    const own = lastMatches(path.join(d, `mcp-server-${KEY}.log`), /error|fail|exit|connected|started/i, 6);
    if (!main.length && !own.length) out.push('    (no mention of wa-connector: Claude has not tried to start it from this profile)');
    for (const l of [...main, ...own]) out.push('    ' + l);
  }
  return out.join('\n');
}

const q = (s) => `"${s}"`;
const claudeCodeCommand = (entry) => `claude mcp add ${KEY} --scope user -e ELECTRON_RUN_AS_NODE=1 -- ${q(entry.command)} ${entry.args.map(q).join(' ')}`;

module.exports = { claudeDirs, configPaths, logDirs, serverEntry, status, connect, disconnect, diagnose, claudeCodeCommand };
