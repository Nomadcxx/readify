import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PLAYER_HOST_TAG } from '../extractor/shadow-walker';
import { FloatingPlayer, type FloatingPlayerProps } from './FloatingPlayer';
import playerCss from './player.css?inline';

export class ShadowPlayerHost {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private root: Root | null = null;

  mount(props: FloatingPlayerProps): void {
    if (!this.host || !this.host.isConnected) {
      const existing = document.querySelector(PLAYER_HOST_TAG.toLowerCase()) as HTMLElement | null;
      this.host = existing ?? document.createElement(PLAYER_HOST_TAG.toLowerCase());
      Object.assign(this.host.style, {
        all: 'initial',
        position: 'fixed',
        zIndex: '2147483646',
        pointerEvents: 'none',
      });
      (document.body || document.documentElement).appendChild(this.host);

      this.shadow = this.host.shadowRoot ?? this.host.attachShadow({ mode: 'open' });
      this.shadow.textContent = '';

      const styleEl = document.createElement('style');
      styleEl.textContent = playerCss;
      this.shadow.appendChild(styleEl);

      const appContainer = document.createElement('div');
      this.shadow.appendChild(appContainer);
      this.root = createRoot(appContainer);
    }

    this.root?.render(React.createElement(FloatingPlayer, props));
  }

  destroy(): void {
    this.root?.unmount();
    this.root = null;
    this.host?.remove();
    this.host = null;
    this.shadow = null;
  }
}
