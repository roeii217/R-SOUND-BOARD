'use client';

import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Category, Layout, Sound } from '@/lib/types';
import { EMOJI_SUGGESTIONS, cn } from '@/lib/utils';

export type TileStatus = 'idle' | 'loading' | 'sending' | 'failed';

interface BoardProps {
  sounds: Sound[];
  categories: Category[];
  layout: Layout;
  playing: Record<string, number>;
  statusOf: (soundId: string) => TileStatus;
  onPress: (sound: Sound) => void;
  onEdit?: (sound: Sound) => void;
  /** pointerdown on the tile (used to start push-to-talk style triggers) */
  onRelease?: (sound: Sound) => void;
  triggerOn?: 'press' | 'release';
  /** shows an add button at the end of the grid */
  onAdd?: () => void;
  dense?: boolean;
}

const densityGap: Record<Layout['density'], string> = { compact: 'gap-2', comfortable: 'gap-3', spacious: 'gap-4' };

export function Board({
  sounds,
  categories,
  layout,
  playing,
  statusOf,
  onPress,
  onEdit,
  onRelease,
  triggerOn = 'press',
  onAdd,
  dense,
}: BoardProps) {
  const groups = useMemo(() => {
    const byCat = new Map<string | null, Sound[]>();
    for (const s of sounds) {
      const key = s.category_id && categories.some((c) => c.id === s.category_id) ? s.category_id : null;
      byCat.set(key, [...(byCat.get(key) ?? []), s]);
    }
    return byCat;
  }, [sounds, categories]);

  const tabs = useMemo(() => {
    const list: Array<{ id: string | null; name: string; color: string }> = [{ id: 'all', name: 'All', color: '#8b7cff' }];
    for (const c of categories) list.push({ id: c.id, name: c.name, color: c.color });
    if (groups.get(null)?.length) list.push({ id: null, name: 'Unsorted', color: '#94a3b8' });
    return list;
  }, [categories, groups]);

  const [tab, setTab] = useState<string | null | 'all'>('all');
  const activeTab = tabs.some((t) => t.id === tab) ? tab : 'all';

  const visible = useMemo(() => {
    if (activeTab === 'all') return sounds;
    return sounds.filter((s) => (activeTab === null ? !s.category_id || !categories.some((c) => c.id === s.category_id) : s.category_id === activeTab));
  }, [activeTab, sounds, categories]);

  const cols = layout.columnsMobile;
  const colsDesktop = layout.columnsDesktop;
  const gridCls = cn('grid', densityGap[layout.density]);

  return (
    <div className="flex flex-col gap-4">
      {layout.grouping === 'tabs' && tabs.length > 2 && (
        <div className="scroll-x -mx-1 px-1">
          <div className="flex gap-2 w-max">
            {tabs.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={String(t.id)}
                  onClick={() => setTab(t.id)}
                  className={cn('pill !min-h-[34px] transition-colors', active && 'text-white')}
                  style={active ? { background: `${t.color}26`, borderColor: `${t.color}80` } : undefined}
                  aria-pressed={active}
                >
                  <span className="dot" style={{ background: t.color }} />
                  {t.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {layout.grouping === 'sections' ? (
        <>
          {[...categories.map((c) => ({ id: c.id as string | null, name: c.name, color: c.color })), { id: null, name: 'Unsorted', color: '#94a3b8' }].map((sec) => {
            const items = groups.get(sec.id) ?? [];
            if (!items.length) return null;
            return (
              <section key={String(sec.id)} className="flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <span className="dot" style={{ background: sec.color }} />
                  <h3 className="eyebrow m-0">{sec.name}</h3>
                </div>
                <Grid
                  items={items}
                  cls={gridCls}
                  cols={cols}
                  colsDesktop={colsDesktop}
                  renderTile={(s) => <Tile key={s.id} sound={s} {...tileProps()} />}
                />
              </section>
            );
          })}
        </>
      ) : (
        <Grid
          items={visible}
          cls={gridCls}
          cols={cols}
          colsDesktop={colsDesktop}
          renderTile={(s) => <Tile key={s.id} sound={s} {...tileProps()} />}
          trailing={onAdd ? <AddTile onClick={onAdd} dense={dense} /> : null}
        />
      )}

      {sounds.length === 0 && (
        <p className="text-center text-sm text-[var(--text-3)] py-8">No sounds yet.</p>
      )}
    </div>
  );

  function tileProps() {
    return {
      playing,
      statusOf,
      onPress,
      onEdit,
      onRelease,
      triggerOn,
    };
  }
}

function Grid({
  items,
  cls,
  cols,
  colsDesktop,
  renderTile,
  trailing,
}: {
  items: Sound[];
  cls: string;
  cols: number;
  colsDesktop: number;
  renderTile: (s: Sound) => React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <div
      className={cls}
      style={{
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
      }}
      data-cols-desktop={colsDesktop}
    >
      {items.map(renderTile)}
      {trailing}
      <style>{`@media (min-width: 720px){ [data-cols-desktop="${colsDesktop}"] { grid-template-columns: repeat(${colsDesktop}, minmax(0,1fr)) !important; } }`}</style>
    </div>
  );
}

function AddTile({ onClick, dense }: { onClick: () => void; dense?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="tile !border-dashed !border-[var(--border-strong)] !bg-transparent"
      aria-label="Add sound"
      style={dense ? { minHeight: 0 } : undefined}
    >
      <span className="text-3xl text-[var(--text-2)] leading-none">+</span>
      <span className="text-xs text-[var(--text-3)]">Add sound</span>
    </button>
  );
}

interface TileProps {
  sound: Sound;
  playing: Record<string, number>;
  statusOf: (id: string) => TileStatus;
  onPress: (s: Sound) => void;
  onEdit?: (s: Sound) => void;
  onRelease?: (s: Sound) => void;
  triggerOn: 'press' | 'release';
}

function Tile({ sound, playing, statusOf, onPress, onEdit, onRelease, triggerOn }: TileProps) {
  const color = sound.color || '#8b7cff';
  const isPlaying = Boolean(playing[sound.id]);
  const status = statusOf(sound.id);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const [pressing, setPressing] = useState(false);

  const clearTimer = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    longPressed.current = false;
    setPressing(true);
    if (onEdit) {
      // a long press opens the editor; a short tap plays the sound
      pressTimer.current = setTimeout(() => {
        longPressed.current = true;
        if (navigator.vibrate) navigator.vibrate(12);
        onEdit(sound);
      }, 520);
    }
    if (triggerOn === 'press') onPress(sound);
  };

  const up = () => {
    clearTimer();
    setPressing(false);
    if (triggerOn === 'release' && !longPressed.current) onRelease?.(sound);
  };

  return (
    <button
      className={cn('tile no-select', isPlaying && 'is-playing', status === 'failed' && 'is-failed')}
      style={{ ['--tile-color' as string]: color, transform: pressing ? 'scale(0.94)' : undefined }}
      onPointerDown={down}
      onPointerUp={up}
      onPointerLeave={() => {
        clearTimer();
        setPressing(false);
      }}
      onPointerCancel={() => {
        clearTimer();
        setPressing(false);
      }}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`Play ${sound.name}`}
      data-sound-id={sound.id}
    >
      <span className="tile-dot" aria-hidden />
      {status === 'loading' && <span className="tile-loading" aria-label="Loading" />}
      {status === 'failed' && (
        <span className="absolute top-2 right-2 text-[10px] font-bold text-[var(--danger)]" aria-label="Not delivered">
          !
        </span>
      )}
      {sound.emoji && <span className="tile-emoji" aria-hidden>{sound.emoji}</span>}
      <span className="tile-name">{sound.name}</span>
      {sound.loop && <span className="text-[10px] text-[var(--text-3)] relative">loop</span>}
    </button>
  );
}

export const EMOJIS = EMOJI_SUGGESTIONS;
