import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import cors from "cors";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { callCommerceApi, CommerceApiError } from "./apiClient.js";
import { createTwiggyMcpServer } from "./mcpServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

export function createMcpApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "twiggy-mcp-server" });
  });

  app.post("/mcp", async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message: "Unauthorized: Missing Authorization: Bearer <USER_TOKEN> header.",
        },
        id: null,
      });
      return;
    }

    // Verify token against Commerce API before handling MCP request
    try {
      await callCommerceApi(token, "GET", "/auth/me");
    } catch (err) {
      const status = err instanceof CommerceApiError ? err.status : 401;
      res.status(status === 401 ? 401 : 502).json({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message:
            err instanceof Error
              ? err.message
              : "Unauthorized: Invalid bearer token.",
        },
        id: null,
      });
      return;
    }

    const server = createTwiggyMcpServer(token);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP transport error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: "Internal MCP server error.",
          },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed in stateless Streamable HTTP mode. Use POST /mcp.",
      },
      id: null,
    });
  });

  app.delete("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed in stateless Streamable HTTP mode.",
      },
      id: null,
    });
  });

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT || process.env.MCP_PORT) || 8001;
  const app = createMcpApp();
  app.listen(port, () => {
    console.log(`Twiggy MCP Server listening on http://localhost:${port}/mcp`);
  });
}
