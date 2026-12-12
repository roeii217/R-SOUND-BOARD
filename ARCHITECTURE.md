# Cue: architecture

Cue is a remote soundboard. A computer opens `/host/<CODE>` and becomes the speaker. A phone opens `/c/<CODE>` (by scanning a QR code or typing the code) and becomes the remote. A tap on the phone plays the sound on the computer.

## System overview

```
 Phone (PWA, /c/CODE)                          Computer (/host/CODE)
 ┌──────────────────────┐                      ┌───────────────────────────┐
 │ Soundboard UI        │   Realtime Broadcast │ Soundboard UI + sidebar   │
 │ tap  ──► play cmd ───┼──────────────────────┼─► AudioEngine (Web Audio) │
 │ status ◄─ ack/status ◄──────────────────────┼── decoded buffers in RAM  │
 └─────────┬────────────┘   room:<room uuid>   └──────────┬────────────────┘
           │  Presence: who is online, is audio unlocked   │
           └──────────────┐                ┌───────────────┘
                          ▼                ▼
                    Supabase (Postgres + Storage + Realtime + Anonymous Auth)
```

Next.js on Vercel serves only static assets and pages. There are no API routes and no server secrets. Every device talks to Supabase directly with the public anon key, and Row Level Security does the access control.

## Identity and access

* Every device signs in anonymously (`signInAnonymously`). The session lives in `localStorage`, so the same browser keeps its rooms.
* A room has an internal UUID and a short join code (6 characters, no ambiguous letters or digits).
* `create_room` and `join_room` are `SECURITY DEFINER` RPCs. Joining inserts a `room_members` row.
* Every table policy is "you are a member of this room" (`is_room_member`). Members cannot change `code` or `owner_id` (column-level grants).
* `rotate_room_code` (owner only) issues a new code and removes every other member.
* The realtime channel is named after the room UUID, which only members learn.

## Database schema

| Table | Purpose | Key columns |
|---|---|---|
| `rooms` | One soundboard | `id`, `code` (unique), `name`, `owner_id`, `master_volume`, `muted`, `layout` (jsonb) |
| `room_members` | Who may use the room | `(room_id, user_id)`, `role` (`owner` or `member`) |
| `categories` | Groups of sounds | `room_id`, `name`, `color`, `sort_order` |
| `sounds` | One button | `room_id`, `category_id`, `name`, `emoji`, `color`, `storage_path`, `mime_type`, `duration_ms`, `volume`, `loop`, `playback_mode` (`restart`, `overlap`, `toggle`), `hotkey`, `sort_order` |

Storage: public bucket `sounds`, objects at `<room_id>/<sound_id>.<ext>`, 25 MB limit, audio MIME types only. Only room members can write.

RPCs: `create_room`, `join_room`, `rotate_room_code`, `delete_room`, `reorder_sounds`, `reorder_categories`. The full SQL is in `supabase/schema.sql`.

`rooms.layout` holds the shared look of the board: columns on phone and desktop, density, tabs or sections, emoji and label visibility.

## Realtime protocol

One broadcast event, `cmd`, with a typed payload:

| Message | From | Meaning |
|---|---|---|
| `play` `{soundId, nonce}` | phone | Play a sound on the computer |
| `stop`, `stop_all` | phone | Stop one sound or everything |
| `master` `{volume, muted}` | either | Master volume and mute |
| `ack` `{nonce, ok}` | computer | Command received; the phone measures round trip time |
| `status` `{playing, volume, muted}` | computer | What is playing now, sent on change, on join and every few seconds |
| `board_changed` | either | A device edited the board, so everyone refetches |
| `hello` | phone | Asks the computer for a `status` snapshot |

Presence carries `{deviceId, role, name, audioReady}` so the phone knows whether a computer is online and whether its audio is unlocked.

## Reliable playback on the computer

1. The host page preloads and decodes every sound into an `AudioBuffer` as soon as the board loads, so a play command starts a buffer source with no network round trip.
2. Browsers require a user gesture before audio can start. The host shows a one-click "Enable audio" gate and publishes `audioReady` through presence, so the phone can show "Computer needs a click".
3. If the browser suspends the audio context, the gate returns.
4. The Realtime heartbeat runs in a Web Worker so background tab throttling does not drop the connection. An optional screen wake lock keeps the computer awake.
5. Per-sound modes: restart, overlap or toggle, plus loop. Stops use a short fade to avoid clicks. The computer can also pick an audio output device (for example a virtual cable) where the browser supports it.

## Failure handling and reconnection

* The channel hook tracks `connecting`, `connected`, `reconnecting` and `offline`. On a channel error, timeout or close, it removes the channel and resubscribes with exponential backoff (1 s up to 10 s).
* The `online` event and returning to a visible tab force an immediate reconnect, a presence re-track and a board refetch.
* The phone shows "Computer offline", disables triggering and re-enables it when the host reappears in presence.
* Board writes are optimistic. If a write fails, the UI toasts the error and refetches the truth.
* Setup problems (missing env vars, anonymous sign-in disabled, unknown room) each get a specific on-screen explanation.

## Frontend structure

```
src/app            routes: /, /host/[code], /c/[code], manifest, icons, offline page
src/components     Landing, RoomApp (bootstrap), HostView, ControllerView, Soundboard,
                   SoundTile, Sheet, sheets/* (add/record/trim, edit, settings), InstallPrompt
src/hooks          useRoomChannel (realtime), useBoard (data + mutations)
src/lib            supabase client, audio engine, WAV encode + trim, backup import/export
public/sw.js       service worker
```

## PWA

* Web App Manifest (`/manifest.webmanifest`) with `display: standalone`, `start_url` `/`, theme colors, PNG icons (192, 512, maskable) and shortcuts.
* Icons are static PNGs in `public/icons`, including the 180 px `apple-touch-icon` for iOS.
* The service worker (`public/sw.js`) precaches the app shell and an offline page, serves static assets cache-first, and pages network-first with offline fallback. It never touches Supabase API, realtime or auth traffic.
* Android Chrome uses the `beforeinstallprompt` event for a one-tap install button. iOS Safari has no install API, so the app shows instructions for Share, then Add to Home Screen.
* Persistent storage is requested with `navigator.storage.persist()` so the auth session and caches are not evicted.

## Vercel

* No custom server. `next build` output deploys as is (framework preset: Next.js).
* Only two environment variables are needed: `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
* `next.config.ts` and `vercel.json` set headers: `sw.js` is never cached, the manifest is revalidated, and the microphone permission is allowed for the site. Vercel serves HTTPS on every deployment, which microphone recording, the service worker and installability all require.
