import fs from "node:fs";
import path from "node:path";
import { PrismaClient, DishVegType } from "@prisma/client";

const prisma = new PrismaClient();

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens?: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
  is_available?: boolean;
}

function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, "_");
  const aliases: Record<string, string> = {
    peanuts: "peanut",
    tree_nuts: "tree_nut",
    treenuts: "tree_nut",
    treenut: "tree_nut",
    eggs: "egg",
    milk: "dairy",
    wheat: "gluten",
    prawns: "shellfish",
    shrimp: "shellfish",
  };
  return aliases[cleaned] ?? cleaned;
}

async function main() {
    
  const dataDir = path.resolve(process.cwd(), "../../data/twiggy_genie_v1");

  const restaurantsPath = path.join(dataDir, "restaurants.json");
  const dishesPath = path.join(dataDir, "dishes.json");

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(`Dataset files not found in ${dataDir}`);
  }

  const rawRestaurants: RawRestaurant[] = JSON.parse(
    fs.readFileSync(restaurantsPath, "utf-8")
  );
  const rawDishes: RawDish[] = JSON.parse(
    fs.readFileSync(dishesPath, "utf-8")
  );

  console.log(
    `Loaded ${rawRestaurants.length} restaurants and ${rawDishes.length} dishes from JSON.`
  );

  // Clear existing catalogue if --reset is passed
  if (process.argv.includes("--reset")) {
    console.log("Resetting catalogue tables...");
    await prisma.orderItem.deleteMany();
    await prisma.order.deleteMany();
    await prisma.orderConfirmation.deleteMany();
    await prisma.cartItem.deleteMany();
    await prisma.cart.deleteMany();
    await prisma.dish.deleteMany();
    await prisma.restaurant.deleteMany();
  }

  const restaurantResult = await prisma.restaurant.createMany({
    data: rawRestaurants.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description ?? "",
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: Boolean(r.is_open),
      priceBand: r.price_band,
    })),
    skipDuplicates: true,
  });
  console.log(`Inserted ${restaurantResult.count} restaurants.`);

  const dishRecords = rawDishes.map((d) => {
    const allergenInfoKnown = Array.isArray(d.allergens);
    const normalizedAllergens = allergenInfoKnown
      ? Array.from(new Set(d.allergens!.map(normalizeAllergen).filter(Boolean)))
      : [];

    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type as DishVegType,
      jainFriendly: Boolean(d.jain_friendly),
      spiceLevel: d.spice_level,
      allergens: normalizedAllergens,
      allergenInfoKnown,
      price: Math.round(d.price),
      prepMinutes: Math.round(d.prep_minutes),
      rating: d.rating,
      isAvailable: d.is_available ?? true,
    };
  });

  const chunkSize = 500;
  let insertedDishes = 0;
  for (let i = 0; i < dishRecords.length; i += chunkSize) {
    const chunk = dishRecords.slice(i, i + chunkSize);
    const res = await prisma.dish.createMany({
      data: chunk,
      skipDuplicates: true,
    });
    insertedDishes += res.count;
  }
  console.log(`Inserted ${insertedDishes} dishes.`);

  // Validate imported records
  const totalRestaurants = await prisma.restaurant.count();
  const totalDishes = await prisma.dish.count();
  const sampleR001 = await prisma.restaurant.findUnique({
    where: { id: "R001" },
    include: { _count: { select: { dishes: true } } },
  });
  const sampleD0001 = await prisma.dish.findUnique({
    where: { id: "D0001" },
  });

  console.log("--- Validation ---");
  console.log(`Total restaurants in DB: ${totalRestaurants}`);
  console.log(`Total dishes in DB:      ${totalDishes}`);
  console.log(
    `R001: ${sampleR001?.name ?? "MISSING"} (${sampleR001?._count.dishes ?? 0} dishes)`
  );
  console.log(`D0001: ${sampleD0001?.name ?? "MISSING"} (₹${sampleD0001?.price ?? "?"})`);

  if (totalRestaurants !== 120 || totalDishes !== 3000) {
    console.warn(
      `Warning: Expected 120 restaurants and 3000 dishes, got ${totalRestaurants} and ${totalDishes}.`
    );
  }
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
