'use client';

import { useEffect, useState } from 'react';
import { Download, Share, Plus, Check, MoreVertical } from 'lucide-react';
import { isIOS, isStandalone } from '@/lib/recorder';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Captures Chrome's install prompt so Android can install with one tap. */
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    listeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    listeners.forEach((l) => l());
  });
}

export function useInstallState() {
  const [, force] = useState(0);
  const [standalone, setStandalone] = useState(false);
  const [ios, setIos] = useState(false);
  useEffect(() => {
    setStandalone(isStandalone());
    setIos(isIOS());
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return { standalone, ios, canPrompt: Boolean(deferred), prompt: async () => {
    if (!deferred) return 'unavailable' as const;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    deferred = null;
    listeners.forEach((l) => l());
    return choice.outcome;
  } };
}

export function InstallSection() {
  const { standalone, ios, canPrompt, prompt } = useInstallState();
  const [busy, setBusy] = useState(false);

  if (standalone) {
    return (
      <div className="card p-4 flex items-center gap-3">
        <span className="grid place-items-center w-9 h-9 rounded-xl bg-[rgba(74,222,128,0.14)] text-[var(--ok)]"><Check size={18} /></span>
        <div>
          <p className="m-0 font-medium">Installed on this device</p>
          <p className="m-0 text-xs text-[var(--text-3)]">Cue opens full-screen from your home screen.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="card p-4 flex flex-col gap-3">
      <div>
        <p className="m-0 font-semibold">Install Cue on your phone</p>
        <p className="m-0 text-xs text-[var(--text-3)] mt-1">No App Store or Google Play needed. It works like an app from your home screen.</p>
      </div>

      {canPrompt && (
        <button
          className="btn btn-primary w-full"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await prompt();
            setBusy(false);
          }}
        >
          <Download size={16} /> Install Cue
        </button>
      )}

      {ios && (
        <ol className="m-0 pl-0 list-none flex flex-col gap-2 text-sm text-[var(--text-2)]">
          <li className="flex items-start gap-3"><span className="step-n">1</span><span>Open this page in <b className="text-[var(--text)]">Safari</b> (not in another app’s browser).</span></li>
          <li className="flex items-start gap-3"><span className="step-n"><Share size={13} /></span><span>Tap the <b className="text-[var(--text)]">Share</b> button at the bottom.</span></li>
          <li className="flex items-start gap-3"><span className="step-n"><Plus size={13} /></span><span>Choose <b className="text-[var(--text)]">Add to Home Screen</b>, then <b className="text-[var(--text)]">Add</b>.</span></li>
        </ol>
      )}

      {!ios && !canPrompt && (
        <ol className="m-0 pl-0 list-none flex flex-col gap-2 text-sm text-[var(--text-2)]">
          <li className="flex items-start gap-3"><span className="step-n">1</span><span>Open this page in <b className="text-[var(--text)]">Chrome</b>.</span></li>
          <li className="flex items-start gap-3"><span className="step-n"><MoreVertical size={13} /></span><span>Tap the <b className="text-[var(--text)]">⋮ menu</b>, then <b className="text-[var(--text)]">Install app</b> (or Add to Home screen).</span></li>
        </ol>
      )}
    </div>
  );
}

export function InstallGuide() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="card p-5">
        <p className="eyebrow m-0">iPhone · Safari</p>
        <ol className="mt-3 m-0 pl-0 list-none flex flex-col gap-2 text-sm text-[var(--text-2)]">
          <li>1. Open the Cue link in <b className="text-[var(--text)]">Safari</b>.</li>
          <li>2. Tap <b className="text-[var(--text)]">Share</b> (square with arrow).</li>
          <li>3. Tap <b className="text-[var(--text)]">Add to Home Screen</b>, then <b className="text-[var(--text)]">Add</b>.</li>
          <li>4. Open Cue from your home screen. Microphone and recording work best there.</li>
        </ol>
      </div>
      <div className="card p-5">
        <p className="eyebrow m-0">Android · Chrome</p>
        <ol className="mt-3 m-0 pl-0 list-none flex flex-col gap-2 text-sm text-[var(--text-2)]">
          <li>1. Open the Cue link in <b className="text-[var(--text)]">Chrome</b>.</li>
          <li>2. Tap <b className="text-[var(--text)]">Install</b> in the banner, or open the <b className="text-[var(--text)]">⋮</b> menu and choose <b className="text-[var(--text)]">Install app</b>.</li>
          <li>3. Cue appears in your app drawer and opens full-screen.</li>
        </ol>
      </div>
    </div>
  );
}
