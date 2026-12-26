import { Router } from "express";
import {
  addToCartSchema,
  getMenuSchema,
  placeOrderSchema,
  previewOrderSchema,
  searchRestaurantsSchema,
  updateCartItemSchema,
} from "@twiggy/shared";
import { prisma } from "@twiggy/database";
import {
  requireAuth,
  verifyUserToken,
  type AuthenticatedRequest,
} from "../lib/auth.js";
import * as commerce from "../services/commerce.js";
import { orderEvents } from "../services/orderSimulator.js";

export const commerceRouter = Router();

// G3: Live order status SSE stream (supports Bearer header or ?token= for EventSource)
commerceRouter.get("/orders/stream", async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    const rawToken =
      header?.startsWith("Bearer ")
        ? header.slice("Bearer ".length).trim()
        : typeof req.query.token === "string"
          ? req.query.token.trim()
          : "";

    if (!rawToken) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Missing token." });
      return;
    }

    const userId = verifyUserToken(rawToken);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "User not found." });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    const onStatus = (payload: {
      userId: string;
      orderId: string;
      status: string;
      restaurantName: string;
    }) => {
      if (payload.userId !== userId) return;
      res.write(`event: order_status\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    orderEvents.on("status", onStatus);
    const keepAlive = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 20_000);

    req.on("close", () => {
      clearInterval(keepAlive);
      orderEvents.off("status", onStatus);
    });
  } catch (err) {
    next(err);
  }
});

commerceRouter.use(requireAuth);

commerceRouter.get("/restaurants", async (req: AuthenticatedRequest, res, next) => {
  try {
    const query = searchRestaurantsSchema.parse({
      city: req.query.city,
      cuisine: req.query.cuisine,
      query: req.query.query,
      diet: req.query.diet,
      maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      minRating: req.query.minRating ? Number(req.query.minRating) : undefined,
      maxEtaMinutes: req.query.maxEtaMinutes
        ? Number(req.query.maxEtaMinutes)
        : undefined,
      spiceLevel: req.query.spiceLevel,
      onlyOpen:
        req.query.onlyOpen !== undefined ? req.query.onlyOpen === "true" : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });

    const result = await commerce.searchRestaurants(req.user!, query);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.get(
  "/restaurants/:id/menu",
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = getMenuSchema.parse({
        restaurantId: req.params.id,
        dietFilter: req.query.dietFilter,
        maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      });

      const result = await commerce.getMenu(req.user!, parsed.restaurantId, {
        dietFilter: parsed.dietFilter,
        maxPrice: parsed.maxPrice,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

commerceRouter.get("/cart", async (req: AuthenticatedRequest, res, next) => {
  try {
    const result = await commerce.getCart(req.user!);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.post("/cart/items", async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = addToCartSchema.parse(req.body);
    const result = await commerce.addToCart(
      req.user!,
      input.dishId,
      input.quantity,
      input.mode
    );
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.patch(
  "/cart/items/:dishId",
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const input = updateCartItemSchema.parse(req.body);
      const dishId = req.params.dishId;

if (typeof dishId !== "string") {
  throw new Error("Invalid dish ID");
}

const result = await commerce.updateCartItem(
  req.user!,
  dishId,
  input.quantity
);
            res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

commerceRouter.delete("/cart", async (req: AuthenticatedRequest, res, next) => {
  try {
    const result = await commerce.clearCart(req.user!);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.post(
  "/orders/preview",
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const input = previewOrderSchema.parse(req.body ?? {});
      const result = await commerce.previewOrder(req.user!, input.deliveryAddress);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

commerceRouter.post("/orders", async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = placeOrderSchema.parse(req.body);
    const result = await commerce.placeOrder(req.user!, input.confirmationId);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.get("/orders", async (req: AuthenticatedRequest, res, next) => {
  try {
    const result = await commerce.listOrders(req.user!);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.get("/orders/:id", async (req: AuthenticatedRequest, res, next) => {
  try {
    const orderId = req.params.id;

if (typeof orderId !== "string") {
  throw new Error("Invalid order ID");
}

const result = await commerce.trackOrder(req.user!, orderId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

commerceRouter.post(
  "/orders/:id/cancel",
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const orderId = req.params.id;

if (typeof orderId !== "string") {
  throw new Error("Invalid order ID");
}

const result = await commerce.cancelOrder(req.user!, orderId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);
