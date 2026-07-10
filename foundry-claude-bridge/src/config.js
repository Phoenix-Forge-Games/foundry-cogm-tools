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
    worldTitle: process.env.FOUNDRY_WORLD_TITLE || "",
    adminPassword: process.env.FOUNDRY_ADMIN_PASSWORD || "",
    // Filesystem path to Foundry's user Data directory (for asset file ops).
    dataPath: process.env.FOUNDRY_DATA_PATH || "C:\\FoundryVTT\\Data",
  },
  bridge: {
    port: parseInt(process.env.BRIDGE_PORT || "31414", 10),
    host: process.env.BRIDGE_HOST || "0.0.0.0",
    apiKey: required("BRIDGE_API_KEY"),
  },
  runtime: {
    headful: String(process.env.HEADFUL).toLowerCase() === "true",
    logLevel: process.env.LOG_LEVEL || "info",
  },
  // OpenAI key for gpt-image-1 image generation (optional feature).
  openaiKey: process.env.OPENAI_API_KEY || "",
  // Co-GM: the living campaign worldstate file, and where the session-recorder
  // writes its transcripts (both on this machine).
  cogm: {
    worldstatePath: process.env.WORLDSTATE_PATH || "C:\\FoundryVTT\\co-gm\\Worldstate.md",
    recordingsPath: process.env.RECORDINGS_PATH || "C:\\FoundryVTT\\Addons\\Session Recorder\\recordings",
  },
};
