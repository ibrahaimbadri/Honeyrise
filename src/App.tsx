import React from 'react';
import {
  Activity,
  BookOpen,
  Clock,
  HelpCircle,
  Moon,
  Square,
  Sun,
  TrendingUp,
  Waves,
} from 'lucide-react';
import { SleepEngineProvider, useSleepEngine } from './context/SleepEngineContext.tsx';
import type { ActiveTabId } from './context/SleepEngineContext.tsx';
import { SomnaLogo } from './components/SomnaLogo.tsx';
import { CyclePlannerView } from './components/CyclePlannerView.tsx';
import { EInkReaderView } from './components/EInkReaderView.tsx';
import { AcousticStudioView } from './components/AcousticStudioView.tsx';
import { CalibrationLabView } from './components/CalibrationLabView.tsx';
import { TrendsView } from './components/TrendsView.tsx';
import { MorningSummary } from './components/MorningSummary.tsx';
import { stageLabel } from './utils/sensorMath.ts';
import { WakeGate } from './components/WakeGate.tsx';
import { SunriseView } from './components/SunriseView.tsx';
import { useAlarmCountdown } from './hooks/useAlarmCountdown.ts';
import { OnboardingHelpModal } from './components/OnboardingHelpModal.tsx';
import { Toast } from './components/Toast.tsx';
import { formatClockDuration } from './utils/sleepMath.ts';

const NAV_TABS: Array<{
  id: ActiveTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'planner', label: 'Planner', icon: Clock },
  { id: 'reader', label: 'Reader', icon: BookOpen },
  { id: 'acoustic', label: 'Sound', icon: Waves },
  { id: 'calibration', label: 'Calibrate', icon: Activity },
  { id: 'trends', label: 'Trends', icon: TrendingUp },
];

const HoneyriseShell: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    isSessionActive,
    startSession,
    stopSession,
    currentStage,
    nextAlarmLabel,
    settings,
    openHelpTour,
    alarmStatus,
    isSunriseOpen,
    closeSunrise,
  } = useSleepEngine();

  const alarmCountdownSec = useAlarmCountdown(30_000);

  const showChrome = activeTab !== 'reader';

  const handleTrackingToggle = async () => {
    if (isSessionActive) {
      stopSession();
    } else {
      await startSession();
    }
  };

  return (
    <div className="min-h-screen bg-[#070605] text-[#A69680] flex justify-center w-full">
      <div className="w-full max-w-[430px] mx-auto min-h-screen bg-[#070605] sm:border-x sm:border-[#26211C] flex flex-col relative">
        {showChrome && (
          <header className="sticky top-0 z-30 px-3 sm:px-4 pt-[max(8px,env(safe-area-inset-top))] pb-2 bg-[#070605] border-b border-[#26211C] w-full">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <SomnaLogo className="w-6 h-6 shrink-0" />
                <span className="text-sm font-bold tracking-tight text-[#A69680] truncate">
                  Honeyrise
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('planner')}
                  aria-label={`Alarm schedule. Next alarm ${nextAlarmLabel}`}
                  className="min-h-[36px] px-2.5 rounded-lg bg-[#161310] border border-[#26211C] hover:border-[#D97736] text-[11px] font-mono-tabular text-[#A69680] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Sun className="w-3.5 h-3.5 text-[#D97736]" aria-hidden="true" />
                  <span>{nextAlarmLabel}</span>
                  {alarmCountdownSec !== null && alarmCountdownSec > 0 && (
                    <span className="text-[#6E6254]">· {formatClockDuration(alarmCountdownSec)}</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={openHelpTour}
                  aria-label="Open the app guide"
                  className="min-h-[36px] min-w-[36px] p-2 rounded-lg bg-[#161310] border border-[#26211C] hover:border-[#D97736] text-[#6E6254] hover:text-[#D97736] flex items-center justify-center"
                >
                  <HelpCircle className="w-4 h-4" />
                </button>
              </div>
            </div>

            {settings.demoMode && (
              <div className="mt-2 rounded-lg border border-[#D97736]/50 bg-[#D97736]/10 px-2.5 py-1.5 text-[11px] text-[#D97736] font-mono-tabular">
                DEMO MODE — sensor values are synthetic and never drive the alarm.
              </div>
            )}
          </header>
        )}

        {activeTab === 'reader' ? (
          <EInkReaderView onExit={() => setActiveTab('planner')} />
        ) : (
          <main className="flex-1 px-3 sm:px-4 pt-3 pb-[calc(88px+env(safe-area-inset-bottom))] w-full max-w-full min-w-0">
            {activeTab === 'planner' && <CyclePlannerView />}
            {activeTab === 'acoustic' && <AcousticStudioView />}
            {activeTab === 'calibration' && <CalibrationLabView />}
            {activeTab === 'trends' && <TrendsView />}
          </main>
        )}

        {showChrome && (
          <nav
            aria-label="Primary navigation"
            className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] z-40 bg-[#0D0B09] border-t border-[#26211C] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="grid grid-cols-5 items-center px-1 h-[60px]">
              {NAV_TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`min-h-[48px] flex flex-col items-center justify-center rounded-xl transition-colors ${
                      isActive ? 'text-[#D97736]' : 'text-[#6E6254] hover:text-[#A69680]'
                    }`}
                  >
                    <Icon className="w-5 h-5" aria-hidden="true" />
                    <span className="text-[10px] font-medium tracking-tight mt-1 whitespace-nowrap">
                      {tab.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}

        {/* Compact persistent tracking control (the planner has its own Start night button) */}
        {showChrome && activeTab !== 'planner' && (
          <div className="fixed bottom-[calc(64px+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 w-full max-w-[430px] z-40 px-3 pointer-events-none">
            <div className="pointer-events-auto flex justify-end">
              <button
                type="button"
                onClick={handleTrackingToggle}
                className={`min-h-[44px] px-3.5 rounded-full border shadow-lg flex items-center gap-2 text-xs font-semibold transition-colors ${
                  isSessionActive
                    ? 'bg-[#161310] border-[#6B8E63] text-[#6B8E63]'
                    : 'bg-[#D97736] border-[#D97736] text-[#070605]'
                }`}
              >
                {isSessionActive ? (
                  <>
                    <Square className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>End session · {stageLabel(currentStage)}</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Start night</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <WakeGate />
        <MorningSummary />
        <SunriseView
          isOpen={isSunriseOpen}
          onClose={closeSunrise}
          label={alarmStatus.armedAlarmLabel || undefined}
        />
        <OnboardingHelpModal />
        <Toast />
      </div>
    </div>
  );
};

export default function App() {
  return (
    <SleepEngineProvider>
      <HoneyriseShell />
    </SleepEngineProvider>
  );
}
