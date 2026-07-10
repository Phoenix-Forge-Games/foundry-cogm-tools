import express from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { config } from "./config.js";
import { log } from "./log.js";
import { allTools } from "./tools/index.js";

function buildMcpServer() {
  const server = new McpServer({
    name: "foundry-claude-bridge",
    version: "0.1.0",
  });

  for (const tool of allTools) {
    server.tool(
      tool.name,
      tool.description,
      tool.schema ?? {},
      async (args) => {
        const started = Date.now();
        const argStr = JSON.stringify(args ?? {});
        log.info(`→ ${tool.name} ${argStr.length > 300 ? argStr.slice(0, 300) + "…" : argStr}`);
        try {
          const result = await tool.handler(args ?? {});
          const text = JSON.stringify(result, null, 2);
          log.info(`← ${tool.name} ok  ${Date.now() - started}ms, ${text.length} chars`);
          return {
            content: [{ type: "text", text }],
          };
        } catch (err) {
          log.error(`✗ ${tool.name} failed  ${Date.now() - started}ms: ${err.message}`);
          return {
            content: [{ type: "text", text: `Error: ${err.message}` }],
            isError: true,
          };
        }
      }
    );
  }

  log.info(`Registered ${allTools.length} tools:`, allTools.map((t) => t.name).join(", "));
  return server;
}

export function startHttpServer() {
  const app = express();
  app.use(express.json({ limit: "4mb" }));

  // API-key gate on the MCP endpoint.
  const auth = (req, res, next) => {
    const header = req.headers["authorization"] || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : req.headers["x-api-key"];
    if (token !== config.bridge.apiKey) {
      log.warn("Rejected request with bad/missing API key from", req.ip);
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };

  // One MCP server + transport per session id.
  const transports = new Map();

  app.get("/health", (req, res) => res.json({ ok: true }));

  app.post("/mcp", auth, async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    let transport = sessionId ? transports.get(sessionId) : undefined;

    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          transports.set(id, transport);
          log.debug("MCP session initialized:", id);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) transports.delete(transport.sessionId);
      };
      const server = buildMcpServer();
      await server.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  });

  // GET/DELETE for the streaming + teardown parts of the protocol.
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
      log.info(
        `MCP bridge listening on http://${config.bridge.host}:${config.bridge.port}/mcp`
      );
      resolve(httpServer);
    });
  });
}
