# Foundry Co-GM Tools

Tooling that turns Claude into a **Co-GM** for a Pathfinder 2e *Iron Gods* game running on FoundryVTT v13 — live world access, session recording + transcription, and a shared living campaign worldstate.

## Components

### `foundry-claude-bridge/`
An **MCP-over-HTTP** server that runs a headless Foundry client (Puppeteer) and exposes the live world to Claude (Desktop / Code) — read/write actors, journals, items, combat, scenes, plus image generation, custom-content creation, and the Co-GM worldstate. API-key gated.

### `session-recorder/`
A Discord bot that **multi-track records** the voice session, then **transcribes** it (Deepgram Nova-3 with a campaign keyterm glossary) into a speaker-labeled transcript. Audio is deleted after transcription; the transcript is retained as the permanent archive.

### `CoGMLauncher/`
A dark-themed **WPF control panel** (Windows) to start/stop the bridge and recorder as in-app child processes, watch each tool's console, and (planned) auto-update from this repo.

## Setup
Each Node component: `npm install`, copy `.env.example` → `.env`, fill in keys, then `npm start`.
The launcher: `dotnet build -c Release` (or grab a release build).

## Notes
- Secrets live in `.env` / `.mcp.json` (gitignored) — never committed.
- Requires Node 18+ (recorder voice needs 22+), and .NET 8 for the launcher.
