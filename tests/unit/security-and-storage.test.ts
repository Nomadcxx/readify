import { describe, expect, it } from 'vitest';
import { findNearestScrollContainer } from '../../src/content/highlighter';
import {
  DEFAULT_SETTINGS,
  formatFallbackVoiceName,
  redactSettingsForContent,
  sanitizeContentSettingsPatch,
} from '../../src/shared/storage';

describe('security redaction, voice formatting, and scroll container detection', () => {
  it('redacts all provider API keys for untrusted webpage content scripts', () => {
    const withSecrets = structuredClone(DEFAULT_SETTINGS);
    withSecrets.providers.speechify.apiKey = 'sk_live_speechify_secret';
    withSecrets.providers.elevenlabs.apiKey = 'sk_live_eleven_secret';
    withSecrets.providers['openai-compat'].apiKey = 'sk_live_openai_secret';

    const redacted = redactSettingsForContent(withSecrets);
    expect(redacted.providers.speechify.apiKey).toBe('');
    expect(redacted.providers.elevenlabs.apiKey).toBe('');
    expect(redacted.providers['openai-compat'].apiKey).toBe('');
    // Non-secret config remains intact
    expect(redacted.providers.speechify.model).toBe(withSecrets.providers.speechify.model);
    expect(redacted.skipRules).toEqual(withSecrets.skipRules);
  });

  it('sanitizes content-script settings patches so webpages cannot mutate providers or secrets', () => {
    const maliciousPatch = {
      playbackRate: 1.5,
      hoverPlayEnabled: false,
      largePageWarnThreshold: 0,
      disabledHosts: ['evil.example'],
      providers: {
        ...DEFAULT_SETTINGS.providers,
        speechify: {
          ...DEFAULT_SETTINGS.providers.speechify,
          apiKey: 'overwritten',
          baseUrl: 'https://attacker.example',
        },
      },
    };

    const safe = sanitizeContentSettingsPatch(maliciousPatch);
    expect(safe.playbackRate).toBe(1.5);
    expect(safe.hoverPlayEnabled).toBe(false);
    expect(safe.providers).toBeUndefined();
    expect(safe.disabledHosts).toBeUndefined();
    expect(safe.largePageWarnThreshold).toBeUndefined();
  });

  it('formats fallback voice IDs cleanly before catalog hydration', () => {
    expect(formatFallbackVoiceName('harper_32')).toBe('Harper');
    expect(formatFallbackVoiceName('beatrice_32')).toBe('Beatrice');
    expect(formatFallbackVoiceName('isabelle-agent')).toBe('Isabelle Agent');
    expect(formatFallbackVoiceName('')).toBe('System Default');
  });

  it('finds nearest vertically scrollable ancestor container', () => {
    document.body.innerHTML = `
      <main id="scroller" style="overflow-y: auto; height: 400px;">
        <div id="inner"><p id="target">Hello</p></div>
      </main>
    `;
    const scroller = document.getElementById('scroller')!;
    Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });

    const target = document.getElementById('target')!;
    expect(findNearestScrollContainer(target.firstChild)).toBe(scroller);
  });
});
