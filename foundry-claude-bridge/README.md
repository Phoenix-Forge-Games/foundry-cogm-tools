# Foundry ↔ Claude Bridge

An MCP server that gives Claude (Desktop or Code) read/write access to a live
Foundry VTT **v13** world — built for the *Iron Gods* PF2e campaign. Part of the
[Foundry Co-GM Tools](../README.md) suite (see the root README for the full
feature list).

## How it works

```
Claude (Desktop/Code)
   │  MCP over HTTP + API key (Bearer)
   ▼
Bridge service (this project, Node)
   │  drives a headless Chromium logged in as a GM bot user
   ▼
Foundry v13 server (headless, localhost:30000)
```

The bridge runs its own automated, headless Foundry client. No human browser
needs to stay open. Everything Claude reads/writes goes through the live `game`
object inside that client, so it behaves exactly like a real GM session.

## Prerequisites

1. **Node.js 18+** on the machine (`node --version`).
2. A dedicated **Foundry user** with the **Gamemaster** role — e.g. named
   `Claude` — with a password. (Create it in User Management; easy to revoke.)
3. The world (`The Iron Gods`) launched on the server.

## Setup

```bash
cd foundry-claude-bridge
npm install                 # installs deps incl. Chromium for Puppeteer
cp .env.example .env        # then edit .env
```

Key `.env` settings:

- `FOUNDRY_USER` / `FOUNDRY_PASSWORD` — the bot GM user.
- `BRIDGE_API_KEY` — the **GM** key: a long random secret with full access.
- `BRIDGE_PLAYER_KEYS` — optional JSON array of **player** keys, each scoped to a
  Foundry user (see [Access control](#access-control--safety)). Leave as `[]` for none.
- `AUDIT_LOG` — file that player actions are appended to.
- `OPENAI_API_KEY` — optional, enables `generate_image`.
- `WORLDSTATE_PATH` / `RECORDINGS_PATH` — the shared `Worldstate.md` and the
  session-recorder's transcript folder (for the Co-GM tools).
- Optional tuning: `FOUNDRY_CALL_TIMEOUT_MS` (default 45000) and
  `FOUNDRY_READY_TIMEOUT_MS` (default 10000) bound each call to the live page so a
  busy/unresponsive host fails fast instead of hanging.

### 1. Verify the Foundry login works

```bash
npm run login-check
```

If login is flaky, set `HEADFUL=true` in `.env` and rerun to watch it.
Expected output: world title, system, `isGM: true`, and document counts.

### 2. Start the bridge

```bash
npm start          # or: npm run dev  (auto-restart on change)
```

It prints the URL and the number of GM/player keys loaded.

## Connecting Claude

Point Claude Desktop/Code at the MCP server:

- **URL:** `http://<machine-ip>:31414/mcp` (use `localhost` on the host machine)
- **Auth header:** `Authorization: Bearer <key>`

The **GM** uses `BRIDGE_API_KEY`. **Players** each get their own key from
`BRIDGE_PLAYER_KEYS`. For Claude Desktop, the reliable config is via `mcp-remote`:

```json
{
  "mcpServers": {
    "iron-gods": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://<host>:31414/mcp",
               "--header", "Authorization: Bearer <key>"]
    }
  }
}
```

Reaching it off-LAN needs the port forwarded / a tunnel.

## Tools

~90 tools across: **world/system**, **actors & tokens**, **items & compendia**
(incl. read-only `search_compendium`), **journals** (text + image pages,
`copy_journal_page`), **scenes/maps & walls**, **combat**, **playlists**,
**roll tables**, **macros**, **folders & assets** (incl. `upload_asset`),
**image generation**, **dice history**, **ownership**, and the **Co-GM
worldstate / transcripts**. See the [root README](../README.md#features) for the
grouped feature list.

## Access control & safety

- **API-key auth is the gate.** The GM key is unrestricted.
- **Per-player keys are scoped to Foundry permissions.** A player key binds to a
  Foundry `userId`; reads are limited to documents that user can observe, writes
  to documents they Own — everything else is default-denied. Populate
  `BRIDGE_PLAYER_KEYS`, e.g.:
  ```
  BRIDGE_PLAYER_KEYS=[{"key":"long-random","userId":"<foundry user id>","name":"Val","write":true}]
  ```
  Get user ids from the GM via the `list_users` tool.
- **Audit trail.** Every player action is logged to `AUDIT_LOG` and surfaced to
  the GM's Claude on the GM's next request.
- **Two-step delete confirmation.** Destructive tools (`delete_*`) return a
  preview + one-time token on the first call and only delete when called again
  with that token.
- **Call timeout.** A wedged/busy host fails fast rather than hanging.

## Security notes

- Treat exposing the port as exposing GM control of the world — keep keys long
  and secret, and share player keys privately.
- The bot user's GM role bounds what the bridge can do inside Foundry.
- `update_actor` (and similar low-level update tools) are GM escape hatches;
  prefer the specific tools for routine work.
