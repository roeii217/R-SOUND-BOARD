'use client';

import { useCallback, useEffect, useState } from 'react';
import { safeStorage } from './utils';

/** Preferences that belong to this device only (not shared with the room). */
export interface LocalSettings {
  triggerOn: 'press' | 'release';
  haptics: boolean;
  outputDeviceId: string;
  keepAwake: boolean;
  /** push-to-talk: hold the button, or tap to switch the mic on / off */
  pttMode: 'hold' | 'toggle';
  /** seconds the microphone and voice link stay ready after release (0 = release at once) */
  pttKeepWarmSec: number;
}

const DEFAULTS: LocalSettings = {
  triggerOn: 'press',
  haptics: true,
  outputDeviceId: 'default',
  keepAwake: true,
  pttMode: 'hold',
  pttKeepWarmSec: 45,
};

const KEY = 'cue-local-settings';

export function useLocalSettings(): [LocalSettings, (patch: Partial<LocalSettings>) => void] {
  const [settings, setSettings] = useState<LocalSettings>(DEFAULTS);

  useEffect(() => {
    try {
      const raw = safeStorage()?.getItem(KEY);
      if (raw) setSettings({ ...DEFAULTS, ...JSON.parse(raw) });
    } catch {
      /* ignore */
    }
  }, []);

  const update = useCallback((patch: Partial<LocalSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        safeStorage()?.setItem(KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  return [settings, update];
}
