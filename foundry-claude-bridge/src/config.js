import dotenv from "dotenv";
dotenv.config();

function required(name) {
  const v = process.env[name];
  if (!v || v === "changeme" || v.startsWith("changeme-")) {
    throw new Error(`Missing/placeholder env var ${name}. Copy .env.example to .env and fill it in.`);
  }
  return v;
}

export const config = {
  foundry: {
    url: process.env.FOUNDRY_URL || "http://localhost:30000",
    user: required("FOUNDRY_USER"),
    password: required("FOUNDRY_PASSWORD"),
    adminPassword: process.env.FOUNDRY_ADMIN_PASSWORD || "",
    // Filesystem path to Foundry's user Data directory (for asset file ops).
    dataPath: process.env.FOUNDRY_DATA_PATH || "C:\\FoundryVTT\\Data",
  },
  bridge: {
    port: parseInt(process.env.BRIDGE_PORT || "31414", 10),
    host: process.env.BRIDGE_HOST || "0.0.0.0",
    apiKey: required("BRIDGE_API_KEY"),
    // Per-player API keys. JSON array of { "key", "userId" (Foundry user id),
    // "name", "write"?:true }. Each player key is scoped to that Foundry user's
    // permissions. GM key above is unrestricted.
    playerKeys: (() => {
      try { return JSON.parse(process.env.BRIDGE_PLAYER_KEYS || "[]"); }
      catch { return []; }
    })(),
    // Append-only audit log of player actions, namespaced per campaign under
    // this root (<auditRoot>/<worldId>/player-audit.log). See src/campaign.js.
    auditRoot: process.env.AUDIT_ROOT || "C:\\FoundryVTT\\co-gm\\audit",
  },
  runtime: {
    headful: String(process.env.HEADFUL).toLowerCase() === "true",
    logLevel: process.env.LOG_LEVEL || "info",
  },
  // OpenAI key for image generation (optional feature).
  openaiKey: process.env.OPENAI_API_KEY || "",
  // OpenAI retires image models (gpt-image-1 shut down 2026-10-23), so the
  // model is configurable. The default must support transparent backgrounds.
  openaiImageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-sunburst",
  // Co-GM: living worldstate + session transcripts, namespaced PER CAMPAIGN by
  // the connected world's id under these roots (see src/campaign.js).
  cogm: {
    worldstateRoot: process.env.WORLDSTATE_ROOT || "C:\\FoundryVTT\\co-gm\\worldstate",
    recordingsRoot: process.env.RECORDINGS_ROOT || process.env.RECORDINGS_PATH || "C:\\FoundryVTT\\co-gm\\recordings",
    // Legacy single-file path (pre-multi-campaign). If set and present, used as
    // a READ fallback when a world has no per-campaign Worldstate.md yet.
    legacyWorldstatePath: process.env.WORLDSTATE_PATH || "",
  },
};
