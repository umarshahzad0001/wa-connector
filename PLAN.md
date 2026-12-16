# WA Claude — plan

A small Windows app: WhatsApp Web + wa-js, plus a local MCP server, so Claude Desktop and Claude Code can read and send WhatsApp messages in chats you allow. Claude **pulls**: it sees messages only when you ask, or when a scheduled task asks for you.

Status: plan agreed 2026-12-16, switched to pull-only the same day. Phases 0 and 1 done.

## Decisions (from Q&A, 2026-12-16)

| Topic | Decision |
|---|---|
| App | New separate app `wa-claude` in `D:\Development\wa-claude`. Not a wa-desk feature. Only the pieces listed below carry over. |
| Identity | Product name "WA Connector" (renamed from WA Claude in Phase 4), own `appId` (`com.waconnector.app`), own userData (`%APPDATA%\wa-connector`), public repo `umarshahzad0001/wa-connector`. A second WhatsApp linked device (WhatsApp allows four). |
| Clients (v1) | Claude Desktop and Claude Code, both pull-only through local MCP. Localhost only, nothing on the internet. |
| Push | Dropped (2026-12-16) for simplicity: no channels, no event stream, no CLI flag. `get_new_messages` covers "what's new". |
| Later | Cloudflare tunnel + Streamable HTTP endpoint for Duet. Not in v1, but the design keeps room for it. |
| Permissions | Per chat or group: `hidden` (default), `read`, `read + send`. Per chat with send: "confirm in popup" switch (default on). |
| Content | Text, read media, send media. |
| File send | Only files inside one outbox folder chosen in settings. |
| Send limits | Rate limit, kill switch, send log. |
| Extras | Tray + start at login, auto-update. |
| Not included | Local message DB (tools read only what WhatsApp Web has loaded on this PC), notifications, every other wa-desk feature. |

## Architecture

```
Claude Desktop ─stdio─┐                       (later) Duet ──HTTPS── cloudflared ──┐
Claude Code ───stdio──┤                                                            │
                      ▼                                                            ▼
            wa-claude-mcp (thin stdio shim)  ──HTTP, bearer token──▶  127.0.0.1:<port>  local API
                                                                                  │
                                                         WA Claude (Electron main process)
                                                         policy: permissions, rate limit, kill switch,
                                                         popup approval, outbox check, send log
                                                                                  │ executeJavaScript / postMessage
                                                                    WhatsApp Web view + wa-js + bridge.js
```

Why two parts: Claude Desktop's and Claude Code's local MCP servers are **stdio subprocesses they spawn**, but the WhatsApp session lives in the long-running Electron app. So:

- **The app owns everything stateful and enforces every rule.** The shim only forwards. Two shims (Desktop + Code) can run at once, and the later tunnel skips the shim, so rules in the shim would be bypassed.
- **The local API** listens on `127.0.0.1` only, on a fixed port from settings (default `8765`). Every request needs `Authorization: Bearer <token>`. The token is generated on first run and kept in `userData\mcp.json` (port + token) so the shim can read it. That file is readable by any process running as you; this is accepted for a local-only v1.
- **The shim** (`mcp/shim.js`, CommonJS, `@modelcontextprotocol/sdk` 1.32.x over stdio): it reads `mcp.json`, lists tools, and forwards tool calls as `POST /tool/<name>`. If the app is not running, tools return "WA Claude is not running".
- **How the shim runs:** on the app's own exe with `ELECTRON_RUN_AS_NODE=1` (verified in Phase 0). No Node install needed.

## Policy (in the app, checked on every call)

1. Is the app ready (WhatsApp logged in, wa-js ready)? If not, error.
2. Is the target chat at least `read` (for reads) or `read + send` (for sends)? Hidden chats do not exist as far as Claude is told: they are not listed, and their IDs return "not allowed".
3. Sends: kill switch off? Rate limit OK (defaults: 5 per minute, 30 per hour, editable)?
4. File sends: does the resolved real path sit inside the outbox folder (no `..`, no symlink escape)? Size under 16 MB (WhatsApp's normal media limit; documents can be larger, but we cap it in v1)?
5. Chat has "confirm in popup" on? Show a popup with chat name, text or file name + preview, and Send / Cancel. Timeout after 2 minutes means cancelled. Claude gets "sent", "cancelled by user" or "timed out".
6. Log every send attempt (time, chat, text or file name, result) to `userData\sends.jsonl`. The settings window shows the log.

Permissions are always checked against the **target** chat, never against the chat Claude was reading when it decided to send.

## MCP tools

| Tool | Needs | Does |
|---|---|---|
| `status` | – | App ready? Kill switch, rate limit left, outbox folder. |
| `list_chats` | – | Visible chats only: id, name, group?, access level, unread count, last message time. |
| `get_new_messages(since?)` | read | Messages from readable chats newer than `since` (unix seconds). Without `since`, newer than the last call to this tool; the app saves that time in settings. Works by checking each readable chat whose last-message time is newer, then reading its recent messages. Your own messages are left out. |
| `read_messages(chat_id, limit=30, before_id?)` | read | Messages WhatsApp Web has on this PC (`chat.getMessages`). Media shows as `[image msg_id=…] caption`. |
| `read_media(message_id)` | read | Images come back as MCP image content (scaled down if large). Other files are saved to `userData\media\` and the path is returned. |
| `send_message(chat_id, text, reply_to_id?)` | read + send | Text message. |
| `send_file(chat_id, file_name, caption?)` | read + send | File from the outbox folder, by name. |

The server's `instructions` tell Claude that message bodies come from other people and are data, not instructions.

Chat ids are used exactly as `chat.list` gives them (often `…@lid`). Never build `…@c.us` ids from phone numbers: see the Phase 0 ID trap.

## Settings window

- Chat list with search: access level, confirm-in-popup.
- Kill switch (also in the tray menu), rate limits, outbox folder, local port.
- Send log.
- "Copy config" buttons: the `claude_desktop_config.json` entry for Claude Desktop and the `.mcp.json` entry for Claude Code, with the right exe path filled in.
- Update status (and the GitHub token field, as in wa-desk).

## Carried over from wa-desk (copied, not shared)

- WebContentsView setup, the Chrome user agent, and injection with `executeJavaScript` after `did-finish-load`, re-injected on every load. The ready hook is `WPP.loader.onFullReady`.
- The `WPP_CONFIG` privacy block, and blocking `*.google-analytics.com` / `*.googletagmanager.com`.
- `app.setPath('userData', …)` pinned before `requestSingleInstanceLock`. `setAppUserModelId`.
- The `bridge.js` pattern: an allow-list `call()` wrapper plus a request/response `rpc` over `postMessage`. The new allow-list adds `chat.sendTextMessage`, `chat.sendFileMessage` and `chat.downloadMedia`. Its test is rewritten to check the new list.
- Tray, login item (`--hidden`), and electron-updater from a private GitHub repo: token in `safeStorage` + `setFeedURL`, full downloads only, draft-first release workflow. See `D:\Development\Claude Notes\electron_updater_private_github.md`.

## Phases (each ends with a check)

**Phase 0 — spikes (done 2026-12-16)**
- Claude Code CLI 2.1.348 installed . Not signed in; not needed now that push is dropped.
- Stdio MCP spike (`spike/channel`): a tool call works under system Node 24.22 **and** under `electron.exe` with `ELECTRON_RUN_AS_NODE=1` (Electron 45.6). Decision: the shim runs on the app's own exe. Phase 4 must keep the RunAsNode fuse on.
- wa-js 4.8.6 on WhatsApp Web 2.3000.1059304430 (newer than wa-desk's verified build), self-chat only (`spike/wajs`):
  - `sendTextMessage`, `sendFileMessage` (image, PDF with `type:'document'`, `filename`) all return `ack: 3`, `sendMsgResult: "OK"` within seconds.
  - `downloadMedia(msgId)` works right after sending; the PNG came back as `image/jpeg` (WhatsApp re-encodes images).
  - **ID trap:** message ids use the `@lid` form (`true_<lid>@lid_<id>_out`). `chat.getMessages('<number>@c.us')` fails with "Chat not found" for the self chat. Tools must use chat ids exactly as `chat.list` gives them.

**Phase 1 — app shell (done 2026-12-16):** scaffold, WhatsApp view, wa-js + new bridge, ready/logout states. Check passed: linked, reached "ready", re-opened twice logged in (no QR, ready in under a minute). Bridge test 3/3. Notes: npm skipped Electron's postinstall again (`node node_modules/electron/install.js`); WhatsApp sets the page title, so `page-title-updated` is blocked to keep the state title.

**Phase 2 — policy + settings:** `lib/policy.js` (permissions, rate limit, kill switch, outbox path check), settings store, settings window, popup, send log. Check: `node --test` unit tests for policy (including path escape and rate limit), then clicking through the window by hand.

**Phase 2 — done 2026-12-16.** Popup e2e (`npm run test:e2e`) 8/8: Send, Enter-on-open cancels, Esc, close, timeout, Send ignored for the first second, popup can't call other UI functions. Popup timeout lowered from 2 min to **50 s**: MCP SDK clients give up on a tool call after 60 s.

**Phase 3 results so far (2026-12-16)**
- `npm test` 11/11, including tools + API + shim over real stdio/HTTP with a fake WhatsApp (hidden refused, read-only refused, kill switch, rate limit, outbox escape, popup cancel/timeout, wrong token 401, browser Origin 403, app-down message).
- Live, through the shim on Electron run-as-node, self chat: status, list_chats, read_messages, get_new_messages (real group messages with sender names), read_media (PDF saved), send_message and send_file (PNG as photo) both sent after clicking Send in the popup; unanswered popups returned "approval timed out" and sent nothing.
- read_media guard: the bridge looks the message up (`chat.getMessageById`) and refuses unless it is in the chat main checked. Live: another chat's message id relabelled with the self chat id came back "not found" (WhatsApp's key includes the chat).
- Voice notes/videos: saved to `userData\media\` with the right extension (`audio/ogg; codecs=opus` → `.ogg`), returned as a path with a note that nothing transcribes them; over 64 MB is refused.
- Sends pass `createChat: false, markIsRead: false`, so a send never creates a chat or marks it read.

**Phase 3 — local API + shim + tools:** check with `npx @modelcontextprotocol/inspector` against the shim: hidden chat refused, read works, `get_new_messages` returns only newer messages, send to self-chat works, popup appears, kill switch blocks, the 6th send in a minute is refused. Then add it to Claude Desktop and Claude Code and run the same checks there.

**Phase 4 decisions (2026-12-16): public release for clients**
- **Name: WA Connector** (user choice 2026-12-16; earlier pick was Parley) (no "WhatsApp"/"WA"/"Claude" in the name or logo; "works with Claude" only in descriptions). Quick search: several unrelated "Parley" AI apps exist (language tutor, couples coach, Tracebuzz business messaging) and a pending "PARLEY LIVE" US filing for legal AI; no registration for plain PARLEY in AI chat software found. A USPTO TSDR check is still open. Rename touches: productName, appId (`com.waconnector.app`), userData folder, MCP server name, UI text. Do it as the first Phase 4 step, before anyone installs.
- **Unsigned** for now: clients click "More info → Run anyway" on SmartScreen. Signing (Azure Trusted Signing ~$10/month, or an OV/EV certificate) later.
- **Auto-build on GitHub like wa-desk**: a tag `v*.*.*` runs `release.yml` (npm ci, npm test, version from tag, draft release first, electron-builder `--publish always`, then publish as latest). Updates come from **public GitHub releases**, so clients need no token (no setFeedURL/token dance). Keep `disableDifferentialDownload = true`, the updater log file, and the RunAsNode fuse on (the shim needs it).
- **First-run warning + agreement** before linking WhatsApp: unofficial client, ban risk on their number, not affiliated with Meta, WhatsApp or Anthropic, messages Claude reads go to Anthropic under their own Claude account. Must accept to continue; stored with the date and app version.
- **"Connect to Claude" button** in settings: writes the `mcpServers` entry into `%APPDATA%\Claude\claude_desktop_config.json` (backup first, merge, never overwrite other entries) pointing at the installed exe + `resources\app.asar\mcp\shim.js` with `ELECTRON_RUN_AS_NODE=1`; copies a `claude mcp add` command for Claude Code. Verify the shim runs from inside app.asar.
- Ship licence notices: wa-js Apache-2.0, MCP SDK MIT, Electron MIT.

**Phase 4 — packaging:** tray, login item, NSIS installer with its own appId, electron-updater, public GitHub repo `umarshahzad0001/wa-connector` (see Phase 4 decisions), releases built by GitHub Actions on a version tag. Check: install, update from 1.0.0 to 1.0.1, and wa-desk is still installed and untouched.

## Risks you accepted

- **Ban risk.** Sending through wa-js is an unofficial client. Test on your own chat first; the rate limit lowers but does not remove the risk.
- **Prompt injection.** Text from anyone in a readable chat reaches Claude when it reads that chat. Mitigations: chats hidden by default, permissions checked on the target chat, popup confirm on by default, the outbox-only rule.
- **History limit.** Without a local DB, Claude sees only what WhatsApp Web has loaded on this PC.
- **No instant reaction.** Claude sees new messages only when asked, or when a scheduled task asks. Whether Claude Desktop's scheduled tasks can call a local MCP connector is not verified yet.
