# La Pino'z Outlet Review Audit - India

Static single-page public Google Maps review audit of La Pino'z Pizza outlets across India (`index.html` + `data/stores.json`). No build step, no backend, no API keys required — deployable to GitHub Pages as-is.

## Scope & Disclosure

- Uses only publicly visible Google Maps listings and written reviews as of the scrape date (`2026-12-22`).
- This is not a customer survey, contains no sales or order-volume data, and nothing in this repository describes company practice.
- Only outlets with **30+ written reviews** enter averages, comparisons, and rankings; thinner or unscraped outlets are isolated in a separate low-data table.

## Files

- `index.html` — Single-page dashboard (accent `#006630` sampled from `lapinozpizza.in`).
- `data/stores.json` — Traceable outlet, city, cohort, complaint-theme, and quoted-review dataset.
- `scripts/1-discover-outlets.mjs` — India-wide Google Places API (New) outlet discovery.
- `scripts/2-scrape-reviews.mjs` — Newest-first public Google Maps review scraper via Apify (`compass/google-maps-reviews-scraper`).
- `scripts/3-build-stores-json.mjs` — Deduplication, threshold filtering, metric derivation, and `data/stores.json` generation.

## Local Preview

```bash
python3 -m http.server 8080
# Open http://localhost:8080
```
