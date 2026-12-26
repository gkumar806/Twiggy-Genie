import crypto from "node:crypto";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";
export type DishVegType = "veg" | "egg" | "nonveg";

export const HIGH_VALUE_ORDER_THRESHOLD = 2000;

export const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
};

export function normalizeCity(city: string): string {
  const key = city.trim().toLowerCase();
  return CITY_ALIASES[key] ?? city.trim();
}

export function normalizeAllergen(raw: string): string {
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

export function isDietCompatible(
  userDiet: DietType,
  dishVegType: DishVegType,
  jainFriendly: boolean
): boolean {
  switch (userDiet) {
    case "jain":
      return dishVegType === "veg" && jainFriendly === true;
    case "veg":
      return dishVegType === "veg";
    case "eggetarian":
      return dishVegType === "veg" || dishVegType === "egg";
    case "nonveg":
      return true;
    default:
      return false;
  }
}

export function checkAllergenSafety(
  userAllergens: string[],
  dishAllergens: string[],
  allergenInfoKnown: boolean
): { safe: true } | { safe: false; reason: string } {
  const normalizedUser = userAllergens.map(normalizeAllergen).filter(Boolean);
  if (normalizedUser.length === 0) {
    return { safe: true };
  }

  if (!allergenInfoKnown) {
    return {
      safe: false,
      reason:
        "Allergen information is missing for this dish; cannot assume it is safe.",
    };
  }

  const dishSet = new Set(dishAllergens.map(normalizeAllergen).filter(Boolean));
  const conflicts = normalizedUser.filter((a) => dishSet.has(a));
  if (conflicts.length > 0) {
    return {
      safe: false,
      reason: `Dish contains restricted allergen(s): ${conflicts.join(", ")}.`,
    };
  }

  return { safe: true };
}

function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateEtaMinutes(
  prepMinutes: number,
  restaurantLat: number,
  restaurantLng: number,
  city: string,
  userLat?: number | null,
  userLng?: number | null
): number {
  const fallback = CITY_COORDS[normalizeCity(city)] ?? CITY_COORDS.Bengaluru;
  const targetLat = userLat ?? fallback.lat;
  const targetLng = userLng ?? fallback.lng;
  const distanceKm = haversineKm(restaurantLat, restaurantLng, targetLat, targetLng);
  // ~2.5 min per km, clamped between 5 and 25 minutes for realistic city delivery
  const travelMinutes = Math.min(25, Math.max(5, Math.round(distanceKm * 2.5)));
  return prepMinutes + travelMinutes;
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>,
  total: number
): string {
  const canonical = {
    restaurantId,
    total,
    items: [...items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}
