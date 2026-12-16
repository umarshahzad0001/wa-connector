const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS, access, needsConfirm, assertRead, sendBlocked, outboxFile, MAX_FILE_BYTES } = require('../lib/policy');
const { openStore } = require('../lib/store');

const S = (over = {}) => ({ ...structuredClone(DEFAULTS), chats: { r: { access: 'read', confirm: true }, s: { access: 'send', confirm: false }, c: { access: 'send' } }, ...over });

test('access levels and confirm default', () => {
  const s = S();
  assert.equal(access(s, 'x'), 'hidden');
  assert.equal(access(s, 'r'), 'read');
  assert.throws(() => assertRead(s, 'x'), /not shared/);
  assert.doesNotThrow(() => assertRead(s, 'r'));
  assert.equal(needsConfirm(s, 's'), false);
  assert.equal(needsConfirm(s, 'c'), true, 'confirm missing means on');
});

test('send is blocked for hidden, read-only, kill switch', () => {
  assert.match(sendBlocked(S(), 'x', []), /not shared/);
  assert.match(sendBlocked(S(), 'r', []), /read only/);
  assert.match(sendBlocked(S({ killSwitch: true }), 's', []), /kill switch/);
  assert.equal(sendBlocked(S(), 's', []), null);
});

test('rate limit per minute and per hour', () => {
  const now = 10_000_000;
  const five = [1, 2, 3, 4, 5].map((i) => now - i * 1000);
  assert.match(sendBlocked(S(), 's', five, now), /5 sends per minute/);
  assert.equal(sendBlocked(S(), 's', five.map((t) => t - 60e3), now), null, 'older than a minute is fine');
  const thirty = Array.from({ length: 30 }, (_, i) => now - 120e3 - i * 60e3);
  assert.match(sendBlocked(S(), 's', thirty, now), /30 sends per hour/);
  assert.equal(sendBlocked(S(), 's', thirty.map((t) => t - 3600e3), now), null);
});

test('outbox: inside ok, escapes refused, size capped', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const box = path.join(tmp, 'outbox'); const outside = path.join(tmp, 'secret');
  fs.mkdirSync(path.join(box, 'sub'), { recursive: true }); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(box, 'a.txt'), 'hi'); fs.writeFileSync(path.join(box, 'sub', 'b.txt'), 'hi');
  fs.writeFileSync(path.join(outside, 'key.txt'), 'secret');
  fs.symlinkSync(outside, path.join(box, 'link'), 'junction'); // junction needs no admin on Windows

  assert.equal(outboxFile(box, 'a.txt').size, 2);
  assert.ok(outboxFile(box, 'sub/b.txt').file.endsWith('b.txt'));
  assert.throws(() => outboxFile(null, 'a.txt'), /No outbox/);
  assert.throws(() => outboxFile(box, '../secret/key.txt'), /outside the outbox/);
  assert.throws(() => outboxFile(box, path.join(outside, 'key.txt')), /outside the outbox/);
  assert.throws(() => outboxFile(box, 'link/key.txt'), /outside the outbox/);
  assert.throws(() => outboxFile(box, '.'), /outside the outbox/);
  assert.throws(() => outboxFile(box, 'sub'), /Not a file/);
  assert.throws(() => outboxFile(box, 'nope.txt'), /not found/);
  fs.writeFileSync(path.join(box, 'big.bin'), Buffer.alloc(MAX_FILE_BYTES + 1));
  assert.throws(() => outboxFile(box, 'big.bin'), /too large/);
});

test('store: chats, hidden removes, log newest first, survives reopen', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const st = openStore(tmp);
  st.setChat('a@lid', { access: 'send' });
  st.setChat('b@lid', { access: 'read', confirm: false });
  st.setChat('b@lid', { access: 'hidden' });
  st.set({ killSwitch: true });
  st.log({ chat: 'a@lid', result: 'sent' }); st.log({ chat: 'a@lid', result: 'cancelled' });
  const again = openStore(tmp);
  assert.deepEqual(again.get().chats, { 'a@lid': { access: 'send', confirm: true } });
  assert.equal(again.get().killSwitch, true);
  assert.equal(again.get().rate.perMinute, 5, 'defaults kept');
  assert.deepEqual(again.readLog().map((e) => e.result), ['cancelled', 'sent']);
});
