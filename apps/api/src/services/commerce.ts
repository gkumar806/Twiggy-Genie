import { prisma, type User, type DietType } from "@twiggy/database";
import {
  calculateEtaMinutes,
  checkAllergenSafety,
  computeCartHash,
  HIGH_VALUE_ORDER_THRESHOLD,
  isDietCompatible,
  normalizeCity,
  type DietType as SharedDietType,
} from "@twiggy/shared";
import { AppError } from "../lib/errors.js";
import { startOrderSimulation, stopOrderSimulation } from "./orderSimulator.js";

const DIET_STRICTNESS: Record<SharedDietType, number> = {
  jain: 0,
  veg: 1,
  eggetarian: 2,
  nonveg: 3,
};

function effectiveDiet(userDiet: DietType, requestedDiet?: SharedDietType): SharedDietType {
  const u = userDiet as SharedDietType;
  if (!requestedDiet) return u;
  // Never allow a less restrictive diet filter than the user's profile
  return DIET_STRICTNESS[requestedDiet] <= DIET_STRICTNESS[u] ? requestedDiet : u;
}

function spiceMatches(spiceLevel: number, filter?: "mild" | "medium" | "spicy"): boolean {
  if (!filter) return true;
  if (filter === "mild") return spiceLevel <= 2;
  if (filter === "medium") return spiceLevel === 3;
  return spiceLevel >= 4;
}

export async function searchRestaurants(
  user: User,
  filters: {
    city?: string;
    cuisine?: string;
    query?: string;
    diet?: SharedDietType;
    maxPrice?: number;
    minRating?: number;
    maxEtaMinutes?: number;
    spiceLevel?: "mild" | "medium" | "spicy";
    onlyOpen?: boolean;
    limit?: number;
  }
) {
  const targetCity = normalizeCity(filters.city ?? user.city);
  const diet = effectiveDiet(user.diet, filters.diet);
  const limit = filters.limit ?? 10;

  const restaurants = await prisma.restaurant.findMany({
    where: {
      city: { equals: targetCity, mode: "insensitive" },
      ...(filters.cuisine
        ? { cuisine: { contains: filters.cuisine, mode: "insensitive" } }
        : {}),
      ...(filters.minRating !== undefined
        ? { rating: { gte: filters.minRating } }
        : {}),
      ...(filters.onlyOpen ? { isOpen: true } : {}),
    },
    include: {
      dishes: {
        where: { isAvailable: true },
      },
    },
    orderBy: { rating: "desc" },
  });

  const q = filters.query?.trim().toLowerCase();

  const results = restaurants
    .map((r) => {
      const safeDishes = r.dishes.filter((d) => {
        if (!isDietCompatible(diet, d.vegType, d.jainFriendly)) return false;
        const allergenCheck = checkAllergenSafety(
          user.allergens,
          d.allergens,
          d.allergenInfoKnown
        );
        if (!allergenCheck.safe) return false;
        if (filters.maxPrice !== undefined && d.price > filters.maxPrice) return false;
        if (!spiceMatches(d.spiceLevel, filters.spiceLevel)) return false;
        return true;
      });

      if (q) {
        const restaurantMatches =
          r.name.toLowerCase().includes(q) || r.cuisine.toLowerCase().includes(q);
        const dishMatches = safeDishes.some((d) => d.name.toLowerCase().includes(q));
        if (!restaurantMatches && !dishMatches) return null;
      }

      if (
        (filters.maxPrice !== undefined || filters.spiceLevel !== undefined) &&
        safeDishes.length === 0
      ) {
        return null;
      }

      const avgPrep =
        safeDishes.length > 0
          ? Math.round(
              safeDishes.reduce((sum, d) => sum + d.prepMinutes, 0) / safeDishes.length
            )
          : 15;

      const etaMinutes = calculateEtaMinutes(
        avgPrep,
        r.lat,
        r.lng,
        r.city,
        user.lat,
        user.lng
      );

      if (filters.maxEtaMinutes !== undefined && etaMinutes > filters.maxEtaMinutes) {
        return null;
      }

      const avgPrice =
        safeDishes.length > 0
          ? Math.round(safeDishes.reduce((s, d) => s + d.price, 0) / safeDishes.length)
          : r.priceBand * 150;

      return {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: r.rating,
        isOpen: r.isOpen,
        openHours: r.openHours,
        priceBand: r.priceBand,
        etaMinutes,
        averagePrice: avgPrice,
        matchingDishCount: safeDishes.length,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .slice(0, limit);

  return { restaurants: results };
}

export async function getMenu(
  user: User,
  restaurantId: string,
  filters?: { dietFilter?: SharedDietType; maxPrice?: number }
) {
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    include: { dishes: { orderBy: { price: "asc" } } },
  });

  if (!restaurant) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", `Restaurant ${restaurantId} not found.`);
  }

  const diet = effectiveDiet(user.diet, filters?.dietFilter);

  const dishes = restaurant.dishes
    .filter((d) => {
      if (filters?.dietFilter && !isDietCompatible(diet, d.vegType, d.jainFriendly)) {
        return false;
      }
      if (filters?.maxPrice !== undefined && d.price > filters.maxPrice) {
        return false;
      }
      return true;
    })
    .map((d) => {
      const etaMinutes = calculateEtaMinutes(
        d.prepMinutes,
        restaurant.lat,
        restaurant.lng,
        restaurant.city,
        user.lat,
        user.lng
      );
      const dietCompatible = isDietCompatible(
        user.diet as SharedDietType,
        d.vegType,
        d.jainFriendly
      );
      const allergenStatus = checkAllergenSafety(
        user.allergens,
        d.allergens,
        d.allergenInfoKnown
      );

      return {
        id: d.id,
        name: d.name,
        price: d.price,
        vegType: d.vegType,
        jainFriendly: d.jainFriendly,
        spiceLevel: d.spiceLevel,
        allergens: d.allergens,
        allergenInfoKnown: d.allergenInfoKnown,
        prepMinutes: d.prepMinutes,
        etaMinutes,
        rating: d.rating,
        isAvailable: d.isAvailable,
        dietCompatible,
        allergenSafe: allergenStatus.safe,
      };
    });

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      isOpen: restaurant.isOpen,
      rating: restaurant.rating,
      etaMinutes: calculateEtaMinutes(
        15,
        restaurant.lat,
        restaurant.lng,
        restaurant.city,
        user.lat,
        user.lng
      ),
    },
    dishes,
  };
}

export async function getCart(user: User) {
  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { dishId: "asc" },
      },
    },
  });

  if (!cart || cart.items.length === 0) {
    return {
      cart: {
        id: cart?.id ?? null,
        restaurantId: null,
        restaurantName: null,
        items: [],
        subtotal: 0,
        total: 0,
        itemCount: 0,
        exceedsHighValueThreshold: false,
      },
    };
  }

  const items = cart.items.map((item) => ({
    dishId: item.dishId,
    name: item.dish.name,
    quantity: item.quantity,
    unitPrice: item.dish.price,
    lineTotal: item.dish.price * item.quantity,
  }));

  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);

  return {
    cart: {
      id: cart.id,
      restaurantId: cart.restaurantId,
      restaurantName: cart.restaurant?.name ?? null,
      items,
      subtotal,
      total: subtotal,
      itemCount,
      exceedsHighValueThreshold: subtotal > HIGH_VALUE_ORDER_THRESHOLD,
    },
  };
}

export async function addToCart(
  user: User,
  dishId: string,
  quantity: number,
  mode: "add" | "set" | "replace" = "add"
) {
  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    include: { restaurant: true },
  });

  if (!dish) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish ${dishId} not found.`);
  }
  if (!dish.isAvailable) {
    throw new AppError(422, "DISH_UNAVAILABLE", `Dish "${dish.name}" is currently unavailable.`);
  }
  if (!dish.restaurant.isOpen) {
    throw new AppError(
      422,
      "RESTAURANT_CLOSED",
      `Restaurant "${dish.restaurant.name}" is currently closed and not accepting orders.`
    );
  }
  if (!isDietCompatible(user.diet as SharedDietType, dish.vegType, dish.jainFriendly)) {
    throw new AppError(
      422,
      "DIET_VIOLATION",
      `Dish "${dish.name}" (${dish.vegType}, jainFriendly=${dish.jainFriendly}) violates your ${user.diet} dietary preference.`
    );
  }

  const allergenCheck = checkAllergenSafety(
    user.allergens,
    dish.allergens,
    dish.allergenInfoKnown
  );
  if (!allergenCheck.safe) {
    throw new AppError(422, "ALLERGEN_VIOLATION", allergenCheck.reason);
  }

  await prisma.$transaction(async (tx) => {
    let cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: { items: true },
    });

    if (!cart) {
      cart = await tx.cart.create({
        data: { userId: user.id, restaurantId: dish.restaurantId },
        include: { items: true },
      });
    } else if (
      mode === "replace" ||
      (cart.restaurantId && cart.restaurantId !== dish.restaurantId)
    ) {
      // Clear previous items when replacing or switching restaurants
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
      });
    } else if (!cart.restaurantId) {
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
      });
    }

    const existingItem = await tx.cartItem.findUnique({
      where: { cartId_dishId: { cartId: cart.id, dishId } },
    });

    if (existingItem) {
      const nextQuantity =
        mode === "set" || mode === "replace"
          ? quantity
          : existingItem.quantity + quantity;
      await tx.cartItem.update({
        where: { id: existingItem.id },
        data: { quantity: nextQuantity },
      });
    } else {
      await tx.cartItem.create({
        data: { cartId: cart.id, dishId, quantity },
      });
    }
  });

  return getCart(user);
}

export async function updateCartItem(user: User, dishId: string, quantity: number) {
  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: { items: true },
  });

  if (!cart) {
    throw new AppError(404, "CART_NOT_FOUND", "Cart is empty.");
  }

  const existing = cart.items.find((i) => i.dishId === dishId);
  if (!existing) {
    throw new AppError(404, "ITEM_NOT_FOUND", `Dish ${dishId} is not in your cart.`);
  }

  if (quantity <= 0) {
    await prisma.cartItem.delete({ where: { id: existing.id } });
    const remaining = await prisma.cartItem.count({ where: { cartId: cart.id } });
    if (remaining === 0) {
      await prisma.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
    }
  } else {
    await prisma.cartItem.update({
      where: { id: existing.id },
      data: { quantity },
    });
  }

  return getCart(user);
}

export async function clearCart(user: User) {
  const cart = await prisma.cart.findUnique({ where: { userId: user.id } });
  if (cart) {
    await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
    await prisma.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null },
    });
  }
  return getCart(user);
}

export async function previewOrder(user: User, deliveryAddress?: string) {
  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { dishId: "asc" },
      },
    },
  });

  if (!cart || cart.items.length === 0 || !cart.restaurant) {
    throw new AppError(400, "EMPTY_CART", "Cannot preview an empty cart.");
  }

  if (!cart.restaurant.isOpen) {
    throw new AppError(
      422,
      "RESTAURANT_CLOSED",
      `Restaurant "${cart.restaurant.name}" is closed and cannot accept orders.`
    );
  }

  for (const item of cart.items) {
    if (!item.dish.isAvailable) {
      throw new AppError(
        422,
        "DISH_UNAVAILABLE",
        `Dish "${item.dish.name}" is no longer available.`
      );
    }
    if (
      !isDietCompatible(
        user.diet as SharedDietType,
        item.dish.vegType,
        item.dish.jainFriendly
      )
    ) {
      throw new AppError(
        422,
        "DIET_VIOLATION",
        `Dish "${item.dish.name}" violates your ${user.diet} dietary restriction.`
      );
    }
    const allergenCheck = checkAllergenSafety(
      user.allergens,
      item.dish.allergens,
      item.dish.allergenInfoKnown
    );
    if (!allergenCheck.safe) {
      throw new AppError(422, "ALLERGEN_VIOLATION", allergenCheck.reason);
    }
  }

  const items = cart.items.map((item) => ({
    dishId: item.dishId,
    name: item.dish.name,
    quantity: item.quantity,
    unitPrice: item.dish.price,
    lineTotal: item.dish.price * item.quantity,
  }));

  const total = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const maxPrep = Math.max(...cart.items.map((i) => i.dish.prepMinutes));
  const etaMinutes = calculateEtaMinutes(
    maxPrep,
    cart.restaurant.lat,
    cart.restaurant.lng,
    cart.restaurant.city,
    user.lat,
    user.lng
  );

  const cartHash = computeCartHash(cart.restaurant.id, items, total);
  const ttlSeconds = Number(process.env.CONFIRMATION_TTL_SECONDS) || 300;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const address = deliveryAddress?.trim() || user.address;

  const confirmation = await prisma.orderConfirmation.create({
    data: {
      userId: user.id,
      restaurantId: cart.restaurant.id,
      cartHash,
      total,
      etaMinutes,
      deliveryAddress: address,
      expiresAt,
    },
  });

  return {
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt.toISOString(),
    restaurantId: cart.restaurant.id,
    restaurantName: cart.restaurant.name,
    deliveryAddress: address,
    items,
    total,
    etaMinutes,
    requiresExtraConfirmation: total > HIGH_VALUE_ORDER_THRESHOLD,
  };
}

export async function placeOrder(user: User, confirmationId: string) {
  const now = new Date();

  const order = await prisma.$transaction(async (tx) => {
    const confirmation = await tx.orderConfirmation.findUnique({
      where: { id: confirmationId },
    });

    if (!confirmation || confirmation.userId !== user.id) {
      throw new AppError(
        404,
        "INVALID_CONFIRMATION",
        "Invalid confirmation ID for this user."
      );
    }

    if (confirmation.usedAt !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used."
      );
    }

    if (confirmation.expiresAt <= now) {
      throw new AppError(
        410,
        "CONFIRMATION_EXPIRED",
        "This confirmation ID has expired. Please call preview_order again."
      );
    }

    const cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: {
        restaurant: true,
        items: {
          include: { dish: true },
          orderBy: { dishId: "asc" },
        },
      },
    });

    if (
      !cart ||
      cart.items.length === 0 ||
      !cart.restaurant ||
      cart.restaurantId !== confirmation.restaurantId
    ) {
      throw new AppError(
        409,
        "CART_MODIFIED",
        "Cart was modified after preview. Please call preview_order again."
      );
    }

    const currentItems = cart.items.map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPrice: item.dish.price,
    }));
    const currentTotal = currentItems.reduce(
      (sum, i) => sum + i.unitPrice * i.quantity,
      0
    );
    const currentHash = computeCartHash(
      cart.restaurant.id,
      currentItems,
      currentTotal
    );

    if (currentHash !== confirmation.cartHash) {
      throw new AppError(
        409,
        "CART_MODIFIED",
        "Cart was modified after preview. Please call preview_order again."
      );
    }

    if (!cart.restaurant.isOpen) {
      throw new AppError(
        422,
        "RESTAURANT_CLOSED",
        `Restaurant "${cart.restaurant.name}" is closed and cannot accept orders.`
      );
    }

    for (const item of cart.items) {
      if (!item.dish.isAvailable) {
        throw new AppError(
          422,
          "DISH_UNAVAILABLE",
          `Dish "${item.dish.name}" is unavailable.`
        );
      }
      if (
        !isDietCompatible(
          user.diet as SharedDietType,
          item.dish.vegType,
          item.dish.jainFriendly
        )
      ) {
        throw new AppError(
          422,
          "DIET_VIOLATION",
          `Dish "${item.dish.name}" violates your ${user.diet} diet.`
        );
      }
      const allergenCheck = checkAllergenSafety(
        user.allergens,
        item.dish.allergens,
        item.dish.allergenInfoKnown
      );
      if (!allergenCheck.safe) {
        throw new AppError(422, "ALLERGEN_VIOLATION", allergenCheck.reason);
      }
    }

    // Atomic single-use claim: prevents concurrent double-placement
    const claimed = await tx.orderConfirmation.updateMany({
      where: {
        id: confirmationId,
        userId: user.id,
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });

    if (claimed.count !== 1) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "Confirmation ID was already consumed or expired."
      );
    }

    const createdOrder = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: cart.restaurant.id,
        confirmationId: confirmation.id,
        status: "PLACED",
        total: confirmation.total,
        etaMinutes: confirmation.etaMinutes,
        deliveryAddress: confirmation.deliveryAddress,
        items: {
          create: cart.items.map((item) => ({
            dishId: item.dishId,
            dishName: item.dish.name,
            unitPrice: item.dish.price,
            quantity: item.quantity,
          })),
        },
      },
      include: {
        restaurant: true,
        items: true,
      },
    });

    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null },
    });

    return createdOrder;
  });

  startOrderSimulation(order.id);

  return {
    order: {
      id: order.id,
      status: order.status,
      restaurantId: order.restaurantId,
      restaurantName: order.restaurant.name,
      total: order.total,
      etaMinutes: order.etaMinutes,
      deliveryAddress: order.deliveryAddress,
      items: order.items.map((i) => ({
        dishId: i.dishId,
        name: i.dishName,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
      createdAt: order.createdAt.toISOString(),
    },
  };
}

export async function trackOrder(user: User, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { restaurant: true, items: true },
  });

  if (!order || order.userId !== user.id) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order ${orderId} not found.`);
  }

  return {
    orderId: order.id,
    status: order.status,
    restaurantName: order.restaurant.name,
    total: order.total,
    etaMinutes: order.etaMinutes,
    items: order.items.map((i) => ({
      dishId: i.dishId,
      name: i.dishName,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
    })),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

export async function listOrders(user: User) {
  const orders = await prisma.order.findMany({
    where: { userId: user.id },
    include: { restaurant: true, items: true },
    orderBy: { createdAt: "desc" },
  });

  return {
    orders: orders.map((o) => ({
      orderId: o.id,
      status: o.status,
      restaurantName: o.restaurant.name,
      total: o.total,
      etaMinutes: o.etaMinutes,
      items: o.items.map((i) => ({
        dishId: i.dishId,
        name: i.dishName,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
    })),
  };
}

export async function cancelOrder(user: User, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
  });

  if (!order || order.userId !== user.id) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order ${orderId} not found.`);
  }

  if (order.status !== "PLACED" && order.status !== "ACCEPTED") {
    throw new AppError(
      409,
      "CANNOT_CANCEL",
      `Order cannot be cancelled while in status ${order.status}.`
    );
  }

  stopOrderSimulation(order.id);

  const updated = await prisma.order.update({
    where: { id: order.id },
    data: { status: "CANCELLED" },
  });

  return {
    orderId: updated.id,
    status: updated.status,
    cancelledAt: updated.updatedAt.toISOString(),
  };
}
