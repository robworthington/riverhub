import { SiteForm } from "@/components/SiteForm";
import { createClient } from "@/lib/supabase/server";
import { requireTask } from "@/lib/auth";
import type { WaterBody } from "@/lib/types";

export default async function NewSitePage() {
  const profile = await requireTask("sampling");
  const supabase = await createClient();
  // Scope both dropdowns to the member's current river. Parishes are shared reference data (no org
  // column, readable in full by any authenticated user), so they must be scoped via public_parishes;
  // water_bodies carry an organisation_id, filtered here as well as by RLS.
  const [{ data: parishes }, { data: waterBodies }] = await Promise.all([
    supabase.rpc("public_parishes", { p_org: profile.organisation_id }),
    supabase
      .from("water_bodies")
      .select("*")
      .eq("organisation_id", profile.organisation_id)
      .order("label"),
  ]);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">Add testing site</h1>
      <div className="card">
        <SiteForm
          parishes={parishes ?? []}
          waterBodies={(waterBodies as WaterBody[]) ?? []}
        />
      </div>
    </div>
  );
}
