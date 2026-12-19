import React from 'react';
import { Gauge } from 'lucide-react';

interface SpeedPopoverProps {
  dark: boolean;
  rate: number;
  onChangeRate: (rate: number) => void;
}

const PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];

export const SpeedPopover: React.FC<SpeedPopoverProps> = ({
  dark,
  rate,
  onChangeRate,
}) => {
  const surface = dark
    ? 'bg-zinc-900/95 border-zinc-700/80 text-zinc-100'
    : 'bg-white/95 border-zinc-200 text-zinc-900';

  const wpm = Math.round(rate * 175);

  return (
    <div
      className={`w-64 p-3 rounded-2xl border sai-panel-shadow backdrop-blur-xl ${surface}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Gauge className="w-3.5 h-3.5 text-indigo-500" />
          <span>Reading Speed</span>
        </div>
        <span className="text-xs font-bold text-indigo-500 tabular-nums">
          {rate.toFixed(2).replace(/\.00$/, '.0')}×{' '}
          <span className={`font-normal text-[10px] ${dark ? 'text-zinc-400' : 'text-zinc-500'}`}>
            (~{wpm} wpm)
          </span>
        </span>
      </div>

      <input
        type="range"
        min={0.5}
        max={4.0}
        step={0.05}
        value={rate}
        onChange={(e) => onChangeRate(parseFloat(e.target.value))}
        className="w-full accent-indigo-600 cursor-pointer mb-2.5"
      />

      <div className="grid grid-cols-4 gap-1">
        {PRESETS.map((p) => {
          const active = Math.abs(rate - p) < 0.03;
          return (
            <button
              key={p}
              type="button"
              onClick={() => onChangeRate(p)}
              className={`py-1 rounded-lg text-[11px] font-medium tabular-nums transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : dark
                    ? 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
              }`}
            >
              {p}×
            </button>
          );
        })}
      </div>
    </div>
  );
};
