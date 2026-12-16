import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // All paths except static assets, image optimisation, and crawler files (robots/sitemap must
    // stay publicly reachable on both the members host and the public portal).
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|geojson|pdf)$).*)",
  ],
};
