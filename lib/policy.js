// Pure rules for what Claude may do. main.js checks these on every tool call; nothing here talks to WhatsApp.
const fs = require('node:fs');
const path = require('node:path');

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULTS = Object.freeze({
  chats: {},            // chatId -> { access: 'read' | 'send', confirm: boolean }. Missing = hidden.
  killSwitch: false,
  rate: { perMinute: 5, perHour: 30 },
  outbox: null,         // folder path; file sends refused until set
  port: 8765,
  lastNewCheck: 0,      // unix seconds of the last get_new_messages call
});

const access = (settings, chatId) => settings.chats?.[chatId]?.access ?? 'hidden';
// New send-enabled chats confirm in the popup unless the user turned it off.
const needsConfirm = (settings, chatId) => settings.chats?.[chatId]?.confirm !== false;

function assertRead(settings, chatId) {
  if (access(settings, chatId) === 'hidden') throw new Error('Not allowed: this chat is not shared with Claude');
}

// sentTimes: unix ms of earlier successful sends. Returns null when OK, else the reason.
function sendBlocked(settings, chatId, sentTimes, now = Date.now()) {
  if (access(settings, chatId) !== 'send') return access(settings, chatId) === 'hidden' ? 'Not allowed: this chat is not shared with Claude' : 'Not allowed: this chat is read only';
  if (settings.killSwitch) return 'Sending is switched off (kill switch)';
  const { perMinute, perHour } = settings.rate ?? DEFAULTS.rate;
  if (sentTimes.filter((t) => now - t < 60e3).length >= perMinute) return `Rate limit: at most ${perMinute} sends per minute`;
  if (sentTimes.filter((t) => now - t < 3600e3).length >= perHour) return `Rate limit: at most ${perHour} sends per hour`;
  return null;
}

// Resolves a file name inside the outbox. Real paths on both sides, so `..`, absolute paths, symlinks and
// junctions that lead outside are refused. Returns { file, size } or throws.
function outboxFile(outbox, fileName) {
  if (!outbox) throw new Error('No outbox folder set in WA Connector settings');
  const root = fs.realpathSync(outbox);
  let file;
  try { file = fs.realpathSync(path.resolve(root, String(fileName))); } catch { throw new Error(`File not found in outbox: ${fileName}`); }
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Not allowed: file is outside the outbox folder');
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error(`Not a file: ${fileName}`);
  if (st.size > MAX_FILE_BYTES) throw new Error(`File too large (max ${MAX_FILE_BYTES / 1024 / 1024} MB)`);
  return { file, size: st.size };
}

module.exports = { DEFAULTS, MAX_FILE_BYTES, access, needsConfirm, assertRead, sendBlocked, outboxFile };
