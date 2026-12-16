# WA Connector

A Windows app that lets Claude (Claude Desktop and Claude Code) read and send WhatsApp messages, only in the chats you choose. It runs WhatsApp Web on your PC and exposes it to Claude through a local MCP server. Nothing leaves your PC except what Claude reads through your own Claude account.

> **Unofficial.** WA Connector is not made by, affiliated with or endorsed by Meta, WhatsApp or Anthropic. WhatsApp's terms do not allow unofficial clients or automation, and WhatsApp may restrict or ban the number you link. Use it at your own risk.

## Install

1. Download `WA Connector Setup x.y.z.exe` from [Releases](../../releases/latest) and run it. The installer is not code-signed yet, so Windows SmartScreen warns: click **More info → Run anyway**.
2. Read and accept the first-run notice, then scan the QR code with WhatsApp on your phone (Linked devices).
3. Open **Settings** (Ctrl+,) and choose which chats Claude may **Read** or **Read + send**. Every chat starts hidden.
4. **Settings → Connect to Claude**: click **Connect to Claude Desktop**, then fully quit and reopen Claude Desktop and turn on the **wa-connector** connector in a chat. For Claude Code, copy the command shown there and run it once.

Keep WA Connector running (it lives in the tray) whenever you want Claude to reach WhatsApp. It updates itself from this repo's releases.

## What Claude can do

| Tool | What it does |
|---|---|
| `status` | WhatsApp state, kill switch, sends left |
| `list_chats` | The chats you shared, with their access |
| `get_new_messages` | New messages from others since the last check |
| `read_messages` | Recent messages in one shared chat |
| `read_media` | A photo (shown to Claude) or file (saved locally) from a shared chat |
| `send_message` | Text to a chat set to Read + send |
| `send_file` | A file from your outbox folder to a chat set to Read + send |

## Safeguards

- Hidden chats are invisible to Claude; read-only chats refuse sends.
- Each send can ask for your approval in a popup (on by default, per chat).
- Rate limit, kill switch and a send log in Settings.
- Files can only be sent from the outbox folder you pick.
- The local API listens on 127.0.0.1 only and needs a per-install token.

## Develop

```
npm install
node node_modules/electron/install.js   # npm 12 skips Electron's postinstall
npm start
npm test
```

Releases: push a tag `vX.Y.Z`; GitHub Actions builds the installer and publishes it. See [PLAN.md](PLAN.md) for the design.

Licence: Apache-2.0. Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
