'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Monitor, Smartphone, Mic, Radio, Zap, Shield, Wifi } from 'lucide-react';
import { Logo } from './ui';
import { InstallGuide } from './Install';
import { isConfigured, recallRoom } from '@/lib/supabase';
import { normalizeCode, CODE_LENGTH } from '@/lib/utils';

export function Landing() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [recentHost, setRecentHost] = useState<{ code: string; name: string } | null>(null);
  const [recentJoin, setRecentJoin] = useState<{ code: string; name: string } | null>(null);

  useEffect(() => {
    setRecentHost(recallRoom('host'));
    setRecentJoin(recallRoom('controller'));
  }, []);

  const join = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === CODE_LENGTH) router.push(`/c/${code}`);
  };

  return (
    <div className="min-h-dvh">
      <div className="mx-auto max-w-6xl px-5 md:px-8 safe-top pb-16">
        <nav className="flex items-center justify-between pt-5">
          <div className="flex items-center gap-3">
            <Logo size={34} />
            <span className="font-semibold tracking-tight text-lg">Cue</span>
          </div>
          <span className="pill !text-xs"><Zap size={13} className="text-[var(--accent-2)]" /> Phone remote · computer speaker</span>
        </nav>

        <section className="pt-16 md:pt-24 max-w-3xl fade-in">
          <p className="eyebrow m-0">Remote soundboard</p>
          <h1 className="text-5xl md:text-7xl font-semibold tracking-[-0.03em] leading-[1.02] mt-4">
            Your phone is the remote.<br />
            <span className="bg-gradient-to-r from-[#b8adff] via-[#8b7cff] to-[#5eead4] bg-clip-text text-transparent">Your computer is the speaker.</span>
          </h1>
          <p className="text-lg text-[var(--text-2)] mt-6 max-w-xl leading-relaxed">
            Tap a sound on your phone and it plays on your computer, instantly. Talk through your phone’s microphone, record new sounds, and upload from your gallery.
          </p>
        </section>

        <section className="grid md:grid-cols-2 gap-4 mt-14">
          {/* computer */}
          <div className="card p-6 md:p-7 flex flex-col gap-5">
            <div className="flex items-center gap-3">
              <span className="grid place-items-center w-11 h-11 rounded-2xl bg-[rgba(139,124,255,0.16)] text-[#c4bbff]"><Monitor size={22} /></span>
              <div>
                <p className="m-0 font-semibold">This computer plays the sound</p>
                <p className="m-0 text-sm text-[var(--text-3)]">Create a room, then scan the code with your phone.</p>
              </div>
            </div>
            <button className="btn btn-primary !min-h-[52px] text-base" onClick={() => router.push('/host/new')}>
              Create a soundboard <ArrowRight size={18} />
            </button>
            {recentHost && (
              <button className="btn w-full" onClick={() => router.push(`/host/${recentHost.code}`)}>
                Open “{recentHost.name}” on this computer
              </button>
            )}
          </div>

          {/* phone */}
          <div className="card p-6 md:p-7 flex flex-col gap-5">
            <div className="flex items-center gap-3">
              <span className="grid place-items-center w-11 h-11 rounded-2xl bg-[rgba(94,234,212,0.12)] text-[#99f6e4]"><Smartphone size={22} /></span>
              <div>
                <p className="m-0 font-semibold">Your phone is the remote</p>
                <p className="m-0 text-sm text-[var(--text-3)]">Scan the QR code on the computer, or enter the room code.</p>
              </div>
            </div>
            <form onSubmit={join} className="flex flex-col gap-3">
              <label className="sr-only" htmlFor="room-code">Room code</label>
              <input
                id="room-code"
                className="input input-code"
                placeholder="ABC·123"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(normalizeCode(e.target.value))}
                maxLength={CODE_LENGTH}
              />
              <button className="btn btn-primary !min-h-[52px] text-base" disabled={code.length !== CODE_LENGTH} type="submit">
                Join with code <ArrowRight size={18} />
              </button>
            </form>
            {recentJoin && (
              <button className="btn w-full" onClick={() => router.push(`/c/${recentJoin.code}`)}>
                Back to “{recentJoin.name}”
              </button>
            )}
          </div>
        </section>

        {!isConfigured && (
          <div className="card p-4 mt-6 text-sm text-[var(--text-2)] border-[rgba(250,204,21,0.3)]">
            Cue needs a Supabase project to work. Add <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>, then redeploy.
          </div>
        )}

        <section className="grid md:grid-cols-3 gap-4 mt-16">
          <Feature icon={<Zap size={18} />} title="Instant playback" body="Sounds are decoded ahead of time, so a tap starts playing with no delay." />
          <Feature icon={<Mic size={18} />} title="Talk through your phone" body="Hold the push-to-talk button and your voice plays through the computer." />
          <Feature icon={<Wifi size={18} />} title="Built for weak signal" body="Every tap is confirmed by the computer. If one gets lost, it is retried, and you are told if it still does not arrive." />
        </section>

        <section className="mt-20">
          <div className="flex items-end justify-between gap-4 mb-6">
            <div>
              <p className="eyebrow m-0">Install</p>
              <h2 className="text-2xl md:text-3xl font-semibold tracking-tight m-0 mt-2">Add Cue to your home screen</h2>
            </div>
            <span className="pill !text-xs"><Shield size={13} /> No App Store or Google Play</span>
          </div>
          <InstallGuide />
        </section>

        <footer className="mt-20 pt-8 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-3)]">
          <span>Cue · remote soundboard</span>
          <span className="flex items-center gap-1.5"><Radio size={12} /> Works on iPhone (Safari) and Android (Chrome)</span>
        </footer>
      </div>
    </div>
  );
}

function Feature({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="card p-6">
      <span className="grid place-items-center w-9 h-9 rounded-xl bg-[var(--surface-2)] text-[var(--accent)]">{icon}</span>
      <p className="font-semibold mt-4 mb-1">{title}</p>
      <p className="text-sm text-[var(--text-2)] m-0 leading-relaxed">{body}</p>
    </div>
  );
}
