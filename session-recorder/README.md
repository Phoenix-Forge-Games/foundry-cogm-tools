# Session Recorder

A Discord bot that records your D&D voice session and turns it into a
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

Each speaker's audio is captured as separate per-utterance WAV files (Discord's
native 48 kHz stereo PCM). On stop, the bot writes a `manifest.json` and — if
enabled — transcribes every utterance through Deepgram, merges them in
chronological order, and (by default) deletes the audio, keeping only the
transcript.

## Commands

Two **flat** slash commands (registered per guild on startup):

- `/session-start` — start recording your **current** voice channel.
- `/session-stop` — stop, write the manifest, and auto-transcribe.

> These are intentionally flat, not `/session start|stop` subcommands —
> subcommands broke the voice connection on this stack; flat commands are the
> known-good form. Don't "tidy" them back into subcommands.

## Prerequisites

1. **Node.js 18+** (a current LTS such as 22 is recommended — voice has been most
   stable on 22/24).
2. A **Discord bot** (Developer Portal): a bot token, and the **Server Members
   Intent** enabled (the bot uses the Guilds, GuildVoiceStates, and GuildMembers
   intents). Invite it to your server with permission to join/listen in voice.
3. A **Deepgram API key** for transcription (recording works without it; only the
   transcribe step needs it).
4. A host whose network passes **Discord voice UDP** — see
   [Deployment](#deployment).

## Setup

```bash
cd session-recorder
npm install                 # builds/uses opusscript for Opus decode
cp .env.example .env        # then edit .env
npm start
```

Expect: a dependency report → `Logged in as <bot name>` → `Ready. Join a voice
channel, then run /session-start.`

## Usage

1. Join the game voice channel in Discord.
2. Run **`/session-start`** — the bot joins and records (`🔴 Recording …`).
3. Play your session.
4. Run **`/session-stop`** — it saves, then auto-transcribes and reports a
   per-speaker utterance count and the transcript line count.

Everything lands in `recordings/session-<timestamp>/`:

- per-utterance `*.wav` (deleted after a successful transcription unless `KEEP_AUDIO=true`)
- `manifest.json` — channel, start time, duration, speakers, utterance offsets
- `transcript.txt` — `[m:ss] Speaker: line …`
- `transcript.json` — structured utterances

## Transcription

Auto-runs on `/session-stop` (when `AUTO_TRANSCRIBE=true` and a Deepgram key is
set). To (re)run manually against a session folder:

```bash
npm run transcribe                 # newest session under recordings/
npm run transcribe -- <sessionDir> # a specific folder
```

Deepgram **Nova-3** is used with `smart_format`, `punctuate`, and per-utterance
timing. The campaign **keyterm glossary** in `keyterms.txt` (proper nouns, one per
line, most-valuable first) is applied to improve name accuracy; it's auto-budgeted
to stay under Deepgram's keyterm token cap.

## `.env` reference

- `DISCORD_BOT_TOKEN` — **required**, the bot token.
- `DEEPGRAM_API_KEY` — needed for transcription.
- `RECORDINGS_DIR` — where per-session folders are written. Use an **absolute
  path** and keep it in sync with the bridge's `RECORDINGS_PATH` so the bridge can
  read the transcripts (e.g. `C:\FoundryVTT\co-gm\recordings`).
- `AUTO_TRANSCRIBE` — transcribe automatically on stop (default `true`).
- `KEEP_AUDIO` — keep the WAVs after transcription (default `false` = delete them).
- `FOUNDRY_BRIDGE_URL` / `FOUNDRY_BRIDGE_API_KEY` — optional, for glossary/recap
  integration with the bridge.

## Deployment

The bot must run on a machine whose network passes **Discord voice UDP**. The dev
gaming PC's leftover VPN filter drivers (ExpressVPN, Cisco AnyConnect) block it, so
it runs on the Foundry box (`.91`). See [`DEPLOY.md`](DEPLOY.md) for the copy/run
steps.

## Notes

- Headless is fine — no display, audio hardware, or ffmpeg needed; the bot writes
  WAV directly and only makes **outbound** connections (no inbound ports).
- `node_modules/` should be rebuilt on the host it runs on (native Opus decode).
- Recording needs neither the bridge nor Deepgram; those only matter at the
  transcription/recap step.
