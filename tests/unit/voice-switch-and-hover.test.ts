import { describe, expect, it, vi } from 'vitest';
import { HoverAndSelectionTriggers } from '../../src/content/hover-play';
import { pickVoiceForModelSwitch } from '../../src/content/player/VoiceDrawer';
import type { VoiceInfo } from '../../src/shared/types';

const SAMPLE_VOICES: VoiceInfo[] = [
  {
    id: 'harper_32',
    provider: 'speechify',
    name: 'Harper',
    locale: 'en-US',
    gender: 'female',
    staffPickRank: 1,
    models: [
      { id: 'simba-3.5', label: 'Simba 3.5' },
      { id: 'simba-3.2', label: 'Simba 3.2' },
    ],
  },
  {
    id: 'dominic_32',
    provider: 'speechify',
    name: 'Dominic',
    locale: 'en-US',
    gender: 'male',
    staffPickRank: 2,
    models: [
      { id: 'simba-3.5', label: 'Simba 3.5' },
      { id: 'simba-3.2', label: 'Simba 3.2' },
    ],
  },
  {
    id: 'george',
    provider: 'speechify',
    name: 'George',
    locale: 'en-US',
    gender: 'male',
    staffPickRank: 5,
    models: [
      { id: 'simba-3.5', label: 'Simba 3.5' },
      { id: 'simba-3.0', label: 'Simba 3.0' },
    ],
  },
  {
    id: 'isabelle-agent',
    provider: 'speechify',
    name: 'Isabelle',
    locale: 'en-US',
    gender: 'female',
    models: [{ id: 'simba-3.5', label: 'Simba 3.5' }],
  },
];

describe('pickVoiceForModelSwitch', () => {
  it('keeps the exact same voice when it supports the newly selected model', () => {
    const picked = pickVoiceForModelSwitch(SAMPLE_VOICES, 'harper_32', 'simba-3.2');
    expect(picked?.id).toBe('harper_32');
  });

  it('auto-selects a locale + gender matched compatible voice when active voice does not support the new model', () => {
    // George (en-US male, simba-3.5 only) -> switching to simba-3.2 picks Dominic (en-US male, simba-3.2)
    const malePick = pickVoiceForModelSwitch(SAMPLE_VOICES, 'george', 'simba-3.2');
    expect(malePick?.id).toBe('dominic_32');

    // Isabelle (en-US female, simba-3.5 only) -> switching to simba-3.2 picks Harper (en-US female, simba-3.2)
    const femalePick = pickVoiceForModelSwitch(SAMPLE_VOICES, 'isabelle-agent', 'simba-3.2');
    expect(femalePick?.id).toBe('harper_32');
  });

  it('matches voice base name across model suffixes when available', () => {
    const voices: VoiceInfo[] = [
      ...SAMPLE_VOICES,
      {
        id: 'george_32',
        provider: 'speechify',
        name: 'George',
        locale: 'en-US',
        gender: 'male',
        models: [{ id: 'simba-3.2', label: 'Simba 3.2' }],
      },
    ];
    const picked = pickVoiceForModelSwitch(voices, 'george', 'simba-3.2');
    expect(picked?.id).toBe('george_32');
  });
});

describe('HoverAndSelectionTriggers gutter corridor', () => {
  it('keeps the hover play button visible when moving across the left gutter gap off the paragraph', () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML =
        '<main id="main"><p id="target-p">This is a sufficiently long paragraph with more than thirty-two characters for hover play testing.</p></main>';
      const main = document.getElementById('main')!;
      const p = document.getElementById('target-p')!;

      // Mock paragraph bounding box at x=[100..600], y=[100..140]
      vi.spyOn(p, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 100,
        right: 600,
        bottom: 140,
        width: 500,
        height: 40,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      });

      const onPlayFromElement = vi.fn();
      const triggers = new HoverAndSelectionTriggers({
        hoverEnabled: true,
        selectionEnabled: false,
        onPlayFromElement,
        onPlaySelection: vi.fn(),
      });

      const rafOrig = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };

      const elementFromPointMock = vi.fn();
      (document as unknown as { elementFromPoint: typeof elementFromPointMock }).elementFromPoint =
        elementFromPointMock;

      // 1. Move pointer over paragraph -> play button appears at left=68, top=102
      elementFromPointMock.mockReturnValue(p);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 150, clientY: 115 }));

      const host = document.getElementById('sai-reader-hover-host')!;
      const btn = host.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="sai-hover-play-btn"]')!;
      expect(btn.style.display).toBe('flex');
      expect(btn.style.left).toBe('68px');

      // 2. Move pointer into the gap between paragraph (100px) and button right edge (94px) -> elementFromPoint returns <main>
      elementFromPointMock.mockReturnValue(main);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 96, clientY: 115 }));
      vi.advanceTimersByTime(500);
      expect(btn.style.display).toBe('flex');

      // 3. Move pointer onto button (left=68..94, top=102..128) and click -> triggers onPlayFromElement(p)
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 80, clientY: 115 }));
      btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      btn.click();

      expect(onPlayFromElement).toHaveBeenCalledTimes(1);
      expect(onPlayFromElement).toHaveBeenCalledWith(p);

      globalThis.requestAnimationFrame = rafOrig;
      triggers.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
