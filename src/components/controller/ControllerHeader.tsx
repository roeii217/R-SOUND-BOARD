'use client';

import React from 'react';
import { Square, Volume2, VolumeX, RefreshCw } from 'lucide-react';
import { ConnectionStatus } from '../../lib/types/soundboard';

interface ControllerHeaderProps {
  roomId: string;
  isConnected: boolean;
  hasHost?: boolean;
  connectionStatus?: ConnectionStatus;
  playOnPhone: boolean;
  onTogglePlayOnPhone: () => void;
  onStopAll: () => void;
  onOpenAddModal: () => void;
  onReconnect?: () => void;
}

export function ControllerHeader({
  roomId,
  isConnected,
  hasHost = false,
  connectionStatus = 'connecting',
  playOnPhone,
  onTogglePlayOnPhone,
  onStopAll,
  onReconnect,
}: ControllerHeaderProps) {
  let dotColor = 'bg-amber-400 animate-pulse';
  let statusText = 'Connecting...';
  let badgeClass = 'text-amber-300 bg-amber-500/10 border-amber-500/30';

  if (connectionStatus === 'disconnected') {
    dotColor = 'bg-red-500 animate-ping';
    statusText = 'Offline';
    badgeClass = 'text-red-300 bg-red-500/10 border-red-500/30';
  } else if (connectionStatus === 'reconnecting') {
    dotColor = 'bg-amber-400 animate-ping';
    statusText = 'Reconnecting...';
    badgeClass = 'text-amber-300 bg-amber-500/10 border-amber-500/30';
  } else if (hasHost || isConnected) {
    dotColor = 'bg-emerald-400 shadow-[0_0_8px_#34d399]';
    statusText = 'PC Connected';
    badgeClass = 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30';
  } else if (connectionStatus === 'connected') {
    dotColor = 'bg-amber-400';
    statusText = 'Waiting for PC';
    badgeClass = 'text-amber-300 bg-amber-500/10 border-amber-500/30';
  }

  return (
    <header className="sticky top-0 z-40 w-full bg-zinc-950/95 border-b border-zinc-800 backdrop-blur-md px-3.5 py-2.5 pt-[max(10px,env(safe-area-inset-top))]">
      <div className="max-w-md mx-auto flex items-center justify-between gap-2">
        {/* Left: Brand, Room & Live Connection Pill */}
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-bold text-sm text-zinc-100 tracking-tight shrink-0">EchoBoard</span>
          <span className="text-[10px] font-mono text-zinc-400 bg-zinc-900 px-1.5 py-0.5 rounded border border-zinc-800 shrink-0">
            {roomId}
          </span>
          <button
            type="button"
            onClick={onReconnect}
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-semibold transition-all active:scale-95 truncate ${badgeClass}`}
            title="Tap to refresh connection"
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
            <span className="truncate">{statusText}</span>
            {connectionStatus !== 'connected' && <RefreshCw className="w-2.5 h-2.5 animate-spin shrink-0" />}
          </button>
        </div>

        {/* Right: Phone Speaker Toggle & Big Red STOP Button */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Toggle Phone Sound */}
          <button
            type="button"
            onClick={onTogglePlayOnPhone}
            className={`p-1.5 rounded-lg border text-xs transition-colors ${
              playOnPhone
                ? 'bg-zinc-800 border-zinc-700 text-zinc-200'
                : 'bg-zinc-900 border-zinc-800 text-zinc-500'
            }`}
            title={playOnPhone ? 'Plays on Phone & PC' : 'Plays on PC only'}
          >
            {playOnPhone ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4" />}
          </button>

          {/* STOP ALL Button - Big, Clear, Red, Tactile */}
          <button
            type="button"
            onClick={onStopAll}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold text-xs active:scale-90 transition-all shadow-md shadow-red-900/30"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>STOP</span>
          </button>
        </div>
      </div>
    </header>
  );
}
