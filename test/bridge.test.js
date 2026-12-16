// Static guard on bridge.js: every WPP function it can reach is in a reviewed list. SEND is the only group that
// changes anything on WhatsApp's servers; nothing that marks read, reacts, forwards, deletes or blocks is reachable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'bridge.js'), 'utf8');
const REVIEWED = {
  // chat.getMessageById: same lookup downloadMedia does internally; used to check a message's chat first.
  READ_ONLY: ['chat.list', 'chat.get', 'chat.getMessages', 'chat.getMessageById', 'contact.getPnLidEntry', 'conn.getMyUserId', 'conn.getMyUserLid'],
  MEDIA: ['chat.downloadMedia'],
  // Approved by the user 2026-12-16 ("Real send"), gated in main by permissions, kill switch, rate limit, approval.
  SEND: ['chat.sendTextMessage', 'chat.sendFileMessage'],
};
const listOf = (name) => {
  const m = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(src);
  assert.ok(m, `${name} missing`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('allow-lists contain exactly the reviewed functions', () => {
  for (const [k, v] of Object.entries(REVIEWED)) assert.deepEqual(listOf(k).sort(), [...v].sort(), k);
  for (const name of [...REVIEWED.READ_ONLY, ...REVIEWED.MEDIA]) assert.doesNotMatch(name, /send|mark|forward|react|block|star|archive|pin|mute|delete|presence/i);
  assert.match(src, /const ALLOWED = new Set\(\[\.\.\.READ_ONLY, \.\.\.MEDIA, \.\.\.SEND\]\)/);
});

test('no direct WPP namespace calls bypass call()', () => {
  // Allowed direct uses: WPP.on(...), WPP.loader.onFullReady, WPP.version, and WPP[ns][fn] inside call().
  const direct = [...src.matchAll(/WPP\.(\w+)\.(\w+)\s*\(/g)].map((m) => `${m[1]}.${m[2]}`);
  assert.deepEqual(direct, ['loader.onFullReady']);
  assert.doesNotMatch(src, /WPP\.whatsapp/, 'no direct store access');
});

test('every call() target is allowed', () => {
  const targets = [...src.matchAll(/call\('([^']+)'/g)].map((m) => m[1]);
  const all = Object.values(REVIEWED).flat();
  assert.deepEqual(targets.filter((t) => !all.includes(t)), []);
});
