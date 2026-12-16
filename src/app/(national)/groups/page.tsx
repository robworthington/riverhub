import type { Metadata } from "next";
import Link from "next/link";
import { nationalCoverage } from "@/lib/national-data";
import { riversOf } from "@/lib/nation";

export async function generateMetadata(): Promise<Metadata> {
  const coverage = await nationalCoverage();
  return {
    title: "Bring Clear Rivers to your river",
    description: `How a local river group gets its catchment onto Clear Rivers — the open sewage and water-quality platform for rivers across ${coverage}.`,
  };
}

const mailto =
  "mailto:hello@friendsofthedart.org?subject=Clear%20Rivers%20—%20my%20river%20group&body=Our%20group%3A%0ARiver%3A%0AWater%20company%20(if%20known)%3A%0AWhat%20we%27d%20like%20to%20do%3A%0A";

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-navy font-plexmono text-sm font-bold text-white">{n}</span>
      <div className="space-y-1">
        <h3 className="font-serif text-[18px] font-bold text-brand-navyDeep">{title}</h3>
        <p className="text-[14px] leading-[1.6] text-brand-body">{children}</p>
      </div>
    </li>
  );
}

export default async function GroupsPage() {
  const coverage = await nationalCoverage();
  const auto = [
    "Sewage spills — hourly from the water company, plus the EA's annual returns",
    "Dry spills — flagged where there was little or no rain, when they are hardest to justify",
    "Rainfall & river flow — daily from EA gauges",
    "Sewage works & storm overflows — mapped, with their spill history",
    "Official water quality — EA sampling results and verdicts where they exist",
  ];
  const faqs: { q: string; a: string }[] = [
    { q: "Is it free?", a: "Using the platform is free to your group. Running and growing Clear Rivers has costs we fundraise for — some groups help by being named in funding bids or contributing." },
    { q: "Do we get our own site, or share one?", a: "One national site, with your own area and your own river page — not a separate website to maintain. You can also point a web address of your own at your river." },
    { q: "Our river isn't South West Water — can you still do it?", a: `Yes. Clear Rivers already covers several companies across ${coverage}; a new company needs a small one-off setup.` },
    { q: "Can we add our own testing data?", a: "Yes — and it stays yours. Your sites, results, photos and requests belong to your group; approved results show publicly on your river page." },
    { q: "Do we need technical skills?", a: "No. You work in your browser; we handle the data loading and the technical side." },
  ];
  return (
    <div className="space-y-12">
      <section className="max-w-[68ch] space-y-3">
        <p className="text-[12px] font-bold uppercase tracking-[.14em] text-brand-muted">For river groups</p>
        <h1 className="font-serif text-[30px] font-bold leading-[1.1] text-brand-navyDeep sm:text-[36px]">
          Bring Clear Rivers to your river
        </h1>
        <p className="text-[15px] leading-[1.6] text-brand-body">
          Clear Rivers brings together the open data about your river — sewage spills, rainfall, flow,
          sewage works and the official water-quality picture — on one public page, alongside your group&rsquo;s
          own testing. One national platform, your own area, maintained by local volunteers.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <a href={mailto} className="btn">Register your interest</a>
          <a href="/downloads/clear-rivers-info-pack.pdf" target="_blank" rel="noopener" className="btn-secondary">Download the info pack (PDF)</a>
          <Link href="/" className="btn-secondary">See rivers already on Clear Rivers</Link>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-[24px] font-bold text-brand-navyDeep">What you get, automatically</h2>
        <p className="max-w-[68ch] text-[14px] leading-[1.6] text-brand-body">
          The platform gathers all of this for your catchment with no effort from your group:
        </p>
        <ul className="grid gap-3 sm:grid-cols-2">
          {auto.map((a) => (
            <li key={a} className="rounded-[6px] border border-brand-line2 bg-white px-[18px] py-3 text-[14px] leading-[1.5] text-brand-body">{a}</li>
          ))}
        </ul>
        <p className="max-w-[68ch] text-[14px] leading-[1.6] text-brand-body">
          What it can&rsquo;t get on its own — your own water sampling, site photos and local knowledge, and
          the engagement that turns data into change — is where your group comes in.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-[24px] font-bold text-brand-navyDeep">How your group joins</h2>
        <ol className="max-w-[68ch] space-y-5">
          <Step n={1} title="Register your interest">
            Tell us your group and river. We&rsquo;ll confirm the water company and whether your river is ready
            to load, and send you a short cost and info pack.
          </Step>
          <Step n={2} title="We put your river on the platform">
            Our team loads and checks your river&rsquo;s data and makes the page live. For many rivers this is
            quick, because the data is organised by water company.
          </Step>
          <Step n={3} title="We set up your group and lead">
            We create your group and invite your lead. You accept by email, invite your members, choose your
            settings, and a Friends of the Dart contact runs a short onboarding call with you.
          </Step>
          <Step n={4} title="You start using it">
            Review your spills, add your sampling sites and results, build evidence dossiers, and take them to
            your parish councils, your MP and the regulator.
          </Step>
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-[24px] font-bold text-brand-navyDeep">Questions groups ask</h2>
        <dl className="max-w-[72ch] space-y-3">
          {faqs.map((f) => (
            <div key={f.q} className="rounded-[6px] border border-brand-line2 bg-white p-4">
              <dt className="font-semibold text-brand-navyDeep">{f.q}</dt>
              <dd className="mt-1 text-[14px] leading-[1.6] text-brand-body">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-[8px] border border-brand-line2 bg-brand-surface p-6">
        <h2 className="font-serif text-[22px] font-bold text-brand-navyDeep">Ready, or just curious?</h2>
        <p className="mt-1 max-w-[68ch] text-[14px] leading-[1.6] text-brand-body">
          Email us about your river and we&rsquo;ll take it from there — including a cost estimate and what we
          can fundraise together.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a href={mailto} className="btn">Register your interest</a>
          <a href="/downloads/clear-rivers-info-pack.pdf" target="_blank" rel="noopener" className="btn-secondary">Download the info pack (PDF)</a>
        </div>
      </section>
    </div>
  );
}
