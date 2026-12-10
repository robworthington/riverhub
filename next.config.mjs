const OLD_HOST = [{ type: "host", value: "riverhub.friendsofthedart.org" }];
const CLEAR_RIVERS = "https://clearrivers.now";
const OLD_HOST_REDIRECTS = [
  // The FoD website's live strip read this feed; the national one needs the river named.
  { source: "/api/public/stats", has: OLD_HOST, destination: `${CLEAR_RIVERS}/api/public/stats?river=dart`, permanent: false },
  { source: "/explore/spills/why-river-hub", has: OLD_HOST, destination: `${CLEAR_RIVERS}/r/dart/explore/spills/why-clear-rivers`, permanent: true },
  { source: "/", has: OLD_HOST, destination: `${CLEAR_RIVERS}/r/dart/explore/spills`, permanent: true },
  // Everything else except other API routes: same path on Clear Rivers.
  { source: "/:path((?!api/).*)", has: OLD_HOST, destination: `${CLEAR_RIVERS}/:path`, permanent: true },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // Server Actions are enabled by default in Next 15.
  },
  // Spills IA restructure (REGULATORY-RESTRUCTURE-PLAN.md): the old flat routes now live under the
  // four-section IA. Keep permanent redirects so external links and the sitemap don't break.
  async redirects() {
    return [
      { source: "/explore/spills/league", destination: "/explore/spills/why", permanent: true },
      { source: "/explore/spills/works", destination: "/explore/spills/why/capacity", permanent: true },
      { source: "/explore/spills/action", destination: "/explore/spills/gaps", permanent: true },
      { source: "/explore/spills/about", destination: "/explore/spills/method", permanent: true },
      // River Hub is now Clear Rivers. The Dart moved to the national site, which keeps the same page
      // IDs and maps unprefixed /explore/... paths to /r/dart/..., so the old domain forwards path for
      // path. Scoped to the old public domain so *.vercel.app (crons, previews) keeps working.
      ...OLD_HOST_REDIRECTS,
    ];
  },
};

export default nextConfig;
