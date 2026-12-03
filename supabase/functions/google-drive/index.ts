import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FALLBACK_ORIGIN = "https://teamceleris.pages.dev";
const SCOPES = "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email";

function originFor(request: Request) {
  const configured = Deno.env.get("APP_LOGIN_URL") || FALLBACK_ORIGIN;
  let allowed = FALLBACK_ORIGIN;
  try { allowed = new URL(configured).origin; } catch { /* use fallback */ }
  const origin = request.headers.get("Origin");
  return origin === allowed || origin === FALLBACK_ORIGIN ? origin : allowed;
}
function response(status: number, body: Record<string, unknown>, origin: string) {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  }});
}
function appRedirect(result: string, reason?: string) {
  const configured = Deno.env.get("APP_LOGIN_URL") || FALLBACK_ORIGIN;
  const url = new URL(configured);
  url.searchParams.set("drive", result);
  if (reason) url.searchParams.set("drive_reason", reason.slice(0, 100));
  return Response.redirect(url.toString(), 302);
}
function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(name.toLowerCase() + "_not_configured");
  return value;
}
function redirectUri() {
  // Canonical OAuth callback for the Team Celeris Supabase project.
  // Keep this identical to the Authorized redirect URI in Google Cloud.
  return "https://kmiugljweahzfhtmbvwl.supabase.co/functions/v1/google-drive";
}
function toB64(bytes: Uint8Array) {
  let binary = "";
  bytes.forEach((byte) => binary += String.fromCharCode(byte));
  return btoa(binary);
}
function fromB64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
async function key() {
  const raw = fromB64(env("GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY"));
  if (raw.length !== 32) throw new Error("encryption_key_must_be_32_bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encrypt(value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(value));
  return toB64(iv) + "." + toB64(new Uint8Array(encrypted));
}
async function decrypt(value: string) {
  const parts = value.split(".");
  if (parts.length !== 2) throw new Error("invalid_encrypted_token");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(parts[0]) }, await key(), fromB64(parts[1]));
  return new TextDecoder().decode(plain);
}
async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
async function google(token: string, url: string, init: RequestInit = {}) {
  const result = await fetch(url, { ...init, headers: { Authorization: "Bearer " + token, ...(init.headers || {}) } });
  if (!result.ok) {
    console.error("google_drive_api_error", result.status, (await result.text()).slice(0, 250));
    throw new Error("google_api_" + result.status);
  }
  return result;
}
async function getToken(admin: ReturnType<typeof createClient>) {
  const { data, error } = await admin.from("google_drive_institutional_connection")
    .select("encrypted_access_token,encrypted_refresh_token,token_expires_at")
    .eq("id", "institutional").maybeSingle();
  if (error || !data) throw new Error("google_drive_not_connected");
  if (Date.parse(data.token_expires_at) > Date.now() + 60000) return decrypt(data.encrypted_access_token);
  const refresh = await decrypt(data.encrypted_refresh_token);
  const refreshed = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const payload = await refreshed.json();
  if (!refreshed.ok || !payload.access_token) throw new Error("google_reauthorization_required");
  await admin.from("google_drive_institutional_connection").update({
    encrypted_access_token: await encrypt(payload.access_token),
    token_expires_at: new Date(Date.now() + Number(payload.expires_in || 3600) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", "institutional");
  return payload.access_token as string;
}
async function handleCallback(request: Request, admin: ReturnType<typeof createClient>) {
  const url = new URL(request.url);
  if (url.searchParams.has("error")) {
    const googleError = url.searchParams.get("error") || "unknown";
    console.error("google_drive_authorization_denied", googleError);
    return appRedirect("error", "google_" + googleError);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    console.error("google_drive_callback_missing_parameters");
    return appRedirect("error", "callback_missing_parameters");
  }
  try {
    const stateHash = await hash(state);
    const { data: pending } = await admin.from("google_drive_oauth_states").select("user_id")
      .eq("state_hash", stateHash).gt("expires_at", new Date().toISOString()).maybeSingle();
    await admin.from("google_drive_oauth_states").delete().eq("state_hash", stateHash);
    if (!pending) return appRedirect("error", "oauth_state_missing_or_expired");
    const { data: profile } = await admin.from("profiles").select("status,role").eq("user_id", pending.user_id).maybeSingle();
    if (profile?.status !== "active" || profile?.role !== "admin") return appRedirect("error", "admin_session_invalid");
    const exchanged = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), redirect_uri: redirectUri(), grant_type: "authorization_code" }),
    });
    const tokens = await exchanged.json();
    if (!exchanged.ok || !tokens.access_token || !tokens.refresh_token) {
      const tokenError = typeof tokens.error === "string" ? tokens.error : "unknown";
      console.error("google_drive_token_exchange_failed", exchanged.status, tokenError);
      throw new Error("google_token_exchange_" + tokenError);
    }
    const infoResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: "Bearer " + tokens.access_token } });
    const info = await infoResponse.json();
    if (!infoResponse.ok || !info.email) throw new Error("google_userinfo_failed");
    const { error } = await admin.from("google_drive_institutional_connection").upsert({
      id: "institutional", connected_by: pending.user_id, google_email: info.email || "",
      encrypted_access_token: await encrypt(tokens.access_token),
      encrypted_refresh_token: await encrypt(tokens.refresh_token),
      token_expires_at: new Date(Date.now() + Number(tokens.expires_in || 3600) * 1000).toISOString(),
      scopes: String(tokens.scope || SCOPES).split(" "), updated_at: new Date().toISOString(),
    }, { onConflict: "id" });
    if (error) throw new Error("google_connection_save_failed");
    return appRedirect("connected");
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unexpected_error";
    console.error("google_drive_callback_failed", reason);
    return appRedirect("error", reason);
  }
}

Deno.serve(async (request) => {
  const projectUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (request.method === "GET") {
    if (!projectUrl || !serviceKey) return appRedirect("error", "supabase_server_not_configured");
    return handleCallback(request, createClient(projectUrl, serviceKey, { auth: { persistSession: false } }));
  }
  const origin = originFor(request);
  if (request.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin",
  }});
  if (request.method !== "POST") return response(405, { error: "method_not_allowed" }, origin);
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!projectUrl || !serviceKey || !anonKey) return response(503, { error: "server_not_configured" }, origin);
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return response(401, { error: "unauthorized" }, origin);
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return response(400, { error: "invalid_json" }, origin); }
  const userClient = createClient(projectUrl, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return response(401, { error: "unauthorized" }, origin);
  const admin = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });
  const { data: profile } = await admin.from("profiles").select("status,role").eq("user_id", user.id).maybeSingle();
  if (profile?.status !== "active") return response(403, { error: "active_member_required" }, origin);
  const isAdmin = profile.role === "admin";

  try {
    if (body.action === "start") {
      if (!isAdmin) return response(403, { error: "admin_required_to_connect_drive" }, origin);
      const stateBytes = crypto.getRandomValues(new Uint8Array(32));
      const state = toB64(stateBytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const { error } = await admin.from("google_drive_oauth_states").insert({
        state_hash: await hash(state), user_id: user.id, expires_at: new Date(Date.now() + 600000).toISOString(),
      });
      if (error) throw new Error("oauth_state_save_failed");
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.search = new URLSearchParams({
        client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: redirectUri(), response_type: "code",
        scope: SCOPES, access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true", state,
      }).toString();
      return response(200, { auth_url: authUrl.toString() }, origin);
    }
    if (body.action === "status") {
      const { data, error } = await admin.from("google_drive_institutional_connection").select("google_email,created_at,updated_at").eq("id", "institutional").maybeSingle();
      if (error) throw new Error("connection_status_failed");
      return response(200, { connected: Boolean(data), connection: data || null, can_manage: isAdmin }, origin);
    }
    if (body.action === "disconnect") {
      if (!isAdmin) return response(403, { error: "admin_required_to_disconnect_drive" }, origin);
      const { error } = await admin.from("google_drive_institutional_connection").delete().eq("id", "institutional");
      if (error) throw new Error("disconnect_failed");
      return response(200, { disconnected: true }, origin);
    }
    const token = await getToken(admin);
    if (body.action === "list_files") {
      const search = typeof body.search === "string" ? body.search.trim().slice(0, 100) : "";
      const q = "trashed = false" + (search ? " and name contains '" + search.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'" : "");
      const params = new URLSearchParams({ q, pageSize: "40", orderBy: "modifiedTime desc", fields: "files(id,name,mimeType,modifiedTime,webViewLink),nextPageToken" });
      const result = await google(token, "https://www.googleapis.com/drive/v3/files?" + params);
      return response(200, await result.json(), origin);
    }
    if (body.action === "read_file") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_file_id" }, origin);
      const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,webViewLink")).json();
      let url = "";
      if (meta.mimeType === "application/vnd.google-apps.document") url = "https://www.googleapis.com/drive/v3/files/" + id + "/export?mimeType=text%2Fplain";
      else if (meta.mimeType === "application/vnd.google-apps.spreadsheet") url = "https://www.googleapis.com/drive/v3/files/" + id + "/export?mimeType=text%2Fcsv";
      else if (["text/plain", "text/csv", "text/markdown"].includes(meta.mimeType)) url = "https://www.googleapis.com/drive/v3/files/" + id + "?alt=media";
      else return response(415, { error: "file_type_not_supported_for_text_preview", mime_type: meta.mimeType }, origin);
      const content = await (await google(token, url)).text();
      if (content.length > 1000000) return response(413, { error: "file_too_large_for_preview" }, origin);
      return response(200, { file: meta, content }, origin);
    }
    if (body.action === "create_doc") {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const content = typeof body.content === "string" ? body.content.slice(0, 100000) : "";
      if (!name || !content) return response(400, { error: "name_and_content_required" }, origin);
      const created = await (await google(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.document" }),
      })).json();
      await google(token, "https://docs.googleapis.com/v1/documents/" + created.id + ":batchUpdate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text: content } }] }),
      });
      return response(200, { file: created }, origin);
    }
    if (body.action === "update_doc") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const content = typeof body.content === "string" ? body.content.slice(0, 100000) : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !content) return response(400, { error: "file_id_and_content_required" }, origin);
      const doc = await (await google(token, "https://docs.googleapis.com/v1/documents/" + id)).json();
      const blocks = doc.body?.content || [];
      const endIndex = blocks.length ? Number(blocks[blocks.length - 1].endIndex || 2) : 2;
      const requests: Record<string, unknown>[] = [];
      if (endIndex > 2) requests.push({ deleteContentRange: { range: { startIndex: 1, endIndex: endIndex - 1 } } });
      requests.push({ insertText: { location: { index: 1 }, text: content } });
      await google(token, "https://docs.googleapis.com/v1/documents/" + id + ":batchUpdate", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests }),
      });
      return response(200, { updated: true, file_id: id, title: doc.title }, origin);
    }
    return response(400, { error: "unsupported_action" }, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unexpected_error";
    const status = message === "google_drive_not_connected" ? 409 : message === "google_reauthorization_required" ? 401 : message.includes("not_configured") ? 503 : 500;
    return response(status, { error: message }, origin);
  }
});
