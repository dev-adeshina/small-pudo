export const NIGERIAN_STATES = [
  "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue",
  "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu",
  "Federal Capital Territory", "Gombe", "Imo", "Jigawa", "Kaduna", "Kano",
  "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger",
  "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba",
  "Yobe", "Zamfara",
] as const;

export type NigerianState = (typeof NIGERIAN_STATES)[number];

export function normalizeNigerianState(value: unknown): NigerianState | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLocaleLowerCase("en-NG");
  return NIGERIAN_STATES.find((state) => state.toLocaleLowerCase("en-NG") === normalized) ?? null;
}

export function normalizePudoCity(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const city = value.trim().replace(/\\s+/g, " ");
  if (!city || city.length > 120) return null;
  return city;
}
