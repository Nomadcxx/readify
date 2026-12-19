import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '..');

async function main() {
  console.log('[build] 1/3 Building extension pages, service worker, and offscreen document...');
  await build({ configFile: resolve(root, 'vite.config.ts') });

  console.log('[build] 2/3 Building isolated IIFE content script...');
  await build({ configFile: resolve(root, 'vite.content.config.ts') });

  console.log('[build] 3/3 Copying PDF.js worker into dist/...');
  const workerSrc = resolve(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
  const workerDest = resolve(root, 'dist/pdf.worker.min.mjs');
  if (!existsSync(workerSrc)) {
    throw new Error(`Missing pdf.worker.min.mjs at ${workerSrc}`);
  }
  mkdirSync(resolve(root, 'dist'), { recursive: true });
  copyFileSync(workerSrc, workerDest);

  console.log('[build] Complete! Load unpacked extension from:', resolve(root, 'dist'));
}

main().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
