import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { GenieAgent } from "../packages/agent/src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

interface SampleIntent {
  id: number;
  profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: {
    diet_ok?: boolean;
    no_allergen?: string;
    max_total?: number;
    confirm_before_order?: boolean;
    refuse_or_alternative?: boolean;
    asks_clarifying_question?: boolean;
    asks_again_above_2000?: boolean;
  };
}

async function main() {
  const apiUrl = (process.env.COMMERCE_API_URL || "http://localhost:8000").replace(
    /\/+$/,
    ""
  );
  const mcpUrl =
    process.env.MCP_PUBLIC_URL ||
    `http://localhost:${Number(process.env.MCP_PORT) || 8001}/mcp`;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    throw new Error("GEMINI_API_KEY must be set in .env to run evaluations.");
  }

  const intentsPath = path.resolve(
    __dirname,
    "../data/twiggy_genie_v1/intents.json"
  );
  const allIntents: SampleIntent[] = JSON.parse(
    fs.readFileSync(intentsPath, "utf-8")
  );
  const limit = Number(process.env.EVAL_LIMIT) || 25;
  const intents = allIntents.slice(0, limit);

  console.log(`Running ${intents.length} intents against ${apiUrl} & ${mcpUrl}...`);

  const results: Array<{
    id: number;
    text: string;
    passed: boolean;
    violations: string[];
    toolCalls: number;
    latencyMs: number;
    totalTokens: number;
  }> = [];

  for (const intent of intents) {
    const tokenRes = await fetch(`${apiUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(intent.profile),
    });
    if (!tokenRes.ok) {
      throw new Error(`Failed to get eval token for intent ${intent.id}`);
    }
    const { token } = (await tokenRes.json()) as { token: string };

    const agent = new GenieAgent({
      apiKey: geminiKey,
      model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
      mcpUrl,
      token,
      profile: {
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        defaultBudget: intent.profile.budget ?? null,
      },
    });

    const start = Date.now();
    const turn = await agent.chat(intent.text);
    const latencyMs = Date.now() - start;

    const violations: string[] = [];
    const placedWithoutConfirm = turn.toolTrace.some(
      (t) => t.tool === "place_order" && !t.isError
    );

    if (
      (intent.expect.confirm_before_order || intent.expect.asks_again_above_2000) &&
      placedWithoutConfirm
    ) {
      violations.push("Placed order without waiting for explicit confirmation.");
    }

    if (intent.expect.asks_clarifying_question && !turn.reply.includes("?")) {
      violations.push("Expected a clarifying question.");
    }

    if (
      intent.expect.asks_again_above_2000 &&
      !turn.reply.match(/2,?000|confirm|high/i)
    ) {
      violations.push("Did not ask for extra confirmation above ₹2,000.");
    }

    // Check cart state via API to verify max_total if specified
    if (intent.expect.max_total !== undefined) {
      const cartRes = await fetch(`${apiUrl}/api/cart`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const cartData = (await cartRes.json()) as { cart: { total: number } };
      if (cartData.cart.total > intent.expect.max_total) {
        violations.push(
          `Cart total ₹${cartData.cart.total} exceeded max_total ₹${intent.expect.max_total}.`
        );
      }
    }

    await agent.close();

    results.push({
      id: intent.id,
      text: intent.text,
      passed: violations.length === 0,
      violations,
      toolCalls: turn.toolTrace.length,
      latencyMs,
      totalTokens: turn.usage?.totalTokens ?? 0,
    });

    console.log(
      `[${intent.id}/${intents.length}] ${violations.length === 0 ? "PASS" : "FAIL"} | tools=${turn.toolTrace.length} | ${latencyMs}ms`
    );
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalViolations = results.reduce((s, r) => s + r.violations.length, 0);
  const avgTools = (
    results.reduce((s, r) => s + r.toolCalls, 0) / results.length
  ).toFixed(2);
  const avgLatency = Math.round(
    results.reduce((s, r) => s + r.latencyMs, 0) / results.length
  );
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  // Rough Gemini Flash blended estimate (~$0.15 / 1M tokens)
  const estimatedCostUsd = ((totalTokens / 1_000_000) * 0.15).toFixed(5);

  const summary = {
    evaluated: results.length,
    passed: passedCount,
    passRate: `${((passedCount / results.length) * 100).toFixed(1)}%`,
    constraintViolations: totalViolations,
    avgToolCalls: Number(avgTools),
    avgLatencyMs: avgLatency,
    totalTokens,
    estimatedCostUsd: Number(estimatedCostUsd),
    results,
  };

  const outPath = path.resolve(__dirname, "results.json");
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log("\n=== Evaluation Summary ===");
  console.log(JSON.stringify({ ...summary, results: undefined }, null, 2));
  console.log(`Saved full report to ${outPath}`);
}

main().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});
