# Print-ready handouts

Source HTML for the printable onboarding handouts (A4, print-styled). The generated PDFs are **served from
the site** at `public/downloads/*.pdf` (so `/downloads/clear-rivers-*.pdf`) and are referenced from the
`/help` and `/groups` pages. Regenerate them (from the repo root) with headless Chrome:

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for f in clear-rivers-quick-start clear-rivers-roles-card clear-rivers-info-pack; do
  "$CHROME" --headless --disable-gpu --no-pdf-header-footer \
    --print-to-pdf="public/downloads/$f.pdf" "file://$PWD/print/$f.html"
done
```

- `clear-rivers-quick-start.html` — the one-page quick start (from CLEAR-RIVERS-QUICK-START.md).
- `clear-rivers-roles-card.html` — the roles & tasks reference card.
- `clear-rivers-info-pack.html` — the prospect-facing info pack (from CLEAR-RIVERS-INFO-PACK.md).

Commit the regenerated `public/downloads/*.pdf` so the site serves the current copies.
