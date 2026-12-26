import { Router } from "express";
import { z } from "zod";
import { GenieAgent } from "@twiggy/agent";
import { prisma } from "@twiggy/database";
import { requireAuth, type AuthenticatedRequest } from "../lib/auth.js";
import { AppError } from "../lib/errors.js";

export const chatRouter = Router();
chatRouter.use(requireAuth);

const chatInputSchema = z.object({
  message: z.string().min(1).max(2000),
  sessionId: z.string().min(1).max(100).default("default"),
});

const sessions = new Map<string, GenieAgent>();

async function buildPastOrderMemory(userId: string): Promise<string | null> {
  const recentOrders = await prisma.order.findMany({
    where: { userId, status: { not: "CANCELLED" } },
    include: { restaurant: true, items: true },
    orderBy: { createdAt: "desc" },
    take: 5,
  });

  if (recentOrders.length === 0) return null;

  const summary = recentOrders
    .map(
      (o) =>
        `${o.restaurant.name} (${o.items.map((i) => `${i.quantity}x ${i.dishName}`).join(", ")})`
    )
    .join("; ");
  return `Recent orders: ${summary}`;
}

function getMcpUrl(): string {
  if (process.env.MCP_PUBLIC_URL) {
    return process.env.MCP_PUBLIC_URL;
  }
  const mcpPort = Number(process.env.MCP_PORT) || 8001;
  return `http://localhost:${mcpPort}/mcp`;
}

chatRouter.post("/", async (req: AuthenticatedRequest, res, next) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new AppError(
        500,
        "MISSING_GEMINI_KEY",
        "GEMINI_API_KEY is not configured on the server."
      );
    }

    const input = chatInputSchema.parse(req.body);
    const user = req.user!;
    const token = req.headers.authorization!.slice("Bearer ".length).trim();
    const sessionKey = `${user.id}:${input.sessionId}`;

    let agent = sessions.get(sessionKey);
    if (!agent) {
      const pastOrderMemory = await buildPastOrderMemory(user.id);
      agent = new GenieAgent({
        apiKey,
        model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
        mcpUrl: getMcpUrl(),
        token,
        profile: {
          city: user.city,
          diet: user.diet,
          allergens: user.allergens,
          defaultBudget: user.defaultBudget,
          pastOrderMemory,
        },
      });
      sessions.set(sessionKey, agent);
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    const sendEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const result = await agent.chat(input.message, {
      onToolCall: (tool, args) => {
        sendEvent("tool_call", { tool, args });
      },
      onToolResult: (entry) => {
        sendEvent("tool_result", entry);
      },
    });

    sendEvent("reply", {
      reply: result.reply,
      toolTrace: result.toolTrace,
      usage: result.usage,
    });
    sendEvent("done", { ok: true });
    res.end();
  } catch (err) {
    if (res.headersSent) {
      res.write(
        `event: error\ndata: ${JSON.stringify({
          message: err instanceof Error ? err.message : "Chat error",
        })}\n\n`
      );
      res.end();
      return;
    }
    next(err);
  }
});

chatRouter.delete("/:sessionId", async (req: AuthenticatedRequest, res) => {
  const key = `${req.user!.id}:${req.params.sessionId}`;
  const agent = sessions.get(key);
  if (agent) {
    await agent.close();
    sessions.delete(key);
  }
  res.json({ ok: true });
});
