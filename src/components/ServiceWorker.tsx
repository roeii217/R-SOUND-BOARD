'use client';

import { useEffect } from 'react';

/** Registers the service worker (HTTPS or localhost only) and asks for persistent storage. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (!window.isSecureContext) return;
    const onLoad = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    };
    if (document.readyState === 'complete') onLoad();
    else window.addEventListener('load', onLoad, { once: true });
    // Ask the browser not to evict the sign-in and cached sounds under storage pressure.
    void navigator.storage?.persist?.().catch(() => undefined);
    return () => window.removeEventListener('load', onLoad);
  }, []);
  return null;
}
