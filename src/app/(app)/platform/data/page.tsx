import { requireOwner } from "@/lib/auth";
import { AnglianUpload } from "@/components/AnglianUpload";
import { CompanyFileUpload } from "@/components/CompanyFileUpload";
import { COMPANY_FILES } from "@/lib/companyFiles";

// Owner page for company spill files that have to be loaded by hand (src/lib/anglian.ts).
export const dynamic = "force-dynamic";

export default async function PlatformDataPage() {
  await requireOwner();
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Data uploads</h1>
        <p className="text-sm text-gray-600">
          Company spill files that can&rsquo;t be fetched automatically. Each one fills the months after the Environment
          Agency&rsquo;s start/stop records end; when the EA&rsquo;s next release reaches those months, its records replace them.
        </p>
      </div>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Anglian Water: monthly EDM publication</h2>
        <p className="text-sm text-gray-600">
          Anglian publishes a spreadsheet of every spill a couple of weeks after each month ends. Download &ldquo;Storm Overflow
          Map &lt;month&gt;&rdquo; from{" "}
          <a href="https://www.anglianwater.co.uk/environment/storm-overflows/monthly-edm-publication" target="_blank" rel="noopener" className="underline">
            Anglian&rsquo;s monthly EDM publication page
          </a>{" "}
          and load it here, one file at a time. &ldquo;Check file&rdquo; shows what it holds without loading anything. Loading the same
          month again replaces it.
        </p>
        <AnglianUpload />
      </section>

      {Object.values(COMPANY_FILES).map((cfg) => (
        <section key={cfg.key} className="space-y-2">
          <h2 className="text-lg font-semibold">{cfg.company}: year-to-date spill file</h2>
          <p className="text-sm text-gray-600">
            {cfg.note} Download it from{" "}
            <a href={cfg.page} target="_blank" rel="noopener" className="underline">{cfg.company}&rsquo;s storm overflow page</a>{" "}
            and load it here. Your browser reads the file and sends only the spills after the EA&rsquo;s records end.
            Loading a newer copy replaces the previous one.
          </p>
          <CompanyFileUpload companyKey={cfg.key} />
        </section>
      ))}
    </div>
  );
}
