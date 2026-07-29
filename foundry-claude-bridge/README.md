# Foundry ↔ Claude Bridge

An MCP server that gives Claude (Desktop or Code) live read/write access to a
FoundryVTT **v13** world. Part of the [Foundry Co-GM Tools](../README.md) suite.

**System-aware:** it detects the world's game system and adapts. **Pathfinder 2e**
and **D&D 5e** are first-class; other systems get every system-neutral tool and
degrade gracefully for the rest. **Multi-campaign:** worldstate, transcripts, and
audit logs are namespaced by the connected world's id automatically.

## How it works

```
Claude (Desktop / Code)
   │  MCP over HTTP + Bearer API key
   ▼
Bridge service (this project, Node)
   │  drives a headless Chromium logged in as a GM bot user
   ▼
Foundry v13 server  (must be running, with a world loaded)
```

The bridge runs its own headless Foundry client — no human browser needs to stay
open. Everything goes through the live `game` object, so it behaves like a real
GM session.

## Prerequisites

1. **Node.js 18+** (`node --version`).
2. A dedicated **Foundry Gamemaster user named exactly `Claude`** (the name must
   match `FOUNDRY_USER` — the bridge selects the join-screen user by exact,
   case-sensitive name). Create it in Foundry: **Game Settings → Manage Users →
   Create User → role Gamemaster → set a password**. (Easy to revoke later.)

   **Multi-campaign requirement — read this if you host more than one world.**
   Foundry users live *inside each world*, but the bridge has only one set of
   credentials. So you must create this **same `Claude` Gamemaster user, with the
   identical password, in every world** on the server you want the bridge to reach.
   If a world has no `Claude` user — or its `Claude` user's password differs — the
   bridge cannot join that world. (Same name, same password, every world.)
3. **Foundry must be running AND a world loaded** before the bridge can connect.
   The bridge logs in and joins the *currently active world*; if Foundry is on the
   setup screen with no world launched, there's nothing to join.

## Setup

```bash
cd foundry-claude-bridge
npm install                 # installs deps incl. Chromium for Puppeteer
cp .env.example .env        # then edit .env
```

Fill in `.env` (see the file's comments for the full list):

| Var | What |
|---|---|
| `FOUNDRY_URL` | Your Foundry server URL (e.g. `http://localhost:30000`). |
| `FOUNDRY_USER` / `FOUNDRY_PASSWORD` | The GM bot user from step 2 — set `FOUNDRY_USER=Claude`. This exact name **and** password must exist as a Gamemaster user in **every world** on the server (see Prerequisites). |
| `FOUNDRY_DATA_PATH` | Path to Foundry's user **Data** dir (for asset/file tools). |
| `BRIDGE_API_KEY` | The **GM key** — long random secret, full access. |
| `BRIDGE_PLAYER_KEYS` | *Legacy/optional.* A global per-player key array. Player keys are now **per-world** (managed via tools; see below) — leave this `[]` unless you want a global fallback. |
| `OPENAI_API_KEY` | Optional, enables `generate_image`. |
| `WORLDSTATE_ROOT` / `RECORDINGS_ROOT` / `AUDIT_ROOT` | Co-GM data roots; each is namespaced per campaign as `<root>/<worldId>/…`. Keep `RECORDINGS_ROOT` equal to the recorder's `RECORDINGS_DIR`. |

### 1. Verify the Foundry login

```bash
npm run login-check
```

With Foundry running + a world loaded, this prints the world title, game system,
`isGM: true`, and document counts. If login is flaky, set `HEADFUL=true` and rerun
to watch the browser.

### 2. Start the bridge

```bash
npm start          # or: npm run dev  (auto-restart on change)
```

It prints the URL and how many GM/player keys loaded.

## Connecting Claude

Point Claude at the MCP server:
- **URL:** `http://<machine-ip>:31414/mcp` (`localhost` on the host)
- **Auth:** `Authorization: Bearer <key>`

**Claude Code:**
```bash
claude mcp add --transport http foundry http://<host>:31414/mcp --header "Authorization: Bearer <BRIDGE_API_KEY>"
```
(Use `--scope user` to make it available in every session/folder.)

**Claude Desktop** (via `mcp-remote`, needs Node):
```json
{
  "mcpServers": {
    "foundry": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://<host>:31414/mcp",
               "--header", "Authorization: Bearer <BRIDGE_API_KEY>"]
    }
  }
}
```

The **GM** uses `BRIDGE_API_KEY`. **Players** each get their own key (below). Off-LAN
access needs the port forwarded or a tunnel.

## Supported systems & multi-campaign

- `get_world_info` reports the detected `system` (e.g. `pf2e`, `dnd5e`). Actor/item/
  currency/dice tools read the right fields for that system; D&D 5e also has
  `dnd5e_spell_slots` / `dnd5e_encounter_xp` / `dnd5e_award_xp`.
- Co-GM data is per world: `get_worldstate`, transcripts, and the audit log all
  scope to whatever world is loaded. Switch worlds and the bridge tracks the new
  one automatically. (A legacy single-file/flat layout is read as a fallback.)
- Because the bridge logs in with a single credential set, **every world you switch
  to must contain the `Claude` Gamemaster user with the same password** (see
  Prerequisites, step 2) — otherwise the bridge can't join it.

## Keyterms for the recorder

`build_keyterms` reviews the current world's proper nouns and (with `write:true`)
saves a Deepgram-budgeted `keyterms.txt` into that campaign's recordings folder,
which the session-recorder then uses to transcribe names accurately.

## Access control & safety

- **API-key auth is the gate.** The GM key is unrestricted.
- **Per-player keys are per-world.** Foundry user ids are world-specific, so each
  world keeps its own keys in `player_keys.json` next to its worldstate
  (`<WORLDSTATE_ROOT>/<worldId>/player_keys.json`), auto-created (empty) when the
  bridge first connects to that world. A request whose key isn't the GM key is
  matched against the **connected world's** `player_keys.json` (then, as a legacy
  fallback, the global `.env BRIDGE_PLAYER_KEYS`). Each key binds to a Foundry
  `userId` and is enforced against *that user's* permissions (Observer = read;
  documents they Own = write); everything else is default-denied. Two opt-in
  extras: `set_player_transcripts` lets a player read this world's session
  transcripts (for personal recaps/logs), and players may create & edit journals
  they own — but the living **worldstate stays GM-only**. Player actions are logged
  (per-campaign audit log) and surfaced to the GM on their next request.
- **The GM manages keys through Claude** — no file editing, no restart (changes take
  effect on the next request):
  - `list_player_keys` — show this world's keys, plus users with no key yet.
  - `get_player_key` — get one player's current key (to re-send it to them).
  - `add_player_keys` — add one player (`userId`/`name`) or `all:true`; generates keys.
  - `set_player_key` — set a player's key to a specific value (e.g. to match another world).
  - `remove_player_keys` — revoke one or `all`.
  - `regenerate_player_keys` — rotate a key for one or `all`; by default the new key is synced to the player's other worlds too (`thisWorldOnly` to opt out).
  - `set_player_write` — toggle edit access (`write`) for one or `all`.
  - `set_player_transcripts` — toggle whether a player may read this world's session **transcripts** (for building their own recaps/logs) — one or `all`. Off by default; the worldstate stays GM-only.

  Typical flow: spin up a world, add players in Foundry, then in Claude:
  *"list the players"* → *"add all of them to the bridge"* → hand each player their key.
- **One key across worlds.** A player in several campaigns shouldn't juggle keys.
  When `add_player_keys` adds someone whose **name** already has a key in another
  world, it **reuses that same key** (the token resolves to the correct per-world
  `userId` in each world's file). Pass `newKey:true` to force a fresh one. This is
  why names should match across worlds — which the user-management tools make easy.
- **User management (GM-only):** `create_user`, `update_user` (rename / re-role),
  `delete_user` (two-step confirm). E.g. add a player to a new world with the same
  name they use elsewhere, then `add_player_keys` links their existing key.
- **Two-step delete confirmation** on every `delete_*` tool (preview → token → delete).
- **Bounded call timeout** so a wedged/busy host fails fast instead of hanging.

## Security notes
- Treat exposing the port as exposing GM control of the world — keep keys long and
  secret, and share player keys privately.
- The bot user's GM role bounds what the bridge can do inside Foundry.
- `update_actor` / `update_item` are unguarded escape hatches; prefer the specific
  tools for routine work.
