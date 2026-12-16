// settings.json and sends.jsonl in a folder (userData in the app, a temp folder in tests).
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULTS } = require('./policy');

function openStore(dir) {
  const file = path.join(dir, 'settings.json');
  const logFile = path.join(dir, 'sends.jsonl');
  let settings;
  try { settings = { ...structuredClone(DEFAULTS), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { settings = structuredClone(DEFAULTS); }

  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(settings, null, 2)); fs.renameSync(file + '.tmp', file); };
  return {
    get: () => settings,
    set(patch) { settings = { ...settings, ...patch }; save(); return settings; },
    setChat(chatId, rule) { // rule null = hidden
      const chats = { ...settings.chats };
      if (!rule || rule.access === 'hidden') delete chats[chatId]; else chats[chatId] = { access: rule.access, confirm: rule.confirm !== false };
      return this.set({ chats });
    },
    log(entry) { fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), ...entry }) + '\n'); },
    readLog(limit = 200) {
      let lines; try { lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; }
      return lines.slice(-limit).map((l) => JSON.parse(l)).reverse();
    },
  };
}

module.exports = { openStore };
