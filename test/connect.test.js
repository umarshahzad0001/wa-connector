const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configPaths, serverEntry, status, connect, disconnect, diagnose, claudeCodeCommand } = require('../lib/connect');

const entry = serverEntry({ packaged: true, execPath: 'C:\\P\\WA Connector.exe', resourcesPath: 'C:\\P\\resources' });

test('packaged entry runs the shim from app.asar on WA Connector.exe', () => {
  assert.equal(entry.command, 'C:\\P\\WA Connector.exe');
  assert.equal(entry.args[0], path.join('C:\\P\\resources', 'app.asar', 'mcp', 'shim.js'));
  assert.deepEqual(entry.env, { ELECTRON_RUN_AS_NODE: '1' });
  assert.match(claudeCodeCommand(entry), /^claude mcp add wa-connector --scope user -e ELECTRON_RUN_AS_NODE=1 -- "C:\\P\\WA Connector.exe" ".*shim\.js"$/);
});

test('connect merges, backs up once, keeps other keys; disconnect removes only wa-connector', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-connector-cfg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { APPDATA: path.join(dir, 'Roaming'), LOCALAPPDATA: path.join(dir, 'Local') };
  const paths = configPaths(env);
  const file = paths.at(-1);

  assert.equal(status(entry, paths)[0].state, 'missing');
  connect(entry, paths); // creates the file when Claude has none yet
  assert.equal(status(entry, paths)[0].state, 'connected');

  fs.writeFileSync(file, JSON.stringify({ preferences: { x: 1 }, mcpServers: { other: { command: 'a' }, 'wa-connector': { command: 'old' } } }));
  assert.equal(status(entry, paths)[0].state, 'outdated');
  connect(entry, paths);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(cfg.preferences, { x: 1 });
  assert.deepEqual(cfg.mcpServers.other, { command: 'a' });
  assert.deepEqual(cfg.mcpServers['wa-connector'], entry);
  assert.ok(fs.existsSync(file + '.bak-wa-connector'));

  disconnect(paths);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers), ['other']);

  fs.writeFileSync(file, '{ broken');
  assert.throws(() => connect(entry, paths), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken', 'broken file left alone');
});

test('Store build and extra profiles are found; diagnose reports each', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-connector-cfg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { APPDATA: path.join(dir, 'Roaming'), LOCALAPPDATA: path.join(dir, 'Local') };
  const store = path.join(env.LOCALAPPDATA, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude');
  const prof = path.join(env.LOCALAPPDATA, 'ClaudeProfile-Work');
  fs.mkdirSync(store, { recursive: true }); fs.mkdirSync(path.join(prof, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(prof, 'logs', 'main.log'), 'x\n2026-12-16 10:00:00 [info] Connected to wa-connector (7 tools)\ny\n');
  const paths = configPaths(env);
  assert.deepEqual(paths, [path.join(store, 'claude_desktop_config.json'), path.join(prof, 'claude_desktop_config.json')], 'only folders that exist, no classic one');
  connect(entry, paths); // creates a config in each, even with no file yet
  assert.ok(status(entry, paths).every((s) => s.state === 'connected'));
  const report = diagnose(entry, { env, claudeExe: 'C:\\Program Files\\WindowsApps\\Claude_1\\Claude.exe' });
  assert.match(report, /Microsoft Store build/);
  assert.match(report, /Roaming[\\/]Claude: not present/);
  assert.match(report, /entry OK/);
  assert.match(report, /Connected to wa-connector \(7 tools\)/);
  assert.match(report, /Connector program: MISSING/);
});
