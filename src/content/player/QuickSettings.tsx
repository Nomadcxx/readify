import React from 'react';
import { ExternalLink, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { ExtensionSettings, SessionStats } from '../../shared/types';

interface QuickSettingsProps {
  dark: boolean;
  settings: ExtensionSettings;
  stats: SessionStats;
  onUpdateSettings: (patch: Partial<ExtensionSettings>) => void;
  onRescan: () => void;
  onOpenOptions: () => void;
}

export const QuickSettings: React.FC<QuickSettingsProps> = ({
  dark,
  settings,
  stats,
  onUpdateSettings,
  onRescan,
  onOpenOptions,
}) => {
  const surface = dark
    ? 'bg-zinc-900/95 border-zinc-700/80 text-zinc-100'
    : 'bg-white/95 border-zinc-200 text-zinc-900';
  const subtle = dark ? 'text-zinc-400' : 'text-zinc-500';
  const divider = dark ? 'border-zinc-800' : 'border-zinc-100';

  const toggleRow = (label: string, checked: boolean, onChange: (val: boolean) => void) => (
    <label className="flex items-center justify-between py-1 cursor-pointer select-none text-xs">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-3.5 h-3.5 accent-indigo-600 rounded cursor-pointer"
      />
    </label>
  );

  return (
    <div
      className={`w-64 p-3 rounded-2xl border sai-panel-shadow backdrop-blur-xl space-y-2.5 ${surface}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-500" />
        <span>Reading Controls</span>
      </div>

      <div className={`space-y-0.5 border-b pb-2 ${divider}`}>
        {toggleRow('Highlight spoken text', settings.highlight.enabled, (enabled) =>
          onUpdateSettings({ highlight: { ...settings.highlight, enabled } })
        )}
        {toggleRow('Auto-scroll page', settings.highlight.autoScroll, (autoScroll) =>
          onUpdateSettings({ highlight: { ...settings.highlight, autoScroll } })
        )}
        {toggleRow('Hover play button', settings.hoverPlayEnabled, (hoverPlayEnabled) =>
          onUpdateSettings({ hoverPlayEnabled })
        )}
      </div>

      <div className={`space-y-0.5 border-b pb-2 ${divider}`}>
        <div className={`text-[10px] font-semibold uppercase tracking-wider mb-1 ${subtle}`}>
          Skip Content
        </div>
        {toggleRow('Headers, navs & footers', settings.skipRules.skipHeadersFooters, (v) =>
          onUpdateSettings({ skipRules: { ...settings.skipRules, skipHeadersFooters: v } })
        )}
        {toggleRow('Citations [1], [2]', settings.skipRules.skipCitations, (v) =>
          onUpdateSettings({ skipRules: { ...settings.skipRules, skipCitations: v } })
        )}
        {toggleRow('Raw URLs', settings.skipRules.skipUrls, (v) =>
          onUpdateSettings({ skipRules: { ...settings.skipRules, skipUrls: v } })
        )}
        {toggleRow('Code blocks', settings.skipRules.skipCodeBlocks, (v) =>
          onUpdateSettings({ skipRules: { ...settings.skipRules, skipCodeBlocks: v } })
        )}
        {toggleRow('Parentheses (...)', settings.skipRules.skipParentheses, (v) =>
          onUpdateSettings({ skipRules: { ...settings.skipRules, skipParentheses: v } })
        )}
      </div>

      <div className={`text-[11px] flex items-center justify-between ${subtle}`}>
        <span>Session billed:</span>
        <span className="font-mono font-medium">
          {stats.billedChars.toLocaleString()} chars ({stats.cacheHits} cached)
        </span>
      </div>

      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={onRescan}
          className={`flex-1 flex items-center justify-center gap-1 py-1.5 rounded-xl text-[11px] font-medium transition ${
            dark ? 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200' : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-800'
          }`}
        >
          <RefreshCw className="w-3 h-3" />
          <span>Re-scan</span>
        </button>
        <button
          type="button"
          onClick={onOpenOptions}
          className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-xl text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition"
        >
          <span>Settings</span>
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
