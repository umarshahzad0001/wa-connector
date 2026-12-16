// Runs in WhatsApp Web's page world, after wa-js. Every WPP call goes through call(), which only allows the
// names in ALLOWED. SEND is the only group that changes anything on WhatsApp's servers: it exists for Claude's
// send tools, and main checks the per-chat permission, kill switch, rate limit and approval before calling it.
// test/bridge.test.js enforces these lists.
(() => {
  if (window.__waconnectorBridge) return;
  window.__waconnectorBridge = true;

  const READ_ONLY = ['chat.list', 'chat.get', 'chat.getMessages', 'chat.getMessageById', 'contact.getPnLidEntry', 'conn.getMyUserId', 'conn.getMyUserLid'];
  const MEDIA = ['chat.downloadMedia']; // reads a received file; no server change
  const SEND = ['chat.sendTextMessage', 'chat.sendFileMessage'];
  const ALLOWED = new Set([...READ_ONLY, ...MEDIA, ...SEND]);
  const call = (name, ...args) => {
    if (!ALLOWED.has(name)) throw new Error('blocked by allow-list: ' + name);
    const [ns, fn] = name.split('.');
    return WPP[ns][fn](...args);
  };

  const post = (type, data) => window.postMessage({ __waconnector: true, type, data }, '*');
  const sid = (w) => (w == null ? null : (w._serialized ?? String(w)));

  const chatName = (id) => { try { const c = call('chat.get', id); return c?.name || c?.formattedTitle || c?.contact?.name || null; } catch { return null; } };
  // A person's name as WhatsApp shows it. getPnLidEntry is local for @lid ids (it asks the server for @c.us),
  // so it only ever gets @lid ids.
  const personName = async (jid) => {
    if (!/@lid$/.test(jid || '')) return chatName(jid);
    try { const e = await call('contact.getPnLidEntry', jid); const c = e?.contact; return c?.name || c?.verifiedName || c?.pushname || (e?.phoneNumber?.id ? `+${e.phoneNumber.id}` : null); } catch { return null; }
  };
  const MEDIA_TYPES = new Set(['image', 'video', 'document', 'ptt', 'audio', 'sticker']);
  const SKIP_TYPES = new Set(['e2e_notification', 'notification_template', 'gp2', 'protocol', 'ciphertext', 'revoked', 'call_log']);
  const norm = async (m) => {
    const chat = sid(m.id?.remote);
    const sender = m.id?.fromMe ? null : (sid(m.author) || sid(m.from));
    return {
      id: sid(m.id), chat_id: chat, t: m.t, from_me: !!m.id?.fromMe,
      sender: m.id?.fromMe ? 'me' : ((await personName(sender)) || m.notifyName || sender),
      type: m.type, text: m.type === 'chat' ? (m.body ?? '') : (m.caption ?? ''),
      media: MEDIA_TYPES.has(m.type) ? { type: m.type, mimetype: m.mimetype ?? null, filename: m.filename ?? null, size: m.size ?? null } : null,
      quoted_id: m.quotedStanzaID ? `${m.quotedStanzaID}` : null,
    };
  };
  const keep = (m) => m && !SKIP_TYPES.has(m.type);
  const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  // Never mark the chat read or create a new chat as a side effect of a send.
  const SEND_OPTS = { createChat: false, markIsRead: false, waitForAck: true };
  const sendResult = async (r) => ({ id: sid(r.id), ack: r.ack ?? null, result: String((await r.sendMsgResult)?.messageSendResult ?? (await r.sendMsgResult) ?? '') });

  // Request/response for main. Only these names; each maps to allow-listed calls.
  const RPC = {
    whoami: async () => ({ self: [sid(call('conn.getMyUserId')), sid(call('conn.getMyUserLid'))].filter(Boolean) }),
    // All chats WhatsApp Web has on this PC (local read). Ids exactly as WhatsApp gives them (often @lid).
    listChats: async () => (await call('chat.list', { ignoreGroupMetadata: true }))
      .filter((c) => !/@(broadcast|newsletter)$/.test(sid(c.id) || ''))
      .map((c) => ({
        id: sid(c.id), name: c.name || c.formattedTitle || c.contact?.name || c.contact?.pushname || null,
        isGroup: !!sid(c.id)?.endsWith('@g.us'), t: c.t ?? null, unread: c.unreadCount ?? 0, archived: !!c.archive,
      })),
    // Newest `limit` messages, or the `limit` before message `beforeId`. Oldest first. Local history only.
    messages: async (chatId, limit, beforeId) => {
      const opts = beforeId ? { count: limit, direction: 'before', id: beforeId } : { count: limit };
      const ms = (await call('chat.getMessages', chatId, opts)).filter(keep);
      return Promise.all(ms.map(norm));
    },
    // Messages from other people newer than `since` (unix s) in the given chats. Only chats whose last activity
    // is newer are read.
    newMessages: async (chatIds, since) => {
      const want = new Set(chatIds);
      const chats = (await call('chat.list', { ignoreGroupMetadata: true })).filter((c) => want.has(sid(c.id)) && (c.t ?? 0) > since);
      const out = [];
      for (const c of chats) {
        const ms = (await call('chat.getMessages', sid(c.id), { count: 50 })).filter((m) => keep(m) && !m.id?.fromMe && m.t > since);
        for (const m of ms) out.push({ ...(await norm(m)), chat_name: chatName(sid(c.id)) });
      }
      return out.sort((a, b) => a.t - b.t);
    },
    // Looks the message up first and refuses unless it really is in expectedChat (the chat main checked).
    // downloadMedia does the same lookup internally, so this adds no new kind of access.
    media: async (msgId, expectedChat) => {
      const m = await call('chat.getMessageById', msgId);
      if (!m || sid(m.id?.remote) !== expectedChat) throw new Error('Not allowed: message is not in that chat');
      if (!MEDIA_TYPES.has(m.type)) throw new Error('That message has no photo or file');
      if ((m.size ?? 0) > 64 * 1024 * 1024) throw new Error('File too large to fetch (over 64 MB)');
      const b = await call('chat.downloadMedia', msgId);
      return { mimetype: b.type || 'application/octet-stream', size: b.size, dataUrl: await blobToDataUrl(b) };
    },
    sendText: async (chatId, text, quotedId) =>
      sendResult(await call('chat.sendTextMessage', chatId, String(text), { ...SEND_OPTS, ...(quotedId ? { quotedMsg: quotedId } : {}) })),
    sendFile: async (chatId, dataUrl, filename, caption, isImage) =>
      sendResult(await call('chat.sendFileMessage', chatId, dataUrl, { ...SEND_OPTS, type: isImage ? 'image' : 'document', filename, ...(caption ? { caption } : {}) })),
  };

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data?.__waconnectorCmd) return;
    const { reqId, fn, args = [] } = e.data;
    try {
      if (!Object.hasOwn(RPC, fn)) throw new Error('blocked by allow-list: ' + fn);
      post('rpc_result', { reqId, ok: true, value: await RPC[fn](...args) });
    } catch (err) { post('rpc_result', { reqId, ok: false, error: String(err?.message || err) }); }
  });

  WPP.on('conn.logout', () => post('logout', null));
  WPP.loader.onFullReady(async () => {
    try { post('ready', { ...(await RPC.whoami()), waVersion: window.Debug?.VERSION ?? null, wppVersion: WPP.version }); }
    catch (err) { post('error', String(err?.message || err)); }
  });
})();
