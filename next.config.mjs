// The Dart's old River Hub domain now points at this (national) deployment. Forward it to Clear Rivers,
// straight into the Dart for its own pages, so old links, bookmarks and the FoD website keep working.
// Host-scoped: clearrivers.now and *.vercel.app are unaffected. Listed after the routes above, so an old
// flat URL is renamed first and then forwarded.
const OLD_DART_HOST = [{ type: "host", value: "riverhub.friendsofthedart.org" }];
const CLEAR_RIVERS = "https://clearrivers.now";
const OLD_DART_HOST_REDIRECTS = [
  // The FoD website's live strip read this feed; the national one needs the river named.
  { source: "/api/public/stats", has: OLD_DART_HOST, destination: `${CLEAR_RIVERS}/api/public/stats?river=dart`, permanent: false },
  { source: "/", has: OLD_DART_HOST, destination: `${CLEAR_RIVERS}/r/dart/explore/spills`, permanent: true },
  { source: "/explore/:path*", has: OLD_DART_HOST, destination: `${CLEAR_RIVERS}/r/dart/explore/:path*`, permanent: true },
  // Everything else except API routes and build assets: same path on Clear Rivers.
  { source: "/:path((?!api/|_next/).*)", has: OLD_DART_HOST, destination: `${CLEAR_RIVERS}/:path`, permanent: true },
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
      // River Hub → Clear Rivers rename (CLEAR-RIVERS-RENAME-PLAN.md): keep old "why" links working.
      { source: "/r/:river/explore/spills/why-river-hub/:path*", destination: "/r/:river/explore/spills/why-clear-rivers/:path*", permanent: true },
      { source: "/explore/spills/why-river-hub/:path*", destination: "/explore/spills/why-clear-rivers/:path*", permanent: true },
      ...OLD_DART_HOST_REDIRECTS,
    ];
  },
};

export default nextConfig;
