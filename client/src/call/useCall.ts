import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalAudioTrack, Room } from 'livekit-client';
import type { Socket } from 'socket.io-client';
import type { AgentState, ApiErrorBody, ClientToServerEvents, ErrorCode, ServerToClientEvents, TranscriptTurn, TurnMetrics } from '@debrief/shared';
import { API_URL, ApiError, api } from '../lib/api';
import { getSessionId } from '../lib/session';

export type Stage = 'idle' | 'mic' | 'connecting' | 'live' | 'ending' | 'ended' | 'error';

export interface CallError {
  code: ErrorCode;
  detail?: string;
  fatal: boolean;
}

export interface CallState {
  stage: Stage;
  callId: string | null;
  agentState: AgentState;
  turns: TranscriptTurn[];
  /** Live words while the customer is speaking. */
  partial: string;
  /** The agent's reply as it is generated, before it is committed as a turn. */
  streaming: string;
  streamingId: number;
  metrics: TurnMetrics[];
  promptVersion: number | null;
  maxCallSeconds: number;
  liveSince: number | null;
  warning: string | null;
  error: CallError | null;
  muted: boolean;
  /** Mobile browsers sometimes block autoplay until a tap. */
  needsAudioUnlock: boolean;
}

const initial: CallState = {
  stage: 'idle',
  callId: null,
  agentState: 'connecting',
  turns: [],
  partial: '',
  streaming: '',
  streamingId: 0,
  metrics: [],
  promptVersion: null,
  maxCallSeconds: 180,
  liveSince: null,
  warning: null,
  error: null,
  muted: false,
  needsAudioUnlock: false,
};

function withTimeout<T>(p: Promise<T>, ms: number, code: ErrorCode): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new ApiError(code, 0, 'timed out')), ms))]);
}

type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function useCall() {
  const [state, setState] = useState<CallState>(initial);
  const patch = useCallback((p: Partial<CallState> | ((s: CallState) => Partial<CallState>)) => setState((s) => ({ ...s, ...(typeof p === 'function' ? p(s) : p) })), []);

  const roomRef = useRef<Room | null>(null);
  const socketRef = useRef<ClientSocket | null>(null);
  const trackRef = useRef<LocalAudioTrack | null>(null);
  const audioEls = useRef<HTMLMediaElement[]>([]);
  const endedRef = useRef(false);
  const stageRef = useRef<Stage>('idle');
  useEffect(() => {
    stageRef.current = state.stage;
  }, [state.stage]);

  const teardown = useCallback(() => {
    socketRef.current?.removeAllListeners();
    socketRef.current?.disconnect();
    socketRef.current = null;
    void roomRef.current?.disconnect();
    roomRef.current = null;
    trackRef.current?.stop();
    trackRef.current = null;
    for (const el of audioEls.current) el.remove();
    audioEls.current = [];
  }, []);

  const fail = useCallback(
    (code: ErrorCode, detail?: string) => {
      endedRef.current = true;
      teardown();
      patch({ stage: 'error', error: { code, detail, fatal: true } });
    },
    [patch, teardown],
  );

  const start = useCallback(async () => {
    if (stageRef.current !== 'idle' && stageRef.current !== 'error') return;
    endedRef.current = false;
    setState({ ...initial, stage: 'mic' });

    const lk = await import('livekit-client');

    // 1. Microphone first, so a denied permission never spends a call from the quota.
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return fail('BROWSER_UNSUPPORTED');
    let track: LocalAudioTrack;
    try {
      track = await lk.createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
    } catch (err) {
      const failure = lk.MediaDeviceFailure.getFailure(err);
      if (failure === lk.MediaDeviceFailure.PermissionDenied) return fail('MIC_DENIED');
      if (failure === lk.MediaDeviceFailure.NotFound) return fail('MIC_NOT_FOUND');
      if (failure === lk.MediaDeviceFailure.DeviceInUse) return fail('MIC_IN_USE');
      return fail('MIC_NOT_FOUND', (err as Error)?.message);
    }
    trackRef.current = track;
    patch({ stage: 'connecting' });

    try {
      // 2. Reserve the call (limits are checked here).
      const call = await api.startCall();
      patch({ callId: call.callId, promptVersion: call.promptVersion, maxCallSeconds: call.maxCallSeconds });

      // 3. Control channel.
      const { io } = await import('socket.io-client');
      const socket: ClientSocket = io(API_URL || undefined, {
        auth: { sessionId: getSessionId() },
        transports: ['websocket', 'polling'],
        reconnectionAttempts: 5,
        timeout: 10_000,
      });
      socketRef.current = socket;
      const join = async () => {
        const res = await socket.timeout(10_000).emitWithAck('call:join', { callId: call.callId });
        if (!res.ok) throw new ApiError(res.error.code, 0, res.error.detail);
      };

      socket.on('call:ready', (p) => patch({ stage: 'live', liveSince: Date.now(), promptVersion: p.promptVersion, maxCallSeconds: p.maxCallSeconds }));
      socket.on('agent:state', ({ state: agentState }) => patch({ agentState }));
      socket.on('transcript:partial', ({ text }) => patch({ partial: text }));
      // A new reply id means the previous one was dropped (e.g. the caller kept talking).
      socket.on('agent:delta', ({ replyId, text }) => patch((s) => (replyId === s.streamingId ? { streaming: s.streaming + text } : { streaming: text, streamingId: replyId })));
      socket.on('transcript:turn', (turn) =>
        patch((s) => ({
          turns: [...s.turns, turn],
          ...(turn.speaker === 'customer' ? { partial: '' } : { streaming: '' }),
        })),
      );
      socket.on('turn:metrics', (m) => patch((s) => ({ metrics: [...s.metrics, m] })));
      socket.on('call:warning', ({ secondsLeft }) => patch({ warning: `${secondsLeft} seconds left in this demo call.` }));
      socket.on('call:error', (e: ApiErrorBody & { fatal: boolean }) => {
        if (e.fatal) patch({ error: { code: e.code, detail: e.detail, fatal: true } });
        else patch({ error: { code: e.code, detail: e.detail, fatal: false } });
      });
      socket.on('call:ended', () => {
        endedRef.current = true;
        teardown();
        patch((s) => ({ stage: s.error?.fatal && s.turns.length === 0 ? 'error' : 'ended', partial: '', streaming: '' }));
      });
      socket.io.on('reconnect', () => void join().catch(() => undefined));
      socket.io.on('reconnect_failed', () => !endedRef.current && fail('NETWORK_LOST'));

      await withTimeout(
        new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve());
          socket.once('connect_error', () => reject(new ApiError('SERVER_UNREACHABLE', 0)));
        }),
        12_000,
        'SERVER_UNREACHABLE',
      );
      await join();

      // 4. Audio over WebRTC.
      const room = new lk.Room({ adaptiveStream: false, dynacast: false });
      roomRef.current = room;
      room.on(lk.RoomEvent.TrackSubscribed, (remote) => {
        if (remote.kind !== lk.Track.Kind.Audio) return;
        const el = remote.attach();
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
        audioEls.current.push(el);
        socket.emit('call:media-ready');
      });
      room.on(lk.RoomEvent.AudioPlaybackStatusChanged, () => patch({ needsAudioUnlock: !room.canPlaybackAudio }));
      room.on(lk.RoomEvent.Disconnected, () => {
        if (!endedRef.current) fail('NETWORK_LOST');
      });
      await withTimeout(room.connect(call.livekitUrl, call.token), 15_000, 'RTC_FAILED').catch((err: unknown) => {
        throw err instanceof ApiError ? err : new ApiError('RTC_FAILED', 0, (err as Error)?.message);
      });
      await room.localParticipant.publishTrack(track, { source: lk.Track.Source.Microphone });
      await room.startAudio().catch(() => patch({ needsAudioUnlock: true }));
    } catch (err) {
      if (endedRef.current) return;
      if (err instanceof ApiError) return fail(err.code, err.detail);
      return fail('INTERNAL', (err as Error)?.message);
    }
  }, [fail, patch, teardown]);

  const hangup = useCallback(() => {
    if (stageRef.current !== 'live' && stageRef.current !== 'connecting') return;
    patch({ stage: 'ending' });
    socketRef.current?.emit('call:hangup');
    // If the server never confirms, finish locally; the server ends orphaned calls itself.
    setTimeout(() => {
      if (!endedRef.current) {
        endedRef.current = true;
        teardown();
        patch({ stage: 'ended' });
      }
    }, 5000);
  }, [patch, teardown]);

  const toggleMute = useCallback(async () => {
    const t = trackRef.current;
    if (!t) return;
    if (t.isMuted) await t.unmute();
    else await t.mute();
    patch({ muted: t.isMuted });
  }, [patch]);

  const unlockAudio = useCallback(async () => {
    await roomRef.current?.startAudio();
    patch({ needsAudioUnlock: false });
  }, [patch]);

  const reset = useCallback(() => {
    teardown();
    endedRef.current = false;
    setState(initial);
  }, [teardown]);

  /** 0–1 levels for the orb, read every animation frame without re-rendering. */
  const levels = useCallback(() => {
    const room = roomRef.current;
    if (!room) return { mic: 0, agent: 0 };
    let agent = 0;
    for (const p of room.remoteParticipants.values()) agent = Math.max(agent, p.audioLevel);
    return { mic: room.localParticipant.audioLevel, agent };
  }, []);

  // Closing the tab hangs up cleanly.
  useEffect(() => {
    const onHide = () => {
      if (stageRef.current === 'live' || stageRef.current === 'connecting') socketRef.current?.emit('call:hangup');
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
      teardown();
    };
  }, [teardown]);

  return { state, start, hangup, toggleMute, unlockAudio, reset, levels };
}
