# Foundry Co-GM Tools

Tooling that turns Claude into a **Co-GM** for a Pathfinder 2e *Iron Gods* game running on FoundryVTT **v13** — live world access, session recording + transcription, a shared living campaign worldstate, and per-player access scoped to each player's Foundry permissions.

## Components

### `foundry-claude-bridge/` — the MCP bridge
An **MCP-over-HTTP** server that drives a headless Foundry client (Puppeteer, logged in as a GM bot user) and exposes the live `game` object to Claude (Desktop / Code). ~90 tools, Bearer-key gated, with per-player scoping and an audit trail.

### `session-recorder/` — Discord recorder + transcriber
A Discord bot that **multi-track records** the voice session, then **transcribes** it (Deepgram Nova-3 with a campaign keyterm glossary) into a speaker-labeled transcript. Audio is deleted after transcription; the transcript is the permanent archive.

### `CoGMLauncher/` — Windows control panel
A dark-themed **WPF** app to install, configure, start/stop, and self-update the bridge and recorder — with per-app consoles, validated settings, and timestamped logs.

## Features

### Live Foundry access (bridge tools)
Roughly 90 MCP tools, grouped by area:

- **World & system** — health/overview, connected users, world settings (read/write), proper-noun glossary export.
- **Actors & tokens** — list / read / create / clone / update / delete actors; set HP; portrait & token art; embedded items, currency, and granting items from the world or compendia; place/remove tokens; roll & set initiative.
- **Items & compendia** — CRUD for world items; bulk icon matching by name; **read-only compendium search** (name → UUID / pack / type, no side effects).
- **Journals** — list / read / full-text search; create entries; append or edit pages as **text *or* image**; **copy any page type (text / image / video / PDF) between entries**; delete pages or whole entries.
- **Scenes & maps** — list / read / create / update / delete / activate; place & clear tokens; add & clear walls.
- **Combat** — create / read / advance encounters; set initiative.
- **Playlists & audio** — full CRUD plus live play/stop (connected players hear it).
- **Roll tables** — full CRUD plus draw.
- **Macros** — full CRUD plus execute.
- **Organization & assets** — real nested folders (create / list / move / delete); list Data files; **upload files into Foundry Data** (chunked, for audio/handouts/etc.); scan asset references and move-and-relink.
- **Art** — OpenAI `gpt-image-1` generation saved straight into Foundry's `Data/Assets`.
- **Dice** — recent roll history.
- **Ownership** — set a document's visibility/permissions, per player.

### Co-GM worldstate & recaps
- A living **`Worldstate.md`** shared source of truth — read, rewrite, or append session-log entries.
- Read and full-text-search session **transcripts**; list recorded sessions. Feeds recap generation.

### Access control & safety
- **Bearer API-key auth** — the GM key has full, unrestricted access.
- **Per-player keys scoped to Foundry permissions** — a player key binds to a Foundry user and is enforced against *that user's* ownership (Observer = read; documents they Own = write); everything else is default-denied.
- **Audit trail** — every player action is logged and surfaced to the GM's Claude on the GM's next request.
- **Two-step delete confirmation** on every destructive tool (preview → one-time token → delete).
- **Bounded call timeout** — a busy/unresponsive host fails fast with a clear message instead of hanging until the client times out.

### Session recorder
- Discord multi-track voice capture.
- Deepgram Nova-3 transcription with a campaign keyterm glossary; speaker-labeled output.
- Audio discarded after transcription; the transcript is retained as the archive.

### Launcher (Windows)
- One-click install / start / stop / configure for the bridge and recorder as child processes.
- Per-app consoles, popout settings with validation and save-state, timestamped per-run logs, and self-update from GitHub releases.

## Setup

- **Node components** (`foundry-claude-bridge/`, `session-recorder/`): `npm install`, copy `.env.example` → `.env`, fill in keys, then `npm start`. See [`foundry-claude-bridge/README.md`](foundry-claude-bridge/README.md) for bridge specifics.
- **Launcher**: `dotnet build -c Release` (or grab a release build / let it self-update).

## Connecting Claude

Point Claude Desktop/Code at the bridge:

- **URL:** `http://<host>:31414/mcp`
- **Auth:** `Authorization: Bearer <your key>`

The GM uses the full `BRIDGE_API_KEY`; players get individual keys from `BRIDGE_PLAYER_KEYS`, each scoped to their own Foundry user.

## Notes

- Requires **Node 18+** (recorder voice needs 22+) and **.NET 8** for the launcher; targets **Foundry VTT v13**.
- Secrets live in `.env` (gitignored) — never committed.
- Destructive operations are gated behind two-step confirmation; player writes are audited.
