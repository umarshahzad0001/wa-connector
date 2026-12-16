// Tools + local API + shim, end to end over real stdio and HTTP, with a fake WhatsApp (rpc) behind them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createTools, TOOL_NAMES, chatOfMessage } = require('../lib/tools');
const { startApi, loadOrCreateCredentials } = require('../lib/api');
const { openStore } = require('../lib/store');

const READ = '111@lid', SEND = '222@lid', ASK = '333@g.us', HIDDEN = '444@lid';
function fakeWorld(dir) {
  const calls = [];
  const chats = [READ, SEND, ASK, HIDDEN].map((id, i) => ({ id, name: `chat${i}`, isGroup: id.endsWith('@g.us'), t: 1000 + i, unread: 0 }));
  const rpc = async (fn, args) => {
    calls.push([fn, args]);
    if (fn === 'listChats') return chats;
    if (fn === 'messages') return [{ id: `false_${args[0]}_A`, text: 'hi', t: 1 }];
    if (fn === 'newMessages') return args[0].map((id) => ({ id: `false_${id}_N`, chat_id: id, t: args[1] + 1 }));
    if (fn === 'media') {
      assert.equal(args[1], args[0].split('_')[1], 'media gets the checked chat');
      const mime = args[0].endsWith('_V') ? 'audio/ogg; codecs=opus' : 'application/pdf';
      return { mimetype: mime, size: 3, dataUrl: `data:${mime};base64,` + Buffer.from('xyz').toString('base64') };
    }
    if (fn === 'sendText' || fn === 'sendFile') return { id: `true_${args[0]}_S${calls.length}`, ack: 1, result: 'OK' };
    throw new Error('unexpected rpc ' + fn);
  };
  const store = openStore(dir);
  store.setChat(READ, { access: 'read' });
  store.setChat(SEND, { access: 'send', confirm: false });
  store.setChat(ASK, { access: 'send' });
  const box = path.join(dir, 'outbox'); fs.mkdirSync(box);
  fs.writeFileSync(path.join(box, 'a.png'), Buffer.from('89504e47', 'hex'));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret');
  store.set({ outbox: box });
  const popups = [];
  let answer = 'sent';
  const tools = createTools({ rpc, store, state: { mode: 'ready' }, confirmSend: async (d) => { popups.push(d); return answer; }, mediaDir: path.join(dir, 'media') });
  return { tools, store, calls, popups, setAnswer: (a) => { answer = a; } };
}

test('message id -> chat id', () => {
  assert.equal(chatOfMessage('false_120@g.us_ABC_999@lid'), '120@g.us');
  assert.equal(chatOfMessage('true_777@lid_3EB0'), '777@lid');
  assert.throws(() => chatOfMessage('nope'), /Bad message_id/);
});

test('tools enforce the rules', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-tools-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = fakeWorld(dir);
  const T = w.tools;

  assert.deepEqual((await T.list_chats()).map((c) => c.id), [READ, SEND, ASK], 'hidden chat not listed');
  await assert.rejects(T.read_messages({ chat_id: HIDDEN }), /not shared/);
  await assert.rejects(T.read_media({ message_id: `false_${HIDDEN}_X` }), /not shared/);
  assert.equal((await T.read_messages({ chat_id: READ })).length, 1);
  assert.ok((await T.read_media({ message_id: `false_${READ}_X` })).saved_to.endsWith('.pdf'));
  const voice = await T.read_media({ message_id: `false_${READ}_V` });
  assert.ok(voice.saved_to.endsWith('.ogg'), 'voice note keeps .ogg'); assert.match(voice.note, /does not transcribe/);

  const n = await T.get_new_messages();
  assert.deepEqual(n.messages.map((m) => m.chat_id).sort(), [READ, SEND, ASK].sort(), 'only shared chats are read');
  assert.ok(w.store.get().lastNewCheck > 0);
  const n2 = await T.get_new_messages();
  assert.equal(n2.since, n.until, 'second call starts where the first ended');

  await assert.rejects(T.send_message({ chat_id: READ, text: 'x' }), /read only/);
  await assert.rejects(T.send_message({ chat_id: HIDDEN, text: 'x' }), /not shared/);
  assert.equal((await T.send_message({ chat_id: SEND, text: 'no popup' })).sent, true);
  assert.equal(w.popups.length, 0, 'confirm off: no popup');

  w.setAnswer('cancelled');
  assert.deepEqual(await T.send_message({ chat_id: ASK, text: 'ask me' }), { sent: false, result: 'not sent: cancelled by user' });
  assert.equal(w.popups.at(-1).text, 'ask me');
  w.setAnswer('timed out');
  assert.match((await T.send_message({ chat_id: ASK, text: 'slow' })).result, /timed out/);
  w.setAnswer('sent');

  w.store.set({ killSwitch: true });
  await assert.rejects(T.send_message({ chat_id: SEND, text: 'x' }), /kill switch/);
  w.store.set({ killSwitch: false });

  await assert.rejects(T.send_file({ chat_id: SEND, file_name: '../secret.txt' }), /outside the outbox/);
  const f = await T.send_file({ chat_id: ASK, file_name: 'a.png', caption: 'pic' });
  assert.equal(f.sent, true);
  assert.ok(w.popups.at(-1).preview.startsWith('data:image/png;base64,'), 'popup shows the image');
  assert.equal(w.calls.filter(([fn]) => fn === 'sendFile')[0][1][4], true, 'png goes as a photo');

  // 3 sent so far this minute (no popup, file, ... ) -> limit 5: two more pass, the next is refused
  w.store.set({ rate: { perMinute: 5, perHour: 30 } });
  const sent = () => w.store.readLog().filter((e) => e.result === 'sent').length;
  while (sent() < 5) await T.send_message({ chat_id: SEND, text: 'fill' });
  await assert.rejects(T.send_message({ chat_id: SEND, text: 'sixth' }), /5 sends per minute/);
  assert.equal((await T.status()).sends_left.this_minute, 0);

  const log = w.store.readLog();
  assert.ok(log.some((e) => e.result === 'cancelled') && log.some((e) => e.result === 'timed out') && log.some((e) => /kill switch/.test(e.result)), 'every outcome logged');
});

test('API + shim over stdio', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-shim-'));
  const w = fakeWorld(dir);
  const port = 18765 + Math.floor(Math.random() * 1000);
  const creds = loadOrCreateCredentials(dir, port);
  assert.equal(loadOrCreateCredentials(dir, port).token, creds.token, 'token survives restart');
  const lines = [];
  const server = await startApi({ port, token: creds.token, tools: w.tools, log: (l) => lines.push(l) });
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'mcp', 'shim.js')], env: { ...process.env, WA_CONNECTOR_MCP_JSON: path.join(dir, 'mcp.json') } });
  const client = new Client({ name: 'test', version: '0' });
  t.after(async () => { await client.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await client.connect(transport);

  assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), [...TOOL_NAMES].sort(), 'shim and app offer the same tools');
  const chats = await client.callTool({ name: 'list_chats', arguments: {} });
  assert.deepEqual(JSON.parse(chats.content[0].text).map((c) => c.id), [READ, SEND, ASK]);
  const denied = await client.callTool({ name: 'read_messages', arguments: { chat_id: HIDDEN } });
  assert.equal(denied.isError, true); assert.match(denied.content[0].text, /not shared/);
  const sent = await client.callTool({ name: 'send_message', arguments: { chat_id: SEND, text: 'via shim' } });
  assert.equal(JSON.parse(sent.content[0].text).sent, true);

  const raw = (headers) => new Promise((res) => { const r = http.request({ host: '127.0.0.1', port, path: '/tool/status', method: 'POST', headers }, (x) => { x.resume(); res(x.statusCode); }); r.end('{}'); });
  assert.equal(await raw({}), 401, 'no token');
  assert.equal(await raw({ Authorization: 'Bearer ' + 'x'.repeat(64) }), 401, 'wrong token');
  assert.equal(await raw({ Authorization: `Bearer ${creds.token}`, Origin: 'https://evil.example' }), 403, 'browser origin refused');
  assert.equal(await raw({ Authorization: `Bearer ${creds.token}` }), 200);
  assert.ok(lines.some((l) => /read_messages 444@lid: error: Not allowed/.test(l)), 'refusal logged');
  assert.ok(lines.some((l) => /send_message 222@lid: ok/.test(l)), 'send logged');
  assert.ok(lines.some((l) => /refused: wrong or missing token/.test(l)), 'bad token logged');
  assert.ok(!lines.some((l) => l.includes('via shim')), 'message text never logged');

  server.close();
  await new Promise((r) => server.on('close', r));
  const down = await client.callTool({ name: 'status', arguments: {} });
  assert.match(down.content[0].text, /not running/);
});
