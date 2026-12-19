import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromium, expect, test } from '@playwright/test';

const DIST_PATH = resolve(import.meta.dirname, '../../dist');
const CHROMIUM_EXEC = '/usr/bin/chromium';

function generateSilentWavBase64(durationSec = 1.4, sampleRate = 8000): string {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf.toString('base64');
}

function generateMinimalPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const ops = [
    'BT',
    '/F1 14 Tf',
    '72 720 Td',
    '22 TL',
    ...lines.map((line, i) => (i === 0 ? `(${esc(line)}) Tj` : `T* (${esc(line)}) Tj`)),
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(ops, 'utf8')} >>\nstream\n${ops}\nendstream\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

function buildWordMarks(text: string, totalMs = 1400) {
  const tokens: Array<{ start: number; end: number; value: string }> = [];
  const rx = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    tokens.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
  }
  const step = Math.max(40, Math.floor(totalMs / Math.max(1, tokens.length)));
  return {
    type: 'sentence',
    start: 0,
    end: text.length,
    start_time: 0,
    end_time: totalMs,
    value: text,
    chunks: tokens.map((t, i) => ({
      type: 'word',
      start: t.start,
      end: t.end,
      start_time: i * step,
      end_time: (i + 1) * step,
      value: t.value,
    })),
  };
}

test('full Chromium MV3 E2E + regressions: options, hover-play gutter click, incompatible-voice model hot-swap, pause-switch-resume, multi-tab isolation, Shadow DOM overlay, and PDF reader', async () => {
  const synthRequests: Array<{ input: string; voice_id: string; model: string }> = [];
  const wavB64 = generateSilentWavBase64(2.5);
  const pdfBytes = generateMinimalPdf([
    'Readify PDF Reader Test Document.',
    'This second line proves PDF text layer extraction works seamlessly.',
  ]);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url || '/';

    if (url === '/article') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html>
        <html lang="en">
          <head><title>Fixture Article</title></head>
          <body style="background:#ffffff;color:#111111;font-family:sans-serif;padding:40px 100px;">
            <header><nav><a href="/">Navbar Link Skip Me</a></nav></header>
            <div class="cookie-banner"><p>Cookie banner text must be skipped.</p></div>
            <main>
              <article>
                <h1>Neural Reading in Chromium</h1>
                <p id="p1">Synchronized word highlighting keeps reading effortless [1] across every article.</p>
                <pre><code>const ignoredCodeBlock = true;</code></pre>
                <p id="p2">Switching voices mid-sentence updates playback cleanly without losing your place.</p>
              </article>
            </main>
            <footer><p>Footer copyright skip me.</p></footer>
          </body>
        </html>`);
      return;
    }

    if (url === '/shadow-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html>
        <html lang="en">
          <head><title>Shadow DOM Fixture</title></head>
          <body style="background:#f8fafc;color:#0f172a;font-family:sans-serif;padding:40px;">
            <div id="host"></div>
            <script>
              const s = document.getElementById('host').attachShadow({ mode: 'open' });
              s.innerHTML = '<article><h2>Open Shadow Component</h2><p>Shadow root text renders via the DOMRect overlay highlighter seamlessly.</p></article>';
            </script>
          </body>
        </html>`);
      return;
    }

    if (url === '/sample.pdf') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(pdfBytes);
      return;
    }

    if (url.startsWith('/v1/voices')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          voices: [
            {
              id: 'harper_32',
              type: 'shared',
              display_name: 'Harper',
              locale: 'en-US',
              gender: 'female',
              staff_pick_rank: 1,
              models: [{ name: 'simba-3.5' }, { name: 'simba-3.2' }],
            },
            {
              id: 'beatrice_32',
              type: 'shared',
              display_name: 'Beatrice',
              locale: 'en-GB',
              gender: 'female',
              staff_pick_rank: 2,
              models: [{ name: 'simba-3.5' }, { name: 'simba-3.2' }],
            },
            {
              id: 'george',
              type: 'shared',
              display_name: 'George',
              locale: 'en-US',
              gender: 'male',
              staff_pick_rank: 3,
              models: [{ name: 'simba-3.5' }, { name: 'simba-3.0' }],
            },
          ],
          has_more: false,
          next_cursor: null,
        })
      );
      return;
    }

    if (url === '/v1/audio/speech' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { input: string; voice_id: string; model: string };
        synthRequests.push(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            audio_data: wavB64,
            audio_format: 'wav',
            billable_characters_count: parsed.input.length,
            speech_marks: buildWordMarks(parsed.input, 2500),
          })
        );
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind local test server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const userDataDir = mkdtempSync(resolve(tmpdir(), 'sai-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROMIUM_EXEC,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions', '--headless'],
    env: {
      ...process.env,
      XDG_CONFIG_HOME: userDataDir,
      XDG_CACHE_HOME: userDataDir,
    },
    args: [
      '--headless=new',
      `--disable-extensions-except=${DIST_PATH}`,
      `--load-extension=${DIST_PATH}`,
      '--no-sandbox',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extId = new URL(sw.url()).host;
    expect(extId).toMatch(/^[a-p]{32}$/);
    expect(await sw.evaluate(() => chrome.runtime.getManifest().name)).toBe('Readify');

    // 1. Configure extension in Options page
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/src/options/options.html`);
    await expect(optionsPage.getByRole('heading', { name: 'Readify' })).toBeVisible();
    await optionsPage.locator('input[placeholder="sk_..."]').first().fill('sk_e2e_secret_key');
    await optionsPage.locator('input[value="https://api.speechify.ai"]').fill(baseUrl);
    await optionsPage
      .locator('label', { hasText: 'Show floating player automatically on pages' })
      .locator('input')
      .check();

    await optionsPage.getByRole('button', { name: 'Test Connection' }).click();
    await expect(optionsPage.getByText('Connected to Speechify AI (3 voices available).')).toBeVisible({
      timeout: 10_000,
    });
    await optionsPage.close();

    // 2. Open Tab A (/article) & test HOVER PLAY BUTTON ACROSS LEFT GUTTER GAP on #p2!
    const articlePage = await context.newPage();
    await articlePage.goto(`${baseUrl}/article`);

    const voiceBtn = articlePage.locator('[data-testid="sai-voice-btn"]');
    await expect(voiceBtn).toBeVisible({ timeout: 10_000 });
    await expect(voiceBtn).toContainText('Harper');

    const p2Box = await articlePage.locator('#p2').boundingBox();
    expect(p2Box).not.toBeNull();
    // Move onto #p2 so hover play button appears
    await articlePage.mouse.move(p2Box!.x + 40, p2Box!.y + 10, { steps: 4 });

    const hoverBtn = articlePage.locator('[data-testid="sai-hover-play-btn"]');
    await expect(hoverBtn).toBeVisible({ timeout: 5_000 });
    const hBtnBox = await hoverBtn.boundingBox();
    expect(hBtnBox).not.toBeNull();

    // Move across the gutter gap between #p2 and the hover play button, pause briefly, verify STILL visible, then click!
    await articlePage.mouse.move(p2Box!.x - 3, hBtnBox!.y + hBtnBox!.height / 2, { steps: 4 });
    await articlePage.waitForTimeout(80);
    await expect(hoverBtn).toBeVisible();
    await articlePage.mouse.move(hBtnBox!.x + hBtnBox!.width / 2, hBtnBox!.y + hBtnBox!.height / 2, { steps: 3 });
    await expect(hoverBtn).toBeVisible();
    await articlePage.mouse.click(hBtnBox!.x + hBtnBox!.width / 2, hBtnBox!.y + hBtnBox!.height / 2);

    // Must start reading directly from #p2!
    await expect
      .poll(() => synthRequests.some((r) => r.input.includes('Switching voices mid-sentence')), {
        timeout: 10_000,
      })
      .toBe(true);

    // 3. Test full-page read + CSS.highlights
    const beforeFullRead = synthRequests.length;
    await articlePage.locator('button[title="Stop playback"]').click();
    await articlePage.locator('[data-testid="sai-play-btn"]').click();

    await expect
      .poll(() => synthRequests.slice(beforeFullRead).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);

    const combinedSent = synthRequests.slice(beforeFullRead).map((r) => r.input).join(' ');
    expect(combinedSent).toContain('Neural Reading in Chromium');
    expect(combinedSent).not.toContain('Navbar Link Skip Me');
    expect(combinedSent).not.toContain('Cookie banner');
    expect(combinedSent).not.toContain('ignoredCodeBlock');
    expect(combinedSent).not.toContain('[1]');

    await expect
      .poll(
        () =>
          articlePage.evaluate(() => ({
            sentenceSize: CSS.highlights.get('sai-sentence-light')?.size ?? 0,
            wordSize: CSS.highlights.get('sai-word-light')?.size ?? 0,
          })),
        { timeout: 10_000 }
      )
      .toEqual({ sentenceSize: 1, wordSize: 1 });

    // 4. Regression: Mid-read voice switch -> incompatible model switch -> pause/switch/resume!
    // 4a. Select simba-3.5-only voice "George" mid-reading
    await articlePage.locator('[data-testid="sai-voice-btn"]').click();
    const beforeGeorge = synthRequests.length;
    await articlePage.getByText('George', { exact: true }).click();
    await expect
      .poll(
        () =>
          synthRequests
            .slice(beforeGeorge)
            .some((r) => r.voice_id === 'george' && r.model === 'simba-3.5'),
        { timeout: 10_000 }
      )
      .toBe(true);

    // 4b. Now click ONLY the "Simba 3.2" model pill (George does NOT support simba-3.2!).
    //     Must immediately auto-select a compatible simba-3.2 voice and hot-swap synthesis!
    const beforeModelSwap = synthRequests.length;
    await articlePage.locator('[data-testid="sai-model-simba-3.2"]').click();
    await expect
      .poll(
        () =>
          synthRequests
            .slice(beforeModelSwap)
            .some((r) => r.model === 'simba-3.2' && (r.voice_id === 'harper_32' || r.voice_id === 'beatrice_32')),
        { timeout: 10_000 }
      )
      .toBe(true);

    // 4c. Pause -> switch voice to Beatrice -> Resume -> must synthesize with Beatrice (not resume old audio)!
    await articlePage.locator('[data-testid="sai-play-btn"]').click(); // Pause
    const beforePauseSwap = synthRequests.length;
    await articlePage.getByText('Beatrice', { exact: true }).click();
    await articlePage.locator('[data-testid="sai-play-btn"]').click(); // Resume
    await expect
      .poll(
        () =>
          synthRequests
            .slice(beforePauseSwap)
            .some((r) => r.voice_id === 'beatrice_32' && r.model === 'simba-3.2'),
        { timeout: 10_000 }
      )
      .toBe(true);

    // Close voice drawer before testing Settings button
    await articlePage.locator('[data-testid="sai-voice-btn"]').click();

    // 5. Clicking "Settings" inside Floating Player opens Options via service worker
    await articlePage.locator('button[title="Quick reading settings"]').click();
    const [openedOptPage] = await Promise.all([
      context.waitForEvent('page', { timeout: 10_000 }),
      articlePage.getByRole('button', { name: 'Settings', exact: true }).click(),
    ]);
    await openedOptPage.waitForLoadState('domcontentloaded');
    expect(openedOptPage.url()).toBe(`chrome-extension://${extId}/src/options/options.html`);
    await openedOptPage.close();

    // 6. Multi-tab isolation + Shadow DOM Overlay
    const shadowPage = await context.newPage();
    await shadowPage.goto(`${baseUrl}/shadow-page`);
    await expect(shadowPage.getByText('Ready to read this page')).toBeVisible({ timeout: 10_000 });

    const beforeShadowCalls = synthRequests.length;
    await shadowPage.locator('[data-testid="sai-play-btn"]').click();
    await expect
      .poll(
        () =>
          synthRequests
            .slice(beforeShadowCalls)
            .some((r) => r.input.includes('Open Shadow Component')),
        { timeout: 10_000 }
      )
      .toBe(true);

    await expect
      .poll(
        () =>
          shadowPage.evaluate(
            () => document.querySelectorAll('#sai-reader-highlight-overlay > div').length
          ),
        { timeout: 10_000 }
      )
      .toBeGreaterThanOrEqual(2);

    // 7. Bundled PDF.js Reader
    const pdfPage = await context.newPage();
    await pdfPage.goto(
      `chrome-extension://${extId}/src/pdf-viewer/pdf-viewer.html?src=${encodeURIComponent(`${baseUrl}/sample.pdf`)}`
    );

    const pdfListenBtn = pdfPage.locator('[data-testid="pdf-listen-btn"]');
    await expect(pdfListenBtn).toBeVisible({ timeout: 15_000 });
    await expect(pdfPage.locator('.textLayer span').first()).toBeVisible({ timeout: 10_000 });

    const beforePdfCalls = synthRequests.length;
    await pdfListenBtn.click();
    await expect
      .poll(
        () =>
          synthRequests
            .slice(beforePdfCalls)
            .some((r) => r.input.includes('Readify PDF Reader Test Document')),
        { timeout: 10_000 }
      )
      .toBe(true);
  } finally {
    await context.close();
    server.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
