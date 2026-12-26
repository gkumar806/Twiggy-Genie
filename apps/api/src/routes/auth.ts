import crypto from "node:crypto";
import { Router } from "express";
import { prisma } from "@twiggy/database";
import {
  CITY_COORDS,
  evalTokenSchema,
  loginSchema,
  normalizeAllergen,
  normalizeCity,
  signupSchema,
  updateProfileSchema,
} from "@twiggy/shared";
import {
  hashPassword,
  requireAuth,
  signUserToken,
  verifyPassword,
  type AuthenticatedRequest,
} from "../lib/auth.js";
import { AppError } from "../lib/errors.js";

export const authRouter = Router();
export const evalRouter = Router();

function sanitizeUser(user: {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  diet: string;
  allergens: string[];
  defaultBudget: number | null;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    address: user.address,
    city: user.city,
    diet: user.diet,
    allergens: user.allergens,
    defaultBudget: user.defaultBudget,
  };
}

authRouter.post("/signup", async (req, res, next) => {
  try {
    const input = signupSchema.parse(req.body);
    const existing = await prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });
    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", "Email is already registered.");
    }

    const city = normalizeCity(input.city ?? "Bengaluru");
    const coords = CITY_COORDS[city] ?? CITY_COORDS.Bengaluru;
    const allergens = (input.allergens ?? [])
      .map(normalizeAllergen)
      .filter(Boolean);

    const user = await prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash: hashPassword(input.password),
        name: input.name ?? "Twiggy User",
        address: input.address ?? `${city} Center`,
        city,
        lat: coords.lat,
        lng: coords.lng,
        diet: input.diet ?? "veg",
        allergens,
        defaultBudget: input.defaultBudget ?? null,
      },
    });

    const token = signUserToken(user.id);
    res.status(201).json({ token, user: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });
    if (!user || !user.passwordHash || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const token = signUserToken(user.id);
    res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, async (req: AuthenticatedRequest, res) => {
  res.json({ user: sanitizeUser(req.user!) });
});

authRouter.patch("/profile", requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = updateProfileSchema.parse(req.body);
    const city = input.city ? normalizeCity(input.city) : undefined;
    const coords = city ? CITY_COORDS[city] : undefined;

    const updated = await prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(city !== undefined ? { city } : {}),
        ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
        ...(input.diet !== undefined ? { diet: input.diet } : {}),
        ...(input.allergens !== undefined
          ? {
              allergens: input.allergens
                .map(normalizeAllergen)
                .filter(Boolean),
            }
          : {}),
        ...(input.defaultBudget !== undefined
          ? { defaultBudget: input.defaultBudget }
          : {}),
      },
    });

    res.json({ user: sanitizeUser(updated) });
  } catch (err) {
    next(err);
  }
});

// Required Evaluation Contract: POST /api/eval/token
evalRouter.post("/token", async (req, res, next) => {
  try {
    const input = evalTokenSchema.parse(req.body);
    const city = normalizeCity(input.city);
    const coords = CITY_COORDS[city] ?? CITY_COORDS.Bengaluru;
    const allergens = Array.from(
      new Set(input.allergens.map(normalizeAllergen).filter(Boolean))
    );

    const user = await prisma.user.create({
      data: {
        email: `eval_${crypto.randomUUID()}@twiggy.local`,
        name: "Eval User",
        address: input.address ?? `${city} Center`,
        city,
        lat: coords.lat,
        lng: coords.lng,
        diet: input.diet,
        allergens,
        defaultBudget: input.budget ?? null,
        isEvalUser: true,
      },
    });

    const token = signUserToken(user.id);
    res.status(201).json({ token });
  } catch (err) {
    next(err);
  }
});
