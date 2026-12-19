import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import * as pdfjsLib from 'pdfjs-dist';
import {
  AlertCircle,
  FileText,
  FolderOpen,
  Loader2,
  Play,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ExtractedDocument } from '../content/extractor';
import { DualLayerHighlighter } from '../content/highlighter';
import { FloatingPlayer } from '../content/player/FloatingPlayer';
import type { BackgroundRequest, ContentPushMessage } from '../shared/messages';
import { DEFAULT_SETTINGS } from '../shared/storage';
import type {
  ExtensionSettings,
  PlaybackStateSnapshot,
  ProviderId,
} from '../shared/types';
import { extractPdfDocumentFromLayers, type RenderedPdfPageLayer } from './pdf-extractor';
import './pdf-viewer.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');

interface LazyPageRecord {
  pageNumber: number;
  page: pdfjsLib.PDFPageProxy;
  viewport: pdfjsLib.PageViewport;
  canvas: HTMLCanvasElement;
  rendered: boolean;
  rendering: boolean;
}

const PdfViewerApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [state, setState] = useState<PlaybackStateSnapshot>({
    tabId: null,
    status: 'idle',
    provider: 'speechify',
    model: 'simba-3.5',
    voiceId: 'harper_32',
    voiceName: 'Harper',
    playbackRate: 1.0,
    volume: 1.0,
    totalChunks: 0,
    currentChunkIndex: 0,
    sync: null,
    pageTitle: 'PDF Reader',
    pageUrl: location.href,
    stats: { billedChars: 0, cacheHits: 0, totalCharsInDoc: 0, completedChars: 0 },
  });

  const [docTitle, setDocTitle] = useState<string>('Open a PDF to read aloud');
  const [pageCount, setPageCount] = useState<number>(0);
  const [scale, setScale] = useState<number>(1.35);
  const [loadingPdf, setLoadingPdf] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [permissionPromptUrl, setPermissionPromptUrl] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [isFollowingScroll, setIsFollowingScroll] = useState<boolean>(true);
  const [pendingConfirm, setPendingConfirm] = useState<{
    doc: ExtractedDocument;
    startChunkIndex: number;
  } | null>(null);

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const pagesContainerRef = useRef<HTMLDivElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const extractedRef = useRef<ExtractedDocument | null>(null);
  const highlighterRef = useRef<DualLayerHighlighter | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const settingsRef = useRef<ExtensionSettings>(DEFAULT_SETTINGS);
  const currentTabIdRef = useRef<number | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
    highlighterRef.current?.updateSettings(settings.highlight);
  }, [settings]);

  useEffect(() => {
    const hl = new DualLayerHighlighter(document, settingsRef.current.highlight, (following) => {
      setIsFollowingScroll(following);
    });
    highlighterRef.current = hl;

    void (async () => {
      const tab = await chrome.tabs.getCurrent().catch(() => undefined);
      const myTabId = tab?.id ?? null;
      currentTabIdRef.current = myTabId;
      const [s, st] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'GET_SETTINGS' } satisfies BackgroundRequest) as Promise<ExtensionSettings>,
        chrome.runtime.sendMessage({
          type: 'GET_STATE',
          tabId: myTabId ?? undefined,
        } satisfies BackgroundRequest) as Promise<PlaybackStateSnapshot>,
      ]);
      if (s) setSettings(s);
      if (st) setState(st);
    })();

    const onMessage = (rawMsg: unknown) => {
      const msg = rawMsg as ContentPushMessage;
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'STATE_UPDATE') {
        setState(msg.state);
        if (msg.state.status === 'idle') {
          highlighterRef.current?.clear();
        }
      } else if (msg.type === 'SYNC_TICK') {
        setState((prev) => ({ ...prev, sync: msg.sync }));
        highlighterRef.current?.highlightSync(extractedRef.current, msg.sync);
      } else if (msg.type === 'SETTINGS_UPDATED') {
        setSettings(msg.settings);
      } else if (msg.type === 'CMD_STOP') {
        highlighterRef.current?.clear();
      }
    };

    chrome.runtime.onMessage.addListener(onMessage);
    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      observerRef.current?.disconnect();
      hl.destroy();
    };
  }, []);

  /**
   * Builds sized page shells + text layers cleanly and lazily renders high-DPI
   * canvases ONLY for pages near the viewport via IntersectionObserver so large
   * multi-hundred-page PDFs open quickly without exhausting GPU memory.
   */
  const renderAllPages = useCallback(
    async (pdf: pdfjsLib.PDFDocumentProxy, renderScale: number) => {
      const container = pagesContainerRef.current;
      if (!container) return;
      observerRef.current?.disconnect();
      container.textContent = '';
      highlighterRef.current?.clear();

      const layers: RenderedPdfPageLayer[] = [];
      const recordsByWrap = new WeakMap<Element, LazyPageRecord>();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      const renderCanvasFor = async (rec: LazyPageRecord) => {
        if (rec.rendered || rec.rendering) return;
        rec.rendering = true;
        try {
          rec.canvas.width = Math.floor(rec.viewport.width * dpr);
          rec.canvas.height = Math.floor(rec.viewport.height * dpr);
          const canvasCtx = rec.canvas.getContext('2d');
          if (canvasCtx) {
            await rec.page.render({
              canvasContext: canvasCtx,
              canvas: rec.canvas,
              viewport: rec.viewport,
              transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            }).promise;
          }
          rec.rendered = true;
        } finally {
          rec.rendering = false;
        }
      };

      const reclaimOffscreenCanvas = (rec: LazyPageRecord) => {
        if (!rec.rendered || rec.rendering || pdf.numPages <= 12) return;
        rec.canvas.width = 0;
        rec.canvas.height = 0;
        rec.rendered = false;
      };

      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const rec = recordsByWrap.get(entry.target);
            if (!rec) continue;
            if (entry.isIntersecting) {
              void renderCanvasFor(rec);
            } else {
              reclaimOffscreenCanvas(rec);
            }
          }
        },
        {
          root: mainScrollRef.current,
          rootMargin: '700px 0px',
        }
      );
      observerRef.current = observer;

      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: renderScale });

        const pageWrap = document.createElement('div');
        pageWrap.className = 'pdf-page-wrapper';
        pageWrap.dataset.pageNumber = String(p);
        pageWrap.style.width = `${viewport.width}px`;
        pageWrap.style.height = `${viewport.height}px`;

        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page-canvas';
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        pageWrap.appendChild(canvas);

        const textLayerEl = document.createElement('div');
        textLayerEl.className = 'textLayer';
        textLayerEl.style.setProperty('--total-scale-factor', String(viewport.scale));
        textLayerEl.style.width = `${viewport.width}px`;
        textLayerEl.style.height = `${viewport.height}px`;
        pageWrap.appendChild(textLayerEl);

        container.appendChild(pageWrap);

        const rec: LazyPageRecord = {
          pageNumber: p,
          page,
          viewport,
          canvas,
          rendered: false,
          rendering: false,
        };
        recordsByWrap.set(pageWrap, rec);
        observer.observe(pageWrap);

        // Render first 2 pages immediately so initial paint is crisp without waiting for observer tick
        if (p <= 2) {
          await renderCanvasFor(rec);
        }

        const textContent = await page.getTextContent();
        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerEl,
          viewport,
        });
        await textLayer.render();

        layers.push({
          pageNumber: p,
          pageContainer: pageWrap,
          textLayerEl,
          pageHeightPx: viewport.height,
        });
      }

      extractedRef.current = extractPdfDocumentFromLayers(
        layers,
        settingsRef.current.skipRules,
        container
      );
    },
    []
  );

  const loadPdfFromData = useCallback(
    async (data: Uint8Array, title: string) => {
      setLoadingPdf(true);
      setPdfError(null);
      setPermissionPromptUrl(null);
      try {
        await pdfDocRef.current?.destroy();
        const task = pdfjsLib.getDocument({ data });
        const pdf = await task.promise;
        pdfDocRef.current = pdf;
        setDocTitle(title);
        document.title = `${title} — Readify PDF Reader`;
        setPageCount(pdf.numPages);
        await renderAllPages(pdf, scale);
      } catch (err) {
        setPdfError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingPdf(false);
      }
    },
    [renderAllPages, scale]
  );

  const loadPdfFromUrl = useCallback(
    async (srcUrl: string) => {
      setLoadingPdf(true);
      setPdfError(null);
      setPermissionPromptUrl(null);
      try {
        const res = await fetch(srcUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} fetching PDF`);
        }
        const buf = await res.arrayBuffer();
        const fileName = decodeURIComponent(
          srcUrl.split('/').pop()?.split('?')[0] || 'Document.pdf'
        );
        await loadPdfFromData(new Uint8Array(buf), fileName);
      } catch (err) {
        const isFile = srcUrl.startsWith('file://');
        const isHttp = srcUrl.startsWith('http://') || srcUrl.startsWith('https://');
        if (isHttp) {
          setPermissionPromptUrl(srcUrl);
        }
        setPdfError(
          isFile
            ? 'Readify could not open this local file. Drop the PDF here or click "Open Local PDF".'
            : `Could not fetch PDF directly (${err instanceof Error ? err.message : String(err)}). Grant host access below or drag-and-drop the file here.`
        );
        setLoadingPdf(false);
      }
    },
    [loadPdfFromData]
  );

  const handleGrantOriginAndRetry = async () => {
    if (!permissionPromptUrl) return;
    try {
      const origin = `${new URL(permissionPromptUrl).origin}/*`;
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (granted) {
        await loadPdfFromUrl(permissionPromptUrl);
      }
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const src = params.get('src');
    if (src) {
      void loadPdfFromUrl(src);
    }
  }, [loadPdfFromUrl]);

  const dispatchStartReading = async (doc: ExtractedDocument, startChunkIndex: number) => {
    const next = (await chrome.runtime.sendMessage({
      type: 'START_READING',
      tabId: currentTabIdRef.current ?? undefined,
      chunks: doc.chunks,
      startChunkIndex,
      pageTitle: docTitle,
      pageUrl: location.href,
      totalChars: doc.totalChars,
    } satisfies BackgroundRequest)) as PlaybackStateSnapshot;
    if (next) setState(next);
  };

  const startPdfPlayback = async (startChunkIndex = 0, skipConfirm = false) => {
    const doc = extractedRef.current;
    if (!doc || doc.chunks.length === 0) {
      setPdfError(
        'No selectable text layer found in this PDF (it may be a scanned image-only PDF).'
      );
      return;
    }
    const remaining = doc.chunks
      .slice(startChunkIndex)
      .reduce((s, c) => s + c.text.length, 0);
    if (
      !skipConfirm &&
      settings.largePageWarnThreshold > 0 &&
      remaining > settings.largePageWarnThreshold
    ) {
      setPendingConfirm({ doc, startChunkIndex });
      return;
    }
    setPendingConfirm(null);
    await dispatchStartReading(doc, startChunkIndex);
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    // Do not hijack drag-selection when user is copying text from a PDF
    if (window.getSelection()?.toString().trim()) return;
    const target = e.target as HTMLElement | null;
    const blockId = target?.closest<HTMLElement>('[data-sai-block-id]')?.dataset.saiBlockId;
    if (!blockId || !extractedRef.current) return;
    const chunkIdx = extractedRef.current.chunks.findIndex((c) => c.blockId === blockId);
    if (chunkIdx >= 0) {
      void startPdfPlayback(chunkIdx);
    }
  };

  const handleFileSelected = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setPdfError('Please select a valid PDF file.');
      return;
    }
    const buf = await file.arrayBuffer();
    await loadPdfFromData(new Uint8Array(buf), file.name);
  };

  const handleZoom = async (delta: number) => {
    const nextScale = Math.max(0.75, Math.min(2.5, Math.round((scale + delta) * 20) / 20));
    setScale(nextScale);
    if (pdfDocRef.current) {
      await renderAllPages(pdfDocRef.current, nextScale);
    }
  };

  const sendBg = async (req: BackgroundRequest) => {
    const res = (await chrome.runtime.sendMessage(req)) as PlaybackStateSnapshot | undefined;
    if (res && typeof res === 'object' && 'status' in res) {
      setState(res);
      if (res.status === 'idle') highlighterRef.current?.clear();
    }
  };

  return (
    <div
      className="h-full flex flex-col bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={() => setIsDraggingFile(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleFileSelected(f);
      }}
    >
      {/* Top Toolbar */}
      <header className="h-13 shrink-0 px-4 flex items-center justify-between gap-3 bg-zinc-900/95 border-b border-zinc-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <img src={chrome.runtime.getURL('icons/icon-32.png')} className="w-7 h-7 shrink-0" alt="Readify" />
          <span className="text-sm font-semibold truncate">{docTitle}</span>
          {pageCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-zinc-800 text-[11px] text-zinc-400 shrink-0">
              {pageCount} {pageCount === 1 ? 'page' : 'pages'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {pageCount > 0 && (
            <>
              <div className="flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => void handleZoom(-0.15)}
                  className="p-1 hover:bg-zinc-800 rounded-lg text-zinc-300 cursor-pointer"
                  title="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs font-mono px-1.5 text-zinc-300">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => void handleZoom(0.15)}
                  className="p-1 hover:bg-zinc-800 rounded-lg text-zinc-300 cursor-pointer"
                  title="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                data-testid="pdf-listen-btn"
                onClick={() => void startPdfPlayback(0)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Listen from Start
              </button>
            </>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFileSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-indigo-400" />
            Open Local PDF
          </button>
        </div>
      </header>

      {/* Main Scrollable Viewport */}
      <main ref={mainScrollRef} className="flex-1 overflow-y-auto sai-scroll relative p-6">
        {pdfError && (
          <div className="max-w-2xl mx-auto mb-4 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-3 text-sm text-rose-300">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-400" />
              <div>{pdfError}</div>
            </div>
            {permissionPromptUrl && (
              <div className="pl-8">
                <button
                  type="button"
                  onClick={() => void handleGrantOriginAndRetry()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Grant Access to {new URL(permissionPromptUrl).host} &amp; Load PDF
                </button>
              </div>
            )}
          </div>
        )}

        {loadingPdf && (
          <div className="flex flex-col items-center justify-center py-24 gap-3 text-zinc-400">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
            <span className="text-sm">Rendering PDF pages &amp; text layer...</span>
          </div>
        )}

        {!loadingPdf && pageCount === 0 && (
          <div
            onClick={() => fileInputRef.current?.click()}
            className={`max-w-xl mx-auto mt-16 p-12 rounded-3xl border-2 border-dashed text-center cursor-pointer transition ${
              isDraggingFile
                ? 'border-indigo-400 bg-indigo-500/10'
                : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
            }`}
          >
            <FileText className="w-12 h-12 text-indigo-400 mx-auto mb-4" />
            <h2 className="text-lg font-bold mb-2">Drop a PDF here or click to open</h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Click a paragraph to listen from there. Choose a PDF with selectable text.
            </p>
          </div>
        )}

        <div
          ref={pagesContainerRef}
          onClick={handleCanvasClick}
          className="flex flex-col items-center gap-6 pb-32"
        />
      </main>

      {/* Shared Floating Player Dock (cohesive dark theme matching PDF shell) */}
      <FloatingPlayer
        visible={pageCount > 0}
        forceTheme="dark"
        state={state}
        settings={settings}
        isFollowingScroll={isFollowingScroll}
        pendingConfirmChars={
          pendingConfirm
            ? pendingConfirm.doc.chunks
                .slice(pendingConfirm.startChunkIndex)
                .reduce((s, c) => s + c.text.length, 0)
            : null
        }
        onConfirmLargePage={() => {
          if (pendingConfirm) {
            const { doc, startChunkIndex } = pendingConfirm;
            setPendingConfirm(null);
            void dispatchStartReading(doc, startChunkIndex);
          }
        }}
        onCancelLargePage={() => setPendingConfirm(null)}
        onPlayPage={() => void startPdfPlayback(0)}
        onTogglePlayPause={() => {
          if (state.status === 'playing' || state.status === 'loading') {
            void sendBg({ type: 'PAUSE' });
          } else if (state.status === 'paused') {
            void sendBg({ type: 'RESUME' });
          } else {
            void startPdfPlayback(0);
          }
        }}
        onStop={() => {
          highlighterRef.current?.clear();
          void sendBg({ type: 'STOP' });
        }}
        onPrevChunk={() => void sendBg({ type: 'PREV_CHUNK' })}
        onNextChunk={() => void sendBg({ type: 'NEXT_CHUNK' })}
        onSeekDelta={(deltaMs) => void sendBg({ type: 'SEEK_DELTA_MS', deltaMs })}
        onChangeRate={(rate) => void sendBg({ type: 'SET_RATE', rate })}
        onSelectVoice={(
          provider: ProviderId,
          voiceId: string,
          model: string,
          voiceName: string,
          voiceAvatarUrl?: string
        ) => {
          void sendBg({
            type: 'SET_VOICE_OR_MODEL',
            provider,
            voiceId,
            model,
            voiceName,
            voiceAvatarUrl,
          });
        }}
        onToggleFavorite={(key) => {
          const exists = settings.favoriteVoices.includes(key);
          const favoriteVoices = exists
            ? settings.favoriteVoices.filter((v) => v !== key)
            : [key, ...settings.favoriteVoices];
          void chrome.runtime
            .sendMessage({
              type: 'UPDATE_SETTINGS',
              patch: { favoriteVoices },
            } satisfies BackgroundRequest)
            .then((next) => next && setSettings(next as ExtensionSettings));
        }}
        onUpdateSettings={(patch) => {
          void chrome.runtime
            .sendMessage({
              type: 'UPDATE_SETTINGS',
              patch,
            } satisfies BackgroundRequest)
            .then((next) => next && setSettings(next as ExtensionSettings));
        }}
        onResumeFollow={() => {
          highlighterRef.current?.resumeFollow();
          setIsFollowingScroll(true);
        }}
        onRescan={() => {
          if (pdfDocRef.current) {
            void renderAllPages(pdfDocRef.current, scale);
          }
        }}
        onOpenOptions={() => chrome.runtime.openOptionsPage()}
        onDismiss={() => {
          highlighterRef.current?.clear();
          void sendBg({ type: 'STOP' });
        }}
      />
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PdfViewerApp />
  </React.StrictMode>
);
