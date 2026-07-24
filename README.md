# albelli photobook → PDF extractor

The albelli / Bonusprint / Albumprinter **"onlinefotoboek bekijken"** viewer has
no official PDF export. This tool opens the viewer in a headless browser, sniffs
the page images it loads from albelli's CDN while flipping through every spread,
keeps the highest-resolution version of each page, and assembles them into a PDF.

> Run this on a machine (or network) where `albelli.nl` is reachable. It could
> not be run from the Claude Code cloud environment because that environment's
> network policy blocks `albelli.nl`.

## Setup

Requires Node.js 18+.

```bash
npm install
npx playwright install chromium
```

## Run

```bash
node extract.js "https://www.albelli.nl/onlinefotoboek-bekijken?widgetId=9f8ec480-4fca-46b6-b4b9-d8758032b5c1&securityId=0f1885c7-172d-4850-aa92-89a42473e2b3"
```

Output:
- `photobook.pdf` — one page per captured image.
- `pages/` — the raw captured images (so you can inspect or re-order them).

### Options

| Flag        | Default         | Meaning                                             |
| ----------- | --------------- | --------------------------------------------------- |
| `--out`     | `photobook.pdf` | Output PDF filename.                                 |
| `--dir`     | `pages`         | Where to dump the raw page images.                   |
| `--headed`  | off             | Show the browser window (useful for debugging).      |
| `--slow`    | `700`           | Milliseconds to wait after each page flip.           |

## If it doesn't work first time

The viewer's HTML/CSS can change, so the "next page" detection is heuristic.
If pages are missing, out of order, or nothing is captured:

1. Re-run **watching** the browser and slower:
   ```bash
   node extract.js "<url>" --headed --slow 1500
   ```
   Confirm it actually advances through the whole book. If the "next" arrow
   isn't being found, note its selector and add it to `nextSelectors` in
   `extract.js`.
2. Check the `pages/` folder — the raw images are numbered in capture order.
   If ordering is off, rename/reorder them and re-assemble.
3. **WebP images:** `pdf-lib` embeds only JPEG/PNG. If albelli serves WebP, the
   script logs `skipped ... (image/webp)`. Convert them first, e.g.:
   ```bash
   # brew install webp   (or: apt-get install webp)
   cd pages && for f in *.webp; do dwebp "$f" -o "${f%.webp}.png"; done
   ```
   then adapt the PDF-building step to read from `pages/` directly.

## How it works

1. Launches Chromium via Playwright and navigates to the viewer URL.
2. Listens on every network `response`; keeps image responses larger than ~15 KB
   (filtering out icons/logos/spinners), storing the biggest version seen per URL.
3. Dismisses cookie banners, then flips forward — clicking a "next" arrow if one
   is found, otherwise pressing the Right arrow key — until several consecutive
   flips produce no new images (end of book).
4. Orders images by load sequence, writes them to `pages/`, and embeds each as a
   full-bleed PDF page sized to the image.
