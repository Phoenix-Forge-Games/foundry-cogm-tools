# Foundry ↔ Claude Bridge

An MCP server that gives Claude (Desktop or Code) read/write access to a live
Foundry VTT **v13** world — built for the *Iron Gods* PF2e campaign.

## How it works

```
Claude (Desktop/Code)
   │  MCP over HTTP + API key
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
   `Claude` — with a password. (Create it in User Management. Easy to revoke.)
3. The world (`The Iron Gods`) launched on the server.

## Setup

```bash
cd foundry-claude-bridge
npm install                 # installs deps incl. Chromium for Puppeteer
cp .env.example .env        # then edit .env
```

Fill in `.env`:

- `FOUNDRY_USER` / `FOUNDRY_PASSWORD` — the bot GM user.
- `BRIDGE_API_KEY` — a long random secret Claude must present.
- Leave the rest at defaults unless your setup differs.

### 1. Verify the Foundry login works

```bash
npm run login-check
```

If login is flaky, set `HEADFUL=true` in `.env` and rerun to watch it.
Expected output: world title, system, `isGM: true`, and document counts.

### 2. Start the bridge

```bash
npm start
```

It prints the URL and header to give Claude.

## Connecting Claude

Point Claude Desktop/Code at the MCP server:

- **URL:** `http://<machine-ip>:31414/mcp` (use `localhost` on the host machine)
- **Auth header:** `Authorization: Bearer <BRIDGE_API_KEY>`

The GM reaches it over your public/LAN IP once the port is forwarded/opened.

## Tools (v0.1)

- `get_world_info` — health check + overview.
- `list_actors` — filter by type/name.
- `get_actor` — detailed actor data (abilities, saves, skills, items).
- `set_actor_hp` — absolute or delta HP change.
- `update_actor` — low-level update escape hatch.

**Planned:** journals, items, combat tracker, scenes, world settings.

## Security notes

- The API key is the only gate. Keep it long and secret; treat exposing the
  port as exposing full GM control of the world.
- The bot user's GM role bounds what the bridge can do inside Foundry.
- `update_actor` is unguarded by design — a GM escape hatch. Specific tools are
  safer for routine work.
