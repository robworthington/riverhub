import { notFound } from "next/navigation";
import { AssetForm } from "@/components/AssetForm";
import { createClient } from "@/lib/supabase/server";
import { requireTask } from "@/lib/auth";
import type { WaterBody, SewageSystem, SewageAsset } from "@/lib/types";

export default async function EditAssetPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const profile = await requireTask("regulatory");
  const supabase = await createClient();
  // Every dropdown scoped to the member's current river: systems/water_bodies by organisation_id,
  // parishes via public_parishes (shared reference table, readable in full otherwise).
  const [{ data: asset }, { data: systems }, { data: waterBodies }, { data: parishes }] =
    await Promise.all([
      supabase.from("sewage_assets").select("*").eq("id", id).single(),
      supabase
        .from("sewage_systems")
        .select("*")
        .eq("organisation_id", profile.organisation_id)
        .order("name"),
      supabase
        .from("water_bodies")
        .select("*")
        .eq("organisation_id", profile.organisation_id)
        .order("label"),
      supabase.rpc("public_parishes", { p_org: profile.organisation_id }),
    ]);

  if (!asset) notFound();

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">Edit asset</h1>
      <div className="card">
        <AssetForm
          asset={asset as SewageAsset}
          systems={(systems as SewageSystem[]) ?? []}
          waterBodies={(waterBodies as WaterBody[]) ?? []}
          parishes={parishes ?? []}
        />
      </div>
    </div>
  );
}
