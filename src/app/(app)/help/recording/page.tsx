import type { Metadata } from "next";
import Link from "next/link";
import { requireProfile } from "@/lib/auth";

export const metadata: Metadata = { title: "Recording data — Clear Rivers help" };

// Members' help: the sampling protocol and how to get results into Clear Rivers. Plain-language SOP
// derived from VOLUNTEER-DATA-AND-ACTIONS.md and the sites/results flows. Static content.

function H({ id, children }: { id: string; children: React.ReactNode }) {
  return <h2 id={id} className="scroll-mt-20 font-serif text-[22px] font-bold text-brand-navyDeep">{children}</h2>;
}

const TOC = [
  { href: "#sampling", label: "Taking a sample" },
  { href: "#site", label: "Adding a site" },
  { href: "#result", label: "Entering a result" },
  { href: "#import", label: "Importing a spreadsheet" },
  { href: "#approval", label: "Review & approval" },
];

export default async function RecordingHelpPage() {
  await requireProfile();
  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <p className="text-[12px] font-bold uppercase tracking-[.14em] text-brand-muted">
          <Link href="/help" className="hover:underline">Help &amp; guides</Link> / Recording data
        </p>
        <h1 className="font-serif text-[26px] font-bold text-brand-navyDeep">Recording data: sites, results &amp; sampling</h1>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          How to run a consistent sampling programme and get your results into Clear Rivers so they show on
          your river&rsquo;s public pages.
        </p>
        <nav className="flex flex-wrap gap-2 pt-1">
          {TOC.map((t) => (
            <a key={t.href} href={t.href} className="rounded-full border border-brand-line2 px-3 py-1 text-[13px] text-brand-navy hover:border-brand-navy">{t.label}</a>
          ))}
        </nav>
      </header>

      <section className="space-y-3">
        <H id="sampling">Taking a sample (the field protocol)</H>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          Consistency is what makes the data trustworthy. Agree one method as a group and have everyone follow it.
        </p>
        <ul className="max-w-[65ch] list-disc space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li><strong>Same kit, same way.</strong> Use the same test method across the group (lab/MCERTS or a rapid test such as Petrifilm) and don&rsquo;t mix them in one series without labelling which is which.</li>
          <li><strong>Same spots, on a rota.</strong> Focus on your priority sites — popular swim spots and repeat-offender overflows — and sample them on a regular rhythm (weekly is the usual baseline).</li>
          <li><strong>Record the conditions every time.</strong> Date, time, recent rainfall, and whether a nearby storm overflow was spilling. Conditions are what let you read the result.</li>
          <li><strong>Note the exact location.</strong> Grab the coordinates (or What3Words) the first time you use a site, so every sample sits in the same place on the map.</li>
          <li><strong>Photograph the outlet and site</strong> on a first sweep — an instant evidence library.</li>
        </ul>
        <p className="max-w-[65ch] text-[13.5px] leading-[1.6] text-brand-body">
          Aim to build a <strong>statistical picture of a specific, well-used site under different conditions</strong>,
          rather than one-off readings scattered around the catchment.
        </p>
      </section>

      <section className="space-y-3">
        <H id="site">Adding a sampling site</H>
        <ol className="max-w-[65ch] list-decimal space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li>Go to <Link href="/sites" className="text-brand-navy hover:underline">Sites</Link> and choose <strong>Add testing site</strong>.</li>
          <li>Give it a clear <strong>name</strong>, pick the <strong>parish</strong> and <strong>water body</strong> (both are scoped to your river), and set the <strong>location</strong> — use <em>Use my location</em> when you&rsquo;re standing there, or type the latitude/longitude.</li>
          <li>Set the <strong>type</strong> (bathing water or community site) and add any access notes, landowner / access contact, and a photo.</li>
          <li>Save. The site is now available to record results against.</li>
        </ol>
      </section>

      <section className="space-y-3">
        <H id="result">Entering a single result</H>
        <ol className="max-w-[65ch] list-decimal space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li>Go to <Link href="/results/new" className="text-brand-navy hover:underline">Record a sample</Link>.</li>
          <li>Pick the <strong>site</strong>, the <strong>test type</strong> and the <strong>date</strong>, and enter the <strong>value</strong>.</li>
          <li>Add the <strong>conditions</strong> (rainfall, whether an overflow was spilling) where you can — it makes the reading far more useful.</li>
          <li>Save. If your group requires approval, your result waits for a reviewer (see below) before it&rsquo;s public.</li>
        </ol>
      </section>

      <section className="space-y-3">
        <H id="import">Importing a spreadsheet</H>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          Already have a back-catalogue of results? Import them in one go rather than typing each.
        </p>
        <ol className="max-w-[65ch] list-decimal space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li>Go to <Link href="/results" className="text-brand-navy hover:underline">Results</Link> and choose <strong>Import</strong> (needs the <em>Data entry</em> task).</li>
          <li>Match your spreadsheet columns to Clear Rivers&rsquo; fields (site, date, test type, value, conditions). Save the mapping as a profile to reuse next time.</li>
          <li>Review the preview, then import. Imported rows follow the same approval rule as typed ones.</li>
        </ol>
      </section>

      <section className="space-y-3">
        <H id="approval">Review &amp; approval</H>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          New groups start with <strong>result approval on</strong>: a volunteer&rsquo;s results stay off the public
          pages until someone with the <strong>Sampling</strong> task approves them (your own results, if you hold
          Sampling, go straight through). Reviewers work through the queue on{" "}
          <Link href="/results/review" className="text-brand-navy hover:underline">Results to review</Link>. Turn
          approval off in Group settings once your team is confident.
        </p>
      </section>

      <section className="rounded-[10px] border border-brand-line2 bg-brand-surface p-5">
        <p className="text-[14px] leading-[1.6] text-brand-body">
          Back to <Link href="/help" className="text-brand-navy hover:underline">Help &amp; guides</Link> · or
          see your <Link href="/dashboard" className="text-brand-navy hover:underline">dashboard</Link> for what&rsquo;s
          waiting on your river.
        </p>
      </section>
    </div>
  );
}
