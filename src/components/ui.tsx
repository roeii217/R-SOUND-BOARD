'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';

/* ------------------------------- toasts ------------------------------- */

type ToastKind = 'info' | 'error' | 'ok';
interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}
type Notify = (text: string, kind?: ToastKind) => void;

const ToastCtx = createContext<Notify>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const notify = useCallback<Notify>((text, kind = 'info') => {
    const id = ++idRef.current;
    setItems((prev) => [...prev.slice(-2), { id, text, kind }]);
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 5200 : 3200);
  }, []);

  return (
    <ToastCtx.Provider value={notify}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'is-error' : t.kind === 'ok' ? 'is-ok' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): Notify {
  return useContext(ToastCtx);
}

/* ------------------------------- sheet ------------------------------- */

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-grab" />
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold m-0">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <div className="flex flex-col gap-4">{children}</div>
        {footer && <div className="mt-5 flex flex-col gap-2">{footer}</div>}
      </div>
    </>
  );
}

/* ----------------------------- small bits ----------------------------- */

export function Spinner({ className = '' }: { className?: string }) {
  return <span className={`spinner ${className}`} aria-hidden />;
}

export function Logo({ size = 34 }: { size?: number }) {
  return (
    <div
      className="grid place-items-center rounded-[28%] shrink-0"
      style={{
        width: size,
        height: size,
        background: 'linear-gradient(145deg, #a99dff, #5b4cf0 60%, #2dd4bf)',
        boxShadow: '0 10px 30px -10px rgba(139,124,255,0.7), inset 0 1px 0 rgba(255,255,255,0.35)',
      }}
      aria-hidden
    >
      <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round">
        <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4" />
      </svg>
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="card p-8 text-center fade-in">
      <p className="text-lg font-semibold m-0">{title}</p>
      <p className="text-[var(--text-2)] text-sm mt-2 mb-0">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function FullScreen({ children }: { children: ReactNode }) {
  return <div className="min-h-dvh flex flex-col">{children}</div>;
}
