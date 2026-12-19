import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Star,
  Volume2,
  X,
} from 'lucide-react';
import type {
  BackgroundRequest,
  ContentPushMessage,
  VoiceListResponse,
} from '../../shared/messages';
import type { ExtensionSettings, ProviderId, VoiceInfo } from '../../shared/types';

interface VoiceDrawerProps {
  dark: boolean;
  settings: ExtensionSettings;
  activeProvider: ProviderId;
  activeModel: string;
  activeVoiceId: string;
  onSelectVoice: (
    provider: ProviderId,
    voiceId: string,
    model: string,
    voiceName: string,
    avatarUrl?: string
  ) => void;
  onToggleFavorite: (key: string) => void;
  onClose: () => void;
}

const PROVIDERS: Array<{ id: ProviderId; label: string }> = [
  { id: 'speechify', label: 'Speechify' },
  { id: 'elevenlabs', label: 'ElevenLabs' },
  { id: 'openai-compat', label: 'Local / OAI' },
  { id: 'web-speech', label: 'Browser' },
];

const SPEECHIFY_MODELS = [
  { id: 'simba-3.5', label: 'Simba 3.5', hint: '48 langs' },
  { id: 'simba-3.2', label: 'Simba 3.2', hint: 'Expressive EN' },
  { id: 'simba-3.0', label: 'Simba 3.0', hint: 'Legacy' },
];

type FilterTab = 'all' | 'staff' | 'favorites' | 'personal';

/**
 * Picks the best voice compatible with `modelId` when switching Speechify models
 * during playback so the switch always takes effect immediately even if the
 * previously active voice only exists on another Simba model.
 */
export function pickVoiceForModelSwitch(
  voices: VoiceInfo[],
  activeVoiceId: string,
  modelId: string
): VoiceInfo | null {
  const compatible = voices.filter((v) => v.models.some((m) => m.id === modelId));
  if (compatible.length === 0) return null;

  const exact = compatible.find((v) => v.id === activeVoiceId);
  if (exact) return exact;

  // Try to match base voice name (e.g. "harper" <-> "harper_32")
  const curr = voices.find((v) => v.id === activeVoiceId);
  const currBase = (curr?.name || activeVoiceId.replace(/_\d+$/, '')).toLowerCase();
  const sameName = compatible.find(
    (v) =>
      v.name.toLowerCase() === currBase ||
      v.id.replace(/_\d+$/, '').toLowerCase() === currBase
  );
  if (sameName) return sameName;

  // Otherwise prefer matching locale + gender among staff picks, else top staff pick
  const sameLocaleGender = compatible.find(
    (v) =>
      curr &&
      v.locale === curr.locale &&
      (!curr.gender || v.gender === curr.gender) &&
      v.staffPickRank !== undefined
  );
  if (sameLocaleGender) return sameLocaleGender;

  const sameLocale = compatible.find(
    (v) => curr && v.locale.slice(0, 2) === curr.locale.slice(0, 2) && v.staffPickRank !== undefined
  );
  if (sameLocale) return sameLocale;

  return compatible[0];
}

export const VoiceDrawer: React.FC<VoiceDrawerProps> = ({
  dark,
  settings,
  activeProvider,
  activeModel,
  activeVoiceId,
  onSelectVoice,
  onToggleFavorite,
  onClose,
}) => {
  const [providerTab, setProviderTab] = useState<ProviderId>(activeProvider);
  const [selectedModel, setSelectedModel] = useState<string>(() =>
    activeProvider === 'speechify'
      ? activeModel || settings.providers.speechify.model
      : activeModel
  );
  const [voices, setVoices] = useState<VoiceInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState<FilterTab>('staff');
  const [localeFilter, setLocaleFilter] = useState<string>('en');
  const [genderFilter, setGenderFilter] = useState<string>('all');
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  // Keep selectedModel synced when activeModel updates externally on the same provider
  useEffect(() => {
    if (providerTab === activeProvider && activeModel) {
      setSelectedModel(activeModel);
    }
  }, [activeModel, activeProvider, providerTab]);

  const fetchVoices = async (prov: ProviderId, forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'LIST_VOICES',
        provider: prov,
        forceRefresh,
      } satisfies BackgroundRequest)) as VoiceListResponse;
      if (!res?.ok) {
        setError(res?.error || 'Failed to load voices');
        setVoices([]);
      } else {
        setVoices(res.voices || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setVoices([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSwitchNotice(null);
    void fetchVoices(providerTab, false);
    if (providerTab === 'speechify') {
      setSelectedModel(
        activeProvider === 'speechify'
          ? activeModel || settings.providers.speechify.model
          : settings.providers.speechify.model
      );
      setFilterTab('staff');
    } else if (providerTab === 'elevenlabs') {
      setSelectedModel(settings.providers.elevenlabs.model);
      setFilterTab('all');
    } else if (providerTab === 'openai-compat') {
      setSelectedModel(settings.providers['openai-compat'].model);
      setFilterTab('all');
    } else {
      setSelectedModel('browser');
      setFilterTab('all');
    }
  }, [providerTab]);

  // Auto-reset preview Stop button when offscreen preview clip finishes playing
  useEffect(() => {
    const onMsg = (rawMsg: unknown) => {
      const msg = rawMsg as ContentPushMessage;
      if (msg?.type === 'PREVIEW_ENDED') {
        setPreviewingId(null);
      }
    };
    chrome.runtime.onMessage.addListener(onMsg);
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      chrome.runtime
        .sendMessage({ type: 'STOP_PREVIEW_AUDIO' } satisfies BackgroundRequest)
        .catch(() => {});
    };
  }, []);

  const favoriteSet = useMemo(() => new Set(settings.favoriteVoices), [settings.favoriteVoices]);

  const locales = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of voices) {
      const lang = (v.locale || 'en-US').split('-')[0].toLowerCase();
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14);
  }, [voices]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return voices
      .filter((v) => {
        if (providerTab === 'speechify' && selectedModel) {
          const supports = v.models.some((m) => m.id === selectedModel);
          if (!supports) return false;
        }
        if (filterTab === 'staff' && providerTab === 'speechify') {
          if (v.staffPickRank === undefined && v.type !== 'personal') return false;
        }
        if (filterTab === 'favorites') {
          if (!favoriteSet.has(`${v.provider}:${v.id}`)) return false;
        }
        if (filterTab === 'personal') {
          if (v.type !== 'personal') return false;
        }
        if (localeFilter !== 'all' && providerTab === 'speechify') {
          const lang = (v.locale || '').toLowerCase();
          if (!lang.startsWith(localeFilter)) return false;
        }
        if (genderFilter !== 'all' && v.gender !== genderFilter) {
          return false;
        }
        if (q) {
          const hay = `${v.name} ${v.id} ${v.locale} ${(v.tags ?? []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .slice(0, 120);
  }, [voices, providerTab, selectedModel, filterTab, localeFilter, genderFilter, search, favoriteSet]);

  const handleModelSwitch = (modelId: string) => {
    setSelectedModel(modelId);
    setSwitchNotice(null);

    const chosen = pickVoiceForModelSwitch(voices, activeVoiceId, modelId);
    if (chosen) {
      onSelectVoice('speechify', chosen.id, modelId, chosen.name, chosen.avatarUrl);
      if (chosen.id !== activeVoiceId) {
        setSwitchNotice(`Switched to ${modelId} · ${chosen.name}`);
      }
      return;
    }

    // Fallback when catalog is still loading or empty: hot-swap model directly with current/default voice
    const fallbackVoice =
      activeProvider === 'speechify'
        ? activeVoiceId || settings.providers.speechify.voiceId || 'harper_32'
        : settings.providers.speechify.voiceId || 'harper_32';
    onSelectVoice('speechify', fallbackVoice, modelId, fallbackVoice);
  };

  const handlePreview = (e: React.MouseEvent, voice: VoiceInfo) => {
    e.stopPropagation();
    if (!voice.previewAudioUrl) return;
    if (previewingId === voice.id) {
      setPreviewingId(null);
      chrome.runtime
        .sendMessage({ type: 'STOP_PREVIEW_AUDIO' } satisfies BackgroundRequest)
        .catch(() => {});
      return;
    }
    setPreviewingId(voice.id);
    chrome.runtime
      .sendMessage({
        type: 'PREVIEW_VOICE_AUDIO',
        url: voice.previewAudioUrl,
      } satisfies BackgroundRequest)
      .catch(() => {});
  };

  const surface = dark
    ? 'bg-zinc-900/95 border-zinc-700/80 text-zinc-100'
    : 'bg-white/95 border-zinc-200 text-zinc-900';
  const subtle = dark ? 'text-zinc-400' : 'text-zinc-500';
  const chipOff = dark
    ? 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200';
  const inputCls = dark
    ? 'bg-zinc-800/90 border-zinc-700 text-zinc-100 placeholder-zinc-500'
    : 'bg-zinc-50 border-zinc-200 text-zinc-900 placeholder-zinc-400';

  return (
    <div
      className={`w-[368px] max-h-[470px] flex flex-col rounded-2xl border sai-panel-shadow backdrop-blur-xl overflow-hidden ${surface}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className={`flex items-center justify-between px-3.5 py-2.5 border-b ${dark ? 'border-zinc-800' : 'border-zinc-100'}`}>
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-indigo-500" />
          <span className="text-xs font-semibold tracking-tight">Voices & Models</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Refresh voice catalog"
            onClick={() => void fetchVoices(providerTab, true)}
            className={`p-1 rounded-lg transition cursor-pointer ${dark ? 'hover:bg-zinc-800 text-zinc-400' : 'hover:bg-zinc-100 text-zinc-500'}`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            title="Close"
            onClick={onClose}
            className={`p-1 rounded-lg transition cursor-pointer ${dark ? 'hover:bg-zinc-800 text-zinc-400' : 'hover:bg-zinc-100 text-zinc-500'}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Provider Tabs */}
      <div className={`grid grid-cols-4 gap-1 p-1.5 border-b ${dark ? 'border-zinc-800 bg-zinc-950/40' : 'border-zinc-100 bg-zinc-50/70'}`}>
        {PROVIDERS.map((p) => {
          const active = providerTab === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setProviderTab(p.id)}
              className={`px-1.5 py-1 rounded-lg text-[11px] font-medium transition text-center whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-indigo-600 text-white'
                  : dark
                    ? 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70'
                    : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/70'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* Speechify Model Selector */}
      {providerTab === 'speechify' && (
        <div className="px-3 pt-2.5 pb-1 space-y-1.5">
          <div className="flex items-center gap-1.5">
            {SPEECHIFY_MODELS.map((m) => {
              const active = selectedModel === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`sai-model-${m.id}`}
                  onClick={() => handleModelSwitch(m.id)}
                  className={`flex-1 px-2 py-1.5 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? 'border-indigo-500 bg-indigo-600/15 text-indigo-400'
                      : dark
                        ? 'border-zinc-800 bg-zinc-800/40 text-zinc-300 hover:border-zinc-700'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300'
                  }`}
                >
                  <div className={`text-[11px] font-semibold ${active ? (dark ? 'text-indigo-300' : 'text-indigo-700') : ''}`}>
                    {m.label}
                  </div>
                  <div className={`text-[9px] ${subtle}`}>{m.hint}</div>
                </button>
              );
            })}
          </div>
          {switchNotice && (
            <div className="text-[10px] text-indigo-400 px-1 font-medium">{switchNotice}</div>
          )}
        </div>
      )}

      {/* Search & Clean Two-Row Filter Bar */}
      <div className="px-3 py-2 space-y-2">
        <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl border focus-within:ring-2 focus-within:ring-indigo-500/40 ${inputCls}`}>
          <Search className={`w-3.5 h-3.5 shrink-0 ${subtle}`} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voice name, accent, tag..."
            className="w-full bg-transparent text-xs outline-none"
          />
        </div>

        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            {(['staff', 'all', 'favorites', 'personal'] as FilterTab[]).map((tab) => {
              if (providerTab !== 'speechify' && (tab === 'staff' || tab === 'personal')) return null;
              const active = filterTab === tab;
              const label =
                tab === 'staff'
                  ? 'Featured'
                  : tab === 'all'
                    ? 'All'
                    : tab === 'favorites'
                      ? 'Saved'
                      : 'Clones';
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilterTab(tab)}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-medium transition cursor-pointer ${
                    active ? 'bg-indigo-600 text-white' : chipOff
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {providerTab === 'speechify' && (
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={localeFilter}
                onChange={(e) => setLocaleFilter(e.target.value)}
                className={`px-1.5 py-0.5 rounded-lg border text-[10px] outline-none ${inputCls}`}
                aria-label="Filter language"
              >
                <option value="all">All</option>
                {locales.map(([lang, count]) => (
                  <option key={lang} value={lang}>
                    {lang.toUpperCase()} ({count})
                  </option>
                ))}
              </select>

              <select
                value={genderFilter}
                onChange={(e) => setGenderFilter(e.target.value)}
                className={`px-1.5 py-0.5 rounded-lg border text-[10px] outline-none ${inputCls}`}
                aria-label="Filter gender"
              >
                <option value="all">Gender</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Voice List */}
      <div className="flex-1 overflow-y-auto sai-scroll px-2 pb-2 space-y-1 min-h-[170px]">
        {loading && (
          <div className={`flex items-center justify-center gap-2 py-10 text-xs ${subtle}`}>
            <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
            <span>Loading voices...</span>
          </div>
        )}

        {!loading && error && (
          <div className="mx-1 my-2 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-400">
            <p className="font-medium mb-1">Could not load voices</p>
            <p className="text-[11px] opacity-90">{error}</p>
          </div>
        )}

        {!loading && !error && filtered.length === 0 && (
          <div className={`text-center py-8 text-xs ${subtle}`}>
            No voices match your filters. Try switching to "All" or clearing search.
          </div>
        )}

        {!loading &&
          !error &&
          filtered.map((voice) => {
            const isSelected =
              voice.provider === activeProvider &&
              voice.id === activeVoiceId &&
              (voice.provider !== 'speechify' || selectedModel === activeModel);
            const favKey = `${voice.provider}:${voice.id}`;
            const isFav = favoriteSet.has(favKey);
            const isPreviewing = previewingId === voice.id;
            const targetModel = selectedModel || voice.models[0]?.id || 'simba-3.5';

            return (
              <div
                key={favKey}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSwitchNotice(null);
                  onSelectVoice(
                    voice.provider,
                    voice.id,
                    targetModel,
                    voice.name,
                    voice.avatarUrl
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSwitchNotice(null);
                    onSelectVoice(
                      voice.provider,
                      voice.id,
                      targetModel,
                      voice.name,
                      voice.avatarUrl
                    );
                  }
                }}
                className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer transition border ${
                  isSelected
                    ? dark
                      ? 'bg-indigo-600/20 border-indigo-500/60'
                      : 'bg-indigo-50 border-indigo-300'
                    : dark
                      ? 'border-transparent hover:bg-zinc-800/80'
                      : 'border-transparent hover:bg-zinc-100/90'
                }`}
              >
                {voice.avatarUrl ? (
                  <img
                    src={voice.avatarUrl}
                    alt={voice.name}
                    className="w-8 h-8 rounded-full object-cover shrink-0 ring-1 ring-black/10"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full shrink-0 sai-avatar-bg text-white text-xs font-semibold flex items-center justify-center">
                    {voice.name.slice(0, 2).toUpperCase()}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold truncate">{voice.name}</span>
                    {voice.type === 'personal' && (
                      <span className="px-1.5 py-0.2 rounded-full bg-violet-500/20 text-violet-400 text-[9px] font-semibold">
                        CLONE
                      </span>
                    )}
                    {isSelected && <Check className="w-3.5 h-3.5 text-indigo-500 shrink-0" />}
                  </div>
                  <div className={`text-[10px] truncate ${subtle}`}>
                    {voice.locale}
                    {voice.gender ? ` · ${voice.gender}` : ''}
                    {voice.tags && voice.tags.length > 0 ? ` · ${voice.tags.slice(0, 2).join(', ')}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {voice.previewAudioUrl && (
                    <button
                      type="button"
                      title={isPreviewing ? 'Stop preview' : 'Preview voice (free)'}
                      onClick={(e) => handlePreview(e, voice)}
                      className={`p-1.5 rounded-lg transition cursor-pointer ${
                        isPreviewing
                          ? 'bg-indigo-600 text-white'
                          : dark
                            ? 'hover:bg-zinc-700 text-zinc-400 hover:text-zinc-100'
                            : 'hover:bg-zinc-200 text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      {isPreviewing ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    title={isFav ? 'Remove favorite' : 'Pin favorite'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(favKey);
                    }}
                    className={`p-1.5 rounded-lg transition cursor-pointer ${
                      isFav
                        ? 'text-amber-400'
                        : dark
                          ? 'text-zinc-500 hover:text-zinc-300'
                          : 'text-zinc-400 hover:text-zinc-700'
                    }`}
                  >
                    <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                  </button>
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
};
