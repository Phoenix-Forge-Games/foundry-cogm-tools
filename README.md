# Foundry Co-GM Tools

Turn Claude into a **Co-GM** for your FoundryVTT **v13** game: live read/write access to your world, Discord session recording + transcription, a shared living campaign worldstate, and per-player access scoped to each player's Foundry permissions.

**System-agnostic.** The tools auto-detect the loaded world's game system. **Pathfinder 2e** and **D&D 5e** are first-class (correct actor / item / currency / dice handling, plus 5e extras); other systems still get every system-neutral tool and degrade gracefully for the rest.

**Multi-campaign.** Worldstate, transcripts, and audit logs are namespaced by the loaded world's id, so one server hosting several campaigns keeps their data separate automatically — no manual tagging.

## Components

| Folder | What it is |
|---|---|
| [`foundry-claude-bridge/`](foundry-claude-bridge/) | MCP-over-HTTP server driving a headless Foundry client — exposes ~90 tools to Claude (Desktop / Code). API-key gated, with per-player scoping and an audit trail. |
| [`session-recorder/`](session-recorder/) | Discord bot that multi-track records the voice session and transcribes it (Deepgram Nova-3) into a speaker-labeled transcript, filed per-campaign. |
| [`CoGMLauncher/`](CoGMLauncher/) | Windows WPF control panel to install / configure / run and self-update the bridge and recorder. |

## What you can do with it

Once the bridge is connected you talk to your world in plain language. A real example:

> **You:** "Give me a recap of last session from Caspian's point of view — and tell it how only he could."
>
> **Claude** *(reads the latest transcript + worldstate through the bridge, then writes it in character):*
> *"Ahem. Right then — pull up a stool, and mind me pint. Somebody, and I have me suspicions, put ol' Cas at the helm of a chapel-sized barge… and down in the boiler we found a fire elemental chained up as fuel. I'll not have a slave stokin' our furnace, so I talked her round. Buy the next round and I'll tell ye where it went."*

…and it can write that straight into a journal, update the living worldstate, build NPCs, run the combat tracker, generate art, or answer "what's the party carrying?" — all against the live game.

## Feature highlights

**Bridge tools (~90), grouped:**
- **World / system** — health + system detection, users, world settings, proper-noun glossary, `build_keyterms`.
- **Actors & tokens** — list / read / create / clone / update / delete; HP; portrait & token art; embedded items, currency, granting from world/compendia; place tokens; initiative. *(Reads adapt per game system.)*
- **Items & compendia** — CRUD + bulk icon matching + read-only `search_compendium` (name → UUID).
- **Journals** — list / read / full-text search; create; text **and image** pages; `copy_journal_page` (any page type); delete.
- **Scenes / maps** — CRUD + activate; tokens; walls.
- **Combat, playlists, roll tables, macros** — full CRUD + the natural action verbs (advance combat, play/stop audio, draw table, execute macro).
- **Organization & files** — nested folders, asset listing, `upload_asset`, asset-reference scan + move-and-relink, OpenAI image generation, dice history, per-document ownership.
- **D&D 5e extras** — spell slots, encounter XP, award XP.
- **Co-GM** — living `Worldstate.md` + session transcript read/search, scoped per campaign.

**Access & safety:** Bearer API key (GM = full); per-player keys scoped to each Foundry user's own permissions (Observer = read, Owned = write), default-deny, with an audit trail surfaced to the GM; two-step confirmation on every delete; a bounded call timeout so a busy host fails fast instead of hanging.

## Setup — do it in this order

1. **Bridge** (the core) → [`foundry-claude-bridge/README.md`](foundry-claude-bridge/README.md)
2. **Recorder** (optional, for transcripts/recaps) → [`session-recorder/README.md`](session-recorder/README.md)
3. **Launcher** (optional, runs both from one window) → [`CoGMLauncher/README.md`](CoGMLauncher/README.md)

## Notes
- Requires **Node 18+** (recorder voice: a current LTS like 22 recommended) and **.NET 8** for the launcher; targets **Foundry VTT v13**.
- Secrets live in `.env` (gitignored) — never commit them.
- Destructive operations are gated behind two-step confirmation; player writes are audited.
