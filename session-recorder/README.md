# Session Recorder

A Discord bot that records your tabletop voice session and turns it into a
speaker-labeled, timestamped transcript. Part of the
[Foundry Co-GM Tools](../README.md) suite — the transcript it writes is what the
bridge's Co-GM tools (`list_sessions` / `get_transcript` / `search_transcripts`)
read for recaps and lore lookups.

## How it works

```
Discord voice channel
   │  bot subscribes to each speaker (per-utterance)
   ▼
per-utterance WAV files  ──►  Deepgram Nova-3 (+ keyterm glossary)
   │                              │
   ▼                              ▼
manifest.json                merged, speaker-labeled transcript.txt / .json
```

Each speaker is captured as separate per-utterance WAVs (Discord's native 48 kHz
stereo PCM). On stop it writes a `manifest.json` and — if enabled — transcribes
every utterance through Deepgram, merges them in order, and (by default) deletes
the audio, keeping only the transcript.

## Commands

Two **flat** slash commands (registered per guild on startup):
- `/session-start` — start recording your **current** voice channel.
- `/session-stop` — stop, write the manifest, and auto-transcribe.

> Intentionally flat, not `/session start|stop` subcommands — subcommands broke
> the voice connection on this stack. Don't "tidy" them back into subcommands.

## Prerequisites

1. **Node.js 18+** (a current LTS such as 22 recommended — voice is most stable there).
2. A **Discord bot:**
   - [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
   - **Bot** tab → **Reset Token** → copy it (this is `DISCORD_BOT_TOKEN`).
   - Under **Privileged Gateway Intents**, enable **Server Members Intent**.
   - **OAuth2 → URL Generator**: scopes `bot` + `applications.commands`; bot
     permissions **View Channels**, **Connect**, **Speak**. Open the generated URL
     to invite the bot to your server.
3. A **Deepgram API key** ([deepgram.com](https://deepgram.com)) for transcription.
   Recording works without it; only the transcribe step needs it.
4. A host whose network passes **Discord voice UDP** — see [Deployment](#deployment).

## Setup

```bash
cd session-recorder
npm install
cp .env.example .env        # then edit .env
npm start
```

`.env` (see the file for comments):
- `DISCORD_BOT_TOKEN` — **required**.
- `DEEPGRAM_API_KEY` — for transcription.
- `FOUNDRY_BRIDGE_URL` / `FOUNDRY_BRIDGE_API_KEY` — your bridge; used at
  `/session-start` to auto-detect the loaded campaign (world) so recordings file
  under the right one.
- `RECORDINGS_DIR` — recordings root; keep it equal to the bridge's
  `RECORDINGS_ROOT`.
- `AUTO_TRANSCRIBE` (default true), `KEEP_AUDIO` (default false).

Expect: a dependency report → `Logged in as <bot name>` → `Ready. Join a voice
channel, then run /session-start.`

## Usage

1. Join the game voice channel. 2. `/session-start` (bot joins, `🔴 Recording`).
3. Play. 4. `/session-stop` — it saves, auto-transcribes, and reports per-speaker
utterance counts + the transcript line count.

**Per-campaign routing:** on `/session-start` the recorder asks the bridge which
world is loaded and files the session under `RECORDINGS_DIR/<worldId>/session-…/`,
so each campaign's recordings stay separate and the bridge finds them in that
world. (If the bridge is unreachable it falls back to `unknown-world/`.)

Each session folder gets: per-utterance `*.wav` (deleted after a successful
transcription unless `KEEP_AUDIO=true`), `manifest.json`, `transcript.txt`
(`[m:ss] Speaker: line`), and `transcript.json`.

## Transcription

Auto-runs on stop (when `AUTO_TRANSCRIBE=true` + a Deepgram key is set). Re-run
manually:

```bash
npm run transcribe                 # newest session
npm run transcribe -- <sessionDir> # a specific folder
```

Deepgram **Nova-3** is used with smart-format, punctuation, and per-utterance
timing. A **keyterm glossary** biases it toward your campaign's names: drop a
`keyterms.txt` (one proper noun per line) here as a manual fallback, or — better —
run the bridge's **`build_keyterms`** tool (`write:true`) to auto-generate a
Deepgram-budgeted list into the campaign's recordings folder, which the recorder
uses automatically. Deepgram caps keyterms at ~500 sub-word tokens, so the list
is budgeted to fit.

## Cost

Deepgram Pay-as-you-go, real usage from this project: a **$200.00** credit went to
**$194.74** across **3 recorded sessions** → **$5.26 total, ~$1.75 per session**.
Multi-track billing counts each speaker's audio-minutes, so even a long table of
talkers lands under two dollars a night.

## Deployment

The bot must run where **Discord voice UDP** works — leftover VPN filter drivers
(ExpressVPN, Cisco AnyConnect) can block it. See [`DEPLOY.md`](DEPLOY.md) for the
copy/run steps.

## Notes
- Headless is fine — no display, audio hardware, or ffmpeg; the bot writes WAV
  directly and makes only **outbound** connections (no inbound ports).
- Rebuild `node_modules/` on the host it runs on (native Opus decode).
- Recording needs neither the bridge nor Deepgram; those matter only at the
  transcription/recap step.
