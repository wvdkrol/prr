#!/usr/bin/env node
/**
 * Extract an albelli / Albumprinter online photobook to PDF.
 *
 * The "onlinefotoboek-bekijken" viewer has no official export. This script
 * opens the viewer in a headless browser, sniffs the page images the viewer
 * loads from albelli's CDN as it flips through every spread, keeps the
 * highest-resolution version of each page, and assembles them into a PDF.
 *
 * Usage:
 *   node extract.js "<viewer-url>" [--out book.pdf] [--headed] [--slow 800]
 *
 * Example:
 *   node extract.js "https://www.albelli.nl/onlinefotoboek-bekijken?widgetId=...&securityId=..."
 *
 * Requires albelli.nl to be reachable from the machine you run this on.
 */

const { chromium } = require('playwright');
const { PDFDocument } = require('pdf-lib');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = { url: null, out: 'photobook.pdf', headed: false, slow: 700, dir: 'pages' };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--out') args.out = rest[++i];
    else if (a === '--headed') args.headed = true;
    else if (a === '--slow') args.slow = parseInt(rest[++i], 10);
    else if (a === '--dir') args.dir = rest[++i];
    else if (!args.url) args.url = a;
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Heuristic: is this network response a photobook page image (not an icon/logo)?
function looksLikePageImage(url, contentType, size) {
  if (!/^image\//i.test(contentType || '')) return false;
  if (size < 15000) return false; // skip tiny UI sprites/icons
  if (/sprite|icon|logo|thumb|avatar|favicon|placeholder|loading|spinner/i.test(url)) return false;
  return true;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.url) {
    console.error('Usage: node extract.js "<viewer-url>" [--out book.pdf] [--headed] [--slow 800]');
    process.exit(1);
  }

  const outDir = path.resolve(args.dir);
  fs.mkdirSync(outDir, { recursive: true });

  // url -> { buffer, size, seq }  (seq = load order, used for page ordering)
  const captured = new Map();
  let seq = 0;

  const browser = await chromium.launch({ headless: !args.headed });
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  page.on('response', async (response) => {
    try {
      const url = response.url();
      const headers = response.headers();
      const ct = headers['content-type'] || '';
      if (!/^image\//i.test(ct)) return;
      const buffer = await response.body().catch(() => null);
      if (!buffer) return;
      if (!looksLikePageImage(url, ct, buffer.length)) return;
      // Keep the largest version we ever see for a given URL.
      const prev = captured.get(url);
      if (!prev || buffer.length > prev.size) {
        captured.set(url, { buffer, size: buffer.length, seq: prev ? prev.seq : seq++, ct });
      }
    } catch (_) {
      /* ignore */
    }
  });

  console.log('Opening viewer...');
  await page.goto(args.url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await sleep(3000);

  // Dismiss cookie/consent banners if present.
  for (const label of [/accept/i, /accepteren/i, /akkoord/i, /alles toestaan/i, /agree/i]) {
    const btn = page.getByRole('button', { name: label });
    if (await btn.count().catch(() => 0)) {
      await btn.first().click({ timeout: 2000 }).catch(() => {});
      await sleep(500);
    }
  }

  // Flip through the whole book. We don't know the page count up front, so we
  // advance until no new images have appeared for several consecutive steps.
  console.log('Flipping through the book...');
  const maxSteps = 400;
  let stagnant = 0;
  let lastCount = 0;

  for (let step = 0; step < maxSteps && stagnant < 6; step++) {
    const before = captured.size;

    // Try, in order: a "next" arrow button, then the Right arrow key.
    const nextSelectors = [
      'button[aria-label*="next" i]',
      'button[aria-label*="volgende" i]',
      '[class*="next" i]',
      '.arrow-right',
      '[data-testid*="next" i]',
    ];
    let clicked = false;
    for (const sel of nextSelectors) {
      const el = page.locator(sel).first();
      if (await el.count().catch(() => 0) && (await el.isVisible().catch(() => false))) {
        await el.click({ timeout: 1500 }).catch(() => {});
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      await page.keyboard.press('ArrowRight').catch(() => {});
    }

    await sleep(args.slow);
    // Give lazy/high-res loads a moment.
    await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});

    const after = captured.size;
    if (after === before) stagnant++;
    else stagnant = 0;

    if (after !== lastCount) {
      console.log(`  step ${step + 1}: ${after} page image(s) captured`);
      lastCount = after;
    }
  }

  console.log(`Captured ${captured.size} distinct page image(s).`);
  await browser.close();

  if (captured.size === 0) {
    console.error(
      '\nNo page images were captured. The viewer markup may have changed.\n' +
      'Re-run with --headed to watch it, and/or increase --slow (e.g. --slow 1500).'
    );
    process.exit(2);
  }

  // Order by load sequence (matches reading order for these viewers).
  const items = [...captured.entries()]
    .map(([url, v]) => ({ url, ...v }))
    .sort((a, b) => a.seq - b.seq);

  // Save raw images too, so you can inspect / re-order if needed.
  items.forEach((it, i) => {
    const ext = (it.ct.split('/')[1] || 'jpg').split(';')[0].replace('jpeg', 'jpg');
    fs.writeFileSync(path.join(outDir, `page-${String(i + 1).padStart(3, '0')}.${ext}`), it.buffer);
  });
  console.log(`Saved raw images to ${outDir}/`);

  // Build the PDF, one image per page, sized to the image.
  console.log('Building PDF...');
  const pdf = await PDFDocument.create();
  for (const it of items) {
    let img;
    try {
      img = it.ct.includes('png') ? await pdf.embedPng(it.buffer) : await pdf.embedJpg(it.buffer);
    } catch (e) {
      // pdf-lib only embeds JPG/PNG. Skip anything else (e.g. webp) with a note.
      console.warn(`  skipped ${it.url} (${it.ct}): ${e.message}`);
      continue;
    }
    const p = pdf.addPage([img.width, img.height]);
    p.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }

  const bytes = await pdf.save();
  fs.writeFileSync(path.resolve(args.out), bytes);
  console.log(`\nDone → ${args.out} (${pdf.getPageCount()} pages)`);
  console.log(
    'Tip: if pages are missing or out of order, inspect the images in ' +
    `${args.dir}/ and re-run with --headed --slow 1500.`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
