import type { OffscreenCommand } from '../shared/messages';

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
let creatingPromise: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  });
  return contexts.length > 0;
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;

  if (creatingPromise) {
    await creatingPromise;
    return;
  }

  creatingPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification:
        'Play synthesized TTS audio chunks continuously across tab switches with word-level sync and Media Session controls.',
    })
    .finally(() => {
      creatingPromise = null;
    });

  await creatingPromise;
}

export async function sendOffscreenCommand(cmd: OffscreenCommand): Promise<void> {
  await ensureOffscreenDocument();
  await chrome.runtime.sendMessage(cmd);
}
