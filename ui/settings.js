const $ = (id) => document.getElementById(id);
let data = { settings: { chats: {} }, chats: [], log: [], state: {} };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const when = (t) => new Date(t).toLocaleString();

async function load() {
  data = await window.wac.call('settings.get');
  const s = data.settings;
  $('status').textContent = data.state.mode === 'ready' ? `WhatsApp ready · ${data.chats.length} chats` : `WhatsApp: ${data.state.mode}${data.state.reason ? ' — ' + data.state.reason : ''}`;
  $('kill').checked = !!s.killSwitch;
  $('perMinute').value = s.rate.perMinute;
  $('perHour').value = s.rate.perHour;
  $('outbox').textContent = s.outbox || 'Not set';
  $('port').value = s.port;
  renderChats(); renderLog();
}

function renderChats() {
  const q = $('q').value.trim().toLowerCase();
  const rules = data.settings.chats;
  // Chats with a rule that WhatsApp did not list (not loaded yet) still show, so they can be hidden again.
  const known = new Set(data.chats.map((c) => c.id));
  const rows = [...data.chats, ...Object.keys(rules).filter((id) => !known.has(id)).map((id) => ({ id, name: null }))]
    .filter((c) => !$('onlyShared').checked || rules[c.id])
    .filter((c) => !q || (c.name || '').toLowerCase().includes(q) || c.id.includes(q));
  $('chatRows').innerHTML = rows.map((c) => {
    const r = rules[c.id]; const a = r?.access ?? 'hidden';
    return `<tr data-id="${esc(c.id)}">
      <td>${esc(c.name || c.id)} ${c.isGroup ? '<small>group</small>' : ''}<br><small>${esc(c.id)}</small></td>
      <td><select class="access" aria-label="Access">
        <option value="hidden"${a === 'hidden' ? ' selected' : ''}>Hidden</option>
        <option value="read"${a === 'read' ? ' selected' : ''}>Read</option>
        <option value="send"${a === 'send' ? ' selected' : ''}>Read + send</option></select></td>
      <td><input type="checkbox" class="confirm" aria-label="Confirm each send"${a !== 'send' ? ' disabled' : ''}${a === 'send' && r?.confirm !== false ? ' checked' : ''}></td>
    </tr>`;
  }).join('') || '<tr><td colspan="3" class="muted">No chats. WhatsApp must be ready to list them.</td></tr>';
}

function renderLog() {
  $('logRows').innerHTML = data.log.map((e) => `<tr><td>${esc(when(e.t))}</td><td>${esc(e.chatName || e.chat)}</td>
    <td>${esc(e.file ? '📎 ' + e.file : e.text)}</td><td class="${e.result === 'sent' ? '' : 'err'}">${esc(e.result)}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">Nothing sent yet.</td></tr>';
}

$('chatRows').addEventListener('change', async (e) => {
  const tr = e.target.closest('tr'); const id = tr.dataset.id;
  const accessV = tr.querySelector('.access').value;
  // Changing access keeps the saved confirm choice (on for new chats); only the checkbox itself changes it.
  const confirm = e.target.classList.contains('access') ? (data.settings.chats[id]?.confirm ?? true) : tr.querySelector('.confirm').checked;
  data.settings = await window.wac.call('settings.setChat', { id, rule: { access: accessV, confirm } });
  renderChats();
});
$('q').addEventListener('input', renderChats);
$('onlyShared').addEventListener('change', renderChats);
$('kill').addEventListener('change', async () => { data.settings = await window.wac.call('settings.set', { killSwitch: $('kill').checked }); });
for (const id of ['perMinute', 'perHour']) $(id).addEventListener('change', async () => {
  const v = Math.max(1, Math.floor(Number($(id).value) || 1));
  data.settings = await window.wac.call('settings.set', { rate: { ...data.settings.rate, [id]: v } }); load();
});
$('port').addEventListener('change', async () => {
  const p = Math.floor(Number($('port').value));
  if (p >= 1024 && p <= 65535) data.settings = await window.wac.call('settings.set', { port: p }); else $('port').value = data.settings.port;
});
$('pickOutbox').addEventListener('click', async () => { data.settings = await window.wac.call('settings.pickOutbox'); load(); });
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => {
  for (const x of document.querySelectorAll('nav button')) x.classList.toggle('on', x === b);
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== b.dataset.tab;
  if (b.dataset.tab === 'log') load();
  if (b.dataset.tab === 'claude') loadClaude();
});
const STATE_TEXT = { connected: 'Connected: the entry is in Claude Desktop\'s config.', outdated: 'Connected to an older copy of WA Connector. Click Connect to update it.', missing: 'Not connected.' };
function showClaude(st) {
  $('desktopState').textContent = st.desktop.map((d) => STATE_TEXT[d.state]).join(' ');
  $('codeCmd').textContent = st.code;
}
async function loadClaude() { showClaude(await window.wac.call('claude.status')); }
$('connectDesktop').addEventListener('click', async () => {
  try { showClaude(await window.wac.call('claude.connect')); $('desktopState').textContent += ' Saved. Now fully quit Claude Desktop and open it again.'; }
  catch (e) { $('desktopState').textContent = e.message.replace(/^Error invoking remote method 'ui': (Error: )?/, ''); }
});
$('copyCode').addEventListener('click', async () => { await window.wac.call('claude.copyCode'); $('copyCode').textContent = 'Copied'; setTimeout(() => { $('copyCode').textContent = 'Copy command'; }, 1500); });
$('diagnose').addEventListener('click', async () => {
  $('report').hidden = false; $('report').textContent = 'Checking…';
  $('report').textContent = await window.wac.call('claude.diagnose'); $('copyReport').hidden = false;
});
$('copyReport').addEventListener('click', async () => { await window.wac.call('claude.copyText', { text: $('report').textContent }); $('copyReport').textContent = 'Copied'; setTimeout(() => { $('copyReport').textContent = 'Copy report'; }, 1500); });
window.addEventListener('focus', load);
load();
