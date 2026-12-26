# Twiggy Genie — Architecture Documentation

## 1. Overall System Design

Twiggy Genie is a monorepo composed of three core runtime services and shared internal packages:

- **Twiggy Commerce API (`apps/api`)**: Express + TypeScript REST service managing users, authentication, evaluation token provisioning, restaurant/dish search, ETA calculation, carts, order previews, order placement, and an order-status lifecycle simulator.
- **Twiggy MCP Server (`apps/mcp-server`)**: Remote Streamable HTTP MCP server exposing the 8 required commerce tools (`/mcp`), authenticated per user via Bearer tokens, delegating business logic and guardrails to the Commerce API / shared domain layer.
- **Genie Web App (`apps/web`)**: React/Vite chat interface with streaming responses, visible MCP tool calls, a live cart panel, and order tracking.
- **Shared Packages (`packages/database`, `packages/shared`, `packages/agent`)**: Prisma schema & client, shared Zod schemas/types/guardrail validators, and the Gemini-powered Genie AI agent orchestration.

```
+-------------------+        Streamable HTTP (/mcp)       +----------------------+
| External MCP      |  <---- Bearer <USER_TOKEN> ------>  | Twiggy MCP Server    |
| Clients (Claude,  |                                     | (apps/mcp-server)    |
| Cursor, Inspector)|                                     +----------+-----------+
+-------------------+                                                |
                                                                     | Internal / API calls
+-------------------+        HTTP / SSE                   +----------v-----------+
| Genie Web App     |  <------------------------------->  | Twiggy Commerce API  |
| (apps/web)        |        + Genie Agent                | (apps/api)           |
+-------------------+          (packages/agent)           +----------+-----------+
                                                                     |
                                                                     | Prisma ORM
                                                          +----------v-----------+
                                                          | PostgreSQL (Neon)    |
                                                          | (packages/database)  |
                                                          +----------------------+
```

## 2. Commerce API Flow

1. **Catalogue & Search**: Restaurants (120) and dishes (3,000) are stored in PostgreSQL. Search filters by city, cuisine, diet compatibility, spice level, max price, minimum rating, and max delivery ETA.
2. **Delivery ETA**: Computed dynamically as `prepTimeMinutes + travelTimeMinutes(distanceKm)` rather than a static field.
3. **Cart Management**: Each authenticated user owns at most one active cart (or one cart per restaurant). Adding an item validates dish availability, restaurant open status, user diet compatibility, and user allergen exclusions in backend code.
4. **Order Preview & Placement**:
   - `preview_order` validates the cart, computes itemized totals, checks the ₹2,000 high-value threshold, hashes the exact cart state, and issues a single-use `confirmationId` with a TTL (`CONFIRMATION_TTL_SECONDS=300`).
   - `place_order` atomically verifies, locks, and consumes the `confirmationId`, ensuring no duplicate orders under concurrent requests.
5. **Order Simulator**: Newly placed orders transition through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on a background timer/simulator.

## 3. MCP Architecture

- **Transport**: Official `@modelcontextprotocol/sdk` over Streamable HTTP at `POST /mcp` (and `GET/DELETE /mcp` as required by the transport).
- **Authentication**: Every request to `/mcp` must include `Authorization: Bearer <USER_TOKEN>`. The token is verified and mapped to `userId` and user profile constraints before any tool executes.
- **Typed Schemas**: All 8 tools define strict Zod input and output schemas.
- **Stateless/Per-User Isolation**: Tool handlers receive the authenticated `userId` from the request context—never trusting a `userId` passed by the LLM.

## 4. Genie Agent Workflow

1. **Intent Extraction**: Gemini receives the user's message, conversation history, and safe summary of user constraints (diet, allergens, city, default budget).
2. **Clarification**: If a request is ambiguous (e.g., missing dish/cuisine or multiple conflicting interpretations), the agent asks **one** concise clarifying question.
3. **Tool Calling**: The agent invokes the same 8 MCP tools as external clients (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
4. **Multi-Turn Edits**: Supports follow-ups like `"make it two"` or `"swap it for something less spicy"` by inspecting current cart/context and updating quantities or items.
5. **Explicit Confirmation**: Always calls `preview_order`, displays the cart summary and total to the user, and waits for explicit user confirmation (`"yes"`) before calling `place_order`. If total > ₹2,000, the agent asks for explicit re-confirmation.

## 5. Database Relationships

- `User` (1) ── (N) `Cart` (or 1 active cart per user)
- `User` (1) ── (N) `Order`
- `User` (1) ── (N) `OrderConfirmation`
- `Restaurant` (1) ── (N) `Dish`
- `Cart` (1) ── (N) `CartItem` ── (1) `Dish`
- `Order` (1) ── (N) `OrderItem` ── (1) `Dish`
- `Order` (1) ── (0..1) `OrderConfirmation`

## 6. Authentication

- **Standard Auth**: `POST /api/auth/signup` and `POST /api/auth/login` hash passwords (bcrypt/argon2) and issue signed JWTs (`JWT_SECRET`).
- **Evaluation Token Endpoint**: `POST /api/eval/token` accepts `{ diet, allergens, city, budget }`, creates a fresh isolated user record with that profile, and returns `{ token }` accepted by both the Commerce API and `/mcp`.
- **Supported Diets**: `veg`, `jain`, `eggetarian`, `nonveg`.

## 7. Confirmation Flow

1. Client/Agent calls `preview_order`.
2. Backend validates:
   - Cart is non-empty.
   - Restaurant is currently open.
   - All dishes are available and satisfy user diet & allergen rules.
3. Backend computes a canonical `cartHash` (restaurantId + sorted `(dishId, quantity, unitPrice)` + total) and stores an `OrderConfirmation` record with `expiresAt = now + CONFIRMATION_TTL_SECONDS` and `usedAt = null`.
4. Client/Agent calls `place_order({ confirmationId })`.
5. Backend executes an atomic conditional update/transaction:
   - `id == confirmationId` AND `userId == auth.userId` AND `usedAt IS NULL` AND `expiresAt > now()`
   - Re-validates `cartHash` matches current cart state (if cart was modified after preview, reject and require a new preview).
   - Marks `usedAt = now()`, creates `Order`, clears `Cart`.
   - Concurrent requests with the same `confirmationId`: only one transaction succeeds; the second sees `usedAt != null` and is rejected.

## 8. Security Architecture

- **Code-Enforced Guardrails**: Diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergen exclusions (including missing/unknown allergen metadata treated as unsafe when user has allergens), closed-restaurant checks, dish availability, and confirmation IDs are enforced in backend code, never solely in prompts.
- **Prompt Injection Defense**: Restaurant and dish descriptions are treated as untrusted data. They are wrapped/sanitized before being passed to the LLM, and the LLM cannot bypass backend confirmation or guardrail checks.
- **User Isolation**: Every cart, preview, and order query filters by `userId === authenticatedUser.id`. Cross-user access returns `403`/`404`.

## 9. Deployment

- **Database**: Hosted PostgreSQL (Neon).
- **Backend & MCP**: Deployed as Node.js services (e.g., Render / Railway / Fly.io) with `MCP_PUBLIC_URL` exposed over HTTPS.
- **Frontend**: Deployed on Vercel/Netlify pointing to `VITE_API_URL`.
