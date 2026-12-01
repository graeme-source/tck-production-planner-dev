/**
 * Which browser origins are the shop's own pages — for the public endpoints
 * the website calls (the A/B pings, the delivery calendar). One definition,
 * so a new shop domain is added in one place.
 */
export const SHOP_ORIGINS = ["https://thecalzonekitchen.co.uk", "https://www.thecalzonekitchen.co.uk"];

/** The shop's own pages (and local testing). No Origin = not a browser. */
export function shopOrigin(origin: string | undefined): boolean {
  if (!origin || SHOP_ORIGINS.includes(origin) || /^https:\/\/[a-z0-9-]+\.myshopify\.com$/.test(origin)) return true;
  return process.env["NODE_ENV"] !== "production" && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}
