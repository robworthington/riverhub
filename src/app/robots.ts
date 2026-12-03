import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// The members app and the public portal share one deployment. Allow crawlers into the portal
// (root + /explore) and keep the login-gated members routes out of search indexes.
const MEMBERS_PREFIXES = [
  "/admin",
  "/analysis",
  "/assets",
  "/councils",
  "/dashboard",
  "/dry-spills",
  "/environment",
  "/heatmap",
  "/map",
  "/profile",
  "/rainfall-stations",
  "/results",
  "/sewage-systems",
  "/sites",
  "/test-types",
  "/login",
  "/accept-invite",
  "/api",
];

// One page per spill event runs about a dozen database calls, and there are tens of thousands of
// them. GPTBot walked them all on 3 Dec 2026 and ran the database out of Disk IO, so keep every
// crawler off the per-event pages. The per-overflow pages above them stay crawlable.
const HEAVY_PUBLIC_PATHS = ["/explore/spills/*/events/"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/explore"],
        disallow: [...MEMBERS_PREFIXES.map((p) => `${p}/`), ...HEAVY_PUBLIC_PATHS],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
