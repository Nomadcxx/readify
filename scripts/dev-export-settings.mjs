#!/usr/bin/env node
/**
 * Local developer helper: reads TTS API keys from ~/.env (or $ENV_FILE)
 * and writes a chmod-600 JSON import bundle into .local-secrets/settings.json
 * (which is gitignored and never bundled into dist/).
 *
 * Load the generated file via Extension Options -> "Import Settings JSON".
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const envPath = process.env.ENV_FILE || resolve(homedir(), '.env');
const outDir = resolve(import.meta.dirname, '../.local-secrets');
const outFile = resolve(outDir, 'settings.json');

if (!existsSync(envPath)) {
  console.error(`Env file not found: ${envPath}`);
  process.exit(1);
}

const raw = readFileSync(envPath, 'utf8');
const env = {};
for (const line of raw.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eq = trimmed.indexOf('=');
  if (eq === -1) continue;
  const k = trimmed.slice(0, eq).trim();
  let v = trimmed.slice(eq + 1).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  env[k] = v;
}

function decodeMaybeBase64(val) {
  if (!val) return '';
  if (val.startsWith('sk_') || val.startsWith('sk-') || val.length < 24) return val;
  try {
    const decoded = Buffer.from(val, 'base64').toString('utf8');
    if (/^[a-zA-Z0-9_\-:.]+$/.test(decoded) && decoded.length >= 16) {
      return decoded;
    }
  } catch {
    // keep raw
  }
  return val;
}

const exportPayload = {
  schemaVersion: 1,
  exportedAt: new Date().toISOString(),
  providers: {
    speechify: {
      apiKey: env.SPEECHIFY_API_KEY || '',
      baseUrl: 'https://api.speechify.ai',
      model: env.SPEECHIFY_TTS_MODEL || 'simba-3.5',
      voiceId: env.SPEECHIFY_TTS_VOICE || 'harper_32',
      language: env.SPEECHIFY_TTS_LANGUAGE || 'en-US',
      textNormalization: true,
      loudnessNormalization: true,
    },
    elevenlabs: {
      apiKey: decodeMaybeBase64(env.ELEVENLABS_API_KEY || ''),
      model: env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2',
      voiceId: env.ELEVENLABS_VOICE_ID || 'CwhRBWXzGAHq8TQ4Fs17',
    },
  },
};

mkdirSync(outDir, { recursive: true, mode: 0o700 });
writeFileSync(outFile, JSON.stringify(exportPayload, null, 2) + '\n', { mode: 0o600 });
chmodSync(outFile, 0o600);

console.log(`Exported gitignored local settings to: ${outFile}`);
console.log(
  `Detected keys: speechify=${exportPayload.providers.speechify.apiKey ? 'YES' : 'NO'}, elevenlabs=${exportPayload.providers.elevenlabs.apiKey ? 'YES' : 'NO'}`
);
console.log('Import this file via Extension Options -> Import Settings JSON.');
