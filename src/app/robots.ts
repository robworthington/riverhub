import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// The members app and the public portal share one deployment. Allow crawlers into the portal
// (root + /explore) and keep the login-gated members routes out of search indexes.
const MEMBERS_PREFIXES = [
  "/admin",
  "/analysis",
  "/assets",
  "/dashboard",
  "/heatmap",
  "/map",
  "/measures",
  "/photos",
  "/profile",
  "/requests",
  "/results",
  "/sewage-systems",
  "/sites",
  "/test-types",
  "/login",
  "/accept-invite",
  "/api",
];

// One page per spill event runs about a dozen database calls, and there are hundreds of thousands
// of them across the rivers. On 3 Dec 2026 GPTBot and ClaudeBot walked them and drove the
// database's Disk IO up, so keep every crawler off the per-event pages. The per-overflow pages
// above them stay crawlable.
const HEAVY_PUBLIC_PATHS = ["/r/*/explore/spills/*/events/", "/explore/spills/*/events/"];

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
