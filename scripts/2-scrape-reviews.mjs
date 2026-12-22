#!/usr/bin/env node
/**
 * 2-scrape-reviews.mjs
 * Scrapes newest-first public Google Maps reviews via Apify's
 * compass~google-maps-reviews-scraper across a stratified national set of
 * La Pino'z Pizza outlets (covering all 14 high-density cities, 25+ low-density
 * cities, HQ Zirakpur/Chandigarh tricity, lowest-rated outlets, highest-rated
 * outlets, and lower-count outlets for the 18-month opening proxy).
 *
 * Resumes from data/raw/reviews-checkpoint.json and uses only Apify tokens
 * that support public Actors and have remaining balance >= $0.15.
 *
 * Usage:
 *   node --env-file=.env scripts/2-scrape-reviews.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-outlets.json');
const CHECKPOINT_PATH = path.join(RAW_DIR, 'reviews-checkpoint.json');

const MAX_REVIEWS = Number(process.env.APIFY_MAX_REVIEWS || 75);
const CHUNK_SIZE = Number(process.env.APIFY_CHUNK_SIZE || 10);
const TARGET_OUTLETS = Number(process.env.TARGET_NEW_OUTLETS || 120);
const MIN_BUDGET_USD = 0.12;

function getApifyTokens() {
  const raw = [process.env.APIFY_NEW_TOKENS, process.env.APIFY_FRESH_TOKEN, process.env.APIFY_TOKEN, process.env.APIFY_TOKENS]
    .filter(Boolean)
    .join(',');
  return [...new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
  )];
}

async function getTokenInfo(token) {
  try {
    const [lr, ur] = await Promise.all([
      fetch(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) }),
      fetch(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) }),
    ]);
    if (!lr.ok) return { rem: 0, plan: 'ERR' };
    const ld = await lr.json();
    const ud = ur.ok ? await ur.json() : {};
    const plan = ud.data?.plan?.id || 'UNKNOWN';
    const max = ld.data?.limits?.maxMonthlyUsageUsd ?? 0;
    const used = ld.data?.current?.monthlyUsageUsd ?? 0;
    // Skip CUSTOM plan tokens that block public actors
    if (plan === 'CUSTOM') return { rem: 0, plan };
    return { rem: Math.max(0, max - used), plan };
  } catch {
    return { rem: 0, plan: 'ERR' };
  }
}

function selectStratifiedOutlets(outlets, alreadyDoneSet, limit) {
  // Filter to genuine La Pino'z outlets with >= 70 total reviews (so 85-review scrape reliably yields 30+ written)
  const eligible = outlets.filter(
    (o) =>
      !alreadyDoneSet.has(o.place_id) &&
      !/^da la pinoz cafe$/i.test(o.name.trim()) &&
      (o.total_review_count || 0) >= 70
  );

  // Compute city counts across all active outlets
  const cityCounts = {};
  for (const o of outlets) cityCounts[o.city] = (cityCounts[o.city] || 0) + 1;

  const picked = [];
  const pickedIds = new Set();
  const add = (o) => {
    if (!o || pickedIds.has(o.place_id) || picked.length >= limit) return;
    pickedIds.add(o.place_id);
    picked.push(o);
  };

  // 1. HQ Tricity (Zirakpur, Chandigarh, Mohali, Panchkula)
  for (const o of eligible.filter((x) => ['Zirakpur', 'Chandigarh', 'Mohali', 'Panchkula'].includes(x.city)).slice(0, 6)) {
    add(o);
  }

  // 2. Lowest-rated outlets nationally (rating <= 3.8) so Bottom 30 is genuinely anchored
  const lowestRated = [...eligible]
    .filter((o) => o.rating != null && o.rating <= 3.9 && o.total_review_count >= 90)
    .sort((a, b) => a.rating - b.rating || b.total_review_count - a.total_review_count);
  for (const o of lowestRated.slice(0, 22)) add(o);

  // 3. Highest-rated outlets nationally (rating >= 4.4) so Top 30 is genuinely anchored
  const highestRated = [...eligible]
    .filter((o) => o.rating != null && o.rating >= 4.4 && o.total_review_count >= 90)
    .sort((a, b) => b.rating - a.rating || b.total_review_count - a.total_review_count);
  for (const o of highestRated.slice(0, 14)) add(o);

  // 4. Newer-outlet proxy candidates (75–180 total reviews, where 85-review scrape reaches earliest review!)
  const newCandidates = [...eligible]
    .filter((o) => o.total_review_count >= 75 && o.total_review_count <= 180)
    .sort((a, b) => a.total_review_count - b.total_review_count);
  for (const o of newCandidates.slice(0, 14)) add(o);

  // 5. Ensure every high-density city (10+ outlets) has at least 2-3 outlets represented
  const highDensityCities = Object.entries(cityCounts)
    .filter(([, c]) => c >= 10)
    .map(([city]) => city);
  for (const city of highDensityCities) {
    const inCity = eligible.filter((o) => o.city === city).sort((a, b) => b.total_review_count - a.total_review_count);
    for (const o of inCity.slice(0, 2)) add(o);
  }

  // 6. Round-robin across low-density cities (<10 outlets) for broad state & low-density coverage
  const lowDensityByCity = new Map();
  for (const o of eligible.filter((x) => (cityCounts[x.city] || 0) < 10)) {
    if (!lowDensityByCity.has(o.city)) lowDensityByCity.set(o.city, []);
    lowDensityByCity.get(o.city).push(o);
  }
  const lowCities = [...lowDensityByCity.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [, list] of lowCities) {
    if (picked.length >= limit) break;
    list.sort((a, b) => b.total_review_count - a.total_review_count);
    add(list[0]);
  }

  return picked;
}

async function runApifyChunk(tokenObj, chunk, chunkIdx, totalChunks) {
  const { token, idx: tokenIdx } = tokenObj;
  const info = await getTokenInfo(token);
  if (info.rem < MIN_BUDGET_USD) {
    throw new Error(`Token #${tokenIdx} low balance ($${info.rem.toFixed(3)})`);
  }

  const startUrls = chunk.map((o) => ({
    url: o.google_maps_url || `https://www.google.com/maps/place/?q=place_id:${o.place_id}`,
    userData: { place_id: o.place_id },
  }));

  const input = {
    startUrls,
    maxReviews: MAX_REVIEWS,
    reviewsSort: 'newest',
    language: 'en',
    personalData: false,
  };

  console.log(`  [Chunk ${chunkIdx + 1}/${totalChunks}] Starting (${chunk.length} outlets, max ${MAX_REVIEWS}) on Token #${tokenIdx} ($${info.rem.toFixed(2)} rem)...`);

  const startRes = await fetch(
    `https://api.apify.com/v2/acts/compass~google-maps-reviews-scraper/runs?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30000),
    }
  );
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`Chunk ${chunkIdx + 1} start failed (${startRes.status}): ${txt.slice(0, 200)}`);
  }

  const runData = (await startRes.json()).data;
  const runId = runData.id;
  const datasetId = runData.defaultDatasetId;

  let status = runData.status;
  const startMs = Date.now();
  while (status === 'READY' || status === 'RUNNING') {
    if (Date.now() - startMs > 12 * 60 * 1000) {
      throw new Error(`Chunk ${chunkIdx + 1} timed out (runId=${runId})`);
    }
    await new Promise((r) => setTimeout(r, 5000));
    try {
      const poll = await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${encodeURIComponent(token)}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (!poll.ok) continue;
      status = (await poll.json()).data?.status;
    } catch {
      // retry next poll
    }
  }

  if (status !== 'SUCCEEDED' && status !== 'ABORTED') {
    throw new Error(`Chunk ${chunkIdx + 1} ended with status=${status} (runId=${runId})`);
  }
  if (status === 'ABORTED') {
    console.log(`  [Chunk ${chunkIdx + 1}/${totalChunks}] Aborted (likely budget cap) — harvesting partial dataset ${datasetId}...`);
  }

  const runFinal = await (await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${encodeURIComponent(token)}`)).json();
  const cost = runFinal.data?.usageTotalUsd ?? 0;

  const itemsRes = await fetch(
    `https://api.apify.com/v2/datasets/${datasetId}/items?clean=true&format=json&token=${encodeURIComponent(token)}`,
    { signal: AbortSignal.timeout(60000) }
  );
  if (!itemsRes.ok) {
    throw new Error(`Chunk ${chunkIdx + 1} dataset fetch failed (${itemsRes.status})`);
  }
  const items = await itemsRes.json();

  const byPlaceId = {};
  for (const o of chunk) byPlaceId[o.place_id] = [];

  const urlToPid = new Map();
  const cidToPid = new Map();
  const getCid = (u) => (u ? String(u).match(/[?&]cid=(\d+)/i)?.[1] || null : null);
  for (const o of chunk) {
    if (o.google_maps_url) {
      urlToPid.set(o.google_maps_url, o.place_id);
      const cid = getCid(o.google_maps_url);
      if (cid) cidToPid.set(cid, o.place_id);
    }
  }

  let matched = 0;
  let written = 0;
  for (const r of items) {
    if (r.error || r.errorDescription) continue;
    const pid =
      (r.placeId && byPlaceId[r.placeId] ? r.placeId : null) ||
      (r.userData?.place_id && byPlaceId[r.userData.place_id] ? r.userData.place_id : null) ||
      urlToPid.get(r.url) ||
      (r.cid ? cidToPid.get(String(r.cid)) : null) ||
      (r.url ? cidToPid.get(getCid(r.url)) : null);

    if (!pid || !byPlaceId[pid]) continue;
    const stars = typeof r.stars === 'number' ? r.stars : (typeof r.rating === 'number' ? r.rating : null);
    const date = r.publishedAtDate || r.publishAt || null;
    if (stars == null || !date) continue;

    const text = String(r.textTranslated || r.text || '').replace(/\s+/g, ' ').trim();
    const ownerReplyText = String(r.responseFromOwnerText || '').replace(/\s+/g, ' ').trim();
    const owner_reply = ownerReplyText.length > 0 || Boolean(r.responseFromOwnerDate);

    byPlaceId[pid].push({
      stars,
      date: String(date).slice(0, 10),
      text,
      owner_reply,
    });
    matched++;
    if (text.length > 0) written++;
  }

  const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(`  [Chunk ${chunkIdx + 1}/${totalChunks}] Done in ${elapsed}s — ${matched} reviews (${written} written) ($${cost.toFixed(3)})`);
  return { byPlaceId, cost };
}

async function main() {
  const disc = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const outlets = disc.outlets || [];

  let checkpoint = { scraped_at: new Date().toISOString(), reviews_by_place_id: {}, total_cost_usd: 0 };
  if (fs.existsSync(CHECKPOINT_PATH)) {
    checkpoint = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
  }

  // Only treat an outlet as "done" if it already has >= 30 written reviews in checkpoint
  const alreadyDoneSet = new Set();
  for (const [pid, revs] of Object.entries(checkpoint.reviews_by_place_id)) {
    const w = revs.filter((r) => r.text && r.text.length > 0).length;
    if (w >= 30) alreadyDoneSet.add(pid);
  }
  console.log(`Already >=30 written reviews in checkpoint: ${alreadyDoneSet.size} outlets.`);

  const rawTokens = getApifyTokens();
  const tokenPool = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const info = await getTokenInfo(rawTokens[i]);
    if (info.rem >= MIN_BUDGET_USD) {
      tokenPool.push({ token: rawTokens[i], idx: i + 1, rem: info.rem });
    }
  }
  tokenPool.sort((a, b) => b.rem - a.rem);
  console.log(`Usable FREE-plan Apify tokens: ${tokenPool.map((t) => `#${t.idx}($${t.rem.toFixed(2)})`).join(', ')}`);
  if (tokenPool.length === 0) {
    console.log('No usable Apify tokens left.');
    return;
  }

  const targets = selectStratifiedOutlets(outlets, alreadyDoneSet, TARGET_OUTLETS);
  console.log(`Selected ${targets.length} stratified outlets to scrape (maxReviews=${MAX_REVIEWS}, chunkSize=${CHUNK_SIZE}).`);

  const chunks = [];
  for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
    chunks.push(targets.slice(i, i + CHUNK_SIZE));
  }

  let nextChunk = 0;
  function saveCheckpoint() {
    checkpoint.scraped_at = new Date().toISOString();
    fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(checkpoint));
  }

  // Run 1 worker per usable token in parallel (so we never exceed concurrent-runs limit)
  async function tokenWorker(tObj) {
    while (nextChunk < chunks.length) {
      const info = await getTokenInfo(tObj.token);
      if (info.rem < MIN_BUDGET_USD) {
        console.log(`  Token #${tObj.idx} exhausted ($${info.rem.toFixed(3)} left). Stopping worker.`);
        return;
      }
      const cIdx = nextChunk++;
      if (cIdx >= chunks.length) return;
      const chunk = chunks[cIdx];
      try {
        const { byPlaceId, cost } = await runApifyChunk(tObj, chunk, cIdx, chunks.length);
        for (const [pid, revs] of Object.entries(byPlaceId)) {
          // Merge or replace if we got more reviews than before
          const prev = checkpoint.reviews_by_place_id[pid] || [];
          if (revs.length >= prev.length) {
            checkpoint.reviews_by_place_id[pid] = revs;
          }
        }
        checkpoint.total_cost_usd = Number(((checkpoint.total_cost_usd || 0) + cost).toFixed(4));
        saveCheckpoint();
      } catch (err) {
        console.error(`  [Chunk ${cIdx + 1}] Error on Token #${tObj.idx}: ${err.message}`);
        if (/usage|limit|402|403/i.test(err.message)) return;
      }
    }
  }

  await Promise.all(tokenPool.map((tObj) => tokenWorker(tObj)));

  let totalOutlets = 0, total30 = 0, totalRevs = 0, totalWritten = 0;
  for (const revs of Object.values(checkpoint.reviews_by_place_id)) {
    totalOutlets++;
    totalRevs += revs.length;
    const w = revs.filter((r) => r.text && r.text.length > 0).length;
    totalWritten += w;
    if (w >= 30) total30++;
  }
  console.log(`\nReview scraping summary:`);
  console.log(`  Outlets with scraped reviews: ${totalOutlets}`);
  console.log(`  Outlets meeting >=30 written reviews threshold: ${total30}`);
  console.log(`  Total reviews: ${totalRevs} (${totalWritten} written)`);
  console.log(`  Total Apify spend: $${(checkpoint.total_cost_usd || 0).toFixed(3)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
