# Clear Rivers: rename and new domain

**Status:** stage 1 done 7 Dec 2026 (clearrivers.now live alongside riverhub.app); stage 2 in this PR · **Scope:** the national site (riverhub-national on Vercel, Supabase scmtmyoxylnjqzaoysek, branch `main`).

River Hub becomes **Clear Rivers**, served at **clearrivers.now**. riverhub.app stays registered and redirects there permanently, so existing links, share cards, invitations and search results keep working.

## What exists today

- **Name in the code:** about 420 mentions of "River Hub" in 245 files on `main`. Most are page copy, the header wordmark (`src/components/HeaderBar.tsx`), email templates (`src/lib/email.ts`, `APP = "River Hub"`), share images and docs. Two database functions on national also contain the name.
- **One page URL has the name in it:** `/r/<river>/explore/spills/why-river-hub` (plus its share image).
- **Contact address is broken.** The site shows `hello@riverhub.org` in 15 places. riverhub.org is registered at Amazon by someone else and has no mail server, so these emails go nowhere. The rename fixes this.
- **Domains:** riverhub.app and clearrivers.now both use Porkbun's nameservers. riverhub.app points at Vercel. clearrivers.now still has Porkbun's parking records.
- **Settings tied to the host:** Vercel env `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_NATIONAL_URL` and `NEXT_PUBLIC_UMAMI_DOMAINS`; the Supabase Site URL and redirect allow-list (set to riverhub.app on 4 Dec); the Umami website's domain; `RESEND_FROM` if branded email is switched on.
- **Not renamed:** the GitHub repo, the Vercel and Supabase project names, internal file and config names (`riverhub_*` design-handoff notes and so on). Nobody outside sees them, and renaming them breaks automation for no gain.

## Decisions for Rob

1. **Dart and Teign instances.** They show their group's name ("River Dart Data"), with River Hub only in the "why" pages and footers. I suggest renaming national now and doing `release-v1` afterwards in one small PR.
2. **Contact address.** I suggest `hello@clearrivers.now`, set up as a free Porkbun email forward to an inbox you choose.
3. **Wordmark.** The header is text set in Source Serif, so the new name works with no design work. A proper logo can follow.
4. **Name check.** Before announcing, a quick check that no UK river charity or campaign already trades as "Clear Rivers" (Companies House, Charity Commission, a web search). I can do this.

## Linking Porkbun so I can manage DNS

**Recommended: a Porkbun API key.**

1. In Porkbun, open **Domain Management**, then **Details** for clearrivers.now, and switch on **API Access**. Do the same for riverhub.app.
2. Go to **Account** → **API Access**, then create a key. Porkbun shows an API key (`pk1_…`) and a secret (`sk1_…`).
3. Put both in a file only you can read, without pasting them into chat:
   ```bash
   printf 'PORKBUN_API_KEY=pk1_...\nPORKBUN_SECRET_KEY=sk1_...\n' > ~/.config/porkbun.env && chmod 600 ~/.config/porkbun.env
   ```
4. I load that file in my shell commands and call `api.porkbun.com/api/json/v3/dns/…`. I never print the values. You can delete the key in Porkbun afterwards. Access applies only to the domains where you switched API Access on.

**Other options:**
- **Change the nameservers to Vercel.** This moves DNS for the domain out of Porkbun. Any Porkbun email forwarding would then need its MX and TXT records recreating at Vercel.
- **Add the records by hand.** There are about six records for the site and the email forward, so this is workable. It gets fiddlier once Resend's records are added.

## The records

The IP address and CNAME values are whatever Vercel shows when the domain is added. riverhub.app currently uses `216.150.1.1`.

| Host | Type | Value | Why |
|---|---|---|---|
| clearrivers.now | delete existing A/ALIAS | Porkbun parking | Clear the parking page. |
| clearrivers.now | A | Vercel IP | Site. |
| www | CNAME | Vercel CNAME | Redirects to the apex. |
| clearrivers.now | MX + TXT (SPF) | Porkbun forwarding | Forwards `hello@`. |
| send / resend._domainkey | MX, TXT | from Resend | Only if branded email is switched on. |

## Steps

**Stage 1. Domain live alongside (no visible change)**
1. Add `clearrivers.now` and `www.clearrivers.now` to the riverhub-national Vercel project.
2. Create the DNS records listed above. Lower the TTL to 300 seconds.
3. Check the site loads on clearrivers.now with a valid certificate. It still says River Hub at this point.
4. Supabase: add `https://clearrivers.now/**` to the redirect allow-list, keeping riverhub.app in the list.
5. Set up the `hello@clearrivers.now` email forward and send a test email to it.

**Stage 2. Rename PR (code)**
1. Add a single brand constant (`src/lib/brand.ts`: name, domain, contact address). Point the header, footer, metadata, email templates (`APP`), share images and contact links at it, in place of hardcoded strings.
2. Update the page copy that says "River Hub" in a sentence. This is a review job page by page, not a blind find-and-replace: phrases such as "River Hub's own readings" need a person to read them.
3. Rename the route `why-river-hub` to `why-clear-rivers`, with a 308 redirect from the old path in `next.config`.
4. Write a migration for the two national database functions that contain the name. It is applied only with your OK.
5. Update the importer user-agent strings (`river-hub-importer` → `clear-rivers-importer`) and the docs. These can go in a later PR.
6. Run the build, then check pages in a Vercel preview: header, emails (send an invitation to yourself), share images, the "why" page and its redirect.

**Stage 3. Cutover**
1. Merge the rename PR.
2. In Vercel, make clearrivers.now the primary domain and set riverhub.app (and www) to a **308 redirect to clearrivers.now**, keeping the path.
3. Change the Vercel env: `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_NATIONAL_URL` become `https://clearrivers.now`; add clearrivers.now to `NEXT_PUBLIC_UMAMI_DOMAINS`. Then redeploy (you start this, because of the passkey).
4. Supabase: change the Site URL to `https://clearrivers.now`. Change the sender name in the auth email settings to Clear Rivers.
5. Umami: rename the website to "Clear Rivers" and change its domain.
6. Change `NEXT_PUBLIC_NATIONAL_URL` on the Dart and Teign Vercel projects so their "all rivers" links go straight to the new domain.
7. Google Search Console and Bing Webmaster: add clearrivers.now, then use **Change of address** from riverhub.app.
8. Check that the firewall rules (GPTBot, bots on event pages) still apply. They match on user agent and path, not host, so no change is expected.

**Stage 4. Tell people**
- Data partners and contacts: WhatDoTheyKnow (Gareth), Dŵr Cymru, NRW, South West Water, the Rivers Trust contacts, Friends of the Dart, Friends of the River Teign.
- Social profiles and any printed material.
- Update `PHASE-1-CUTOVER-RUNBOOK.md` and the national onboarding docs to use the new domain.

## Rollback

Until Stage 3, nothing visible changes. After the cutover, rollback means swapping the primary domain back in Vercel and resetting the two env vars and the Supabase Site URL. Keep riverhub.app registered and redirecting for good.
