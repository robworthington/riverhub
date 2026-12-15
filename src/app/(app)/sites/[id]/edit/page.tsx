import { notFound } from "next/navigation";
import { SiteForm } from "@/components/SiteForm";
import { createClient } from "@/lib/supabase/server";
import { requireTask } from "@/lib/auth";
import type { TestSite, WaterBody } from "@/lib/types";

export default async function EditSitePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const profile = await requireTask("sampling");
  const supabase = await createClient();

  // Dropdowns scoped to the member's current river (see sites/new for why parishes go via the RPC).
  const [{ data: site }, { data: parishes }, { data: waterBodies }] = await Promise.all([
    supabase.from("test_sites").select("*").eq("id", id).single(),
    supabase.rpc("public_parishes", { p_org: profile.organisation_id }),
    supabase
      .from("water_bodies")
      .select("*")
      .eq("organisation_id", profile.organisation_id)
      .order("label"),
  ]);

  if (!site) notFound();

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">Edit site</h1>
      <div className="card">
        <SiteForm
          site={site as TestSite}
          parishes={parishes ?? []}
          waterBodies={(waterBodies as WaterBody[]) ?? []}
        />
      </div>
    </div>
  );
}
