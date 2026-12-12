import { openMic, MicError } from './recorder';
import type { AudioEngine } from './audio-engine';
import type { Cmd } from './types';
import { uuid } from './utils';

type RtcCmd = Extract<Cmd, { type: 'rtc' }>;

/**
 * ICE servers. Public STUN works on the same Wi-Fi and many home networks. Phones on
 * cellular data or strict networks usually need a TURN relay: set NEXT_PUBLIC_ICE_SERVERS
 * to a JSON array of RTCIceServer objects (Cloudflare Calls, Twilio, or your own coturn).
 */
export function getIceServers(): RTCIceServer[] {
  const raw = process.env.NEXT_PUBLIC_ICE_SERVERS;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as RTCIceServer[];
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {
      /* use defaults */
    }
  }
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
}

export function hasTurn(): boolean {
  return getIceServers().some((s) => [s.urls].flat().some((u) => String(u).startsWith('turn')));
}

export function voiceSupported(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export type VoiceState = 'idle' | 'requesting' | 'connecting' | 'ready' | 'talking' | 'failed' | 'unsupported';

type SendFn = (cmd: Cmd) => Promise<boolean>;

/** Opus for speech: mono, in-band FEC, 10 ms minimum packet time, no DTX (DTX clips word starts). */
function tuneOpus(sdp: string): string {
  const m = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
  if (!m) return sdp;
  const pt = m[1];
  const fmtp = `a=fmtp:${pt} minptime=10;useinbandfec=1;usedtx=0;stereo=0;maxaveragebitrate=32000`;
  const re = new RegExp(`a=fmtp:${pt} [^\\r\\n]*`);
  return re.test(sdp) ? sdp.replace(re, fmtp) : sdp.replace(m[0], `${m[0]}\r\n${fmtp}`);
}

/* ====================================================================================
 * Phone side: captures the microphone and sends it to the computer.
 * The mic track stays attached to the connection. "Talking" opens the gate by enabling
 * the track, so pressing the button has no negotiation delay once connected.
 * Releasing closes the gate locally, so the computer hears nothing even if the
 * signaling message is lost on a weak connection.
 * ================================================================================== */

export class VoiceSender {
  state: VoiceState = 'idle';
  error: MicError | Error | null = null;

  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private sid = '';
  private hostId: string | null = null;
  private wantTalking = false;
  private pendingIce: RTCIceCandidateInit[] = [];
  private remoteSet = false;
  private warmTimer: ReturnType<typeof setTimeout> | undefined;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private opening: Promise<void> | null = null;

  constructor(
    private deviceId: string,
    private send: SendFn,
    private onChange: () => void,
  ) {}

  private set(state: VoiceState) {
    if (this.state !== state) {
      this.state = state;
      this.onChange();
    }
  }

  get active(): boolean {
    return ['requesting', 'connecting', 'ready', 'talking'].includes(this.state);
  }

  /**
   * Start (or reuse) the voice link. Call directly from the press handler: iOS only
   * grants getUserMedia inside a user gesture.
   */
  open(hostId: string): Promise<void> {
    if (this.hostId !== hostId && this.pc) this.close('host changed');
    this.hostId = hostId;
    window.clearTimeout(this.warmTimer);
    if (this.pc && (this.state === 'ready' || this.state === 'talking' || this.state === 'connecting')) {
      return Promise.resolve();
    }
    if (!this.opening) {
      this.opening = this.doOpen(hostId).finally(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }

  private async doOpen(hostId: string) {
    if (!voiceSupported()) {
      this.set('unsupported');
      throw new MicError('unsupported', 'Live voice is not supported in this browser.');
    }
    this.error = null;
    this.set('requesting');

    try {
      const reuse = this.stream && this.stream.getAudioTracks().every((t) => t.readyState === 'live');
      this.stream = reuse ? this.stream : await openMic({ voice: true });
    } catch (e) {
      this.error = e as MicError;
      this.set('failed');
      throw e;
    }
    const track = this.stream!.getAudioTracks()[0];
    track.enabled = this.wantTalking;
    track.onended = () => {
      // mic taken away (phone call, Siri, permission revoked)
      this.error = new MicError('busy', 'The microphone was interrupted. Press and hold to reconnect.');
      this.close('mic ended', true);
    };

    this.set('connecting');
    this.sid = uuid();
    this.remoteSet = false;
    this.pendingIce = [];
    const pc = new RTCPeerConnection({ iceServers: getIceServers(), bundlePolicy: 'max-bundle' });
    this.pc = pc;
    const sid = this.sid;

    const tx = pc.addTransceiver(track, { direction: 'sendonly', streams: [this.stream!] });
    try {
      const params = tx.sender.getParameters();
      if (params.encodings?.length) {
        params.encodings[0].maxBitrate = 32_000;
        params.encodings[0].priority = 'high';
        params.encodings[0].networkPriority = 'high';
        await tx.sender.setParameters(params);
      }
    } catch {
      /* tuning is optional */
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        void this.send({ type: 'rtc', from: this.deviceId, to: hostId, sid, kind: 'ice', candidates: [e.candidate.toJSON()] });
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        window.clearTimeout(this.connectTimer);
        this.set(this.wantTalking ? 'talking' : 'ready');
      } else if (s === 'failed' || s === 'closed') {
        this.error = new Error('The voice link to the computer was lost.');
        this.close('connection ' + s, true);
      } else if (s === 'disconnected') {
        // brief network blips recover by themselves; give it a few seconds
        window.setTimeout(() => {
          if (this.pc === pc && pc.connectionState === 'disconnected') {
            this.error = new Error('The voice link to the computer was lost.');
            this.close('disconnected', true);
          }
        }, 4000);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp ?? '') });
    const ok = await this.send({ type: 'rtc', from: this.deviceId, to: hostId, sid, kind: 'offer', sdp: pc.localDescription?.sdp });
    if (!ok) {
      this.error = new Error('No connection to the room right now.');
      this.close('send failed', true);
      throw this.error;
    }
    this.connectTimer = setTimeout(() => {
      if (this.state === 'connecting') {
        this.error = new Error(
          hasTurn()
            ? 'Could not reach the computer. Check that it is on and voice is enabled.'
            : 'Could not connect directly to the computer. Try the same Wi-Fi, or ask the owner to set up a TURN server.',
        );
        this.close('timeout', true);
      }
    }, 12_000);
  }

  /** Signaling from the computer (answer / ice / bye). */
  async handleSignal(cmd: RtcCmd) {
    if (cmd.to !== this.deviceId || cmd.sid !== this.sid || !this.pc) return;
    const pc = this.pc;
    try {
      if (cmd.kind === 'answer' && cmd.sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp: cmd.sdp });
        this.remoteSet = true;
        for (const c of this.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
      } else if (cmd.kind === 'ice' && cmd.candidates) {
        for (const c of cmd.candidates) {
          if (this.remoteSet) await pc.addIceCandidate(c).catch(() => undefined);
          else this.pendingIce.push(c);
        }
      } else if (cmd.kind === 'bye') {
        this.error = new Error(
          cmd.reason === 'disabled' ? 'Voice is switched off on the computer.' : 'The computer closed the voice link.',
        );
        this.close('bye', true, false);
      }
    } catch {
      this.error = new Error('Voice setup failed.');
      this.close('negotiation error', true);
    }
  }

  /** Open or close the microphone gate. Closing is local, so it always takes effect. */
  setTalking(talking: boolean) {
    this.wantTalking = talking;
    const track = this.stream?.getAudioTracks()[0];
    if (track) track.enabled = talking;
    if (this.state === 'ready' || this.state === 'talking') this.set(talking ? 'talking' : 'ready');
    this.stopHeartbeat();
    if (talking) {
      // While talking, say so every second. The computer clears its "LIVE" indicator on
      // its own when these stop, so a lost release message can never leave it stuck on.
      this.beat();
      this.heartbeat = setInterval(() => this.beat(), 1000);
    } else {
      // send the release a few times: it is small, and a weak connection may drop one
      for (const delay of [0, 300, 900]) {
        setTimeout(() => void this.send({ type: 'ptt', from: this.deviceId, active: false }), delay);
      }
    }
  }

  private beat = () => {
    // only claim "live" when audio can really flow
    if (this.wantTalking && this.pc?.connectionState === 'connected') {
      void this.send({ type: 'ptt', from: this.deviceId, active: true });
    }
  };

  private stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  /** After releasing, keep the link warm for a while so the next press is instant. */
  releaseSoon(seconds: number) {
    window.clearTimeout(this.warmTimer);
    if (seconds <= 0) {
      this.close('released');
      return;
    }
    this.warmTimer = setTimeout(() => this.close('idle timeout'), seconds * 1000);
  }

  close(reason = 'closed', failed = false, notifyHost = true) {
    window.clearTimeout(this.warmTimer);
    window.clearTimeout(this.connectTimer);
    this.stopHeartbeat();
    if (notifyHost && this.hostId && this.pc) {
      void this.send({ type: 'rtc', from: this.deviceId, to: this.hostId, sid: this.sid, kind: 'bye', reason });
    }
    if (this.wantTalking) void this.send({ type: 'ptt', from: this.deviceId, active: false });
    this.wantTalking = false;
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.onicecandidate = null;
      pc.close();
    }
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.stream = null;
    this.set(failed ? 'failed' : 'idle');
  }
}

/* ====================================================================================
 * Computer side: answers offers from phones and routes their audio into the engine.
 * ================================================================================== */

interface Incoming {
  pc: RTCPeerConnection;
  sid: string;
  pendingIce: RTCIceCandidateInit[];
  remoteSet: boolean;
}

export class VoiceReceiver {
  enabled = true;
  private peers = new Map<string, Incoming>();

  constructor(
    private deviceId: string,
    private engine: AudioEngine,
    private send: SendFn,
    private onChange: (connected: string[]) => void,
  ) {}

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.engine.setVoiceEnabled(enabled);
    if (!enabled) for (const id of [...this.peers.keys()]) this.drop(id, 'disabled');
  }

  private notify() {
    this.onChange([...this.peers.keys()]);
  }

  private drop(from: string, reason?: string) {
    const p = this.peers.get(from);
    if (!p) return;
    this.peers.delete(from);
    p.pc.ontrack = null;
    p.pc.onicecandidate = null;
    p.pc.onconnectionstatechange = null;
    p.pc.close();
    this.engine.detachVoice(from);
    if (reason) void this.send({ type: 'rtc', from: this.deviceId, to: from, sid: p.sid, kind: 'bye', reason });
    this.notify();
  }

  /** A phone left the room (presence). */
  peerLeft(from: string) {
    this.drop(from);
  }

  async handleSignal(cmd: RtcCmd) {
    if (cmd.to !== this.deviceId) return;
    const from = cmd.from;

    if (cmd.kind === 'bye') {
      const cur = this.peers.get(from);
      if (cur && cur.sid === cmd.sid) this.drop(from);
      return;
    }

    if (cmd.kind === 'offer' && cmd.sdp) {
      if (!this.enabled) {
        void this.send({ type: 'rtc', from: this.deviceId, to: from, sid: cmd.sid, kind: 'bye', reason: 'disabled' });
        return;
      }
      this.drop(from); // a new offer replaces any earlier session from the same phone
      const pc = new RTCPeerConnection({ iceServers: getIceServers(), bundlePolicy: 'max-bundle' });
      const entry: Incoming = { pc, sid: cmd.sid, pendingIce: [], remoteSet: false };
      this.peers.set(from, entry);

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          void this.send({ type: 'rtc', from: this.deviceId, to: from, sid: cmd.sid, kind: 'ice', candidates: [e.candidate.toJSON()] });
        }
      };
      pc.ontrack = (e) => {
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        const rx = e.receiver as RTCRtpReceiver & { playoutDelayHint?: number; jitterBufferTarget?: number };
        try {
          // lowest playout delay the browser allows (Chrome / Edge; ignored elsewhere)
          rx.playoutDelayHint = 0;
          rx.jitterBufferTarget = 0;
        } catch {
          /* unsupported */
        }
        this.engine.attachVoice(from, stream);
        this.notify();
      };
      pc.onconnectionstatechange = () => {
        if (this.peers.get(from)?.pc !== pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.drop(from);
      };

      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: cmd.sdp });
        entry.remoteSet = true;
        for (const c of entry.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: 'answer', sdp: tuneOpus(answer.sdp ?? '') });
        await this.send({ type: 'rtc', from: this.deviceId, to: from, sid: cmd.sid, kind: 'answer', sdp: pc.localDescription?.sdp });
      } catch {
        this.drop(from, 'error');
      }
      return;
    }

    if (cmd.kind === 'ice' && cmd.candidates) {
      const cur = this.peers.get(from);
      if (!cur || cur.sid !== cmd.sid) return;
      for (const c of cmd.candidates) {
        if (cur.remoteSet) await cur.pc.addIceCandidate(c).catch(() => undefined);
        else cur.pendingIce.push(c);
      }
    }
  }

  dispose() {
    for (const id of [...this.peers.keys()]) this.drop(id);
  }
}
