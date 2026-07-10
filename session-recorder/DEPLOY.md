# Deploying the session-recorder to the Foundry box (.91)

The bot must run on a machine whose network passes Discord **voice UDP**. The dev
gaming PC's leftover VPN filter drivers (ExpressVPN `e2fnexpress`, Cisco AnyConnect)
block it, so we run on the Foundry box instead.

## What to copy

Copy the whole `session-recorder/` folder to `.91` **EXCEPT**:
- `node_modules/`  (rebuilt on .91 — native `@discordjs/opus` must match that box)
- `recordings/`, `bot.out.log`, `bot.err.log`  (runtime junk)

`.env` (with the Discord token + Deepgram key) **is** included — it's your config.

Easiest transfer over RDP: zip the folder (minus the above), paste it into the RDP
session, unzip on `.91`.

## On the .91 box

1. **Check Node** (need 18+):
   ```
   node --version
   ```
   If missing or older, install Node 18 LTS or newer from nodejs.org.

2. **Install deps** (rebuilds native modules for this machine):
   ```
   cd <path>\session-recorder
   npm install
   ```
   If `@discordjs/opus` fails to build, install `opusscript` as a pure-JS fallback:
   ```
   npm install opusscript
   ```
   (prism-media auto-detects it; no code change needed.)

3. **Run it**:
   ```
   npm start
   ```
   Expect: dependency report → `Logged in as Pathfinder Scribe#...` → `Recorder ready.`

4. **Test**: from Discord, join the game voice channel, run `/session start`, talk,
   then `/session stop`. Recordings land in `session-recorder/recordings/`.

## Notes

- The bot does NOT need a display, audio hardware, or ffmpeg to record — it writes
  WAV directly. Headless is fine.
- It does NOT need the Foundry bridge or Deepgram just to record; those come into
  play at the transcription/recap steps.
- No inbound ports to open — the bot makes only outbound connections to Discord.
