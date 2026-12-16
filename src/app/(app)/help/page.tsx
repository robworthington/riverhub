import type { Metadata } from "next";
import Link from "next/link";
import { requireProfile } from "@/lib/auth";

export const metadata: Metadata = { title: "Help & guides — Clear Rivers" };

// Members' help hub. Plain-language guidance for a group's lead and members, mirroring the
// CLEAR-RIVERS-ONBOARDING-GUIDE.md / quick-start docs. Static content, so no data reads beyond the
// auth guard that every members page runs.

const TASKS: { task: string; does: string }[] = [
  { task: "Sampling", does: "Manage your sampling sites and test types; approve or correct results." },
  { task: "Data entry", does: "Enter results and run spreadsheet imports." },
  { task: "Requests", does: "Publish and manage FOI/EIR information requests." },
  { task: "Regulatory", does: "Edit overflow, asset and permit details; link WINEP measures." },
  { task: "Photos", does: "Approve river photos and public photo reports." },
  { task: "Comms", does: "Edit your group's public profile, donate link and share cards." },
  { task: "Membership", does: "Invite people and manage roles and tasks." },
  { task: "Settings", does: "Group settings, result approval, and data sync." },
];

const FAQS: { q: string; a: string }[] = [
  { q: "Where does the spill data come from, and is it current?", a: "Hourly from the water company's live feed, plus the Environment Agency's annual returns — as current as the company publishes." },
  { q: "What is a “dry spill”?", a: "A spill when there was little or no rain on the day or the days before — the hardest kind for a company to justify, so the most useful for advocacy." },
  { q: "Who owns our testing data?", a: "Your group. Your sites, results, photos and requests belong to you; approved results show publicly on your river page, and you keep them if you ever leave." },
  { q: "Who approves what we publish?", a: "Your own group, through the result-approval setting. It is on by default for new groups — keep it on while your team finds its feet." },
  { q: "How much time does it take?", a: "As much as you want. A weekly dry-spill glance and the occasional dossier is plenty to start; the sampling rota is the main ongoing commitment." },
  { q: "Can we have our own web address and branding?", a: "Yes — set your name, logo and donate link in Group settings, and we can point an address of your own (e.g. clearrivers.yourgroup.org) at your river." },
];

const GLOSSARY: { term: string; def: string }[] = [
  { term: "EDM", def: "Event Duration Monitoring — the sensors that record storm-overflow spills." },
  { term: "Dry spill", def: "A spill in little or no rain (see the FAQ)." },
  { term: "EIR / FOI", def: "Environmental Information Regulations / Freedom of Information requests to obtain data (e.g. permits, capacity) from a water company or the EA." },
  { term: "WINEP", def: "The water companies' environment improvement programme — the planned works." },
  { term: "MST", def: "Microbial Source Tracking — lab testing that identifies whether contamination is human or animal." },
  { term: "Bathing-water designation", def: "Official status for a swim spot that forces monitoring and improvement." },
  { term: "Repeat offender", def: "An overflow that dry-spills across multiple years." },
];

const TOC = [
  { href: "#start", label: "Getting started" },
  { href: "#team", label: "Your team: roles & tasks" },
  { href: "#data", label: "Your data" },
  { href: "#faq", label: "FAQ" },
  { href: "#glossary", label: "Glossary" },
];

function H({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-20 font-serif text-[22px] font-bold text-brand-navyDeep">
      {children}
    </h2>
  );
}

export default async function HelpPage() {
  await requireProfile();
  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="font-serif text-[26px] font-bold text-brand-navyDeep">Help &amp; guides</h1>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          Everything you need to get your group going on Clear Rivers. New here? Start at the top; or jump to
          a section.
        </p>
        <nav className="flex flex-wrap gap-2 pt-1">
          {TOC.map((t) => (
            <a key={t.href} href={t.href} className="rounded-full border border-brand-line2 px-3 py-1 text-[13px] text-brand-navy hover:border-brand-navy">
              {t.label}
            </a>
          ))}
        </nav>
      </header>

      <section className="rounded-[10px] border border-brand-line2 bg-brand-surface p-4">
        <h2 className="font-serif text-[16px] font-bold text-brand-navyDeep">Printable handouts (PDF)</h2>
        <p className="mt-0.5 text-[13.5px] text-brand-body">Print or hand these out at onboarding sessions.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <a href="/downloads/clear-rivers-quick-start.pdf" target="_blank" rel="noopener" className="btn-secondary">Quick start (1 page)</a>
          <a href="/downloads/clear-rivers-roles-card.pdf" target="_blank" rel="noopener" className="btn-secondary">Roles &amp; tasks card</a>
        </div>
      </section>

      <section className="space-y-3">
        <H id="start">Getting started</H>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          Clear Rivers already gathers your river's sewage spills, rainfall, flow, sewage works and the
          official water-quality picture automatically. Your group adds its own testing, photos, local
          knowledge and the engagement that turns data into change.
        </p>
        <ol className="max-w-[65ch] list-decimal space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li><strong>Take the dashboard tour</strong> on your onboarding call.</li>
          <li><strong>Do a dry-spill review</strong> — find your repeat offenders (overflows that spill in dry weather, year after year). These are your strongest cases.</li>
          <li><strong>Add a test site and enter a result</strong> so you&rsquo;ve been round the loop once.</li>
          <li><strong>Look at your public river page</strong> as everyone else sees it.</li>
        </ol>
        <div className="flex flex-wrap gap-2 pt-1">
          <Link href="/sites" className="btn-secondary">Your sites</Link>
          <Link href="/results/new" className="btn-secondary">Record a result</Link>
          <Link href="/dashboard" className="btn-secondary">Your dashboard</Link>
        </div>
        <p className="max-w-[65ch] text-[14px] leading-[1.6] text-brand-body">
          Step-by-step: <Link href="/help/recording" className="font-semibold text-brand-navy hover:underline">Recording data — sites, results &amp; sampling &rarr;</Link>
        </p>
      </section>

      <section className="space-y-3">
        <H id="team">Your team: roles &amp; tasks</H>
        <p className="max-w-[65ch] text-[14.5px] leading-[1.6] text-brand-body">
          Everyone in your group has one <strong>base role</strong> (Lead, Coordinator, Volunteer or Viewer),
          and the lead switches on individual <strong>tasks</strong> for each person. A lead has every task.
          Give most active members <strong>Sampling + Data entry</strong> to start.
        </p>
        <div className="overflow-hidden rounded-[10px] border border-brand-line2">
          <table className="min-w-full divide-y divide-brand-line2 text-[14px]">
            <thead className="bg-brand-surface text-left text-[12px] uppercase tracking-wide text-brand-label">
              <tr><th className="px-4 py-2">Task</th><th className="px-4 py-2">Lets them</th></tr>
            </thead>
            <tbody className="divide-y divide-brand-line3">
              {TASKS.map((t) => (
                <tr key={t.task}>
                  <td className="whitespace-nowrap px-4 py-2 font-semibold text-brand-navyDeep">{t.task}</td>
                  <td className="px-4 py-2 text-brand-body">{t.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="max-w-[65ch] text-[14px] leading-[1.6] text-brand-body">
          <strong>One setting to decide: result approval.</strong> You can require that a volunteer&rsquo;s
          results are checked by someone with the Sampling task before they appear publicly. It&rsquo;s on by
          default for new groups — keep it on while your team finds its feet.
        </p>
      </section>

      <section className="space-y-3">
        <H id="data">Your data</H>
        <ul className="max-w-[65ch] list-disc space-y-2 pl-5 text-[14.5px] leading-[1.6] text-brand-body">
          <li><strong>River data</strong> (spills, rainfall, flow, official water quality) is loaded by the platform and is the same for everyone — your group can&rsquo;t accidentally change what others see.</li>
          <li><strong>Your group&rsquo;s work</strong> — test sites, results, photos and information requests — belongs to your group. You control it, and approved results are public on your river page.</li>
          <li><strong>If your group ever leaves</strong> a river, your results stay there, still credited to your group and public; your members simply lose editing access. Nothing is lost.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <H id="faq">FAQ</H>
        <dl className="max-w-[70ch] space-y-3">
          {FAQS.map((f) => (
            <div key={f.q} className="rounded-[10px] border border-brand-line2 bg-white p-4">
              <dt className="font-semibold text-brand-navyDeep">{f.q}</dt>
              <dd className="mt-1 text-[14px] leading-[1.6] text-brand-body">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="space-y-3">
        <H id="glossary">Glossary</H>
        <dl className="max-w-[70ch] space-y-2">
          {GLOSSARY.map((g) => (
            <div key={g.term} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
              <dt className="shrink-0 font-semibold text-brand-navyDeep sm:w-48">{g.term}</dt>
              <dd className="text-[14px] leading-[1.6] text-brand-body">{g.def}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-[10px] border border-brand-line2 bg-brand-surface p-5">
        <h2 className="font-serif text-[18px] font-bold text-brand-navyDeep">Still stuck?</h2>
        <p className="mt-1 max-w-[65ch] text-[14px] leading-[1.6] text-brand-body">
          Your Friends of the Dart contact is your first port of call for anything in the platform, and runs
          monthly office hours for all groups. New to Clear Rivers and thinking of joining?{" "}
          <Link href="/groups" className="text-brand-navy hover:underline">See how your group can join &rarr;</Link>
        </p>
      </section>
    </div>
  );
}
