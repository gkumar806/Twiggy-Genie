import { z } from "zod";

export const DietEnum = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(100).optional(),
  address: z.string().min(1).max(300).optional(),
  city: z.string().min(1).max(100).optional(),
  diet: DietEnum.optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().positive().optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const evalTokenSchema = z.object({
  diet: DietEnum,
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().int().positive().optional(),
  address: z.string().min(1).optional(),
});

export const updateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  address: z.string().min(1).max(300).optional(),
  city: z.string().min(1).max(100).optional(),
  diet: DietEnum.optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().positive().nullable().optional(),
});

export const searchRestaurantsSchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  query: z.string().optional(),
  diet: DietEnum.optional(),
  maxPrice: z.number().positive().optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEtaMinutes: z.number().positive().optional(),
  spiceLevel: z.enum(["mild", "medium", "spicy"]).optional(),
  onlyOpen: z.boolean().optional(),
  limit: z.number().int().min(1).max(25).optional(),
});

export const getMenuSchema = z.object({
  restaurantId: z.string().min(1),
  dietFilter: DietEnum.optional(),
  maxPrice: z.number().positive().optional(),
});

export const addToCartSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50),
  mode: z.enum(["add", "set", "replace"]).optional(),
});

export const updateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export const previewOrderSchema = z.object({
  deliveryAddress: z.string().min(1).max(300).optional(),
});

export const placeOrderSchema = z.object({
  confirmationId: z.string().min(1),
});

export const cancelOrderSchema = z.object({
  orderId: z.string().min(1),
  reason: z.string().max(300).optional(),
});
