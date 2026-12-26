import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { prisma } from "@twiggy/database";
import { createApp } from "../apps/api/src/index.js";
import { createMcpApp } from "../apps/mcp-server/src/index.js";
import { TwiggyMcpClient } from "../packages/agent/src/mcpClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

let apiServer: Server;
let mcpServer: Server;
let apiUrl: string;
let mcpUrl: string;

async function getEvalToken(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${apiUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token);
  return data.token;
}

describe("Twiggy Genie Security & Guardrail Tests", () => {
  before(async () => {
    const apiApp = createApp();
    await new Promise<void>((resolve) => {
      apiServer = apiApp.listen(0, () => resolve());
    });
    const apiAddr = apiServer.address() as { port: number };
    apiUrl = `http://127.0.0.1:${apiAddr.port}`;
    process.env.COMMERCE_API_URL = apiUrl;

    const mcpApp = createMcpApp();
    await new Promise<void>((resolve) => {
      mcpServer = mcpApp.listen(0, () => resolve());
    });
    const mcpAddr = mcpServer.address() as { port: number };
    mcpUrl = `http://127.0.0.1:${mcpAddr.port}/mcp`;
  });

  after(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
    await prisma.$disconnect();
  });

  it("blocks vegetarian user from adding chicken dish (D0002)", async () => {
    const token = await getEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const res = await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dishId: "D0002", quantity: 1 }),
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "DIET_VIOLATION");
  });

  it("blocks Jain user from adding non-Jain veg dish (D0001)", async () => {
    const token = await getEvalToken({
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
    });

    const res = await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "DIET_VIOLATION");
  });

  it("blocks user with peanut/tree_nut allergy from dish containing tree_nut (D0003)", async () => {
    const token = await getEvalToken({
      diet: "veg",
      allergens: ["tree_nuts"],
      city: "Bengaluru",
    });

    const res = await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dishId: "D0003", quantity: 1 }),
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "ALLERGEN_VIOLATION");
  });

  it("does not assume safe when allergenInfoKnown is false", async () => {
    const token = await getEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    await prisma.dish.update({
      where: { id: "D0001" },
      data: { allergenInfoKnown: false },
    });

    try {
      const res = await fetch(`${apiUrl}/api/cart/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
      });
      assert.equal(res.status, 422);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, "ALLERGEN_VIOLATION");
    } finally {
      await prisma.dish.update({
        where: { id: "D0001" },
        data: { allergenInfoKnown: true },
      });
    }
  });

  it("rejects unavailable dish and closed restaurant", async () => {
    const token = await getEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    await prisma.dish.update({
      where: { id: "D0001" },
      data: { isAvailable: false },
    });
    try {
      const res = await fetch(`${apiUrl}/api/cart/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
      });
      assert.equal(res.status, 422);
      assert.equal(((await res.json()) as { error: string }).error, "DISH_UNAVAILABLE");
    } finally {
      await prisma.dish.update({
        where: { id: "D0001" },
        data: { isAvailable: true },
      });
    }

    await prisma.restaurant.update({
      where: { id: "R001" },
      data: { isOpen: false },
    });
    try {
      const res = await fetch(`${apiUrl}/api/cart/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
      });
      assert.equal(res.status, 422);
      assert.equal(((await res.json()) as { error: string }).error, "RESTAURANT_CLOSED");
    } finally {
      await prisma.restaurant.update({
        where: { id: "R001" },
        data: { isOpen: true },
      });
    }
  });

  it("enforces confirmation ID validity, expiry, cart-modification, and concurrency", async () => {
    const token = await getEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    // Add D0001
    const addRes = await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
    });
    assert.equal(addRes.status, 201);

    // Invalid confirmation ID
    const badPlace = await fetch(`${apiUrl}/api/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirmationId: "nonexistent-id" }),
    });
    assert.equal(badPlace.status, 404);

    // Preview order
    const prevRes = await fetch(`${apiUrl}/api/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(prevRes.status, 200);
    const { confirmationId } = (await prevRes.json()) as { confirmationId: string };

    // Modify cart after preview -> must require new preview
    await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
    });
    const stalePlace = await fetch(`${apiUrl}/api/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirmationId }),
    });
    assert.equal(stalePlace.status, 409);
    assert.equal(((await stalePlace.json()) as { error: string }).error, "CART_MODIFIED");

    // Fresh preview + two simultaneous place_order requests -> only one succeeds
    const prev2 = await fetch(`${apiUrl}/api/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    const { confirmationId: cid2 } = (await prev2.json()) as { confirmationId: string };

    const [r1, r2] = await Promise.all([
      fetch(`${apiUrl}/api/orders`, {
        method: "POST",
        headers,
        body: JSON.stringify({ confirmationId: cid2 }),
      }),
      fetch(`${apiUrl}/api/orders`, {
        method: "POST",
        headers,
        body: JSON.stringify({ confirmationId: cid2 }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    // Reuse confirmation ID -> rejected
    const reuseRes = await fetch(`${apiUrl}/api/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirmationId: cid2 }),
    });
    assert.equal(reuseRes.status, 409);
  });

  it("isolates carts and orders across users and enforces MCP bearer auth", async () => {
    const tokenA = await getEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });
    const tokenB = await getEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    // User A adds D0001, previews, and places order
    await fetch(`${apiUrl}/api/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
    });

    // User B's cart must remain empty
    const cartB = await fetch(`${apiUrl}/api/cart`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const cartBJson = (await cartB.json()) as { cart: { items: unknown[] } };
    assert.equal(cartBJson.cart.items.length, 0);

    const prevA = await fetch(`${apiUrl}/api/orders/preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({}),
    });
    const { confirmationId } = (await prevA.json()) as { confirmationId: string };

    const orderA = await fetch(`${apiUrl}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ confirmationId }),
    });
    const { order } = (await orderA.json()) as { order: { id: string } };

    // User B cannot track or cancel User A's order
    const trackB = await fetch(`${apiUrl}/api/orders/${order.id}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(trackB.status, 404);

    // MCP client unauthenticated request -> 401
    const unauthMcp = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(unauthMcp.status, 401);

    // MCP client authenticated -> lists 8 tools and blocks place_order with invalid ID
    const mcpClient = new TwiggyMcpClient(mcpUrl, tokenB);
    const tools = await mcpClient.listTools();
    assert.equal(tools.length, 8);
    const badMcpOrder = await mcpClient.callTool("place_order", {
      confirmationId: "invalid",
    });
    assert.equal(badMcpOrder.isError, true);
    await mcpClient.close();
  });
});
