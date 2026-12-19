import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  Keyboard,
  Loader2,
  Palette,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  BackgroundRequest,
  CacheStatsResponse,
  TestProviderResponse,
  VoiceListResponse,
} from '../shared/messages';
import { DEFAULT_SETTINGS, mergeSettings } from '../shared/storage';
import type { ExtensionSettings, ProviderId } from '../shared/types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function ensureHostPermissionForUrl(rawUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    const originPattern = `${parsed.origin}/*`;
    const already = await chrome.permissions.contains({ origins: [originPattern] });
    if (already) return true;
    return await chrome.permissions.request({ origins: [originPattern] });
  } catch {
    return true;
  }
}

export const Options: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<
    Record<string, TestProviderResponse & { loading?: boolean }>
  >({});
  const [cacheStats, setCacheStats] = useState<CacheStatsResponse>({
    entries: 0,
    totalBytes: 0,
  });
  const [disabledHostsText, setDisabledHostsText] = useState('');
  const [openaiVoicesText, setOpenaiVoicesText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = async () => {
    const [s, stats] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'GET_SETTINGS' } satisfies BackgroundRequest) as Promise<ExtensionSettings>,
      chrome.runtime.sendMessage({ type: 'GET_CACHE_STATS' } satisfies BackgroundRequest) as Promise<CacheStatsResponse>,
    ]);
    if (s) {
      setSettings(s);
      setDisabledHostsText(s.disabledHosts.join('\n'));
      setOpenaiVoicesText(s.providers['openai-compat'].availableVoices.join(', '));
    }
    if (stats) setCacheStats(stats);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const flashToast = (msg: string) => {
    setSavedToast(msg);
    window.setTimeout(() => setSavedToast(null), 2600);
  };

  const persist = async (next: ExtensionSettings, toastMsg = 'Settings saved') => {
    setSaving(true);
    try {
      const updated = (await chrome.runtime.sendMessage({
        type: 'UPDATE_SETTINGS',
        patch: next,
      } satisfies BackgroundRequest)) as ExtensionSettings;
      if (updated) setSettings(updated);
      flashToast(toastMsg);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    const disabledHosts = disabledHostsText
      .split(/\r?\n/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const availableVoices = openaiVoicesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const next: ExtensionSettings = {
      ...settings,
      disabledHosts,
      providers: {
        ...settings.providers,
        'openai-compat': {
          ...settings.providers['openai-compat'],
          availableVoices,
        },
      },
    };
    await persist(next);
  };

  const testProvider = async (provider: ProviderId) => {
    if (provider === 'speechify') {
      await ensureHostPermissionForUrl(settings.providers.speechify.baseUrl);
    } else if (provider === 'openai-compat') {
      await ensureHostPermissionForUrl(settings.providers['openai-compat'].baseUrl);
    }

    await handleSave();
    setTestResults((prev) => ({
      ...prev,
      [provider]: { ok: false, message: 'Testing...', loading: true },
    }));
    const res = (await chrome.runtime.sendMessage({
      type: 'TEST_PROVIDER',
      provider,
    } satisfies BackgroundRequest)) as TestProviderResponse;
    setTestResults((prev) => ({
      ...prev,
      [provider]: { ...res, loading: false },
    }));
  };

  const refreshSpeechifyCatalog = async () => {
    await ensureHostPermissionForUrl(settings.providers.speechify.baseUrl);
    await handleSave();
    setTestResults((prev) => ({
      ...prev,
      speechify: { ok: false, message: 'Fetching full voice catalog...', loading: true },
    }));
    const res = (await chrome.runtime.sendMessage({
      type: 'LIST_VOICES',
      provider: 'speechify',
      forceRefresh: true,
    } satisfies BackgroundRequest)) as VoiceListResponse;
    setTestResults((prev) => ({
      ...prev,
      speechify: {
        ok: res.ok,
        message: res.ok
          ? `Cached ${res.voices.length.toLocaleString()} Speechify AI voices.`
          : res.error || 'Failed to fetch voices',
        voiceCount: res.voices.length,
        loading: false,
      },
    }));
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<ExtensionSettings>;
      const merged = mergeSettings(settings, parsed);
      setSettings(merged);
      setDisabledHostsText(merged.disabledHosts.join('\n'));
      setOpenaiVoicesText(merged.providers['openai-compat'].availableVoices.join(', '));
      await persist(merged, 'Imported settings JSON successfully');
    } catch (err) {
      flashToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleExportJson = () => {
    const sanitized = structuredClone(settings);
    sanitized.providers.speechify.apiKey = '';
    sanitized.providers.elevenlabs.apiKey = '';
    sanitized.providers['openai-compat'].apiKey = '';
    const blob = new Blob([JSON.stringify(sanitized, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'readify-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const clearCache = async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' } satisfies BackgroundRequest);
    const stats = (await chrome.runtime.sendMessage({
      type: 'GET_CACHE_STATS',
    } satisfies BackgroundRequest)) as CacheStatsResponse;
    setCacheStats(stats);
    flashToast('Cleared audio cache');
  };

  const inputCls =
    'w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500';
  const cardCls = 'p-5 rounded-2xl bg-zinc-900/60 border border-zinc-800/90 space-y-4';

  const renderTestBadge = (prov: ProviderId) => {
    const r = testResults[prov];
    if (!r) return null;
    if (r.loading) {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
          {r.message}
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs ${
          r.ok ? 'text-emerald-400' : 'text-rose-400'
        }`}
      >
        {r.ok ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
        {r.message}
      </span>
    );
  };

  const renderSecretInput = (
    keyName: string,
    value: string,
    placeholder: string,
    onChange: (val: string) => void
  ) => (
    <div className="relative">
      <input
        type={showKeys[keyName] ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${inputCls} pr-10 font-mono`}
      />
      <button
        type="button"
        onClick={() => setShowKeys((p) => ({ ...p, [keyName]: !p[keyName] }))}
        aria-label={showKeys[keyName] ? 'Hide API key' : 'Show API key'}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
      >
        {showKeys[keyName] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-zinc-800">
        <h1>
          <img src={chrome.runtime.getURL('readify.svg')} className="h-10 scheme-dark" alt="Readify" />
        </h1>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => void handleImportJson(e)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-indigo-400" />
            Import Settings JSON
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-zinc-400" />
            Export
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/25 transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </header>

      {savedToast && (
        <div className="fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold shadow-2xl">
          {savedToast}
        </div>
      )}

      {/* Active Provider Selection */}
      <section className={cardCls}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold">Default TTS Provider</h2>
            <p className="text-xs text-zinc-400">
              Switch providers or voice models any time from the in-page floating player.
            </p>
          </div>
          <select
            value={settings.activeProvider}
            onChange={(e) =>
              setSettings({ ...settings, activeProvider: e.target.value as ProviderId })
            }
            className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 text-sm text-zinc-100"
          >
            <option value="speechify">Speechify AI (api.speechify.ai)</option>
            <option value="elevenlabs">ElevenLabs</option>
            <option value="openai-compat">OpenAI / Local TTS (Chatterbox / Kokoro)</option>
            <option value="web-speech">Browser Web Speech (Free)</option>
          </select>
        </div>
      </section>

      {/* Speechify AI Card */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-indigo-300">
              Speechify AI Developer API (Primary)
            </h2>
            <p className="text-xs text-zinc-400">
              Supports Simba 3.5 (48 languages), Simba 3.2 (expressive English), 1,000+ voices, and word-level speech marks.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshSpeechifyCatalog()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-medium cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh Voices
            </button>
            <button
              type="button"
              onClick={() => void testProvider('speechify')}
              className="px-3 py-1.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-300 text-xs font-semibold cursor-pointer"
            >
              Test Connection
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-zinc-300 mb-1">
              Speechify API Key (stored locally in chrome.storage.local, never sent to webpages)
            </label>
            {renderSecretInput(
              'speechify',
              settings.providers.speechify.apiKey,
              'sk_...',
              (apiKey) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: { ...settings.providers.speechify, apiKey },
                  },
                })
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">Model</label>
            <select
              value={settings.providers.speechify.model}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: { ...settings.providers.speechify, model: e.target.value },
                  },
                })
              }
              className={inputCls}
            >
              <option value="simba-3.5">simba-3.5 (Flagship · 48 languages)</option>
              <option value="simba-3.2">simba-3.2 (Expressive English)</option>
              <option value="simba-3.0">simba-3.0 (Legacy Multilingual)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">
              Default Voice ID
            </label>
            <input
              type="text"
              value={settings.providers.speechify.voiceId}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: { ...settings.providers.speechify, voiceId: e.target.value },
                  },
                })
              }
              placeholder="harper_32 or isabelle-agent"
              className={`${inputCls} font-mono`}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">
              Language Pinning
            </label>
            <select
              value={settings.providers.speechify.language}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: { ...settings.providers.speechify, language: e.target.value },
                  },
                })
              }
              className={inputCls}
            >
              <option value="en-US">en-US (Pin US English)</option>
              <option value="en-GB">en-GB (Pin UK English)</option>
              <option value="en-AU">en-AU (Pin AU English)</option>
              <option value="">Auto-detect (omit language param)</option>
              <option value="de-DE">de-DE</option>
              <option value="es-ES">es-ES</option>
              <option value="fr-FR">fr-FR</option>
              <option value="ja-JP">ja-JP</option>
            </select>
            <p className="text-[11px] text-zinc-500 mt-1">
              Prevents non-EN number/date pronunciation drift on accented voices.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">Base URL</label>
            <input
              type="text"
              value={settings.providers.speechify.baseUrl}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: { ...settings.providers.speechify, baseUrl: e.target.value },
                  },
                })
              }
              className={`${inputCls} font-mono`}
            />
            <p className="text-[11px] text-zinc-500 mt-1">
              Official Speechify AI endpoint: https://api.speechify.ai
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 pt-1">
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.providers.speechify.textNormalization}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: {
                      ...settings.providers.speechify,
                      textNormalization: e.target.checked,
                    },
                  },
                })
              }
              className="accent-indigo-600"
            />
            Text normalization (numbers, dates, abbreviations)
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.providers.speechify.loudnessNormalization}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    speechify: {
                      ...settings.providers.speechify,
                      loudnessNormalization: e.target.checked,
                    },
                  },
                })
              }
              className="accent-indigo-600"
            />
            Loudness normalization (-14 LUFS)
          </label>
        </div>

        {renderTestBadge('speechify')}
      </section>

      {/* Secondary Providers Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* ElevenLabs */}
        <section className={cardCls}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">ElevenLabs (Optional)</h2>
            <button
              type="button"
              onClick={() => void testProvider('elevenlabs')}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs cursor-pointer"
            >
              Test
            </button>
          </div>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">API Key</label>
              {renderSecretInput(
                'elevenlabs',
                settings.providers.elevenlabs.apiKey,
                'sk_...',
                (apiKey) =>
                  setSettings({
                    ...settings,
                    providers: {
                      ...settings.providers,
                      elevenlabs: { ...settings.providers.elevenlabs, apiKey },
                    },
                  })
              )}
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Voice ID</label>
              <input
                type="text"
                value={settings.providers.elevenlabs.voiceId}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    providers: {
                      ...settings.providers,
                      elevenlabs: { ...settings.providers.elevenlabs, voiceId: e.target.value },
                    },
                  })
                }
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Model</label>
              <input
                type="text"
                value={settings.providers.elevenlabs.model}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    providers: {
                      ...settings.providers,
                      elevenlabs: { ...settings.providers.elevenlabs, model: e.target.value },
                    },
                  })
                }
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>
          {renderTestBadge('elevenlabs')}
        </section>

        {/* OpenAI / Local TTS */}
        <section className={cardCls}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">OpenAI / Local TTS</h2>
            <button
              type="button"
              onClick={() => void testProvider('openai-compat')}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs cursor-pointer"
            >
              Test
            </button>
          </div>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Base URL (Chatterbox / OpenWebUI / OpenAI)
              </label>
              <input
                type="text"
                value={settings.providers['openai-compat'].baseUrl}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    providers: {
                      ...settings.providers,
                      'openai-compat': {
                        ...settings.providers['openai-compat'],
                        baseUrl: e.target.value,
                      },
                    },
                  })
                }
                placeholder="http://127.0.0.1:8004/v1"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">API Key (optional)</label>
              {renderSecretInput(
                'openai-compat',
                settings.providers['openai-compat'].apiKey,
                'sk-... (leave blank for local servers)',
                (apiKey) =>
                  setSettings({
                    ...settings,
                    providers: {
                      ...settings.providers,
                      'openai-compat': {
                        ...settings.providers['openai-compat'],
                        apiKey,
                      },
                    },
                  })
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Model</label>
                <input
                  type="text"
                  value={settings.providers['openai-compat'].model}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      providers: {
                        ...settings.providers,
                        'openai-compat': {
                          ...settings.providers['openai-compat'],
                          model: e.target.value,
                        },
                      },
                    })
                  }
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Default Voice</label>
                <input
                  type="text"
                  value={settings.providers['openai-compat'].voiceId}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      providers: {
                        ...settings.providers,
                        'openai-compat': {
                          ...settings.providers['openai-compat'],
                          voiceId: e.target.value,
                        },
                      },
                    })
                  }
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Voice Presets (comma-separated)
              </label>
              <input
                type="text"
                value={openaiVoicesText}
                onChange={(e) => setOpenaiVoicesText(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          {renderTestBadge('openai-compat')}
        </section>
      </div>

      {/* Reading Behavior, Highlighting & PDF */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className={cardCls}>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-400" />
            Reading, Skip Rules & PDFs
          </h2>
          <div className="space-y-2 text-xs text-zinc-300">
            {(
              [
                ['hoverPlayEnabled', 'Show hover play button beside paragraphs'],
                ['selectionPillEnabled', 'Show "Listen" chip when selecting text'],
                ['floatingPlayerDefaultOpen', 'Show floating player automatically on pages'],
                ['autoOpenPdfReader', 'Automatically open web PDFs in Readify PDF Reader'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings[field]}
                  onChange={(e) => setSettings({ ...settings, [field]: e.target.checked })}
                  className="accent-indigo-600"
                />
                {label}
              </label>
            ))}

            <div className="pt-2 border-t border-zinc-800 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Smart Skip Rules
              </div>
              {(
                [
                  ['skipHeadersFooters', 'Skip site headers, navbars, sidebars & footers'],
                  ['skipCitations', 'Skip bracketed citations ([1], [2, 3])'],
                  ['skipUrls', 'Skip raw URLs (https://...)'],
                  ['skipCodeBlocks', 'Skip multi-line code blocks (<pre>)'],
                  ['skipParentheses', 'Skip parenthetical remarks (...)'],
                  ['skipTables', 'Skip HTML tables'],
                ] as const
              ).map(([field, label]) => (
                <label key={field} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.skipRules[field]}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        skipRules: { ...settings.skipRules, [field]: e.target.checked },
                      })
                    }
                    className="accent-indigo-600"
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        </section>

        <section className={cardCls}>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Palette className="w-4 h-4 text-violet-400" />
            Highlighting, Guardrails & Cache
          </h2>
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-zinc-400 mb-1">Player Theme</label>
                <select
                  value={settings.theme}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      theme: e.target.value as ExtensionSettings['theme'],
                    })
                  }
                  className={inputCls}
                >
                  <option value="auto">Auto (System)</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">Highlight Renderer</label>
                <select
                  value={settings.highlight.renderMode}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      highlight: {
                        ...settings.highlight,
                        renderMode: e.target.value as 'auto' | 'overlay',
                      },
                    })
                  }
                  className={inputCls}
                >
                  <option value="auto">Auto (CSS.highlights + Shadow Overlay)</option>
                  <option value="overlay">Always Rounded Overlay Pills</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-zinc-400 mb-1 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-amber-400" />
                Warn before reading pages larger than (characters, 0 = off)
              </label>
              <input
                type="number"
                min={0}
                step={5000}
                value={settings.largePageWarnThreshold}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    largePageWarnThreshold: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className={`${inputCls} font-mono`}
              />
            </div>

            <div>
              <label className="block text-zinc-400 mb-1">
                Disabled Domains (one hostname per line)
              </label>
              <textarea
                rows={3}
                value={disabledHostsText}
                onChange={(e) => setDisabledHostsText(e.target.value)}
                placeholder="mail.google.com&#10;docs.google.com"
                className={`${inputCls} font-mono text-xs`}
              />
            </div>

            <div className="pt-2 border-t border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-zinc-300">
                <Database className="w-4 h-4 text-indigo-400" />
                <span>
                  Audio Cache: <strong>{cacheStats.entries}</strong> chunks (
                  {formatBytes(cacheStats.totalBytes)})
                </span>
              </div>
              <button
                type="button"
                onClick={() => void clearCache()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-rose-600/20 hover:text-rose-300 text-xs transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Shortcuts & Local File Access Info */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-indigo-400" />
            Keyboard Shortcuts & Local PDF Tip
          </h2>
          <span className="text-[11px] text-zinc-400 font-mono">
            Customize at chrome://extensions/shortcuts
          </span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
          {[
            ['Alt+Shift+P', 'Play / Pause page'],
            ['Alt+Shift+S', 'Read selection'],
            ['Alt+Shift+Left', 'Previous block'],
            ['Alt+Shift+Right', 'Next block'],
          ].map(([keys, desc]) => (
            <div key={keys} className="p-2.5 rounded-xl bg-zinc-950/70 border border-zinc-800">
              <div className="font-mono text-indigo-300 font-semibold">{keys}</div>
              <div className="text-zinc-400 text-[11px] mt-0.5">{desc}</div>
            </div>
          ))}
        </div>
        <p className="text-xs text-zinc-400">
          <strong>Local PDFs:</strong> To open <code className="text-zinc-200">file:///*.pdf</code>{' '}
          URLs directly, enable <em>"Allow access to file URLs"</em> on{' '}
          <code className="text-zinc-200">chrome://extensions</code>. You can also drag-and-drop
          any local PDF directly into the built-in PDF Reader without enabling file URLs.
        </p>
      </section>
    </div>
  );
};
