import { useCallback, useEffect, useRef, useState, type FormEvent, type CSSProperties } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LiveKitRoom, VideoTrack, RoomAudioRenderer, useTracks, useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { Track, RoomEvent } from 'livekit-client';
import '@livekit/components-styles';
import { CalendarClock, Check, Copy, LoaderCircle, Mic, MicOff, MonitorUp, Plus, Radio, Share2, Video, VideoOff, PhoneOff, MoreHorizontal, ChevronUp, Phone } from 'lucide-react';
import './meetings-workspace.css';

type MeetingRoom = {
  id: string;
  room_name: string;
  title: string;
  created_by: string;
  status: 'active' | 'ended';
  participant_limit: number;
  created_at: string;
};

type MeetingsWorkspaceProps = {
  client: SupabaseClient;
  userId: string;
  displayName: string;
  onRoomActiveChange: (active: boolean, roomTitle?: string) => void;
  initialRoomId?: string | null;
};

export function MeetingSharingIndicator() {
  const { isScreenShareEnabled } = useLocalParticipant();
  return isScreenShareEnabled ? (
    <div className="meetings-sharing-indicator" role="status" aria-live="polite">
      <MonitorUp size={14} aria-hidden="true"/><span>Você está compartilhando sua tela</span>
    </div>
  ) : null;
}

export function MeetingVideoLayout() {
  const tracks = useTracks([
    { source: Track.Source.Camera, withPlaceholder: false },
    { source: Track.Source.ScreenShare, withPlaceholder: false },
  ]);
  type PublishedVideoTrack = (typeof tracks)[number] & {
    publication: NonNullable<(typeof tracks)[number]['publication']>;
  };
  const publishedTracks = tracks.filter(
    (track): track is PublishedVideoTrack => Boolean(track.publication?.track),
  );
  // Não renderiza a própria captura de tela no dispositivo que está compartilhando.
  // Isso evita que a janela da reunião seja capturada dentro da própria transmissão,
  // criando o efeito de espelho infinito. Os outros participantes continuam vendo a faixa.
  const localScreenShareActive = publishedTracks.some(
    (track) => track.source === Track.Source.ScreenShare && track.participant.isLocal,
  );
  const visibleTracks = publishedTracks.filter(
    (track) => !(track.source === Track.Source.ScreenShare && track.participant.isLocal),
  );
  // Quando há compartilhamento remoto, prioriza essa transmissão sobre as câmeras.
  const screenTracks = visibleTracks.filter((track) => track.source === Track.Source.ScreenShare);
  const videoTracks = screenTracks.length > 0
    ? screenTracks
    : visibleTracks.filter((track) => track.source !== Track.Source.ScreenShare);
  const uniqueTracks = Array.from(new Map(videoTracks.map((track) => [
    track.publication.trackSid || `${track.participant.identity}-${track.source}`,
    track,
  ] as const)).values());

  if (videoTracks.length === 0) {
    return (
      <div className="meetings-video-empty">
        {localScreenShareActive
          ? 'Sua tela está sendo compartilhada. A prévia local foi ocultada para evitar o efeito de espelho.'
          : 'Aguardando o vídeo dos participantes…'}
      </div>
    );
  }

  return (
    <div className={`meetings-custom-video-grid${uniqueTracks.length === 1 ? " is-single" : ""}`} style={{ "--meeting-columns": Math.ceil(Math.sqrt(uniqueTracks.length)), "--meeting-rows": Math.ceil(uniqueTracks.length / Math.ceil(Math.sqrt(uniqueTracks.length))) } as CSSProperties}>
      {uniqueTracks.map((track) => (
        <div
          className={`meetings-custom-video-tile${track.source === Track.Source.ScreenShare ? " is-screen-share" : ""}`}
          key={`${track.participant.identity}-${track.source}`}
        >
          <VideoTrack
            trackRef={track}
            className="meetings-custom-video"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              if (video.videoWidth && video.videoHeight) video.parentElement?.style.setProperty("--meeting-ratio", String(video.videoWidth / video.videoHeight));
            }}
            onResize={(event) => {
              const video = event.currentTarget;
              if (video.videoWidth && video.videoHeight) video.parentElement?.style.setProperty("--meeting-ratio", String(video.videoWidth / video.videoHeight));
            }}
            style={{
              display: 'block',
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              objectPosition: 'center',
            }}
          />
          <span className="meetings-participant-name">{track.participant.name || (track.participant.isLocal ? 'Você' : 'Participante')}{track.participant.isLocal ? ' (você)' : ''}{track.source === Track.Source.ScreenShare ? ' · Compartilhando tela' : ''}</span>
        </div>
      ))}
    </div>
  );
}

export function MeetingControls({ onLeave, onShareInvite, onEndMeeting, onStartRecording, onStopRecording, onDownloadRecording, canEndMeeting = false, inviteCopied = false, isRecording = false, recordingBusy = false, recordingReady = false, variant = 'host' }: { onLeave: () => void; onShareInvite?: () => void; onEndMeeting?: () => void; onStartRecording?: () => void; onStopRecording?: () => void; onDownloadRecording?: () => void; canEndMeeting?: boolean; inviteCopied?: boolean; isRecording?: boolean; recordingBusy?: boolean; recordingReady?: boolean; variant?: 'host' | 'guest' }) {
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const mediaRoom = useRoomContext();
  const [liveRecording, setLiveRecording] = useState(mediaRoom.isRecording);
  useEffect(() => {
    const update = () => setLiveRecording(mediaRoom.isRecording);
    mediaRoom.on(RoomEvent.RecordingStatusChanged, update);
    mediaRoom.on(RoomEvent.Connected, update);
    mediaRoom.on(RoomEvent.Reconnected, update);
    update();
    return () => {
      mediaRoom.off(RoomEvent.RecordingStatusChanged, update);
      mediaRoom.off(RoomEvent.Connected, update);
      mediaRoom.off(RoomEvent.Reconnected, update);
    };
  }, [mediaRoom]);
  const [screenShareBusy, setScreenShareBusy] = useState(false);
  const [screenShareError, setScreenShareError] = useState('');
  const [mobileMenu, setMobileMenu] = useState<'more' | 'leave' | null>(null);
  const screenShareLock = useRef(false);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const clock = [Math.floor(elapsed / 60), elapsed % 60].map(value => String(value).padStart(2, '0')).join(':');
  const toggleScreenShare = async () => {
    if (screenShareLock.current) return;

    const enableShare = !localParticipant.isScreenShareEnabled;
    if (enableShare && (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function')) {
      setScreenShareError('Este navegador ou dispositivo não oferece suporte ao compartilhamento. Use Chrome ou Edge atualizado e selecione uma guia ou janela.');
      return;
    }

    screenShareLock.current = true;
    setScreenShareBusy(true);
    setScreenShareError('');
    let captureStream: MediaStream | null = null;
    try {
      if (enableShare) {
        // Permite compartilhar monitor inteiro, janela ou guia, como no Teams.
        // Exclui somente a aba atual quando o navegador oferece esse controle;
        // não bloqueia a captura do monitor nem rejeita displaySurface === 'monitor'.
        const displayOptions: DisplayMediaStreamOptions & {
          selfBrowserSurface: 'exclude';
          surfaceSwitching: 'include';
        } = {
          video: true,
          audio: false,
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'include',
        };

        // getDisplayMedia precisa ser chamado diretamente a partir do clique do usuário.
        captureStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
        const screenTrack = captureStream.getVideoTracks()[0];
        if (!screenTrack) throw new Error('O navegador não retornou uma faixa de vídeo para compartilhar.');

        screenTrack.contentHint = 'detail';
        const publication = await localParticipant.publishTrack(screenTrack, {
          source: Track.Source.ScreenShare,
          name: 'team-celeris-screen-share',
        });
        const clearEndedShare = () => {
          const current = localParticipant.getTrackPublication(Track.Source.ScreenShare);
          if (current !== publication || !publication.track) return;
          void localParticipant.unpublishTrack(publication.track).catch((error) => {
            console.error('Não foi possível limpar a captura encerrada.', error);
          });
        };
        screenTrack.addEventListener('ended', clearEndedShare, { once: true });
        if (screenTrack.readyState === 'ended') clearEndedShare();
      } else {
        await localParticipant.setScreenShareEnabled(false);
      }
      setMobileMenu(null);
    } catch (error) {
      captureStream?.getTracks().forEach((track) => {
        if (track.readyState !== 'ended') track.stop();
      });
      console.error('Não foi possível alternar o compartilhamento de tela.', error);
      const errorName = error instanceof Error ? error.name : '';
      const message = errorName === 'NotAllowedError' || errorName === 'AbortError'
        ? 'O compartilhamento foi cancelado ou bloqueado. Autorize a captura no navegador e tente novamente.'
        : errorName === 'NotFoundError'
          ? 'Nenhuma tela ou janela disponível para compartilhar.'
          : errorName === 'NotReadableError'
            ? 'O sistema não conseguiu capturar a tela. Feche outra captura de tela ativa e tente novamente.'
            : error instanceof Error && error.message
              ? `Não foi possível compartilhar a tela: ${error.message}`
              : 'Não foi possível compartilhar a tela. Verifique as permissões do navegador e tente novamente.';
      setScreenShareError(message);
    } finally {
      screenShareLock.current = false;
      setScreenShareBusy(false);
    }
  };

  return (
    <nav className={variant === "host" ? "meetings-call-controls meetings-call-controls-host" : "meetings-call-controls"} aria-label="Controles da reunião">
      <div className="meetings-call-time" title="Tempo nesta chamada"><Radio size={15} aria-hidden="true"/><span>{clock}</span></div>
      <div role="status" aria-live="polite" style={{ fontSize: 12, fontWeight: 600, color: liveRecording ? '#ef4444' : 'inherit' }}>{liveRecording ? '● Gravando' : 'Gravação automática prevista · aguardando confirmação'}</div>
      <button type="button" className={isMicrophoneEnabled ? 'meetings-control' : 'meetings-control is-off'} aria-label={isMicrophoneEnabled ? 'Desligar microfone' : 'Ligar microfone'} aria-pressed={isMicrophoneEnabled}
        onClick={() => void localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled)}>
        {isMicrophoneEnabled ? <Mic size={22} strokeWidth={1.9} /> : <MicOff size={22} strokeWidth={1.9} />}
        <span>{isMicrophoneEnabled ? 'Microfone' : 'Ativar microfone'}</span>
      </button>
      <button type="button" className={isCameraEnabled ? 'meetings-control' : 'meetings-control is-off'} aria-label={isCameraEnabled ? 'Desligar câmera' : 'Ligar câmera'} aria-pressed={isCameraEnabled}
        onClick={() => void localParticipant.setCameraEnabled(!isCameraEnabled)}>
        {isCameraEnabled ? <Video size={22} strokeWidth={1.9} /> : <VideoOff size={22} strokeWidth={1.9} />}
        <span>{isCameraEnabled ? 'Câmera' : 'Ativar câmera'}</span>
      </button>
      <button type="button" className={isScreenShareEnabled ? 'meetings-control meetings-control-share is-active' : 'meetings-control meetings-control-share'} aria-label={isScreenShareEnabled ? 'Parar compartilhamento' : 'Compartilhar tela'} aria-pressed={isScreenShareEnabled} disabled={screenShareBusy}
        onClick={() => void toggleScreenShare()}>
        <MonitorUp size={22} strokeWidth={1.9} /><span>{screenShareBusy ? 'Preparando…' : isScreenShareEnabled ? 'Parar tela' : 'Compartilhar'}</span>
      </button>
      {onShareInvite && <button type="button" className={inviteCopied ? "meetings-control meetings-control-invite is-copied" : "meetings-control meetings-control-invite"} aria-label={inviteCopied ? "Link copiado" : "Compartilhar convite"} onClick={onShareInvite}>
        {inviteCopied ? <Check className="meetings-copy-success-icon" size={22} strokeWidth={2.5} /> : <Share2 size={22} strokeWidth={1.9} />}<span>{inviteCopied ? "Link copiado" : "Compartilhar convite"}</span>
      </button>}
      <button type="button" className="meetings-control meetings-control-leave" aria-label="Sair da reunião" onClick={onLeave}>
        <PhoneOff size={22} strokeWidth={1.9} /><span>Sair</span>
      </button>
      {canEndMeeting && onStartRecording && !isRecording && !recordingReady && <button type="button" className="meetings-control meetings-control-record" disabled={recordingBusy} onClick={onStartRecording}><Radio size={22} /><span>{recordingBusy ? 'Preparando…' : 'Gravar reunião'}</span></button>}
      {canEndMeeting && onStopRecording && isRecording && <button type="button" className="meetings-control meetings-control-record is-recording" disabled={recordingBusy} onClick={onStopRecording}><Radio size={22} /><span>{recordingBusy ? 'Salvando…' : 'Parar gravação'}</span></button>}
      {canEndMeeting && onDownloadRecording && recordingReady && <button type="button" className="meetings-control meetings-control-download" onClick={onDownloadRecording}><Video size={22} /><span>Baixar gravação</span></button>}
      {canEndMeeting && onEndMeeting && <button type="button" className="meetings-control meetings-control-end" aria-label="Encerrar reunião para todos" onClick={onEndMeeting}>
        <PhoneOff size={22} strokeWidth={1.9} /><span>Encerrar reunião</span>
      </button>}

      {screenShareError && <p className="meetings-screen-share-feedback" role="status">{screenShareError}</p>}

      <div className="meetings-mobile-toolbar" aria-label="Controles rápidos">
        <button type="button" className={isCameraEnabled ? "meetings-mobile-control" : "meetings-mobile-control is-off"} aria-label={isCameraEnabled ? "Desligar câmera" : "Ligar câmera"} onClick={() => void localParticipant.setCameraEnabled(!isCameraEnabled)}>
          {isCameraEnabled ? <Video size={27} /> : <VideoOff size={27} />}
        </button>
        <button type="button" className={isMicrophoneEnabled ? "meetings-mobile-control" : "meetings-mobile-control is-off"} aria-label={isMicrophoneEnabled ? "Desligar microfone" : "Ligar microfone"} onClick={() => void localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled)}>
          {isMicrophoneEnabled ? <Mic size={27} /> : <MicOff size={27} />}
        </button>
        <button type="button" className="meetings-mobile-control" aria-label="Mais opções" aria-expanded={mobileMenu === "more"} onClick={() => setMobileMenu(mobileMenu === "more" ? null : "more")}>
          <MoreHorizontal size={29} />
        </button>
        <button type="button" className="meetings-mobile-leave" aria-label="Opções para sair da reunião" aria-expanded={mobileMenu === "leave"} onClick={() => setMobileMenu(mobileMenu === "leave" ? null : "leave")}>
          <Phone size={25} /><ChevronUp size={17} />
        </button>
      </div>

      {mobileMenu && <div className="meetings-mobile-sheet-backdrop" onClick={() => setMobileMenu(null)}>
        <section className="meetings-mobile-sheet" role="dialog" aria-modal="true" aria-label={mobileMenu === "more" ? "Mais opções da reunião" : "Sair da reunião"} onClick={(event) => event.stopPropagation()}>
          <div className="meetings-mobile-sheet-handle" />
          {mobileMenu === "more" ? <>
            <h3>Mais opções</h3>
            {screenShareError && <p className="meetings-mobile-screen-share-feedback" role="status">{screenShareError}</p>}
            <button type="button" className="meetings-mobile-sheet-action" disabled={screenShareBusy} onClick={() => void toggleScreenShare()}>
              <MonitorUp size={22} /><span>{screenShareBusy ? "Preparando compartilhamento…" : isScreenShareEnabled ? "Parar compartilhamento de tela" : "Compartilhar tela"}</span>
            </button>
            {onShareInvite && <button type="button" className="meetings-mobile-sheet-action" onClick={() => { onShareInvite(); setMobileMenu(null); }}>
              <Share2 size={22} /><span>{inviteCopied ? "Link copiado" : "Compartilhar convite"}</span>
            </button>}
            {canEndMeeting && !isRecording && !recordingReady && onStartRecording && <button type="button" className="meetings-mobile-sheet-action" disabled={recordingBusy} onClick={() => { onStartRecording(); setMobileMenu(null); }}>
              <Radio size={22} /><span>{recordingBusy ? "Preparando gravação…" : "Gravar reunião"}</span>
            </button>}
            {canEndMeeting && isRecording && onStopRecording && <button type="button" className="meetings-mobile-sheet-action is-recording" disabled={recordingBusy} onClick={() => { onStopRecording(); setMobileMenu(null); }}>
              <Radio size={22} /><span>{recordingBusy ? "Salvando gravação…" : "Parar gravação"}</span>
            </button>}
            {canEndMeeting && recordingReady && onDownloadRecording && <button type="button" className="meetings-mobile-sheet-action" disabled={recordingBusy} onClick={() => { onDownloadRecording(); setMobileMenu(null); }}>
              <Video size={22} /><span>Baixar gravação</span>
            </button>}
            <button type="button" className="meetings-mobile-sheet-cancel" onClick={() => setMobileMenu(null)}>Fechar</button>
          </> : <>
            <button type="button" className="meetings-mobile-sheet-action is-danger" onClick={() => { setMobileMenu(null); onLeave(); }}>
              <Phone size={22} /><span>Sair</span>
            </button>
            {canEndMeeting && onEndMeeting && <button type="button" className="meetings-mobile-sheet-action is-outline-danger" onClick={() => { setMobileMenu(null); onEndMeeting(); }}>
              <PhoneOff size={22} /><span>Encerrar a reunião para todos</span>
            </button>}
          </>}
        </section>
      </div>}
    </nav>
  );
}
export default function MeetingsWorkspace({ client, userId, displayName, onRoomActiveChange, initialRoomId }: MeetingsWorkspaceProps) {
  const [rooms, setRooms] = useState<MeetingRoom[]>([]);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [activeRoom, setActiveRoom] = useState<MeetingRoom | null>(null);
  const [connection, setConnection] = useState<{ token: string; serverUrl: string } | null>(null);
  const [copiedRoomId, setCopiedRoomId] = useState<string | null>(null);
  const [automaticRecording, setAutomaticRecording] = useState(false);
  const [recording, setRecording] = useState<{ egressId: string; storagePath: string } | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [recordingReady, setRecordingReady] = useState(false);
  const [recordingPath, setRecordingPath] = useState<string | null>(null);
  const inviteHandled = useRef(false);

  const loadRooms = useCallback(async () => {
    setLoading(true);
    const { data, error: queryError } = await client
      .from('meeting_rooms')
      .select('id,room_name,title,created_by,status,participant_limit,created_at')
      .eq('status', 'active')
      .order('created_at', { ascending: false });
    if (queryError) setError(queryError.message);
    else setRooms((data ?? []) as MeetingRoom[]);
    setLoading(false);
  }, [client]);

  useEffect(() => { void loadRooms(); }, [loadRooms]);
  useEffect(() => {
    onRoomActiveChange(Boolean(connection), connection ? activeRoom?.title : undefined);
    return () => onRoomActiveChange(false);
  }, [connection, activeRoom?.title, onRoomActiveChange]);

  const joinRoom = async (room: MeetingRoom) => {
    setWorking(true);
    setError('');
    try {
      let result = await client.functions.invoke('create-meeting-token', {
        body: { room_id: room.id, display_name: displayName },
      });

      // Se a sessão expirada gerar 401 na Edge Function, renova o token e tenta uma vez.
      const responseStatus = (result.error as { context?: { status?: number } } | null)?.context?.status;
      if (responseStatus === 401) {
        const { data: refreshed, error: refreshError } = await client.auth.refreshSession();
        if (!refreshError && refreshed.session) {
          result = await client.functions.invoke('create-meeting-token', {
            body: { room_id: room.id, display_name: displayName },
          });
        }
      }

      const { data, error: invokeError } = result;
      if (invokeError) {
        const status = (invokeError as { context?: { status?: number } }).context?.status;
        if (status === 401) throw new Error('Sua sessão expirou. Atualize a página e entre novamente para acessar a reunião.');
        throw invokeError;
      }
      if (!data?.token || !data?.server_url) throw new Error(data?.error || 'Não foi possível obter acesso à reunião.');
      setAutomaticRecording(Boolean(data.automatic_recording));
      setRecording(null);
      setRecordingReady(false);
      setRecordingPath(null);
      setActiveRoom(room);
      setConnection({ token: data.token, serverUrl: data.server_url });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao entrar na reunião.');
    } finally { setWorking(false); }
  };

  useEffect(() => {
    if (!initialRoomId || loading || inviteHandled.current || connection) return;
    const invitedRoom = rooms.find((room) => room.id === initialRoomId);
    if (invitedRoom) {
      inviteHandled.current = true;
      void joinRoom(invitedRoom);
    } else if (rooms.length > 0) {
      inviteHandled.current = true;
      setError('Esta reunião não está disponível. Ela pode ter sido encerrada ou o convite é inválido.');
    }
  }, [initialRoomId, loading, rooms, connection]);

  const copyInvite = async (room: MeetingRoom) => {
    const inviteUrl = new URL(window.location.href);
    inviteUrl.search = '';
    inviteUrl.searchParams.set('meeting', room.id);
    try {
      await navigator.clipboard.writeText(inviteUrl.toString());
      setCopiedRoomId(room.id);
      window.setTimeout(() => setCopiedRoomId((current) => current === room.id ? null : current), 1000);
    } catch {
      setError('Não foi possível copiar automaticamente. Copie o endereço da página e acrescente ?meeting=' + room.id);
    }
  };

  const createRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    setWorking(true);
    setError('');
    try {
      const roomName = `celeris-${crypto.randomUUID().replaceAll('-', '')}`;
      const { data, error: insertError } = await client
        .from('meeting_rooms')
        .insert({ room_name: roomName, title: cleanTitle, created_by: userId })
        .select('id,room_name,title,created_by,status,participant_limit,created_at')
        .single();
      if (insertError) throw insertError;
      setTitle('');
      await loadRooms();
      await joinRoom(data as MeetingRoom);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível criar a reunião.');
    } finally { setWorking(false); }
  };

  // The creator can still stop/download the automatic egress once LiveKit reports it.
  useEffect(() => {
    if (!connection || !automaticRecording || !activeRoom || activeRoom.created_by !== userId || recording || recordingReady) return;
    let cancelled = false;
    let pending = false;
    const sync = async () => {
      if (cancelled || pending) return;
      pending = true;
      try {
        const { data, error: invokeError } = await client.functions.invoke('create-meeting-token', {
          body: { action: 'recording_status', room_id: activeRoom.id },
        });
        if (!cancelled && !invokeError && data?.egress_id && data?.storage_path) {
          setRecording({ egressId: data.egress_id, storagePath: data.storage_path });
        }
      } catch { /* The next poll retries. */ }
      finally { pending = false; }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [client, connection, automaticRecording, activeRoom, userId, recording, recordingReady]);

  const stopRecording = async () => {
    if (!activeRoom || !recording || recordingBusy) return;
    setRecordingBusy(true);
    setError('');
    try {
      const { data, error: invokeError } = await client.functions.invoke('meeting-recording', {
        body: { action: 'stop', room_id: activeRoom.id, egress_id: recording.egressId, storage_path: recording.storagePath },
      });
      if (invokeError) throw invokeError;
      if (!data?.download_url) throw new Error(data?.error || 'A gravação ainda está sendo processada.');
      setRecordingPath(recording.storagePath);
      setRecording(null);
      setRecordingReady(true);
      window.location.assign(data.download_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível finalizar a gravação.');
    } finally { setRecordingBusy(false); }
  };

  const startRecording = async () => {
    if (!activeRoom || recordingBusy || recording) return;
    setRecordingBusy(true);
    setError('');
    try {
      const { data, error: invokeError } = await client.functions.invoke('meeting-recording', {
        body: { action: 'start', room_id: activeRoom.id },
      });
      if (invokeError) throw invokeError;
      if (!data?.egress_id || !data?.storage_path) throw new Error(data?.error || 'Não foi possível iniciar a gravação.');
      setRecording({ egressId: data.egress_id, storagePath: data.storage_path });
      setRecordingReady(false);
      setRecordingPath(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível iniciar a gravação.');
    } finally { setRecordingBusy(false); }
  };

  const downloadRecording = async () => {
    if (!activeRoom || !recordingPath) return;
    setRecordingBusy(true);
    try {
      const { data, error: invokeError } = await client.functions.invoke('meeting-recording', {
        body: { action: 'download', room_id: activeRoom.id, storage_path: recordingPath },
      });
      if (invokeError) throw invokeError;
      if (!data?.download_url) throw new Error(data?.error || 'Não foi possível gerar o link de download.');
      window.location.assign(data.download_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível baixar a gravação.');
    } finally { setRecordingBusy(false); }
  };

  const leaveRoom = () => {
    // Leaving must not stop the recording while other participants remain.
    setRecording(null);
    setRecordingReady(false);
    setRecordingPath(null);
    setAutomaticRecording(false);
    setConnection(null);
    setActiveRoom(null);
    void loadRooms();
  };

  const endRoom = async () => {
    if (!activeRoom || activeRoom.created_by !== userId || working) return;
    const confirmed = window.confirm('Encerrar esta reunião para todos os participantes? Ninguém poderá entrar novamente por este convite.');
    if (!confirmed) return;
    setWorking(true);
    setError('');
    try {
      if (recording) await stopRecording();
      const { error: endError } = await client.functions.invoke('create-meeting-token', {
        body: { action: 'end_room', room_id: activeRoom.id },
      });
      if (endError) throw endError;
      leaveRoom();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível encerrar a reunião.');
    } finally {
      setWorking(false);
    }
  };

  if (connection && activeRoom) {
    return (
      <section className="meetings-workspace meetings-live" aria-label="Sala de reunião">
        <header className="meetings-live-header">
          <div><span className="meetings-eyebrow">REUNIÃO EM ANDAMENTO</span><h2>{activeRoom.title}</h2><p>Até {activeRoom.participant_limit} participantes · Convide membros pelo link da sala</p></div>

        </header>
        {error && <p className="meetings-error" role="alert">{error}</p>}
        <LiveKitRoom token={connection.token} serverUrl={connection.serverUrl} connect audio video
          options={{ adaptiveStream: true, dynacast: true }}
          onDisconnected={leaveRoom} className="meetings-livekit-room meetings-teams-room">
          <MeetingControls onLeave={leaveRoom} onShareInvite={() => void copyInvite(activeRoom)} onEndMeeting={() => void endRoom()} onStartRecording={automaticRecording ? undefined : () => void startRecording()} onStopRecording={() => void stopRecording()} onDownloadRecording={() => void downloadRecording()} canEndMeeting={activeRoom.created_by === userId} inviteCopied={copiedRoomId === activeRoom.id} isRecording={Boolean(recording)} recordingBusy={recordingBusy} recordingReady={recordingReady} />
          <div className="meetings-video-area">
            <MeetingVideoLayout />
            <MeetingSharingIndicator />
          </div>
          <RoomAudioRenderer />
        </LiveKitRoom>
      </section>
    );
  }

  return (
    <section className="meetings-workspace" aria-labelledby="meetings-title">
      <header className="meetings-intro">
        <div><p className="meetings-eyebrow">PLATAFORMA DE VIDEOCONFERÊNCIA</p><h2 id="meetings-title">Reuniões da equipe</h2><p>Crie uma sala e compartilhe o link. Qualquer pessoa com o convite poderá entrar, mesmo sem conta no Team Celeris. As novas reuniões são gravadas automaticamente; informe os participantes antes de iniciar.</p></div>
        <span className="meetings-provider"><Video size={16}/> LiveKit</span>
      </header>
      <form className="meetings-create-form" onSubmit={createRoom}>
        <label htmlFor="meeting-title">Nova reunião</label>
        <div><input id="meeting-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder="Ex.: Reunião semanal da equipe" required />
        <button type="submit" disabled={working || !title.trim()}><Plus size={17}/> Criar reunião</button></div>
      </form>
      {error && <p className="meetings-error" role="alert">{error}</p>}
      <div className="meetings-list-heading"><h3><Radio size={17}/> Salas disponíveis</h3><button type="button" onClick={() => void loadRooms()} disabled={loading}>Atualizar</button></div>
      {loading ? <p className="meetings-empty"><LoaderCircle className="meetings-spinner" size={18}/> Carregando reuniões…</p> :
        rooms.length === 0 ? <p className="meetings-empty">Nenhuma reunião ativa no momento. Crie a primeira sala.</p> :
        <div className="meetings-room-list">{rooms.map(room => <article className="meetings-room-card" key={room.id}>
          <div className="meetings-room-icon"><Video size={19}/></div><div className="meetings-room-info"><strong>{room.title}</strong><span><CalendarClock size={13}/> {new Date(room.created_at).toLocaleString('pt-BR')} · Limite de {room.participant_limit} pessoas</span></div>
          <div className="meetings-room-actions"><button type="button" className={copiedRoomId === room.id ? "meetings-share-button is-copied" : "meetings-share-button"} onClick={() => void copyInvite(room)}>{copiedRoomId === room.id ? <><Check size={14} className="meetings-copy-success-icon"/> Link copiado</> : <><Copy size={14}/> Copiar convite</>}</button><button type="button" onClick={() => void joinRoom(room)} disabled={working}><Video size={15}/> Entrar</button></div>
        </article>)}</div>}
      {working && <p className="meetings-working"><LoaderCircle className="meetings-spinner" size={16}/> Preparando sua reunião…</p>}
    </section>
  );
}
