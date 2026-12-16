// The MCP tools, as plain functions. Every rule is checked here (in the app), never in the shim.
// deps: { rpc(fn, args), store, state, confirmSend(details), mediaDir, shrinkImage?(dataUrl) -> dataUrl }
const fs = require('node:fs');
const path = require('node:path');
const { access, needsConfirm, assertRead, sendBlocked, outboxFile } = require('./policy');

const DAY = 86400;
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.zip': 'application/zip', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.webm': 'video/webm', '.3gp': 'video/3gpp', '.mov': 'video/quicktime' };
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']); // sent as photos; others go as documents
// Message ids look like `true_<chatId>_<stanza>` or `false_<chatId>_<stanza>_<participant>`.
const chatOfMessage = (id) => { const m = /^(?:true|false)_([^_]+)_/.exec(String(id)); if (!m) throw new Error('Bad message_id'); return m[1]; };
const str = (v, name) => { if (typeof v !== 'string' || !v) throw new Error(`${name} is required`); return v; };

function createTools(deps) {
  const { rpc, store, state, confirmSend, mediaDir, shrinkImage = (d) => d } = deps;
  const sentTimes = [];
  let queue = Promise.resolve(); // one send at a time, so the rate limit can't be raced
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };
  const ready = () => { if (state.mode !== 'ready') throw new Error(`WhatsApp is not ready (${state.mode}${state.reason ? ': ' + state.reason : ''})`); };
  const names = async () => new Map((await rpc('listChats')).map((c) => [c.id, c.name]));
  const readable = () => Object.keys(store.get().chats);

  async function guardedSend(chatId, what, doSend) {
    const s = store.get();
    const chatName = (await names()).get(chatId) || chatId;
    const entry = { chat: chatId, chatName, ...what.log };
    const blocked = sendBlocked(s, chatId, sentTimes);
    if (blocked) { store.log({ ...entry, result: blocked }); throw new Error(blocked); }
    if (needsConfirm(s, chatId)) {
      const answer = await confirmSend({ chatId, chatName, ...what.popup });
      if (answer !== 'sent') { store.log({ ...entry, result: answer }); return { sent: false, result: answer === 'timed out' ? 'not sent: approval timed out' : 'not sent: cancelled by user' }; }
      const again = sendBlocked(store.get(), chatId, sentTimes); // settings may have changed while the popup was open
      if (again) { store.log({ ...entry, result: again }); throw new Error(again); }
    }
    let r;
    try { r = await doSend(); } catch (e) { store.log({ ...entry, result: 'error: ' + e.message }); throw e; }
    sentTimes.push(Date.now());
    while (sentTimes.length && Date.now() - sentTimes[0] > 3600e3) sentTimes.shift();
    store.log({ ...entry, result: 'sent', id: r.id });
    return { sent: true, message_id: r.id, result: r.result };
  }

  return {
    async status() {
      const s = store.get(); const now = Date.now();
      return {
        whatsapp: state.mode, reason: state.reason, kill_switch: !!s.killSwitch, outbox: s.outbox,
        sends_left: { this_minute: Math.max(0, s.rate.perMinute - sentTimes.filter((t) => now - t < 60e3).length),
          this_hour: Math.max(0, s.rate.perHour - sentTimes.filter((t) => now - t < 3600e3).length) },
        shared_chats: readable().length,
      };
    },

    async list_chats() {
      ready();
      const s = store.get();
      return (await rpc('listChats')).filter((c) => access(s, c.id) !== 'hidden')
        .map((c) => ({ id: c.id, name: c.name, is_group: c.isGroup, access: access(s, c.id) === 'send' ? 'read+send' : 'read',
          confirm_each_send: access(s, c.id) === 'send' ? needsConfirm(s, c.id) : undefined, unread: c.unread, last_activity: c.t }));
    },

    async get_new_messages({ since } = {}) {
      ready();
      const now = Math.floor(Date.now() / 1000);
      const from = Number.isFinite(since) ? since : (store.get().lastNewCheck || now - DAY);
      const msgs = readable().length ? await rpc('newMessages', [readable(), from]) : [];
      if (!Number.isFinite(since)) store.set({ lastNewCheck: now });
      return { since: from, until: now, messages: msgs };
    },

    async read_messages({ chat_id, limit = 30, before_id } = {}) {
      ready(); assertRead(store.get(), str(chat_id, 'chat_id'));
      return rpc('messages', [chat_id, Math.min(100, Math.max(1, limit | 0)), before_id || null]);
    },

    async read_media({ message_id } = {}) {
      ready();
      const chatId = chatOfMessage(str(message_id, 'message_id'));
      assertRead(store.get(), chatId);
      const m = await rpc('media', [message_id, chatId], 120e3); // the bridge re-checks the message is in chatId
      m.mimetype = m.mimetype.split(';')[0].trim(); // voice notes say "audio/ogg; codecs=opus"
      if (IMAGE_MIMES.has(m.mimetype) || m.mimetype === 'image/gif') {
        const d = shrinkImage(m.dataUrl);
        const [, mime, data] = /^data:([^;]+);base64,(.*)$/s.exec(d);
        return { __image: { mimeType: mime, data } };
      }
      fs.mkdirSync(mediaDir, { recursive: true });
      const ext = Object.entries(MIME).find(([, v]) => v === m.mimetype)?.[0] || '.bin';
      const file = path.join(mediaDir, String(message_id).replace(/[^\w.-]/g, '_') + ext);
      fs.writeFileSync(file, Buffer.from(m.dataUrl.split(',')[1], 'base64'));
      const av = /^(audio|video)\//.test(m.mimetype);
      return { saved_to: file, mimetype: m.mimetype, size: m.size,
        ...(av ? { note: 'Audio/video is saved as a file only. WA Connector does not transcribe it; open it with another tool if one is available.' } : {}) };
    },

    send_message({ chat_id, text, reply_to_id } = {}) {
      str(chat_id, 'chat_id'); str(text, 'text');
      if (text.length > 4096) throw new Error('text too long (max 4096 characters)');
      return serial(async () => { ready(); return guardedSend(chat_id, { log: { text }, popup: { text } }, () => rpc('sendText', [chat_id, text, reply_to_id || null], 60e3)); });
    },

    send_file({ chat_id, file_name, caption } = {}) {
      str(chat_id, 'chat_id'); str(file_name, 'file_name');
      return serial(async () => {
        ready();
        const { file, size } = outboxFile(store.get().outbox, file_name);
        const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
        const dataUrl = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
        const isImage = IMAGE_MIMES.has(mime);
        const name = path.basename(file);
        return guardedSend(chat_id, { log: { file: name, text: caption || '' }, popup: { file: name, size, caption: caption || '', preview: isImage ? dataUrl : null } },
          () => rpc('sendFile', [chat_id, dataUrl, name, caption || null, isImage], 120e3));
      });
    },
  };
}

const TOOL_NAMES = ['status', 'list_chats', 'get_new_messages', 'read_messages', 'read_media', 'send_message', 'send_file'];
module.exports = { createTools, TOOL_NAMES, chatOfMessage };
