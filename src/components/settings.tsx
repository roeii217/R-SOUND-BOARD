'use client';

import { useRef, useState } from 'react';
import { Download, Upload, Trash2, RefreshCw, Plus, Pencil, Check } from 'lucide-react';
import { Sheet, Spinner } from './ui';
import { Field, Switch } from './sheets';
import { InstallSection } from './Install';
import { useLocalSettings } from '@/lib/local-settings';
import type { Board } from '@/hooks/useBoard';
import type { Category, Density, Grouping, Layout } from '@/lib/types';
import { downloadBlob, PALETTE, cn, formatCode, copyText } from '@/lib/utils';
import { useRouter } from 'next/navigation';
import { forgetRoom } from '@/lib/supabase';

type Notify = (text: string, kind?: 'info' | 'error' | 'ok') => void;

export function HostSettingsSheet({
  open,
  onClose,
  board,
  notify,
  joinUrl,
}: {
  open: boolean;
  onClose: () => void;
  board: Board;
  notify: Notify;
  joinUrl: string;
}) {
  const router = useRouter();
  const [name, setName] = useState(board.room.name);
  const [busy, setBusy] = useState<string | null>(null);
  const [settings, updateSettings] = useLocalSettings();
  const [progress, setProgress] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [confirm, setConfirm] = useState<null | 'rotate' | 'delete' | 'replace'>(null);
  const layout = board.layout;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Something went wrong', 'error');
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const setLayout = (patch: Partial<Layout>) => board.updateRoom({ layout: patch }).catch((e: Error) => notify(e.message, 'error'));

  return (
    <Sheet open={open} onClose={onClose} title="Settings">
      {/* room */}
      <Field label="Room name">
        <div className="flex gap-2">
          <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <button
            className="btn"
            disabled={!name.trim() || name.trim() === board.room.name}
            onClick={() => run('name', async () => {
              await board.updateRoom({ name: name.trim() });
              notify('Name saved', 'ok');
            })}
          >
            <Check size={16} />
          </button>
        </div>
      </Field>

      <div className="card p-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 font-medium">Room code</p>
          <p className="m-0 font-mono text-lg tracking-[0.18em]">{formatCode(board.room.code)}</p>
        </div>
        <div className="flex gap-2">
          <button className="btn !min-h-[38px] text-sm" onClick={async () => notify((await copyText(joinUrl)) ? 'Link copied' : 'Could not copy', 'ok')}>Copy link</button>
          <button className="btn btn-icon !min-h-[38px] !w-[38px]" aria-label="Create a new code" onClick={() => setConfirm('rotate')}>
            {busy === 'rotate' ? <Spinner /> : <RefreshCw size={15} />}
          </button>
        </div>
      </div>
      {confirm === 'rotate' && (
        <Confirm
          text="Create a new code? Every phone except this computer will be removed and must rejoin with the new code."
          onCancel={() => setConfirm(null)}
          onOk={() => run('rotate', async () => {
            await board.rotateCode();
            notify('New code created. Other phones were removed.', 'ok');
            setConfirm(null);
          })}
          okLabel="Create new code"
        />
      )}

      {/* layout */}
      <div className="flex flex-col gap-3">
        <p className="eyebrow m-0">Layout</p>
        <Field label={`Columns on phone · ${layout.columnsMobile}`}>
          <Segmented<number> value={layout.columnsMobile} options={[2, 3, 4]} onChange={(v) => setLayout({ columnsMobile: v })} render={(v) => String(v)} />
        </Field>
        <Field label={`Columns on computer · ${layout.columnsDesktop}`}>
          <Segmented<number> value={layout.columnsDesktop} options={[3, 4, 5, 6, 8]} onChange={(v) => setLayout({ columnsDesktop: v })} render={(v) => String(v)} />
        </Field>
        <Field label="Spacing">
          <Segmented<Density> value={layout.density} options={['compact', 'comfortable', 'spacious']} onChange={(v) => setLayout({ density: v })} render={(v) => v} />
        </Field>
        <Field label="Group sounds by">
          <Segmented<Grouping> value={layout.grouping} options={['tabs', 'sections']} onChange={(v) => setLayout({ grouping: v })} render={(v) => v} />
        </Field>
      </div>

      {/* categories */}
      <CategoriesEditor board={board} notify={notify} />

      {/* this computer */}
      <div className="flex flex-col gap-3">
        <p className="eyebrow m-0">This computer</p>
        <div className="flex items-center justify-between card p-4">
          <div>
            <p className="m-0 font-medium">Keep the screen awake</p>
            <p className="m-0 text-xs text-[var(--text-3)]">Stops the computer from sleeping while it is the speaker</p>
          </div>
          <Switch checked={settings.keepAwake} onChange={(v) => updateSettings({ keepAwake: v })} label="Keep screen awake" />
        </div>
        <Field label="Output device">
          <OutputPicker value={settings.outputDeviceId} onChange={(id) => updateSettings({ outputDeviceId: id })} notify={notify} />
        </Field>
      </div>

      {/* backup */}
      <div className="flex flex-col gap-3">
        <p className="eyebrow m-0">Backup & sharing</p>
        <div className="grid grid-cols-2 gap-2">
          <button
            className="btn"
            disabled={!!busy}
            onClick={() => run('export', async () => {
              const data = await board.exportBackup(true, (d, t) => setProgress(`Packing ${d}/${t}`));
              downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), `${slug(board.room.name)}.cue.json`);
              notify('Soundboard exported with audio', 'ok');
            })}
          >
            {busy === 'export' ? <Spinner /> : <Download size={16} />} Export
          </button>
          <button
            className="btn"
            disabled={!!busy}
            onClick={() => run('export-light', async () => {
              const data = await board.exportBackup(false);
              downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), `${slug(board.room.name)}-links.cue.json`);
              notify('Exported (links only, small file)', 'ok');
            })}
          >
            <Download size={16} /> Export links
          </button>
        </div>
        <p className="text-xs text-[var(--text-3)] m-0">“Export” includes the audio, so the file works on any computer. “Export links” is tiny but needs the sounds to stay online.</p>

        <div className="flex gap-2 items-center">
          <Segmented<'merge' | 'replace'> value={importMode} options={['merge', 'replace']} onChange={setImportMode} render={(v) => (v === 'merge' ? 'Add to board' : 'Replace board')} />
        </div>
        <button className="btn" disabled={!!busy} onClick={() => (importMode === 'replace' ? setConfirm('replace') : fileRef.current?.click())}>
          {busy === 'import' ? <Spinner /> : <Upload size={16} />} Import a soundboard file
        </button>
        {confirm === 'replace' && (
          <Confirm
            text="Replace the whole board? All current sounds and categories will be deleted first."
            okLabel="Replace"
            onCancel={() => setConfirm(null)}
            onOk={() => {
              setConfirm(null);
              fileRef.current?.click();
            }}
          />
        )}
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            void run('import', async () => {
              const text = await f.text();
              const res = await board.importBackup(text, importMode, (d, t) => setProgress(`Importing ${d}/${t}`));
              notify(`Imported ${res.added} sound${res.added === 1 ? '' : 's'}${res.skipped ? `, ${res.skipped} skipped` : ''}`, res.skipped ? 'info' : 'ok');
            });
          }}
        />
        {progress && <p className="text-xs text-[var(--text-2)] m-0">{progress}</p>}
      </div>

      <InstallSection />

      {/* danger zone */}
      <div className="flex flex-col gap-2 mt-2">
        <p className="eyebrow m-0 text-[var(--danger)]">Danger zone</p>
        {confirm !== 'delete' ? (
          <button className="btn btn-danger w-full" onClick={() => setConfirm('delete')}>
            <Trash2 size={16} /> Delete this soundboard
          </button>
        ) : (
          <Confirm
            text="Delete the whole soundboard, including all sounds, for every device? This cannot be undone."
            okLabel="Delete forever"
            danger
            onCancel={() => setConfirm(null)}
            onOk={() => run('delete', async () => {
              await board.deleteRoom();
              forgetRoom('host');
              router.push('/');
            })}
          />
        )}
      </div>
    </Sheet>
  );
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'soundboard';
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  render,
}: {
  value: T;
  options: T[];
  onChange: (v: T) => void;
  render: (v: T) => string;
}) {
  return (
    <div className="grid gap-1 p-1 rounded-2xl bg-[var(--surface)] border border-[var(--border)]" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}>
      {options.map((o) => (
        <button
          key={String(o)}
          onClick={() => onChange(o)}
          aria-pressed={value === o}
          className={cn('rounded-xl py-2 text-sm font-medium capitalize transition-colors', value === o ? 'bg-[var(--surface-2)] text-[var(--text)] shadow' : 'text-[var(--text-3)]')}
        >
          {render(o)}
        </button>
      ))}
    </div>
  );
}

function Confirm({
  text,
  onOk,
  onCancel,
  okLabel,
  danger,
}: {
  text: string;
  onOk: () => void;
  onCancel: () => void;
  okLabel: string;
  danger?: boolean;
}) {
  return (
    <div className="card p-4 flex flex-col gap-3 fade-in">
      <p className="m-0 text-sm">{text}</p>
      <div className="flex gap-2">
        <button className="btn flex-1" onClick={onCancel}>Cancel</button>
        <button className={cn('btn flex-1', danger ? 'btn-danger' : 'btn-primary')} onClick={onOk}>{okLabel}</button>
      </div>
    </div>
  );
}

function CategoriesEditor({ board, notify }: { board: Board; notify: Notify }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(PALETTE[0]);
  const [editing, setEditing] = useState<Category | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('');

  const add = async () => {
    if (!name.trim()) return;
    try {
      await board.addCategory(name.trim(), color);
      setName('');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not add', 'error');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="eyebrow m-0">Categories</p>
      {board.categories.map((c) =>
        editing?.id === c.id ? (
          <div key={c.id} className="card p-3 flex flex-col gap-3 fade-in">
            <input className="input" value={editName} maxLength={40} onChange={(e) => setEditName(e.target.value)} />
            <div className="flex gap-2 flex-wrap">
              {PALETTE.map((p) => (
                <button key={p} onClick={() => setEditColor(p)} className={cn('w-7 h-7 rounded-full border-2', editColor === p ? 'border-white' : 'border-transparent')} style={{ background: p }} aria-label={`Color ${p}`} />
              ))}
            </div>
            <div className="flex gap-2">
              <button className="btn flex-1" onClick={() => setEditing(null)}>Cancel</button>
              <button
                className="btn btn-primary flex-1"
                onClick={async () => {
                  await board.updateCategory(c.id, { name: editName.trim() || c.name, color: editColor });
                  setEditing(null);
                }}
              >
                Save
              </button>
              <button
                className="btn btn-danger"
                aria-label="Delete category"
                onClick={async () => {
                  await board.deleteCategory(c.id);
                  setEditing(null);
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ) : (
          <div key={c.id} className="card px-4 py-3 flex items-center gap-3">
            <span className="w-3 h-3 rounded-full" style={{ background: c.color }} />
            <span className="flex-1 truncate">{c.name}</span>
            <button className="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => { setEditing(c); setEditName(c.name); setEditColor(c.color); }}>
              <Pencil size={16} />
            </button>
          </div>
        ),
      )}
      <div className="flex gap-2">
        <input className="input" placeholder="New category" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn btn-icon" onClick={add} aria-label="Add category" disabled={!name.trim()}><Plus size={18} /></button>
      </div>
      <div className="flex gap-2 flex-wrap">
        {PALETTE.map((p) => (
          <button key={p} onClick={() => setColor(p)} className={cn('w-6 h-6 rounded-full border-2', color === p ? 'border-white' : 'border-transparent')} style={{ background: p }} aria-label={`Color ${p}`} />
        ))}
      </div>
    </div>
  );
}

function OutputPicker({ value, onChange, notify }: { value: string; onChange: (id: string) => void; notify: Notify }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[] | null>(null);
  const load = async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter((d) => d.kind === 'audiooutput'));
    } catch {
      setDevices([]);
    }
  };
  if (devices === null) {
    return (
      <button className="btn w-full" onClick={load}>
        Choose output device
      </button>
    );
  }
  if (!devices.length) {
    return <p className="text-xs text-[var(--text-3)] m-0">This browser does not list output devices. Sound plays on the system default.</p>;
  }
  return (
    <select className="input" value={value} onChange={(e) => { onChange(e.target.value); notify('Output changed', 'ok'); }}>
      <option value="default">System default</option>
      {devices.map((d) => (
        <option key={d.deviceId} value={d.deviceId}>{d.label || 'Speaker'}</option>
      ))}
    </select>
  );
}
