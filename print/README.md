# Print-ready handouts

Source HTML for the printable onboarding handouts (A4, print-styled). Regenerate the PDFs with headless
Chrome:

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for f in clear-rivers-quick-start clear-rivers-roles-card; do
  "$CHROME" --headless --disable-gpu --no-pdf-header-footer \
    --print-to-pdf="$f.pdf" "file://$PWD/$f.html"
done
```

- `clear-rivers-quick-start.html` — the one-page quick start (from CLEAR-RIVERS-QUICK-START.md).
- `clear-rivers-roles-card.html` — the roles & tasks reference card.

The generated `.pdf`s are not committed; build them when you need fresh copies.
