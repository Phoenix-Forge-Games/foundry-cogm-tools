import express from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { log } from "./log.js";
import { allTools } from "./tools/index.js";
import { foundry } from "./foundry-client.js";
import { resolvePrincipal, authorize, filterResult } from "./access.js";
import { recordPlayerAction, drainPendingForGm, renderAlertsForGm } from "./audit.js";

let loggedTools = false;

// Build a per-session MCP server bound to one principal (gm or a scoped player).
function buildMcpServer(principal) {
  const server = new McpServer({ name: "foundry-claude-bridge", version: "0.2.0" });

  for (const tool of allTools) {
    server.tool(tool.name, tool.description, tool.schema ?? {}, async (args) => {
      const started = Date.now();
      const a = args ?? {};
      const argStr = JSON.stringify(a);
      const shortArgs = argStr.length > 200 ? argStr.slice(0, 200) + "…" : argStr;
      const who = principal.role === "player" ? `player:${principal.name}` : "gm";
      log.info(`→ [${who}] ${tool.name} ${argStr.length > 300 ? argStr.slice(0, 300) + "…" : argStr}`);

      // --- Authorization (GM = unrestricted; player = Foundry-permission scoped) ---
      let decision;
      try {
        decision = await authorize(principal, tool.name, a);
      } catch (e) {
        log.error(`authz error on ${tool.name}: ${e.message}`);
        decision = { allow: false, reason: "authorization check failed" };
      }
      if (!decision.allow) {
        if (principal.role === "player") {
          recordPlayerAction({ player: principal.name, userId: principal.userId, tool: tool.name, denied: true, reason: decision.reason, summary: shortArgs });
        }
        log.warn(`⛔ [${who}] ${tool.name} denied: ${decision.reason}`);
        return { content: [{ type: "text", text: `Error: ${decision.reason}` }], isError: true };
      }

      // --- Run the tool ---
      try {
        let result = await tool.handler(a, principal);
        if (decision.postFilter) result = await filterResult(principal, decision.postFilter, result);

        if (principal.role === "player" && (decision.kind === "write" || decision.kind === "create")) {
          recordPlayerAction({ player: principal.name, userId: principal.userId, tool: tool.name, target: decision.target, summary: shortArgs });
        }

        let text = JSON.stringify(result, null, 2);

        // GM piggyback: surface any player activity since the GM's last request.
        if (principal.role === "gm") {
          try {
            const alerts = drainPendingForGm();
            if (alerts.length) text += renderAlertsForGm(alerts);
          } catch (e) {
            log.warn(`audit drain failed: ${e.message}`);
          }
        }

        log.info(`← ${tool.name} ok  ${Date.now() - started}ms, ${text.length} chars`);
        return { content: [{ type: "text", text }] };
      } catch (err) {
        log.error(`✗ ${tool.name} failed  ${Date.now() - started}ms: ${err.message}`);
        return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
      }
    });
  }

  if (!loggedTools) {
    log.info(`Registered ${allTools.length} tools:`, allTools.map((t) => t.name).join(", "));
    loggedTools = true;
  }
  return server;
}

export function startHttpServer() {
  const app = express();
  app.use(express.json({ limit: "64mb" })); // large enough for base64 asset uploads (see upload_asset)

  // Resolve the API key to a principal (gm | player). Reject unknown keys.
  const auth = (req, res, next) => {
    const header = req.headers["authorization"] || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : req.headers["x-api-key"];
    const principal = resolvePrincipal(token);
    if (!principal) {
      log.warn("Rejected request with bad/missing API key from", req.ip);
      return res.status(401).json({ error: "Unauthorized" });
    }
    req.principal = principal;
    next();
  };

  const transports = new Map();

  app.get("/health", (req, res) => res.json({ ok: true }));

  // Lightweight connected-world info for non-MCP clients (e.g. the session
  // recorder) to learn the current campaign's world id. Auth-gated like /mcp.
  app.get("/world", auth, (req, res) =>
    res.json(foundry.world || { id: null, title: null, systemId: null })
  );

  app.post("/mcp", auth, async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    let transport = sessionId ? transports.get(sessionId) : undefined;

    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          transports.set(id, transport);
          log.debug("MCP session initialized:", id, "principal:", req.principal.role);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) transports.delete(transport.sessionId);
      };
      // Bind the session's tool dispatch to whoever's key opened it.
      const server = buildMcpServer(req.principal);
      await server.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  });

  const sessionHandler = async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    const transport = sessionId ? transports.get(sessionId) : undefined;
    if (!transport) return res.status(400).send("Unknown session");
    await transport.handleRequest(req, res);
  };
  app.get("/mcp", auth, sessionHandler);
  app.delete("/mcp", auth, sessionHandler);

  return new Promise((resolve) => {
    const httpServer = app.listen(config.bridge.port, config.bridge.host, () => {
      log.info(`MCP bridge listening on http://${config.bridge.host}:${config.bridge.port}/mcp`);
      const pk = (config.bridge.playerKeys || []).length;
      log.info(`Auth: 1 GM key + ${pk} player key(s).`);
      resolve(httpServer);
    });
  });
}
