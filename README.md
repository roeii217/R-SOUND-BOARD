# Cue · Remote soundboard

Your phone is the remote. Your computer is the speaker.

Open Cue on a computer and create a soundboard. Scan the QR code with a phone (or type the 6-character code). Tap a sound on the phone and it plays on the computer. The phone can also talk through the computer (push-to-talk), record new sounds with its microphone, and upload audio or video from its gallery.

## Features

- Real-time rooms with QR code and short join codes
- Separate computer (speaker) and phone (remote) screens
- Upload MP3, WAV, M4A, OGG, FLAC and more. Video files (MP4, MOV, WebM…) are converted to audio automatically
- Record from the phone: start, pause, resume, stop, preview, name and save
- Push-to-talk over WebRTC, with hold or tap modes
- Reliable taps on weak connections: every tap is acknowledged by the computer and retried, and the phone says so if it never arrives
- Add, edit, delete, rename and reorder buttons; categories; layouts (columns, spacing, tabs or sections)
- Per-sound volume, loop, and playback mode (restart, overlap, toggle); keyboard hotkeys on the computer
- Master volume and mute, shared by every device in the room
- Import and export of whole soundboards (with or without audio)
- Installable PWA: works from the home screen on iPhone (Safari) and Android (Chrome), with no App Store

## Stack

Next.js 15 (App Router) + React 19, Supabase (Postgres with Row Level Security, Realtime Broadcast and Presence, Storage, anonymous auth), WebRTC for voice, Web Audio for playback, Tailwind CSS v4.

See `ARCHITECTURE.md` for the design and `supabase/schema.sql` for the database.

## 1. Set up Supabase

1. Create a project at supabase.com.
2. Open **Authentication → Sign In / Providers** and turn on **Allow anonymous sign-ins**.
3. Open **SQL Editor**, paste the whole of `supabase/schema.sql`, and run it. It is safe to run again.
4. Copy the project URL and the anon (or publishable) key from **Project Settings → API**.

## 2. Run locally

```bash
npm install
cp .env.example .env.local   # fill in the two Supabase values
npm run dev
```

Phones need HTTPS to use the microphone and to install the app. For a phone test on your Wi-Fi, use a tunnel or deploy to Vercel (below).

## 3. Deploy to Vercel

1. Push this folder to a GitHub repository and import it in Vercel. The framework preset is Next.js and needs no changes.
2. Add the environment variables `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
3. Deploy. Vercel serves HTTPS automatically, which the microphone, the service worker and installation all require.

Optional variables:

- `NEXT_PUBLIC_SITE_URL`: the address used in the QR code (defaults to the page's own address).
- `NEXT_PUBLIC_ICE_SERVERS`: a JSON array of TURN servers. Voice on the same Wi-Fi works with the default public STUN servers. Phones on mobile data or strict networks usually need TURN (for example Cloudflare Calls, Twilio, or a self-hosted coturn).

## 4. Install on a phone

**iPhone (Safari):** open the link in Safari, tap **Share**, then **Add to Home Screen**, then **Add**. Open Cue from the home screen. Use the home screen version for the most reliable microphone access.

**Android (Chrome):** open the link in Chrome and tap **Install** in the banner, or open the ⋮ menu and choose **Install app**.

## Platform notes

- **Microphone permission** is requested when you first use push-to-talk or record. If it is denied, the app explains how to allow it (iOS: Settings → Safari or the home screen app).
- **iOS** requires the microphone to start inside a tap, so push-to-talk starts the microphone on the press itself. iOS does not support vibration.
- **Audio on the computer** needs one click after the page loads (browser autoplay rules). The computer shows "Turn on sound" until you click it.
- **Video import** decodes the audio track directly where the browser supports it. If it cannot, the app plays the video and records its audio in real time (up to 3 minutes, and the screen must stay on).
- **Limits:** files up to 500 MB can be picked, and each stored sound is limited to 25 MB by the bucket setting in `schema.sql`. Video audio is stored as mono WAV to stay within that limit.
- **Weak connections:** taps are acknowledged by the computer and retried for a few seconds. A tap that is never confirmed is reported on screen so it can be repeated. Push-to-talk stops transmitting on the phone the moment you let go, even if the network drops the release message.

## Scripts

```bash
npm run dev        # development server
npm run build      # production build
npm run typecheck  # TypeScript check
```
