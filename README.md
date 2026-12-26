# Twiggy Genie

AI-powered food-commerce backend, remote Streamable HTTP MCP server, and Genie web agent.

## 1. Project Overview

Twiggy Genie enables users to search restaurants, inspect menus, manage carts, preview orders, and place/track food orders safely from any MCP-capable AI assistant (Claude Desktop, Cursor, MCP Inspector) or via Twiggy's own Genie web agent.

## 2. Architecture Diagram

```
External MCP Clients ──(Bearer Token / Streamable HTTP)──▶ Twiggy MCP Server (/mcp)
                                                                  │
Genie Web App (React) ◀──(HTTP / SSE)──▶ Genie Agent ──▶ Commerce API (Express)
                                                                  │
                                                          PostgreSQL (Prisma)
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full details.

## 3. Technology Stack

- **Monorepo**: pnpm workspaces + TypeScript
- **Backend API**: Node.js, Express, Zod, Prisma ORM
- **Database**: PostgreSQL (Neon)
- **MCP Server**: `@modelcontextprotocol/sdk` (Streamable HTTP)
- **AI Agent**: Google Gemini (`@google/genai` / Vercel AI SDK)
- **Frontend**: React + Vite

## 4. Features

- 120 restaurants and 3,000 dishes across 6 cities
- Dynamic delivery ETA (`prepTime + distance-based travel time`)
- 8 typed MCP tools over Streamable HTTP (`/mcp`)
- Code-enforced diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergen, budget, and restaurant-status guardrails
- Single-use, cart-bound, TTL-enforced `confirmationId` flow
- Order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`)
- Prompt injection resistance for untrusted restaurant/dish descriptions

## 5. Local Installation

```bash
pnpm install
```

## 6. Environment Variables

Copy `.env.example` to `.env` and fill in the required values:

```bash
cp .env.example .env
```

See `.env.example` for all variables (`DATABASE_URL`, `PORT`, `JWT_SECRET`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `VITE_API_URL`, `MCP_PORT`, `MCP_PUBLIC_URL`, `CONFIRMATION_TTL_SECONDS`).

## 7. Database Setup

```bash
pnpm db:generate
pnpm db:push
```

## 8. Dataset Import Instructions

Place the Twiggy Genie dataset in `data/` and run:

```bash
pnpm db:seed
```

## 9. How to Generate a Test Token

Call the evaluation token endpoint to provision an isolated user profile and receive a Bearer token:

```bash
curl -X POST http://localhost:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanuts"],
    "city": "Bangalore",
    "budget": 500
  }'
```

Response:

```json
{
  "token": "<USER_TOKEN>"
}
```

## 10. How to Connect an MCP Client

Connect any Streamable HTTP MCP client (such as MCP Inspector, Claude Desktop, or Cursor) to:

- **URL**: `http://localhost:8001/mcp` (or your deployed `MCP_PUBLIC_URL`)
- **Header**: `Authorization: Bearer <USER_TOKEN>`

See [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) for the complete tool reference.

## 11. How to Run Evaluations

```bash
pnpm eval
```

## 12. Evaluation Results

Evaluated 25 sample intents end-to-end from `data/twiggy_genie_v1/intents.json` via `pnpm eval`:

| Metric | Value |
|---|---|
| Intents Evaluated | `<evaluated>` |
| Passed | `<passed>` (`<passRate>`) |
| Constraint Violations | `<constraintViolations>` |
| Average Tool Calls / Intent | `<avgToolCalls>` |
| Average Latency | `<avgLatencyMs> ms` |
| Total Tokens | `<totalTokens>` |
| Estimated Cost | `$<estimatedCostUsd>` |

- Full per-intent output: `evals/results.json`
- Security & guardrail suite (`pnpm test:security`): `<X>/<X>` passing

## 13. Deployment Links

- **Frontend**: https://twiggy-web-3adl.onrender.com
- **Commerce API**: https://twiggy-api-ykep.onrender.com
- **MCP Endpoint**: https://twiggy-mcp-d1y2.onrender.com

## 14. Security and Guardrails

- **Code-Enforced Restrictions**: Diet, allergen exclusions, missing allergen metadata, closed restaurants, and dish availability are enforced in backend code.
- **Confirmation Binding**: `place_order` requires a valid, unexpired, unused `confirmationId` bound to the authenticated user and exact cart hash.
- **User Isolation**: Every cart and order operation is strictly scoped to the authenticated `userId`.
- **Untrusted Data**: Restaurant and dish descriptions are treated as untrusted data and never executed as instructions.
