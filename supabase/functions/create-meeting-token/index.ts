import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { AccessToken, RoomServiceClient, EgressClient, EncodedFileOutput, EncodedFileType, S3Upload, RoomEgress, RoomCompositeEgressRequest } from 'npm:livekit-server-sdk@2.15.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });

  const authorization = request.headers.get('Authorization');
  if (authorization && !authorization.startsWith('Bearer ')) return reply(401, { error: 'unauthorized' });
  // O cliente Supabase pode enviar a publishable/anon key como bearer padrão;
  // isso identifica uma visita pública, não uma sessão autenticada.

  const projectUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim();
  const publishableKeysRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}';
  let publishableKeys: Record<string, string> = {};
  try { publishableKeys = JSON.parse(publishableKeysRaw); } catch { /* Legacy projects may not define publishable keys. */ }
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  const livekitUrl = Deno.env.get('LIVEKIT_URL')?.trim();
  const livekitApiKey = Deno.env.get('LIVEKIT_API_KEY')?.trim();
  const livekitApiSecret = Deno.env.get('LIVEKIT_API_SECRET')?.trim();
  if (!projectUrl || !anonKey || !serviceRoleKey || !livekitUrl || !livekitApiKey || !livekitApiSecret) {
    return reply(503, { error: 'meeting_service_not_configured' });
  }

  let body: { action?: unknown; room_id?: unknown; display_name?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: 'invalid_json' });
  }
  if (typeof body.room_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.room_id)) {
    return reply(400, { error: 'invalid_room' });
  }

  const displayName = typeof body.display_name === 'string'
    ? body.display_name.trim().slice(0, 80)
    : '';
  const userClient = createClient(projectUrl, anonKey, {
    ...(authorization ? { global: { headers: { Authorization: authorization } } } : {}),
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const adminClient = createClient(projectUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let userId: string | null = null;
  let profileName = '';
  const bearerToken = authorization?.slice('Bearer '.length) || '';
  const isPublicApiKey = bearerToken === anonKey || Object.values(publishableKeys).includes(bearerToken) || bearerToken.startsWith('sb_publishable_');
  if (authorization && !isPublicApiKey) {
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return reply(401, { error: 'unauthorized' });
    const { data: profile, error: profileError } = await userClient
      .from('profiles').select('full_name,status').eq('user_id', user.id).maybeSingle();
    if (profileError) return reply(503, { error: 'profile_lookup_failed' });
    if (!profile || profile.status !== 'active') return reply(403, { error: 'active_member_required' });
    userId = user.id;
    profileName = profile.full_name || '';
  }

  // Acesso público por link: a sala é consultada apenas no backend com service role,
  // sem abrir SELECT público na tabela meeting_rooms.
  const { data: room, error: roomError } = await adminClient
    .from('meeting_rooms')
    .select('room_name,title,status,participant_limit,created_by')
    .eq('id', body.room_id)
    .maybeSingle();
  if (roomError) return reply(503, { error: 'room_lookup_failed' });
  if (!room) return reply(404, { error: 'room_not_available' });

  // Browser clients connect over WSS; the server-side RoomServiceClient requires HTTPS.
  const livekitApiHost = livekitUrl
      .replace(/^wss:/i, 'https:')
      .replace(/^ws:/i, 'http:')
    .replace(/\/$/, '');

  try {
    const roomService = new RoomServiceClient(livekitApiHost, livekitApiKey, livekitApiSecret);

    if (body.action === 'end_room') {
      if (!userId) return reply(401, { error: 'host_authentication_required' });
      if (room.created_by !== userId) return reply(403, { error: 'only_room_creator_can_end' });
      if (room.status !== 'active') return reply(404, { error: 'room_not_available' });

      // Remove todos os participantes da sala LiveKit e bloqueia novos tokens.
      try { await roomService.deleteRoom(room.room_name); } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (!/not found|does not exist/i.test(message)) throw error;
      }
      const { error: updateError } = await adminClient
        .from('meeting_rooms').update({ status: 'ended' }).eq('id', body.room_id);
      if (updateError) return reply(503, { error: 'room_end_update_failed' });
      return reply(200, { ended: true });
    }

    if (body.action === 'recording_status') {
      if (!userId || room.created_by !== userId) return reply(403, { error: 'only_room_creator_can_record' });
      const [mediaRoom] = await roomService.listRooms([room.room_name]);
      if (!mediaRoom) return reply(200, { recording: false });
      let path: string | undefined;
      try { path = JSON.parse(mediaRoom.metadata || '{}').automaticRecordingPath; } catch { /* Legacy room. */ }
      if (!path || !path.startsWith(`${body.room_id}/`)) return reply(200, { recording: false });
      const egress = new EgressClient(livekitApiHost, livekitApiKey, livekitApiSecret);
      const items = await egress.listEgress({ roomName: room.room_name, active: true });
      const current = items.find(item => Number(item.status) === 0 || Number(item.status) === 1);
      return reply(200, current ? { recording: true, egress_id: current.egressId, storage_path: path } : { recording: false });
    }

    if (body.action !== undefined && body.action !== 'join_room') {
      return reply(400, { error: 'invalid_action' });
    }
    if (room.status !== 'active') return reply(404, { error: 'room_not_available' });

    // Ensure the media room exists and enforce the provider-side participant ceiling.
    const existingRooms = await roomService.listRooms([room.room_name]);
    let mediaRoom = existingRooms[0];
    if (!mediaRoom) {
      const s3AccessKey = Deno.env.get('S3_ACCESS_KEY_ID')?.trim();
      const s3Secret = Deno.env.get('S3_SECRET_ACCESS_KEY')?.trim();
      if (!s3AccessKey || !s3Secret) {
        return reply(503, { error: 'recording_service_not_configured' });
      }
      const path = `${body.room_id}/${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}.mp4`;
      const file = new EncodedFileOutput({
        filepath: path,
        fileType: EncodedFileType.MP4,
        output: {
          case: 's3',
          value: new S3Upload({
            accessKey: s3AccessKey,
            secret: s3Secret,
            bucket: 'meeting-recordings',
            region: 'sa-east-1',
            endpoint: 'https://kmiugljweahzfhtmbvwl.storage.supabase.co/storage/v1/s3',
            forcePathStyle: true,
          }),
        },
      });
      // Auto egress is tied to the media room, not to any participant's browser.
      mediaRoom = await roomService.createRoom({
        name: room.room_name,
        maxParticipants: room.participant_limit,
        metadata: JSON.stringify({ automaticRecordingPath: path }),
        egress: new RoomEgress({
          room: new RoomCompositeEgressRequest({ layout: 'grid', fileOutputs: [file] }),
        }),
      });
    }
    let automaticRecording = false;
    try { automaticRecording = Boolean(JSON.parse(mediaRoom.metadata || '{}').automaticRecordingPath); } catch { /* Legacy room. */ }
    const participants = await roomService.listParticipants(room.room_name);
    const identity = userId || `guest-${crypto.randomUUID()}`;
    const alreadyJoined = participants.some((participant) => participant.identity === identity);
    if (!alreadyJoined && participants.length >= room.participant_limit) {
      return reply(409, { error: 'room_full', participant_limit: room.participant_limit });
    }

    const token = new AccessToken(livekitApiKey, livekitApiSecret, {
      identity,
      name: displayName || profileName || 'Convidado Team Celeris',
      ttl: '15m',
    });
    token.addGrant({
      roomJoin: true,
      room: room.room_name,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return reply(200, {
      token: await token.toJwt(),
      server_url: livekitUrl,
      room_name: room.room_name,
      room_title: room.title,
      automatic_recording: automaticRecording,
      participant_limit: room.participant_limit,
    });
  } catch (error) {
    console.error('meeting_token_issue_failed', {
      message: error instanceof Error ? error.message : 'unknown',
      livekit_host: livekitApiHost,
      api_key_length: livekitApiKey.length,
      api_key_suffix: livekitApiKey.slice(-4),
    });
    return reply(503, { error: 'meeting_media_service_unavailable' });
  }
});
