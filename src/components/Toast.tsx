import React, { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';

const TONE_STYLES: Record<string, { border: string; text: string; icon: React.ReactNode }> = {
  info: { border: 'border-[#8C5A3C]', text: 'text-[#A69680]', icon: <Info className="w-4 h-4 text-[#8C5A3C]" /> },
  success: { border: 'border-[#6B8E63]', text: 'text-[#A69680]', icon: <CheckCircle2 className="w-4 h-4 text-[#6B8E63]" /> },
  warning: { border: 'border-[#D97736]', text: 'text-[#A69680]', icon: <AlertTriangle className="w-4 h-4 text-[#D97736]" /> },
  error: { border: 'border-[#B4543C]', text: 'text-[#A69680]', icon: <AlertTriangle className="w-4 h-4 text-[#B4543C]" /> },
};

export const Toast: React.FC = () => {
  const { toast, dismissToast, storageError, clearStorageError } = useSleepEngine();

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(dismissToast, 6000);
    return () => window.clearTimeout(timer);
  }, [toast, dismissToast]);

  const message = toast?.text ?? storageError;
  if (!message) return null;

  const tone = toast?.tone ?? 'error';
  const style = TONE_STYLES[tone] ?? TONE_STYLES.info;

  return (
    <div className="fixed inset-x-0 bottom-[calc(132px+env(safe-area-inset-bottom))] z-[60] px-3 flex justify-center pointer-events-none">
      <div
        role="status"
        className={`pointer-events-auto w-full max-w-[406px] rounded-xl border ${style.border} bg-[#161310]/97 backdrop-blur-md px-3 py-2.5 flex items-start gap-2 shadow-xl`}
      >
        <span className="mt-0.5 shrink-0">{style.icon}</span>
        <p className={`flex-1 text-xs leading-snug ${style.text}`}>{message}</p>
        <button
          type="button"
          aria-label="Dismiss message"
          onClick={() => {
            dismissToast();
            if (storageError) clearStorageError();
          }}
          className="shrink-0 p-1 -m-1 text-[#6E6254] hover:text-[#A69680]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
