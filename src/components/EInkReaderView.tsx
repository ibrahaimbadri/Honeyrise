import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  Sliders,
  Sparkles,
  SunDim,
  Upload,
  X,
} from 'lucide-react';
import { COGNITIVE_SHUFFLE_ANCHORS, EINK_LIBRARY } from '../data/einkLibrary.ts';
import type { BuiltInContentModeId, ContentModeId, EInkDocument } from '../data/einkLibrary.ts';
import { getStoredCustomBook, parseBookFile, saveStoredCustomBook } from '../utils/bookParser.ts';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { useMattePaperGrain } from '../hooks/useMattePaperGrain.ts';

interface EInkReaderViewProps {
  onExit?: () => void;
}

const PAGE_STORAGE_KEY = 'somna_reader_pages_v1';
const DIM_MINUTES = 15;
const DIM_FLOOR = 35;

function loadPageMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(PAGE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function savePageMap(map: Record<string, number>): void {
  try {
    localStorage.setItem(PAGE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* non-critical */
  }
}

export const EInkReaderView: React.FC<EInkReaderViewProps> = ({ onExit }) => {
  const { settings, updateSettings, startSession, isSessionActive, notify } = useSleepEngine();

  const [contentMode, setContentMode] = useState<ContentModeId | 'custom-book'>('nature-essays');
  const [pageIndex, setPageIndex] = useState(0);
  const [customBook, setCustomBook] = useState<EInkDocument>(() => getStoredCustomBook());
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showLibrary, setShowLibrary] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isFlashing, setIsFlashing] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const grainUrl = useMattePaperGrain();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pageRef = useRef<HTMLElement | null>(null);
  const lastTouchRef = useRef<number>(Date.now());
  const pageMapRef = useRef<Record<string, number>>(loadPageMap());

  // Cognitive shuffle state (declared before turnPage, which uses it)
  const [shuffleIndex, setShuffleIndex] = useState(0);
  const [secondsToNext, setSecondsToNext] = useState(8);

  const currentDoc: EInkDocument =
    contentMode === 'custom-book' ? customBook : EINK_LIBRARY[contentMode as BuiltInContentModeId];
  const totalPages = currentDoc.pages.length;

  /* --------------------------- reading clock -------------------------- */

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - started) / 1000));
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  /* --------------------------- page restore --------------------------- */

  useEffect(() => {
    const stored = pageMapRef.current[contentMode];
    setPageIndex(stored && stored < totalPages ? stored : 0);
  }, [contentMode, totalPages]);

  const commitPage = useCallback(
    (next: number) => {
      setPageIndex(next);
      pageMapRef.current = { ...pageMapRef.current, [contentMode]: next };
      savePageMap(pageMapRef.current);
    },
    [contentMode]
  );

  /* ---------------------------- auto dim ------------------------------ */

  const baseContrast = settings.einkContrastPercent;
  const dimProgress = Math.min(1, elapsedSeconds / (DIM_MINUTES * 60));
  const displayContrast = settings.einkAutoDimEnabled
    ? Math.round(baseContrast - (baseContrast - DIM_FLOOR) * dimProgress)
    : baseContrast;

  const inkOpacity = Math.max(0.25, Math.min(1, displayContrast / 100));
  const minutesToFloor = Math.max(0, Math.ceil((DIM_MINUTES * 60 - elapsedSeconds) / 60));

  /* ----------------------------- modes -------------------------------- */

  const selectMode = (mode: ContentModeId | 'custom-book') => {
    lastTouchRef.current = Date.now();
    setContentMode(mode);
    setIsFlashing(true);
    window.setTimeout(() => setIsFlashing(false), 150);
  };

  const turnPage = (direction: 'prev' | 'next') => {
    lastTouchRef.current = Date.now();
    setIsFlashing(true);
    window.setTimeout(() => setIsFlashing(false), 140);

    if (contentMode === 'cognitive-shuffle') {
      setShuffleIndex((index) =>
        direction === 'next'
          ? (index + 1) % COGNITIVE_SHUFFLE_ANCHORS.length
          : (index - 1 + COGNITIVE_SHUFFLE_ANCHORS.length) % COGNITIVE_SHUFFLE_ANCHORS.length
      );
      setSecondsToNext(8);
      return;
    }
    commitPage(direction === 'next' ? (pageIndex + 1) % totalPages : Math.max(0, pageIndex - 1));
  };

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportStatus('Opening book…');
    try {
      const document = await parseBookFile(file);
      saveStoredCustomBook(document);
      setCustomBook(document);
      setContentMode('custom-book');
      setImportStatus(`${document.title} · ${document.pages.length} pages`);
      notify(`Imported “${document.title}”.`, 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not read that book.';
      setImportError(message);
      setImportStatus(null);
      notify(message, 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => undefined);
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => undefined);
      setIsFullscreen(false);
    }
  };

  /* ------------------------ cognitive shuffle cadence ----------------- */

  useEffect(() => {
    if (contentMode !== 'cognitive-shuffle') return;
    setSecondsToNext(8);
    const ticker = window.setInterval(() => {
      setSecondsToNext((previous) => {
        if (previous <= 1) {
          setShuffleIndex((index) => (index + 1) % COGNITIVE_SHUFFLE_ANCHORS.length);
          return 8;
        }
        return previous - 1;
      });
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [contentMode]);

  const currentShuffle = COGNITIVE_SHUFFLE_ANCHORS[shuffleIndex];

  // A new page starts at its top, not wherever the last one was scrolled to.
  useEffect(() => {
    pageRef.current?.scrollTo(0, 0);
  }, [pageIndex, contentMode]);

  // Tap left 30% = previous, the rest = next. Handled on the page itself: the
  // old full-screen tap buttons sat on top of it and blocked scrolling.
  const handlePageTap = (event: React.MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    turnPage(event.clientX - box.left < box.width * 0.3 ? 'prev' : 'next');
  };

  return (
    <div
      style={{
        backgroundImage: grainUrl ? `url(${grainUrl})` : undefined,
        backgroundRepeat: 'repeat',
      }}
      className="fixed inset-0 z-40 bg-[#0D0B09] text-[#A69680] flex flex-col select-none overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.markdown,.epub"
        onChange={handleFile}
        aria-label="Import a book"
        className="hidden"
      />

      <header className="relative z-30 px-3 pt-[max(6px,env(safe-area-inset-top))] pb-1.5 bg-[#0D0B09] border-b border-[#26211C] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {onExit && (
            <button
              type="button"
              onClick={onExit}
              className="min-h-[38px] px-2.5 rounded-lg bg-[#161310] border border-[#26211C] text-[11px] text-[#A69680] flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#D97736]" />
              Back
            </button>
          )}
          <span className="text-[11px] font-mono-tabular text-[#6E6254] truncate">
            {contentMode === 'cognitive-shuffle'
              ? `Anchor ${shuffleIndex + 1}/${COGNITIVE_SHUFFLE_ANCHORS.length}`
              : `Page ${pageIndex + 1} / ${totalPages}`}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="min-h-[36px] min-w-[36px] rounded-lg bg-[#161310] border border-[#26211C] text-[#6E6254] flex items-center justify-center"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setShowLibrary((value) => !value)}
            aria-expanded={showLibrary}
            className={`min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 ${
              showLibrary ? 'bg-[#D97736] text-[#070605]' : 'bg-[#161310] border border-[#26211C] text-[#A69680]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            Library
          </button>
        </div>
      </header>

      {showLibrary && (
        <div className="relative z-30 bg-[#161310] border-b border-[#26211C] p-3 space-y-3 max-w-lg mx-auto w-full">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#A69680]">Reading library</span>
            <button
              type="button"
              onClick={() => setShowLibrary(false)}
              aria-label="Close library"
              className="min-h-[32px] min-w-[32px] flex items-center justify-center text-[#6E6254]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1 p-1 bg-[#0D0B09] border border-[#26211C] rounded-xl">
            {[
              { id: 'nature-essays', label: 'Nature' },
              { id: 'historical-vignettes', label: 'Clocks' },
              { id: 'cognitive-shuffle', label: 'Shuffle' },
              { id: 'custom-book', label: 'Mine' },
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => selectMode(mode.id as ContentModeId | 'custom-book')}
                className={`min-h-[36px] rounded-lg text-[11px] ${
                  contentMode === mode.id
                    ? 'bg-[#D97736] text-[#070605] font-semibold'
                    : 'text-[#A69680]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[#6E6254] truncate">
              {importError ?? importStatus ?? currentDoc.title}
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[34px] px-2.5 rounded-lg bg-[#0D0B09] border border-[#26211C] text-[10px] text-[#A69680] flex items-center gap-1.5 shrink-0"
            >
              <Upload className="w-3 h-3 text-[#D97736]" /> Import EPUB / TXT
            </button>
          </div>

          <div className="pt-2 border-t border-[#26211C] space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#A69680]">Progressive dim over {DIM_MINUTES} min</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.einkAutoDimEnabled}
                onClick={() => updateSettings({ einkAutoDimEnabled: !settings.einkAutoDimEnabled })}
                className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded ${
                  settings.einkAutoDimEnabled
                    ? 'bg-[#D97736]/20 text-[#D97736] border border-[#D97736]'
                    : 'bg-[#0D0B09] text-[#6E6254] border border-[#26211C]'
                }`}
              >
                {settings.einkAutoDimEnabled ? `On · ${minutesToFloor}m left` : 'Off'}
              </button>
            </div>

            <div className="flex items-center gap-3">
              <SunDim className="w-4 h-4 text-[#8C5A3C] shrink-0" />
              <label htmlFor="reader-contrast" className="sr-only">
                Text brightness
              </label>
              <input
                id="reader-contrast"
                type="range"
                min={25}
                max={100}
                step={1}
                value={settings.einkContrastPercent}
                onChange={(event) => updateSettings({ einkContrastPercent: Number(event.target.value) })}
                className="w-full circadian-slider"
              />
              <span className="text-[11px] font-mono-tabular text-[#D97736] w-9 text-right">
                {displayContrast}%
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void startSession()}
                className="flex-1 min-h-[40px] rounded-xl bg-[#0D0B09] border border-[#26211C] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
              >
                {isSessionActive ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 text-[#6B8E63]" /> Tracking this night
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-[#D97736]" /> Start night from here
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <main
        ref={pageRef}
        onClick={handlePageTap}
        // The inline opacity always beat the old flash class, so the page-turn flash never showed.
        style={{ opacity: isFlashing ? inkOpacity * 0.3 : inkOpacity }}
        className="relative z-0 flex-1 px-6 sm:px-9 py-5 max-w-2xl mx-auto w-full flex flex-col justify-between overflow-y-auto"
      >
        <div className="border-b border-[#26211C] pb-2.5 mb-3">
          <div className="text-[10px] text-[#6E6254] flex items-center justify-between">
            <span>{currentDoc.modeLabel}</span>
            <span className="font-mono-tabular">
              {contentMode === 'cognitive-shuffle'
                ? `Anchor ${shuffleIndex + 1} / ${COGNITIVE_SHUFFLE_ANCHORS.length}`
                : `Page ${pageIndex + 1} of ${totalPages}`}
            </span>
          </div>
          <h1 className="font-eink text-lg font-medium text-[#A69680] eink-feathered mt-1">{currentDoc.title}</h1>
          <p className="text-[11px] text-[#6E6254] mt-0.5">{currentDoc.subtitle}</p>
        </div>

        {contentMode !== 'cognitive-shuffle' ? (
          <article className="font-eink text-[16px] leading-[1.85] text-[#A69680] eink-feathered space-y-4 my-auto">
            {(currentDoc.pages[pageIndex] ?? []).map((paragraph, index) => (
              <p key={index} className="indent-6 first:indent-0">
                {paragraph}
              </p>
            ))}
          </article>
        ) : (
          <div className="my-auto py-8 text-center space-y-5">
            <div className="inline-flex items-center gap-1.5 text-[11px] text-[#6E6254]">
              <Sparkles className="w-3.5 h-3.5 text-[#D97736]" />
              <span>{currentShuffle.category}</span>
              <span>·</span>
              <span className="font-mono-tabular">next in {secondsToNext}s</span>
            </div>
            <div>
              <div className="font-eink text-4xl font-medium text-[#A69680] eink-feathered tracking-wide">
                {currentShuffle.word}
              </div>
              <div className="text-xs font-mono-tabular text-[#8C5A3C] mt-2">{currentShuffle.phonetic}</div>
            </div>
            <p className="font-eink text-base text-[#A69680] eink-feathered max-w-sm mx-auto leading-relaxed">
              “{currentShuffle.sensoryCue}”
            </p>
          </div>
        )}

        <div className="pt-3 mt-3 border-t border-[#26211C] flex items-center justify-between text-[10px] text-[#6E6254]">
          <span className="flex items-center gap-1">
            <ChevronLeft className="w-3 h-3" /> tap left
          </span>
          <span className="font-mono-tabular truncate px-2">{currentDoc.authorNote}</span>
          <span className="flex items-center gap-1">
            tap right <ChevronRight className="w-3 h-3" />
          </span>
        </div>
      </main>

      <footer className="relative z-30 px-3 py-1.5 pb-[max(6px,env(safe-area-inset-bottom))] bg-[#0D0B09] border-t border-[#26211C] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => turnPage('prev')}
          className="min-h-[36px] px-2 text-[11px] text-[#A69680] flex items-center gap-1"
        >
          <ChevronLeft className="w-4 h-4 text-[#8C5A3C]" /> Previous
        </button>

        {!isSessionActive ? (
          <button
            type="button"
            onClick={() => void startSession()}
            className="min-h-[38px] px-3 rounded-xl bg-[#D97736] text-[#070605] text-[11px] font-semibold flex items-center gap-1.5"
          >
            <Moon className="w-3.5 h-3.5" /> Start night
          </button>
        ) : (
          <span className="text-[10px] font-mono-tabular text-[#6B8E63] flex items-center gap-1">
            <RefreshCw className="w-3 h-3" /> tracking
          </span>
        )}

        <button
          type="button"
          onClick={() => turnPage('next')}
          className="min-h-[36px] px-2 text-[11px] text-[#A69680] flex items-center gap-1"
        >
          Next <ChevronRight className="w-4 h-4 text-[#D97736]" />
        </button>
      </footer>
    </div>
  );
};
