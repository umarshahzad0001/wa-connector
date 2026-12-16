const $ = (id) => document.getElementById(id);
(async () => {
  const d = await window.wac.call('confirm.get');
  $('chat').textContent = d.chatName || d.chatId;
  $('sub').textContent = d.file ? `File: ${d.file} (${Math.ceil(d.size / 1024)} KB)` : 'Text message';
  if (d.preview) { const img = document.createElement('img'); img.src = d.preview; img.alt = d.file; $('msg').append(img); }
  $('msg').append(document.createTextNode(d.file ? (d.caption || '') : d.text));
  const end = d.deadline;
  const tick = () => { const s = Math.max(0, Math.round((end - Date.now()) / 1000)); $('timer').textContent = `Cancels in ${s}s`; };
  tick(); setInterval(tick, 1000);
  $('send').onclick = () => window.wac.call('confirm.answer', { ok: true });
  $('cancel').onclick = () => window.wac.call('confirm.answer', { ok: false });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.wac.call('confirm.answer', { ok: false }); });
  $('cancel').focus(); // Enter on open must not send
  // The popup can open under the mouse: ignore Send for the first second so a click meant for something else can't land on it.
  $('send').disabled = true; setTimeout(() => { $('send').disabled = false; }, 1000);
})();
