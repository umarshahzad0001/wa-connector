// Manual live check against the running WA Connector app, through the real shim on Electron's run-as-node.
// Usage: node test/live/live.js <chat_id> [file_name_in_outbox]
// Sends one text (and one file) to <chat_id>: use your own "message yourself" chat.
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const [chatId, fileName] = process.argv.slice(2);
if (!chatId) { console.error('usage: node test/live/live.js <chat_id> [file]'); process.exit(2); }
const root = path.join(__dirname, '..', '..');

(async () => {
  const transport = new StdioClientTransport({
    command: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(root, 'mcp/shim.js')],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const client = new Client({ name: 'live', version: '0' });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const t0 = Date.now();
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 70e3 });
    const c = r.content[0];
    console.log(`\n## ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms)${r.isError ? ' ERROR' : ''}`);
    console.log(c.type === 'image' ? `[image ${c.mimeType}, ${c.data.length} base64 chars]` : c.text.slice(0, 1500));
    return r;
  };
  await call('status');
  await call('list_chats');
  const msgs = await call('read_messages', { chat_id: chatId, limit: 8 });
  const fresh = await call('get_new_messages', { since: Math.floor(Date.now() / 1000) - 6 * 3600 });
  // Forged id: a message of another chat, relabelled with this chat's id. Must be refused.
  const other = !fresh.isError && JSON.parse(fresh.content[0].text).messages.find((m) => m.chat_id !== chatId);
  if (other) {
    const forged = await call('read_media', { message_id: other.id.replace(`_${other.chat_id}_`, `_${chatId}_`) });
    console.log(forged.isError && /not in that chat|not found/.test(forged.content[0].text) ? 'OK forged id refused' : 'FAIL forged id was not refused');
  }
  const media = !msgs.isError && JSON.parse(msgs.content[0].text).reverse().find((m) => m.media);
  if (media) await call('read_media', { message_id: media.id });
  console.log('\n>>> Approve the popup (click Send) for the next message');
  await call('send_message', { chat_id: chatId, text: `WA Connector live test ${new Date().toLocaleTimeString()}` });
  if (fileName) { console.log('\n>>> Approve the popup for the file'); await call('send_file', { chat_id: chatId, file_name: fileName, caption: 'WA Connector live test file' }); }
  await call('status');
  await client.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
