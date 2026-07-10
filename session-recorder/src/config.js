import dotenv from "dotenv";
dotenv.config();

function required(name) {
  const v = process.env[name];
  if (!v || v === "changeme") {
    throw new Error(`Missing env var ${name}. Fill it in session-recorder/.env`);
  }
  return v;
}

export const config = {
  discordToken: required("DISCORD_BOT_TOKEN"),
  deepgramKey: process.env.DEEPGRAM_API_KEY || "",
  bridge: {
    url: process.env.FOUNDRY_BRIDGE_URL || "http://127.0.0.1:31414/mcp",
    apiKey: process.env.FOUNDRY_BRIDGE_API_KEY || "",
  },
  // Where recordings are written (per-session subfolders).
  recordingsDir: process.env.RECORDINGS_DIR || "recordings",
  // Delete audio files after a successful transcription (default true — keep only the transcript).
  keepAudio: String(process.env.KEEP_AUDIO).toLowerCase() === "true",
  // Auto-transcribe on /session stop (default true; set AUTO_TRANSCRIBE=false to disable).
  autoTranscribe: String(process.env.AUTO_TRANSCRIBE).toLowerCase() !== "false",
  // REVERTED: 48 kHz stereo 16-bit PCM (Discord's native output) — the known-good
  // recording format. Bigger files, but proven stable. Revisit size later.
  audio: { sampleRate: 48000, channels: 2, bytesPerSample: 2 },
};
