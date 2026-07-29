# Foundry Co-GM Tools

Turn Claude into a **Co-GM** for your FoundryVTT **v13** game: live read/write access to your world, Discord session recording + transcription, a shared living campaign worldstate, and per-player access scoped to each player's Foundry permissions.

**System-agnostic.** The tools auto-detect the loaded world's game system. **Pathfinder 2e** and **D&D 5e** are first-class (correct actor / item / currency / dice handling, plus 5e extras); other systems still get every system-neutral tool and degrade gracefully for the rest.

**Multi-campaign.** Worldstate, transcripts, and audit logs are namespaced by the loaded world's id, so one server hosting several campaigns keeps their data separate automatically — no manual tagging. (One setup requirement: each world needs the same `Claude` GM user with the same password — see the [bridge setup](foundry-claude-bridge/README.md#prerequisites).)

## Components

| Folder | What it is |
|---|---|
| [`foundry-claude-bridge/`](foundry-claude-bridge/) | MCP-over-HTTP server driving a headless Foundry client — exposes ~90 tools to Claude (Desktop / Code). API-key gated, with per-player scoping and an audit trail. |
| [`session-recorder/`](session-recorder/) | Discord bot that multi-track records the voice session and transcribes it (Deepgram Nova-3) into a speaker-labeled transcript, filed per-campaign. |
| [`CoGMLauncher/`](CoGMLauncher/) | Windows WPF control panel to install / configure / run and self-update the bridge and recorder. |

## What you can do with it

Once the bridge is connected you talk to your world in plain language — Claude reads the live world, the session transcripts, and the shared worldstate to answer in context, and writes results back into Foundry.

**Example — a session recap in a character's voice.** A real prompt and Claude's actual reply (trimmed):

> **Prompt:** "Give me a session recap, from Caspian's point of view, and tell it how only Cas could."
>
> **Claude** *(pulls the latest transcript + worldstate via the bridge, then tells it in character):*
> "*Ahem. Right then — pull up a stool, and I'll tell ye how the last leg went. From the only mouth worth hearin' it from, naturally. … Somebody — and I have me suspicions — put* me *at the* **helm** *of our great iron barge. … Down in the boiler … a livin' fire elemental, chained in iron and worked like a slave to turn our wheel. And* this*, friend — this is where your boy earns his supper. Not with a blade. Never with a blade. I put me hands out, and I* talked *to her.* **Valacra,** *she calls herself. The* **Banked Fury.** *… So that's us: docked at Hajoth Hakados, boat near-enough legal, a freed fury purrin' away in our belly, and every one of these beautiful lunatics still breathin'. Now — whose round is it?*"

**…and it keeps an ongoing in-character journal in Foundry.** Ask once and Claude writes each recap back into your world as a styled journal page. Here's a real one — *The Ballad of Cas Fenwick* — rendered live in Foundry:

![A Foundry journal page headed "Arodus 15–16, 4714 AR — Session 38: How Ahme Flew the Coop, and the Day I Sprouted Wings," written first-person in Caspian's voice and set in a custom serif font.](docs/images/ballad-session-38.png)

> **Every word of that was derived from the session recording — nothing was hand-typed.** The [recorder](session-recorder/) captured the Discord voice channel, Deepgram transcribed it into a speaker-labeled transcript, and Claude read that transcript (alongside the live world) to write the recap and the journal page. No notes, no summary fed in — just what actually happened at the table.

It also updates the living worldstate, builds NPCs, runs the combat tracker, generates art, or just answers "what's the party carrying?" — all against the live game.

## Feature highlights

**Bridge tools (~90), grouped:**
- **World / system** — health + system detection, users, world settings, proper-noun glossary, `build_keyterms`.
- **Users & player keys** — Foundry user management (create / rename / re-role / delete) and **per-world** player API keys (add / list / get / set / regenerate / remove / toggle write); the same key links across a player's worlds automatically.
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
