import { config } from "./config.js";
import { log } from "./log.js";
import { foundry } from "./foundry-client.js";
import { startHttpServer } from "./mcp-server.js";

async function main() {
  log.info("Starting Foundry ↔ Claude bridge…");

  // Connect the headless Foundry client first so the world is live before we
  // accept MCP requests.
  await foundry.connect();

  await startHttpServer();

  log.info("Bridge is up. Point Claude at:");
  log.info(`  URL:    http://<this-machine-ip>:${config.bridge.port}/mcp`);
  log.info(`  Header: Authorization: Bearer <BRIDGE_API_KEY>`);

  const shutdown = async (sig) => {
    log.info(`Received ${sig}, shutting down…`);
    await foundry.close();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error("Fatal startup error:", err.stack || err.message);
  process.exit(1);
});
