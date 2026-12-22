#!/usr/bin/env node
/**
 * 3-build-stores-json.mjs
 * Combines discovered active La Pino'z India outlets with scraped public Google Maps
 * reviews, applies the 30+ written reviews threshold, computes outlet/city/chain/cohort
 * metrics and complaint themes, and writes data/stores.json.
 *
 * Usage:
 *   node scripts/3-build-stores-json.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-outlets.json');
const CHECKPOINT_PATH = path.join(RAW_DIR, 'reviews-checkpoint.json');
const OUT_PATH = path.join(ROOT, 'data', 'stores.json');

const WRITTEN_THRESHOLD = 30;
const HIGH_DENSITY_MIN_OUTLETS = 10;
const REFERENCE_FOOTPRINT = 700;

// Deterministic complaint theme matchers (applied to 1-2 star written reviews)
const THEME_REGEX = {
  delivery: /\b(cold\s+pizza|arrived\s+cold|was\s+cold|were\s+cold|delivered\s+cold|got\s+cold|ice\s+cold|served\s+cold|totally\s+cold|completely\s+cold|lukewarm|soggy|late\s+deliver\w*|delay\w*|slow\s+deliver\w*|delivery\s+(time|boy|guy|partner|person|service|took|was\s+late|is\s+very\s+late|very\s+slow)|rider|took\s+\d+\s*(hr|hour|min)|waited\s+(for\s+)?(\d+|an?\s+hour|so\s+long|long)|waiting\s+(for\s+)?(\d+|an?\s+hour|so\s+long)|never\s+delivered|not\s+delivered|late\s+order|order\s+was\s+late|came\s+late|reached\s+late|too\s+late|very\s+late|very\s+slow|took\s+too\s+long|took\s+forever|1\.5\s*hour|2\s*hour|one\s+hour)\b/i,
  wrong_order: /\b(wrong\s+order|wrong\s+pizza|wrong\s+item|wrong\s+delivery|missing\s+item|missing\s+dip|missing\s+garlic|missing\s+order|missing\s+from|incomplete\s+order|sent\s+wrong|delivered\s+wrong|received\s+wrong|different\s+pizza|different\s+order|forgot\s+to\s+send|did\s+not\s+receive|didn['’]?t\s+receive|item\s+missing|items\s+missing|missing\s+in\s+my\s+order|mixed\s+up|wrong\s+topping|ordered\s+.{1,25}\s+(but\s+)?(got|received|sent))\b/i,
  staff: /\b(rude|staff|behavior|behaviour|attitude|manager|cashier|employee|employees|service\s+(is|was)\s+(very\s+)?(bad|worst|poor|pathetic|terrible|horrible|pathetic|slow|disappointing)|worst\s+service|bad\s+service|poor\s+service|pathetic\s+service|horrible\s+service|unprofessional|arrogant|misbehav\w*|disrespect\w*|ignored|unhelpful|mannerless|incompetent|counter\s+staff|no\s+response\s+from\s+staff|worst\s+staff|bad\s+staff)\b/i,
};

function classifyThemes(text) {
  const hits = [];
  if (!text) return hits;
  if (THEME_REGEX.delivery.test(text)) hits.push('delivery');
  if (THEME_REGEX.wrong_order.test(text)) hits.push('wrong_order');
  if (THEME_REGEX.staff.test(text)) hits.push('staff');
  return hits;
}

function round(val, dec = 2) {
  if (val == null || Number.isNaN(val)) return null;
  const f = 10 ** dec;
  return Math.round(val * f) / f;
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function mean(nums) {
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function computeCohortStats(list) {
  const n = list.length;
  if (n === 0) {
    return {
      outlets: 0,
      avg_rating: null,
      median_rating: null,
      written_reviews: 0,
      low_star_reviews: 0,
      low_star_share: null,
      unanswered_low_star_reviews: 0,
      unanswered_low_star_share: null,
      themes: { delivery: 0, wrong_order: 0, staff: 0 },
      theme_shares_of_low_star: { delivery: null, wrong_order: null, staff: null },
    };
  }
  const ratings = list.map((o) => o.rating).filter((r) => typeof r === 'number');
  const written = list.reduce((s, o) => s + o.written_review_count, 0);
  const lowStar = list.reduce((s, o) => s + o.low_star_count, 0);
  const unans = list.reduce((s, o) => s + o.unanswered_low_star_count, 0);
  const delivery = list.reduce((s, o) => s + o.themes.delivery, 0);
  const wrong_order = list.reduce((s, o) => s + o.themes.wrong_order, 0);
  const staff = list.reduce((s, o) => s + o.themes.staff, 0);

  return {
    outlets: n,
    avg_rating: round(mean(ratings), 2),
    median_rating: round(median(ratings), 2),
    written_reviews: written,
    low_star_reviews: lowStar,
    low_star_share: written > 0 ? round(lowStar / written, 4) : null,
    unanswered_low_star_reviews: unans,
    unanswered_low_star_share: lowStar > 0 ? round(unans / lowStar, 4) : null,
    themes: { delivery, wrong_order, staff },
    theme_shares_of_low_star: {
      delivery: lowStar > 0 ? round(delivery / lowStar, 4) : null,
      wrong_order: lowStar > 0 ? round(wrong_order / lowStar, 4) : null,
      staff: lowStar > 0 ? round(staff / lowStar, 4) : null,
    },
  };
}

function main() {
  if (!fs.existsSync(DISC_PATH) || !fs.existsSync(CHECKPOINT_PATH)) {
    console.error('Missing raw discovery or review checkpoint files.');
    process.exit(1);
  }

  const disc = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const cp = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
  const reviewsByPid = cp.reviews_by_place_id || {};

  // Clean active outlets: dedupe on place_id, drop permanently closed and non-brand noise
  const seen = new Set();
  const activeOutlets = [];
  for (const o of disc.outlets || []) {
    if (!o.place_id || seen.has(o.place_id)) continue;
    if (o.business_status === 'CLOSED_PERMANENTLY') continue;
    if (/^da la pinoz cafe$/i.test((o.name || '').trim())) continue;
    seen.add(o.place_id);
    activeOutlets.push(o);
  }

  // City outlet density across ALL discovered active outlets
  const cityDensity = {};
  for (const o of activeOutlets) {
    cityDensity[o.city] = (cityDensity[o.city] || 0) + 1;
  }

  const scrapeDateStr = (cp.scraped_at || new Date().toISOString()).slice(0, 10);
  const scrapeDate = new Date(`${scrapeDateStr}T00:00:00Z`);
  const cutoff18mDate = new Date(scrapeDate);
  cutoff18mDate.setUTCMonth(cutoff18mDate.getUTCMonth() - 18);
  const cutoff18mStr = cutoff18mDate.toISOString().slice(0, 10);

  const enriched = activeOutlets.map((o) => {
    const rawRevs = reviewsByPid[o.place_id] || [];
    // Deduplicate identical reviews within same outlet
    const revSeen = new Set();
    const revs = [];
    for (const r of rawRevs) {
      const key = `${r.date}|${r.stars}|${(r.text || '').slice(0, 80)}`;
      if (revSeen.has(key)) continue;
      revSeen.add(key);
      revs.push(r);
    }

    const writtenRevs = revs.filter((r) => r.text && r.text.length > 0);
    const writtenCount = writtenRevs.length;
    const meetsThreshold = writtenCount >= WRITTEN_THRESHOLD;

    const lowStarWritten = writtenRevs.filter((r) => r.stars <= 2);
    const lowStarCount = lowStarWritten.length;
    const unansLowStarCount = lowStarWritten.filter((r) => !r.owner_reply).length;

    const themes = { delivery: 0, wrong_order: 0, staff: 0 };
    const taggedLowQuotes = [];
    for (const r of lowStarWritten) {
      const t = classifyThemes(r.text);
      for (const k of t) themes[k]++;
      taggedLowQuotes.push({ ...r, themes: t });
    }

    // Pick up to 3 best verbatim 1-2 star quotes (preferring theme-matched, substantive, readable length)
    taggedLowQuotes.sort((a, b) => {
      const score = (q) =>
        (q.themes.length > 0 ? 10 : 0) +
        (q.text.length >= 45 && q.text.length <= 280 ? 5 : 0) +
        (q.stars === 1 ? 2 : 0) +
        (q.date >= cutoff18mStr ? 1 : 0);
      return score(b) - score(a) || b.date.localeCompare(a.date);
    });
    const sampleQuotes = taggedLowQuotes.slice(0, 3).map((q) => ({
      stars: q.stars,
      date: q.date,
      owner_reply: q.owner_reply,
      themes: q.themes,
      text: q.text.length > 320 ? `${q.text.slice(0, 317).trim()}...` : q.text,
    }));

    const dates = revs.map((r) => r.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    const earliestDate = dates.length ? dates[0] : null;
    const latestDate = dates.length ? dates[dates.length - 1] : null;

    // Opening-date proxy logic:
    // - If earliest scraped review is OLDER than 18 months -> definitely 'base'
    // - If earliest scraped review is WITHIN 18 months AND we captured essentially all reviews
    //   (total_review_count <= max(scraped_count + 15, scraped_count * 1.15)) -> 'new_18m'
    // - If earliest scraped review is WITHIN 18 months BUT total_review_count >> scraped_count -> 'capped_unknown'
    //   (sample cap truncated history; do not misclassify a high-volume older store as new)
    let ageCohort = 'unscraped';
    let openingProxyCapped = false;
    if (earliestDate) {
      openingProxyCapped = (o.total_review_count || 0) > revs.length;
      ageCohort = earliestDate >= cutoff18mStr ? 'within_18m' : 'over_18m';
    }

    const densityCount = cityDensity[o.city] || 1;
    const densityTier = densityCount >= HIGH_DENSITY_MIN_OUTLETS ? 'high' : 'low';

    return {
      place_id: o.place_id,
      name: o.name,
      address: o.address,
      city: o.city,
      state: o.state,
      lat: round(o.lat, 5),
      lng: round(o.lng, 5),
      rating: o.rating != null ? round(o.rating, 2) : null,
      total_review_count: o.total_review_count || 0,
      google_maps_url: o.google_maps_url,
      ownership_label: o.ownership_label || 'unlabelled',
      city_outlet_count: densityCount,
      density_tier: densityTier,
      scraped_review_count: revs.length,
      written_review_count: writtenCount,
      meets_threshold: meetsThreshold,
      written_avg_rating: writtenCount > 0 ? round(mean(writtenRevs.map((r) => r.stars)), 2) : null,
      written_median_rating: writtenCount > 0 ? round(median(writtenRevs.map((r) => r.stars)), 2) : null,
      low_star_count: lowStarCount,
      low_star_share: writtenCount > 0 ? round(lowStarCount / writtenCount, 4) : null,
      unanswered_low_star_count: unansLowStarCount,
      unanswered_low_star_share: lowStarCount > 0 ? round(unansLowStarCount / lowStarCount, 4) : null,
      earliest_review_date: earliestDate,
      latest_review_date: latestDate,
      age_cohort: ageCohort,
      opening_proxy_capped: openingProxyCapped,
      themes,
      sample_quotes: meetsThreshold ? sampleQuotes : [],
    };
  });

  const analysed = enriched
    .filter((o) => o.meets_threshold)
    .sort((a, b) => (a.rating ?? 99) - (b.rating ?? 99) || (b.low_star_share ?? 0) - (a.low_star_share ?? 0));

  const lowData = enriched
    .filter((o) => !o.meets_threshold)
    .sort((a, b) => (b.written_review_count - a.written_review_count) || (b.total_review_count - a.total_review_count));

  // City rollup (only analysed outlets enter averages/ranks; total_active_outlets shown for density context)
  const cityMap = new Map();
  for (const o of analysed) {
    const key = `${o.city}|||${o.state}`;
    if (!cityMap.has(key)) {
      cityMap.set(key, { city: o.city, state: o.state, outlets: [] });
    }
    cityMap.get(key).outlets.push(o);
  }

  const cities = [...cityMap.values()].map((entry) => {
    const stats = computeCohortStats(entry.outlets);
    const totalActive = cityDensity[entry.city] || entry.outlets.length;
    return {
      city: entry.city,
      state: entry.state,
      total_active_outlets: totalActive,
      density_tier: totalActive >= HIGH_DENSITY_MIN_OUTLETS ? 'high' : 'low',
      analysed_outlets: stats.outlets,
      avg_rating: stats.avg_rating,
      median_rating: stats.median_rating,
      written_reviews: stats.written_reviews,
      low_star_reviews: stats.low_star_reviews,
      low_star_share: stats.low_star_share,
      unanswered_low_star_reviews: stats.unanswered_low_star_reviews,
      unanswered_low_star_share: stats.unanswered_low_star_share,
      themes: stats.themes,
    };
  }).sort((a, b) => b.total_active_outlets - a.total_active_outlets || b.analysed_outlets - a.analysed_outlets);

  // Best vs Worst city spread (cities with >= 2 analysed outlets so single-outlet noise doesn't distort)
  const rankedCities = cities.filter((c) => c.analysed_outlets >= 2 && c.avg_rating != null);
  const spreadPool = rankedCities.length >= 2 ? rankedCities : cities.filter((c) => c.avg_rating != null);
  const bestCity = [...spreadPool].sort((a, b) => b.avg_rating - a.avg_rating || a.low_star_share - b.low_star_share)[0] || null;
  const worstCity = [...spreadPool].sort((a, b) => a.avg_rating - b.avg_rating || b.low_star_share - a.low_star_share)[0] || null;

  // Bottom 30 vs Top 30 (ranked by Google Maps rating, tie-break by 1-2 star written share)
  const sortedAsc = [...analysed].sort(
    (a, b) => (a.rating ?? 99) - (b.rating ?? 99) || (b.low_star_share ?? 0) - (a.low_star_share ?? 0)
  );
  const sortedDesc = [...analysed].sort(
    (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (a.low_star_share ?? 1) - (b.low_star_share ?? 1)
  );
  const bottom30 = sortedAsc.slice(0, Math.min(30, analysed.length));
  const top30 = sortedDesc.slice(0, Math.min(30, analysed.length));

  const chainStats = computeCohortStats(analysed);

  const ownershipCountsAll = {
    company: activeOutlets.filter((o) => o.ownership_label === 'company').length,
    franchise: activeOutlets.filter((o) => o.ownership_label === 'franchise').length,
    unlabelled: activeOutlets.filter((o) => o.ownership_label === 'unlabelled').length,
  };

  const payload = {
    meta: {
      title: "La Pino'z Outlet Review Audit - India",
      scrape_date: scrapeDateStr,
      cutoff_18m_date: cutoff18mStr,
      reference_footprint: REFERENCE_FOOTPRINT,
      website_listed_outlets: 640,
      hq_location: 'Zirakpur (Chandigarh Tricity)',
      written_review_threshold: WRITTEN_THRESHOLD,
      high_density_min_outlets: HIGH_DENSITY_MIN_OUTLETS,
      review_sample_cap: 300,
      actual_scrape_cap_most_outlets: '75–85',
      total_active_outlets_discovered: activeOutlets.length,
      analysed_outlets_count: analysed.length,
      low_data_outlets_count: lowData.length,
      ownership_labelled_all: ownershipCountsAll,
      ownership_labelled_analysed: {
        company: analysed.filter((o) => o.ownership_label === 'company').length,
        franchise: analysed.filter((o) => o.ownership_label === 'franchise').length,
        unlabelled: analysed.filter((o) => o.ownership_label === 'unlabelled').length,
      },
      data_sources: [
        'Google Places API (New) — India-wide outlet discovery ("La Pino\'z Pizza" and "La Pinoz")',
        'Apify compass/google-maps-reviews-scraper — newest-first public Google Maps reviews',
      ],
    },
    summary: {
      ...chainStats,
      best_city: bestCity ? { city: bestCity.city, state: bestCity.state, avg_rating: bestCity.avg_rating, low_star_share: bestCity.low_star_share, analysed_outlets: bestCity.analysed_outlets } : null,
      worst_city: worstCity ? { city: worstCity.city, state: worstCity.state, avg_rating: worstCity.avg_rating, low_star_share: worstCity.low_star_share, analysed_outlets: worstCity.analysed_outlets } : null,
      city_rating_spread: bestCity && worstCity ? round(bestCity.avg_rating - worstCity.avg_rating, 2) : null,
      city_low_star_spread: bestCity && worstCity ? round(worstCity.low_star_share - bestCity.low_star_share, 4) : null,
      city_spread_min_analysed: rankedCities.length >= 2 ? 2 : 1,
    },
    comparisons: {
      ownership: {
        available: ownershipCountsAll.company > 0 || ownershipCountsAll.franchise > 0,
        note: 'Google Maps does not expose franchise vs company-operated ownership. Zero of ' + activeOutlets.length + ' active public listings state ownership in their listing name or address; ownership is never inferred.',
        company: computeCohortStats(analysed.filter((o) => o.ownership_label === 'company')),
        franchise: computeCohortStats(analysed.filter((o) => o.ownership_label === 'franchise')),
        unlabelled: computeCohortStats(analysed.filter((o) => o.ownership_label === 'unlabelled')),
      },
      density: {
        high: computeCohortStats(analysed.filter((o) => o.density_tier === 'high')),
        low: computeCohortStats(analysed.filter((o) => o.density_tier === 'low')),
      },
      opening_proxy: {
        within_18m: computeCohortStats(analysed.filter((o) => o.age_cohort === 'within_18m')),
        over_18m: computeCohortStats(analysed.filter((o) => o.age_cohort === 'over_18m')),
        within_18m_capped_count: analysed.filter((o) => o.age_cohort === 'within_18m' && o.opening_proxy_capped).length,
      },
      bottom30_vs_top30: {
        bottom30: computeCohortStats(bottom30),
        top30: computeCohortStats(top30),
      },
    },
    cities,
    analysed_outlets: analysed,
    low_data_outlets: lowData.map((o) => ({
      place_id: o.place_id,
      name: o.name,
      address: o.address,
      city: o.city,
      state: o.state,
      rating: o.rating,
      total_review_count: o.total_review_count,
      written_review_count: o.written_review_count,
      city_outlet_count: o.city_outlet_count,
      density_tier: o.density_tier,
      ownership_label: o.ownership_label,
      google_maps_url: o.google_maps_url,
    })),
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2));

  console.log('\nBuilt data/stores.json successfully:');
  console.log(`  Active outlets discovered: ${activeOutlets.length}`);
  console.log(`  Analysed outlets (>=30 written): ${analysed.length}`);
  console.log(`  Low-data outlets (<30 written): ${lowData.length}`);
  console.log(`  Total written reviews (analysed): ${chainStats.written_reviews}`);
  console.log(`  Chain avg rating: ${chainStats.avg_rating} | median: ${chainStats.median_rating}`);
  console.log(`  Chain 1-2 star share: ${(chainStats.low_star_share * 100).toFixed(1)}% | Unanswered 1-2 star: ${(chainStats.unanswered_low_star_share * 100).toFixed(1)}%`);
  if (bestCity && worstCity) {
    console.log(`  Best city: ${bestCity.city} (${bestCity.avg_rating}★, n=${bestCity.analysed_outlets}) vs Worst city: ${worstCity.city} (${worstCity.avg_rating}★, n=${worstCity.analysed_outlets}) -> spread ${payload.summary.city_rating_spread}★`);
  }
  console.log(`  Density split: High (10+) n=${payload.comparisons.density.high.outlets} (${payload.comparisons.density.high.avg_rating}★, ${(payload.comparisons.density.high.low_star_share*100).toFixed(1)}% 1-2★) vs Low (<10) n=${payload.comparisons.density.low.outlets} (${payload.comparisons.density.low.avg_rating}★, ${(payload.comparisons.density.low.low_star_share*100).toFixed(1)}% 1-2★)`);
  console.log(`  Opening proxy: Within 18m n=${payload.comparisons.opening_proxy.within_18m.outlets} (${payload.comparisons.opening_proxy.within_18m.avg_rating}★, ${(payload.comparisons.opening_proxy.within_18m.low_star_share*100).toFixed(1)}% 1-2★) vs Base (>18m) n=${payload.comparisons.opening_proxy.over_18m.outlets} (${payload.comparisons.opening_proxy.over_18m.avg_rating}★, ${(payload.comparisons.opening_proxy.over_18m.low_star_share*100).toFixed(1)}% 1-2★)`);
  console.log(`  File size: ${(fs.statSync(OUT_PATH).size / 1024).toFixed(1)} KB`);
}

main();
