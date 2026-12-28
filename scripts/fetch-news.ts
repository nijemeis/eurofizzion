// Reads the RSS/Atom feeds listed in content/news-feeds.json (edited in the CMS) and writes their latest
// items to content/news.json. Run by .github/workflows/news.yml once a day; the workflow only commits
// (and so only triggers a Netlify build) when the file changed.
// Usage: node scripts/fetch-news.ts
//        node scripts/fetch-news.ts --probe <url>[,<url>…]   test feeds without saving anything
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { parseFeed, MAX_NEWS, type Feed, type NewsItem } from '../src/lib/news.ts';

const read = (name: string) => JSON.parse(fs.readFileSync(new URL(`../content/${name}`, import.meta.url), 'utf8'));
const OUT = new URL('../content/news.json', import.meta.url);
const feeds: Feed[] = read('news-feeds.json').feeds || [];
const headers = { 'User-Agent': 'EurofizzionNews/1.0 (+https://eurofizzion.com; sing@eurofizzion.com)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' };
// When every feed is blocked, keep the old stories quietly; only fail (and so email) once they're this old.
const STALE_DAYS = 21;

// --probe: check feeds from where this runs (GitHub's servers, for the workflow) before adding them in the CMS.
const probeAt = process.argv.indexOf('--probe');
if (probeAt > 0) {
  const urls = (process.argv[probeAt + 1] || '').split(/[\s,]+/).filter(Boolean);
  for (const url of urls) {
    try {
      const r = await fetch(url, { headers, redirect: 'follow' });
      const got = r.ok ? parseFeed(await r.text(), { name: '', url }) : [];
      console.log(`${r.ok && got.length ? 'OK  ' : 'FAIL'} ${url}: HTTP ${r.status}, ${got.length} items${got[0] ? ` — newest: “${got[0].title}” (${got[0].date?.slice(0, 10) ?? 'no date'})` : ''}`);
    } catch (e) {
      console.log(`FAIL ${url}: ${(e as Error).message}`);
    }
  }
  process.exit(0);
}

if (!feeds.length) {
  console.log('No feeds configured in content/news-feeds.json; nothing to do.');
  process.exit(0);
}

const items: NewsItem[] = [];
let ok = 0;
for (const feed of feeds) {
  try {
    const r = await fetch(feed.url, { headers, redirect: 'follow' });
    if (!r.ok) throw new Error(`returned ${r.status}`);
    const got = parseFeed(await r.text(), feed);
    if (!got.length) throw new Error('no items found (is this an RSS or Atom feed?)');
    items.push(...got);
    ok++;
    console.log(`${feed.name || feed.url}: ${got.length} items`);
  } catch (e) {
    // A GitHub annotation, so a blocked feed shows on the run without failing it.
    console.log(`::warning::${feed.name || feed.url}: skipped, ${(e as Error).message}`);
  }
}

// Keep the old file rather than blanking the bar when no feed could be read. That is only an error
// (a failed run, which GitHub emails about) once the stories are STALE_DAYS old.
if (!ok) {
  let days = 0;
  try {
    const last = Number(execSync('git log -1 --format=%ct -- content/news.json', { encoding: 'utf8' }).trim());
    if (last) days = Math.floor((Date.now() / 1000 - last) / 86400);
  } catch {
    /* no git history available: treat as fresh */
  }
  if (days >= STALE_DAYS) {
    console.error(`No feed could be read, and the news is ${days} days old. Replace or add feeds in the CMS (News → Feeds).`);
    process.exit(1);
  }
  console.log(`::warning::No feed could be read; keeping the existing stories (${days} days old, fails after ${STALE_DAYS}).`);
  process.exit(0);
}
items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
fs.writeFileSync(OUT, JSON.stringify({ items: items.slice(0, MAX_NEWS * 2) }, null, 2) + '\n');
console.log(`news.json: ${Math.min(items.length, MAX_NEWS * 2)} items from ${ok} of ${feeds.length} feeds`);
