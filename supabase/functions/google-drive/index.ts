import { diaryAction } from "./diary.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import JSZip from "https://esm.sh/jszip@3.10.1?target=deno";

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
  // Encode bounded chunks aligned to 3 bytes: no per-byte linked strings
  // and no full-size intermediate binary string on the Edge runtime.
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === "function") return native.call(bytes);
  const parts: string[] = [];
  const chunkSize = 24576;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize))));
  }
  return parts.join("");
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
  if (!refreshed.ok || !payload.access_token) {
    if(payload.error==="invalid_grant"||payload.error==="invalid_client"||payload.error==="unauthorized_client")throw new Error("google_reauthorization_required");
    throw new Error("google_token_refresh_failed");
  }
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


const workflowId=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9_-]{20,200}$/.test(value);
const workflowTable="solmaria_workflow_settings";
const pilotClock=new Intl.DateTimeFormat("en-GB",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",weekday:"short"});
const pilotWeekdays=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function localPilotParts(ms:number){const parts=Object.fromEntries(pilotClock.formatToParts(new Date(ms)).map(p=>[p.type,p.value]));return {day:pilotWeekdays.indexOf(parts.weekday),clock:parts.hour+":"+parts.minute,local:Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute))};}
function validPilotSchedule(cfg:any){return typeof cfg.pilot_time==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cfg.pilot_time)&&Array.isArray(cfg.pilot_days)&&cfg.pilot_days.length>0&&cfg.pilot_days.every((d:any)=>Number.isInteger(d)&&d>=0&&d<=6);}
function pilotMatches(cfg:any,ms:number){const p=localPilotParts(ms);return validPilotSchedule(cfg)&&cfg.pilot_time===p.clock&&cfg.pilot_days.includes(p.day);}
function nextPilotRun(cfg:any,now:number){
 if(!validPilotSchedule(cfg))return null;
 const p=localPilotParts(now),[h,m]=cfg.pilot_time.split(":").map(Number),date=new Date(p.local);
 for(let i=0;i<=7;i++){
  const target=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+i,h,m);
  if(!cfg.pilot_days.includes(new Date(target).getUTCDay()))continue;
  let utc=target+(Math.floor(now/60000)*60000-p.local);
  for(let j=0;j<2;j++)utc+=target-localPilotParts(utc).local;
  if(utc>now&&pilotMatches(cfg,utc))return new Date(utc).toISOString();
 }
 return null;
}
const workflowMachineActions=new Set(["pilot_claim","pilot_update","marketing_catalog","marketing_source","marketing_upload_session"]);
async function workflowRow(admin:any){
 const {data,error}=await admin.from(workflowTable).select("*").eq("id",1).single();
 if(error||!data)throw Error("Configurações da SolMar.IA indisponíveis.");
 return data;
}
async function workflowMeta(token:string,id:string){
 if(!workflowId(id))throw Error("Identificador de Drive inválido.");
 const meta=await (await google(token,"https://www.googleapis.com/drive/v3/files/"+id+"?fields=id,name,mimeType,parents,size,modifiedTime,trashed,webViewLink&supportsAllDrives=true")).json();
 if(meta.trashed)throw Error("Item do Drive está na lixeira.");
 return meta;
}
function workflowPublic(row:any,isAdmin:boolean,userId:string){
 return {config:{...row.config,pilot_focus:row.config.pilot_focus||"auto",pilot_tasks:row.config.pilot_tasks||["design","video","strategy","copy","analytics"]},pilot_scan:isAdmin&&row.pilot_status==="starting"&&row.pilot_scan?{started_at:row.pilot_scan.started_at,ends_at:row.pilot_scan.ends_at,round:row.pilot_scan.round,files:row.pilot_scan.files?.length||0,instagram_ready:!!row.pilot_scan.report}:undefined,pilot_status:isAdmin?row.pilot_status:undefined,next_run_at:isAdmin?row.next_run_at:undefined,last_error:isAdmin?row.last_error:undefined,last_result:isAdmin&&row.pilot_owner===userId?row.last_result:undefined};
}

const pilotTable="solmaria_pilot_jobs";
const pilotFormats=["auto","post","carousel","reel","video","text","plan","report"];
const pilotFocuses=["auto","growth","dsb","engineering","backstage","institutional","history","tbt","sustainability","sponsors","store"];
const pilotTaskTypes=["design","video","strategy","copy","analytics"];
const formatTask:Record<string,string>={post:"design",carousel:"design",reel:"video",video:"video",text:"copy",plan:"strategy",report:"analytics"};
function pilotConfig(global:any,job:any){
 const ids=Array.isArray(job.config.directory_ids)?job.config.directory_ids:[];
 return {...global.config,...job.config,media_directories:(global.config.media_directories||[]).filter((d:any)=>ids.includes(d.id))};
}
function publicPilot(job:any,userId:string){
 return {id:job.id,name:job.name,revision:job.revision,config:job.config,pilot_status:job.pilot_status,next_run_at:job.next_run_at,last_error:job.last_error,last_result:job.pilot_owner===userId?job.last_result:undefined,pilot_scan:job.pilot_status==="starting"&&job.pilot_scan?{started_at:job.pilot_scan.started_at,ends_at:job.pilot_scan.ends_at,round:job.pilot_scan.round,files:job.pilot_scan.files?.length||0,instagram_ready:!!job.pilot_scan.report}:undefined};
}
async function pilotList(admin:any,userId:string){
 const {data,error}=await admin.from(pilotTable).select("id,name,revision,config,pilot_owner,next_run_at,pilot_status,last_error,last_result,pilot_scan,updated_at").eq("legacy",false).order("updated_at",{ascending:false});
 if(error)throw Error("Não foi possível consultar os pilotos.");
 return (data||[]).map((job:any)=>publicPilot(job,userId));
}
async function managePilots(admin:any,global:any,userId:string,body:Record<string,unknown>,origin:string){
 const action=String(body.action),id=typeof body.pilot_id==="string"?body.pilot_id:"";
 if(action==="pilot_list")return response(200,{pilots:await pilotList(admin,userId)},origin);
 if(body.confirm!==true)return response(400,{error:"Confirme a alteração da programação."},origin);
 if(id&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))return response(400,{error:"Piloto inválido."},origin);
 let previous:any=null;
 if(id){const {data,error}=await admin.from(pilotTable).select("*").eq("id",id).eq("legacy",false).maybeSingle();if(error||!data)return response(404,{error:"Piloto não encontrado."},origin);previous=data;if(Number(body.revision)!==Number(previous.revision))return response(409,{error:"O piloto mudou. Atualize o status antes de editar."},origin);}
 const running=previous&&["starting","pending"].includes(previous.pilot_status);
 if(action==="pilot_delete"){
  if(!previous||running||previous.config.pilot_enabled===true)return response(409,{error:"Pause o piloto e aguarde a execução terminar antes de excluir."},origin);
  const {data,error}=await admin.from(pilotTable).delete().eq("id",id).eq("revision",previous.revision).select("id").maybeSingle();
  if(error||!data)return response(409,{error:"Piloto alterado em outra sessão."},origin);
  return response(200,{pilots:await pilotList(admin,userId)},origin);
 }
 if(action!=="pilot_save")return response(400,{error:"Operação inválida."},origin);
 const input=body.config as any;
 if(!input)return response(400,{error:"Informe as configurações do piloto."},origin);
 const enabled=input.pilot_enabled===true;
 if(running){
  if(!enabled&&previous.config.pilot_enabled){
   const {data,error}=await admin.from(pilotTable).update({config:{...previous.config,pilot_enabled:false},next_run_at:null,updated_at:new Date().toISOString()}).eq("id",id).eq("revision",previous.revision).select("id").maybeSingle();
   if(error||!data)return response(409,{error:"A execução mudou. Atualize e tente pausar."},origin);
   return response(200,{pilots:await pilotList(admin,userId),message:"Pausado. A geração já iniciada poderá terminar."},origin);
  }
  return response(409,{error:"Aguarde a execução terminar para editar a programação."},origin);
 }
 const name=String(body.name||"").trim().slice(0,100),focus=String(input.pilot_focus||"auto"),format=String(input.pilot_format||"auto");
 const tasks=Array.isArray(input.pilot_tasks)?[...new Set(input.pilot_tasks)]:[];
 const dirs=Array.isArray(input.directory_ids)?[...new Set(input.directory_ids)]:[];
 const schedule={pilot_time:input.pilot_time,pilot_days:Array.isArray(input.pilot_days)?[...new Set(input.pilot_days)]:[]};
 const minimum=Number(input.pilot_min_credits),brief=String(input.pilot_brief||"").trim().slice(0,4000);
 const sources=(global.config.media_directories||[]).filter((d:any)=>dirs.includes(d.id));
 if(!name||!pilotFocuses.includes(focus)||!pilotFormats.includes(format)||!tasks.length||tasks.some(t=>!pilotTaskTypes.includes(String(t)))||formatTask[format]&&!tasks.includes(formatTask[format])||!validPilotSchedule(schedule)||!Number.isSafeInteger(minimum)||minimum<0||minimum>100000||!brief||!dirs.length||sources.length!==dirs.length)return response(400,{error:"Preencha nome, foco, formato compatível, dias, horário, fontes, saldo mínimo e instruções."},origin);
 const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 if(focus==="tbt"&&!sources.some((d:any)=>/eventos.*competic/.test(norm(d.label)))||focus==="history"&&!sources.some((d:any)=>/acervo historico/.test(norm(d.label))))return response(400,{error:"Selecione Eventos e Competições para TBT ou Acervo histórico para História."},origin);
 if(enabled&&body.confirm_pilot!==true)return response(400,{error:"Autorize o consumo recorrente de Célis e consulta ao Instagram e Drive."},origin);
 if(!previous){const {count,error}=await admin.from(pilotTable).select("id",{count:"exact",head:true}).eq("legacy",false);if(error||Number(count)>=30)return response(409,{error:"Limite de 30 pilotos atingido."},origin);}
 const config={...schedule,pilot_enabled:enabled,pilot_focus:focus,pilot_tasks:tasks,pilot_format:format,pilot_min_credits:minimum,pilot_brief:brief,directory_ids:dirs};
 const patch={name,config,next_run_at:enabled?nextPilotRun(config,Date.now()):null,updated_at:new Date().toISOString()};
 const query=previous?admin.from(pilotTable).update({...patch,revision:Number(previous.revision)+1,pilot_owner:enabled?userId:previous.pilot_owner}).eq("id",id).eq("revision",previous.revision):admin.from(pilotTable).insert({...patch,pilot_owner:userId});
 const {data,error}=await query.select("id").maybeSingle();
 if(error||!data)return response(409,{error:"Não foi possível salvar o piloto. Atualize a lista."},origin);
 return response(200,{pilots:await pilotList(admin,userId),message:"Programação salva."},origin);
}

async function workflowUpdate(admin:any,row:any,patch:Record<string,unknown>){
 const {data,error}=await admin.from(row._pilot?pilotTable:workflowTable).update({...patch,revision:Number(row.revision)+1,updated_at:new Date().toISOString()}).eq("id",row.id).eq("revision",row.revision).select("*").maybeSingle();
 if(error)throw Error("Não foi possível atualizar a configuração.");
 return data;
}
async function workflowPush(userId:string,runId:string,media:boolean,name:string){
 const appId=Deno.env.get("ONESIGNAL_APP_ID"),key=Deno.env.get("ONESIGNAL_REST_API_KEY");
 if(!appId||!key)return false;
 const url=new URL("/",Deno.env.get("APP_LOGIN_URL")||FALLBACK_ORIGIN);url.searchParams.set("tab","solmaria");
 try{const r=await fetch("https://api.onesignal.com/notifications",{method:"POST",headers:{Authorization:"Key "+key,"Content-Type":"application/json"},body:JSON.stringify({app_id:appId,target_channel:"push",include_aliases:{external_id:[userId]},headings:{en:"SolMar.IA: content ready",pt:name+" · concluído"},contents:{en:"Review the draft before posting.",pt:media?name+" criou conteúdo. Deseja publicar no Instagram? Confira a prévia.":name+" concluiu uma tarefa de Marketing. Confira o resultado."},web_url:url.toString(),data:{targetUrl:url.toString(),item_id:runId},idempotency_key:runId})});return r.ok;}catch{return false;}
}
async function handleWorkflow(admin:any,userId:string,isAdmin:boolean,machine:boolean,body:Record<string,unknown>,origin:string):Promise<Response|null>{
 const action=String(body.action||"");
 if(!["workflow_settings","save_workflow_settings","pilot_run_now","pilot_claim","pilot_update","marketing_catalog","marketing_source","marketing_upload_session","marketing_find_events","pilot_list","pilot_save","pilot_delete"].includes(action))return null;
 const global=await workflowRow(admin);
 if(["pilot_list","pilot_save","pilot_delete"].includes(action)){
  if(machine||!isAdmin)return response(403,{error:"Somente administradores podem gerenciar pilotos."},origin);
  return managePilots(admin,global,userId,body,origin);
 }
 let row=global;
 if(machine){
  const {data,error}=await admin.from(pilotTable).select("*").eq("id",body._pilot_id).eq("pilot_owner",userId).maybeSingle();
  if(error||!data)return response(403,{error:"Piloto não autorizado."},origin);
  row={...data,_pilot:true,config:pilotConfig(global,data)};
 }
 const cfg=row.config,now=Date.now();
 if(action==="workflow_settings"){
  const pilots=isAdmin?await pilotList(admin,userId):[];
  const results=pilots.filter((p:any)=>p.last_result?.conversation_id).map((p:any)=>({...p.last_result,pilot_name:p.name})).sort((a:any,b:any)=>String(b.created_at).localeCompare(String(a.created_at)));
  return response(200,{...workflowPublic(row,isAdmin,userId),pilots,pilot_results:results,last_result:results[0]||undefined},origin);
 }
 if(action==="save_workflow_settings"){
  if(!isAdmin||machine)return response(403,{error:"Somente administradores podem alterar as configurações."},origin);
  if(body.confirm!==true)return response(400,{error:"Confirme as alterações."},origin);
  const data=body.config as any;
  if(!data||!workflowId(data.inventory_folder)||!workflowId(data.marketing_folder)||!workflowId(data.history_file)||!workflowId(data.brand_file)||!Array.isArray(data.media_directories)||data.media_directories.length>12)return response(400,{error:"Informe links válidos de pastas e documentos."},origin);
  const dirs=data.media_directories.map((d:any)=>({id:d?.id,label:typeof d?.label==="string"?d.label.trim().slice(0,100):""}));
  if(dirs.some((d:any)=>!workflowId(d.id)||!d.label)||new Set(dirs.map((d:any)=>d.id)).size!==dirs.length||new Set([data.inventory_folder,data.marketing_folder,...dirs.map((d:any)=>d.id)]).size!==dirs.length+2)return response(400,{error:"Os diretórios de mídia devem ser únicos e diferentes das pastas de saída."},origin);
  const minimum=Number(data.pilot_min_credits),brief=typeof data.pilot_brief==="string"?data.pilot_brief.trim().slice(0,4000):"";
  const schedule={pilot_time:data.pilot_time,pilot_days:Array.isArray(data.pilot_days)?[...new Set(data.pilot_days)]:[]};
  if(!Number.isSafeInteger(minimum)||minimum<0||minimum>100000||!brief||(data.pilot_enabled===true&&!validPilotSchedule(schedule)))return response(400,{error:"Configure dias, horário de Brasília, saldo mínimo e instruções válidos."},origin);
  if(["starting","pending"].includes(row.pilot_status)){
   // Allow emergency pause without altering the active job's sources or lease.
   if(data.pilot_enabled===false&&cfg.pilot_enabled===true){
    const {error}=await admin.from(workflowTable).update({config:{...cfg,pilot_enabled:false},updated_at:new Date().toISOString()}).eq("id",1).eq("revision",row.revision);
    if(error)throw Error("Não foi possível pausar o piloto.");
    return response(200,{...workflowPublic(row,true,userId),config:{...cfg,pilot_enabled:false},message:"Piloto pausado; a tarefa em andamento ainda poderá terminar."},origin);
   }
   return response(409,{error:"Aguarde a tarefa do piloto terminar antes de alterar as fontes."},origin);
  }
  if(data.pilot_enabled===true&&body.confirm_pilot!==true&&!cfg.pilot_enabled)return response(400,{error:"Autorize o consumo recorrente de Célis antes de ativar."},origin);
  const token=await getToken(admin);
  for(const id of [data.inventory_folder,data.marketing_folder,...dirs.map((d:any)=>d.id)]){
   const meta=await workflowMeta(token,id);if(meta.mimeType!=="application/vnd.google-apps.folder")return response(400,{error:"O item "+meta.name+" não é uma pasta."},origin);
  }
  const history=await workflowMeta(token,data.history_file),brand=await workflowMeta(token,data.brand_file);
  if(!["application/vnd.google-apps.presentation","application/vnd.openxmlformats-officedocument.presentationml.presentation","application/pdf"].includes(history.mimeType)||!["application/vnd.google-apps.document","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/pdf"].includes(brand.mimeType))return response(400,{error:"História deve ser uma apresentação/PDF e manual um documento/PDF."},origin);
  const enabled=false; // Pilots are managed independently in solmaria_pilot_jobs.
  if(enabled&&!dirs.length)return response(400,{error:"Adicione pelo menos um diretório de mídia para o piloto."},origin);
  const focus=data.pilot_focus??"auto",tasks=data.pilot_tasks??["design","video","strategy","copy","analytics"];
  if(!["auto","growth","dsb","engineering","backstage","institutional","history","tbt","sustainability","sponsors","store"].includes(focus)||!Array.isArray(tasks)||!tasks.length||tasks.some((t:any)=>!["design","video","strategy","copy","analytics"].includes(t)))return response(400,{error:"Selecione foco e atividades do piloto."},origin);
  const next={pilot_focus:focus,pilot_tasks:[...new Set(tasks)],inventory_folder:data.inventory_folder,marketing_folder:data.marketing_folder,history_file:data.history_file,brand_file:data.brand_file,media_directories:dirs,pilot_enabled:enabled,pilot_time:validPilotSchedule(schedule)?schedule.pilot_time:"",pilot_days:validPilotSchedule(schedule)?schedule.pilot_days:[],pilot_min_credits:minimum,pilot_brief:brief};
  const saved=await workflowUpdate(admin,row,{config:next,pilot_owner:enabled?userId:row.pilot_owner,next_run_at:enabled?nextPilotRun(next,now):null});
  return saved?response(200,workflowPublic(saved,true,userId),origin):response(409,{error:"Configuração alterada em outra sessão. Recarregue."},origin);
 }
 if(action==="pilot_run_now")return response(409,{error:"O piloto só inicia nos dias e horários configurados. Use a criação manual de conteúdo para outras tarefas."},origin);
 if(action==="pilot_claim"){
  if(!machine)return response(403,{error:"Agendador não autorizado."},origin);
  if(row.lease_until&&Date.parse(row.lease_until)>now)return response(200,{skip:true},origin);
  const pending=row.pilot_status==="pending"&&typeof row.job_token==="string"&&row.run_id;
  const scanning=row.pilot_status==="starting"&&row.pilot_scan&&row.run_id;
  if(row.pilot_status==="starting"&&!pending){
   if(!scanning||row.pilot_scan.inflight){await workflowUpdate(admin,row,{pilot_status:"error",lease_until:null,pilot_scan:null,last_error:"Execução anterior interrompida; não repetida para evitar consumo duplicado."});return response(200,{skip:true},origin);}
   if(!cfg.pilot_enabled){await workflowUpdate(admin,row,{pilot_status:"idle",lease_until:null,pilot_scan:null});return response(200,{skip:true},origin);}
   if(Date.parse(row.pilot_scan.next_at)>now)return response(200,{skip:true},origin);
  }
  if(!pending&&!scanning&&(!cfg.pilot_enabled||!pilotMatches(cfg,now)||!row.next_run_at||Date.parse(row.next_run_at)>now))return response(200,{skip:true},origin);
  const patch:Record<string,unknown>={lease_until:new Date(now+12*60000).toISOString()};
  if(!pending&&!scanning)Object.assign(patch,{run_id:crypto.randomUUID(),job_token:null,pilot_status:"starting",next_run_at:nextPilotRun(cfg,now),last_error:null,pilot_scan:{started_at:new Date(now).toISOString(),ends_at:new Date(now+30*60000).toISOString(),next_at:new Date(now).toISOString(),round:0,files:[],warnings:[],inflight:true}});
  else if(scanning)patch.pilot_scan={...row.pilot_scan,inflight:true};
  const claimed=await workflowUpdate(admin,row,patch);
  return claimed?response(200,{run_id:claimed.run_id,revision:claimed.revision,user_id:userId,job_token:claimed.job_token,config:pilotConfig(global,claimed),pilot_scan:claimed.pilot_scan},origin):response(200,{skip:true},origin);
 }
 if(machine&&(row.run_id!==body.run_id||Number(row.revision)!==Number(body.revision)||!["starting","pending"].includes(row.pilot_status)))return response(409,{error:"Execução do piloto não está mais autorizada."},origin);
 if(action==="pilot_update"){
  if(!machine)return response(403,{error:"Agendador não autorizado."},origin);
  const state=body.state;
  if(state==="scanning"){
   if(row.pilot_status!=="starting"||!row.pilot_scan||!row.pilot_scan.inflight)return response(409,{error:"Varredura não autorizada."},origin);
   const scan=body.scan as any;
   if(!scan||!Array.isArray(scan.files)||scan.files.length>1200||!Array.isArray(scan.warnings)||scan.warnings.length>100||JSON.stringify(scan).length>900000||!Number.isFinite(Date.parse(scan.next_at))||!Number.isInteger(scan.round)||scan.round<0||scan.round>12)return response(400,{error:"Estado da varredura inválido."},origin);
   const saved=await workflowUpdate(admin,row,{pilot_scan:{...scan,started_at:row.pilot_scan.started_at,ends_at:row.pilot_scan.ends_at,inflight:false},lease_until:null});return saved?response(200,{ok:true},origin):response(409,{error:"Varredura alterada."},origin);
  }
  if(!["pending","ready","error"].includes(String(state)))return response(400,{error:"Estado inválido."},origin);
  const patch:Record<string,unknown>={pilot_status:state,lease_until:null,pilot_scan:null};
  if(state==="pending"){
   if(typeof body.job_token!=="string"||body.job_token.length>12000)return response(400,{error:"Identificador inválido."},origin);
   patch.job_token=body.job_token;
  }else{
   patch.job_token=null;
   if(state==="error")patch.last_error=String(body.message||"Falha no piloto.").slice(0,500);
   if(state==="ready"){
    const result=body.result as any;
    if(!result||typeof result.reply!=="string"||typeof result.artifact_token!=="string"||!Array.isArray(result.saved)||result.saved.length!==0)return response(400,{error:"Conteúdo do piloto inválido: rascunhos não devem ser arquivados."},origin);
    const conversation={id:row.run_id,user_id:userId,title:String(row.name||"Piloto automático")+" · "+new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo"}).format(new Date()),workflow_type:"marketing",messages:[{role:"user",content:String(row.name||"Piloto automático")+" — "+String(cfg.pilot_brief||"Criar conteúdo com o acervo institucional.")},{role:"assistant",content:result.reply.slice(0,30000),artifactToken:result.artifact_token,marketingMedia:result.marketingMedia===true,marketingOutput:true,pilotDraft:true,marketingSaved:[],credits:typeof result.credits==="number"?result.credits:null}],updated_at:new Date().toISOString()};
    const {error}=await admin.from("solmaria_conversations").upsert(conversation,{onConflict:"id",ignoreDuplicates:true});
    if(error)throw Error("Não foi possível registrar o conteúdo do piloto no histórico.");
    patch.last_result={conversation_id:row.run_id,created_at:new Date().toISOString(),saved_count:0};
    patch.last_error=null;
   }
  }
  const saved=await workflowUpdate(admin,row,patch);
  if(!saved)return response(409,{error:"Execução do piloto alterada."},origin);
  const push=state==="ready"?await workflowPush(userId,String(row.run_id),(body.result as any)?.marketingMedia===true,String(row.name||"Piloto automático")):false;
  return response(200,{ok:true,push_sent:push},origin);
 }
 const token=await getToken(admin);
 const normalized=(v:unknown)=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 const isEvents=(v:unknown)=>/eventos.*competic/.test(normalized(v));
 if(action==="marketing_find_events"){
  if(!isAdmin||machine)return response(403,{error:"Somente administradores podem localizar novas fontes."},origin);
  const q="trashed=false and mimeType='application/vnd.google-apps.folder' and (name contains 'Eventos' or name contains 'eventos')";
  let page="",matches:any[]=[];
  for(let i=0;i<5;i++){
   const result=await (await google(token,"https://www.googleapis.com/drive/v3/files?"+new URLSearchParams({q,fields:"nextPageToken,files(id,name,webViewLink)",pageSize:"100",supportsAllDrives:"true",includeItemsFromAllDrives:"true",...(page?{pageToken:page}:{})}))).json();
   matches.push(...(result.files||[]).filter((f:any)=>isEvents(f.name)&&workflowId(f.id)).map((f:any)=>({id:f.id,label:f.name,url:f.webViewLink||"https://drive.google.com/drive/folders/"+f.id})));
   page=result.nextPageToken||"";if(!page)break;
  }
  return response(200,{folders:matches.slice(0,30),partial:!!page},origin);
 }
 if(action==="marketing_catalog"){
  const allowed=Array.isArray(cfg.media_directories)?cfg.media_directories:[];
  const theme=body.theme==="tbt"?"tbt":body.theme==="history"?"history":"";
  const themed=theme==="tbt"?allowed.filter((d:any)=>isEvents(d.label)):theme==="history"?allowed.filter((d:any)=>/acervo historico/.test(normalized(d.label))):allowed;
  if(theme&&!themed.length)return response(409,{error:theme==="tbt"?"Cadastre Eventos e Competições nas Configurações de Marketing antes de criar um TBT.":"Cadastre o Acervo histórico."},origin);
  const ids=theme?themed.map((d:any)=>d.id):Array.isArray(body.directory_ids)?body.directory_ids:allowed.map((d:any)=>d.id);
  if(ids.length>12||ids.some(id=>!allowed.some((d:any)=>d.id===id)))return response(400,{error:"Diretório de mídia não autorizado."},origin);
  const directories=allowed.filter((d:any)=>ids.includes(d.id)),files:any[]=[],warnings:string[]=[];
  let visited=0;
  for(const directory of directories){
   const queue=[{id:directory.id,depth:0,path:directory.label}];let count=0;
   const maxFolders=theme?48:30,maxFiles=theme?300:50;
   while(queue.length&&visited<maxFolders&&count<maxFiles){
    const folder=queue.shift()!;visited++;
    try{
     const q="'"+folder.id+"' in parents and trashed=false";
     let page="";
     for(let p=0;p<(theme?4:1)&&count<maxFiles;p++){
      const params=new URLSearchParams({q,fields:"nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,imageMediaMetadata(time),parents)",orderBy:theme?"folder,createdTime asc":"modifiedTime desc",pageSize:"100",supportsAllDrives:"true",includeItemsFromAllDrives:"true",...(page?{pageToken:page}:{})});
      const result=await (await google(token,"https://www.googleapis.com/drive/v3/files?"+params)).json();
      for(const f of result.files||[]){
       if(f.mimeType==="application/vnd.google-apps.folder"&&folder.depth<(theme?5:2)&&queue.length<(theme?48:8))queue.push({id:f.id,depth:folder.depth+1,path:(folder.path+"/"+f.name).slice(0,600)});
       if(/^(image|video)\//.test(f.mimeType)&&count<maxFiles){files.push({...f,source_id:directory.id,source_label:directory.label,folder_path:folder.path});count++;}
      }
      page=result.nextPageToken||"";if(!page)break;
     }
     if(page)warnings.push(directory.label+": catálogo parcial; limite de páginas.");
    }catch{warnings.push(directory.label+": parte do diretório não pôde ser consultada.");}
   }
   if(queue.length)warnings.push(directory.label+": catálogo parcial; limite de subpastas ou mídias.");
  }
  return response(200,{files,history_file:cfg.history_file,brand_file:cfg.brand_file,warnings},origin);
 }
 if(action==="marketing_source"){
  const id=body.file_id;if(!workflowId(id))return response(400,{error:"Referência inválida."},origin);
  const meta=await workflowMeta(token,id),reference=id===cfg.history_file||id===cfg.brand_file;
  if(!reference){
   if(!/^(image|video)\//.test(meta.mimeType))return response(415,{error:"Formato de mídia não autorizado."},origin);
   const roots=new Set<string>((cfg.media_directories||[]).map((d:any)=>d.id));
   let parents:string[]=meta.parents||[],allowed=false;const visited=new Set<string>();
   for(let depth=0;depth<6&&!allowed&&parents.length;depth++){
    if(parents.some(p=>roots.has(p))){allowed=true;break;}
    const next:string[]=[];for(const parent of parents.slice(0,6)){if(visited.has(parent))continue;visited.add(parent);const p=await workflowMeta(token,parent);next.push(...(p.parents||[]));}parents=next;
   }
   if(!allowed)return response(403,{error:"Mídia fora dos diretórios cadastrados."},origin);
  }
  // Binary Drive files are streamed directly, without the inbound browser
  // body limit or the Google Workspace export-specific 10 MB limit.
  const exported=["application/vnd.google-apps.presentation","application/vnd.google-apps.document"].includes(meta.mimeType);
  const limit=512*1024*1024,bufferLimit=10*1024*1024;
  const name=String(meta.name||"Referência").slice(0,180);
  const sizeError=(size:number)=>response(413,{error:name+" ("+(size/1048576).toFixed(1)+" MiB) excede o limite de 512 MiB por arquivo. Divida ou compacte a mídia.",file_name:name,size_bytes:size},origin);
  const metadataSize=Number(meta.size);
  if(!exported&&metadataSize>limit)return sizeError(metadataSize);
  let mime=exported?"application/pdf":meta.mimeType;
  const urlFor=(format:string)=>"https://www.googleapis.com/drive/v3/files/"+id+(exported?"/export?mimeType="+encodeURIComponent(format):"?alt=media&supportsAllDrives=true");
  let raw:Response;
  if(exported){
   // Native Docs/Slides exports have their own Google limit. Try the original
   // Office representation if the PDF export fails, preserving the content.
   raw=await fetch(urlFor(mime),{headers:{Authorization:"Bearer "+token}});
   if(!raw.ok){
    const status=raw.status;await raw.body?.cancel();
    if(status!==400&&status!==403&&status!==413)return response(502,{error:"Não foi possível exportar "+name+" (Google HTTP "+status+")."},origin);
    mime=meta.mimeType==="application/vnd.google-apps.presentation"?"application/vnd.openxmlformats-officedocument.presentationml.presentation":"application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    raw=await fetch(urlFor(mime),{headers:{Authorization:"Bearer "+token}});
    if(!raw.ok){const code=raw.status;await raw.body?.cancel();return response(413,{error:"O Google não conseguiu exportar "+name+" em PDF nem Office (HTTP "+code+"). A exportação de documentos nativos tem limite de 10 MB. Salve uma cópia PPTX, DOCX ou PDF no Drive e selecione-a nas configurações de Marketing."},origin);}
   }
  }else raw=await google(token,urlFor(mime));
  const declared=Number(raw.headers.get("content-length"));
  const encoded=Boolean(raw.headers.get("content-encoding")&&raw.headers.get("content-encoding")!=="identity");
  const size=exported?(encoded?0:declared):(Number.isSafeInteger(metadataSize)&&metadataSize>0?metadataSize:encoded?0:declared);
  if(size>limit){await raw.body?.cancel();return sizeError(size);}
  const headers={"Content-Type":mime,"X-Source-Name":encodeURIComponent(name),"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
  if(!raw.body)return response(422,{error:"Fonte vazia: "+name},origin);
  if(Number.isSafeInteger(size)&&size>0){
   // Count actual bytes; never buffer a large file in the Edge Function.
   let received=0;
   const bounded=raw.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){received+=chunk.byteLength;if(received>size||received>limit){controller.error(Error("Tamanho divergente: "+name));return;}controller.enqueue(chunk);},flush(controller){if(received!==size)controller.error(Error("Transferência incompleta: "+name));}}));
   return new Response(bounded,{headers:{...headers,"X-Source-Size":String(size)}});
  }
  // Unknown lengths are only buffered up to the small export bound.
  const reader=raw.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>bufferLimit){await reader.cancel();return response(413,{error:"O Drive não informou o tamanho de "+name+". Não foi possível transferir com segurança; use uma cópia binária com tamanho conhecido."},origin);}chunks.push(value);}
  if(!total)return response(422,{error:"Fonte vazia: "+name},origin);
  return new Response(new Blob(chunks.map(x=>new Uint8Array(x))),{headers:{...headers,"X-Source-Size":String(total)}});
 }
 if(action==="marketing_upload_session"){
  const name=typeof body.name==="string"?body.name.trim().replace(/[\\/\x00-\x1f]/g,"_").slice(0,180):"";
  const mime=typeof body.mime==="string"?body.mime:"",size=Number(body.size),key=typeof body.file_key==="string"?body.file_key:"";
  if(!name||!/\.(?:png|jpe?g|webp|gif|mp4|mov|m4v|webm|mp3|wav|srt|vtt|txt|md|csv|pdf|docx|pptx|xlsx|zip|svg|html)$/i.test(name)||!/^[\w.+-]+\/[\w.+-]+$/.test(mime)||!Number.isSafeInteger(size)||size<1||size>512*1024*1024||!key||key.length>400)return response(400,{error:"Arquivo de saída inválido ou não suportado."},origin);
  const folderId=cfg.marketing_folder;if(!workflowId(folderId))throw Error("Pasta de saída inválida.");
  const meta=await workflowMeta(token,folderId);if(meta.mimeType!=="application/vnd.google-apps.folder")throw Error("Destino de Marketing não é uma pasta.");
  const digest=await hash(userId+":"+key);
  const q="'"+folderId+"' in parents and trashed=false and appProperties has { key='solmaria_key' and value='"+digest+"' }";
  const existing=await (await google(token,"https://www.googleapis.com/drive/v3/files?"+new URLSearchParams({q,fields:"files(id,name,webViewLink),nextPageToken",supportsAllDrives:"true",includeItemsFromAllDrives:"true"}))).json();
  if(existing.files?.length)return response(200,{file:existing.files[0],existing:true},origin);
  const r=await google(token,"https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink",{method:"POST",headers:{"Content-Type":"application/json; charset=UTF-8","X-Upload-Content-Type":mime,"X-Upload-Content-Length":String(size)},body:JSON.stringify({name,parents:[folderId],mimeType:mime,appProperties:{solmaria_key:digest}})});
  const location=r.headers.get("Location");if(!location)throw Error("Drive não retornou sessão de upload.");
  const parsed=new URL(location);if(parsed.protocol!=="https:"||!["www.googleapis.com","upload.googleapis.com"].includes(parsed.hostname))throw Error("Sessão de upload inválida.");
  return response(200,{upload_url:location},origin);
 }
 return null;
}


// Permanent institutional BSC. This job is scoped to these verified Drive files.
const BSC_SOURCE="1qMad74PZrWIleB1KRZoD33IFMIrm9oacCZUAXALqLyU";
const BSC_REPORT="1izYY8rDsS8tGEV6NodEJyjpjxahPiWFK";
const BSC_TEMPLATE="1Ti7kL9Cz7zwqnTRkezbphiPFCXnDPUsq";
const BSC_FOLDER="1cl_OxDNUFCij2LmKpF1vsREosQ6se3fi";
const BSC_NAME="BSC Sustentável.pptx", BSC_MIME="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const bscText=(v:unknown)=>String(v??"").trim();
const bscNorm=(v:unknown)=>bscText(v).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const bscEsc=(v:unknown)=>String(v??"").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]||c));
type BscRow={period:string;perspective:string;name:string;unit:string;meta:unknown;result:unknown;direction:string;dimension:string;sector:string;test:boolean;objective:string};
function bscRows(values:unknown[][]):BscRow[]{
 const headers=(values[0]||[]).map(bscNorm),keys=["nome_indicador","perspectiva_estrategica","dimensao_sustentabilidade","unidade_medida","meta","resultado","periodo","direcao_meta","identificacao_dados_teste","setor_responsavel","objetivo_estrategico"];
 if(keys.some(k=>!headers.includes(k)))throw Error("bsc_schema_changed");
 const rows:BscRow[]=[];
 for(const r of values.slice(1)){
  const get=(k:string)=>r[headers.indexOf(k)],name=bscText(get("nome_indicador")),period=bscText(get("periodo"));
  if(!name&&!period)continue;if(!name||!period)throw Error("bsc_incomplete_indicator");
  rows.push({name,period,perspective:bscText(get("perspectiva_estrategica"))||"Sem perspectiva",dimension:bscText(get("dimensao_sustentabilidade")),unit:bscText(get("unidade_medida")),meta:get("meta"),result:get("resultado"),direction:bscText(get("direcao_meta")),sector:bscText(get("setor_responsavel")),objective:bscText(get("objetivo_estrategico")),test:/teste|ficticio|demonstracao|demo/.test(bscNorm(get("identificacao_dados_teste")))});
 }
 if(!rows.length||rows.length>600)throw Error("bsc_indicator_count_out_of_range");
 return rows;
}
function bscStatus(r:BscRow){
 if(typeof r.meta!=="number"||typeof r.result!=="number"||!Number.isFinite(r.meta)||!Number.isFinite(r.result))return "Sem comparação";
 const d=bscNorm(r.direction);
 return d==="maior e melhor"?(r.result>=r.meta?"Meta atingida":"Abaixo da meta"):d==="menor e melhor"?(r.result<=r.meta?"Meta atingida":"Acima da meta"):"Sem comparação";
}
function bscMetric(v:unknown,unit:string){return typeof v==="number"&&Number.isFinite(v)?v.toLocaleString("pt-BR",{maximumFractionDigits:3})+(unit?" "+unit:""):bscText(v)&&!bscText(v).startsWith("#")?bscText(v):"Sem dados";}
async function renderBscPptx(template:Uint8Array,rows:BscRow[],stamp:string){
 const zip=await JSZip.loadAsync(template);
 const get=async(p:string)=>{const f=zip.file(p);if(!f)throw Error("bsc_template_missing_part");return await f.async("string");};
 const cover=await get("ppt/slideLayouts/slideLayout1.xml"),cards=await get("ppt/slideLayouts/slideLayout13.xml");
 if(!cover.includes("Capa institucional")||!cards.includes("Três blocos de texto"))throw Error("bsc_template_layout_changed");
 const P="http://schemas.openxmlformats.org/presentationml/2006/main",A="http://schemas.openxmlformats.org/drawingml/2006/main",R="http://schemas.openxmlformats.org/officeDocument/2006/relationships",REL="http://schemas.openxmlformats.org/package/2006/relationships";
 const slides:{layout:number;fields:Record<string,string>}[]=[];
 const add=(layout:number,fields:Record<string,string>)=>slides.push({layout,fields});
 const groups=new Map<string,BscRow[]>();for(const r of rows){const list=groups.get(r.period)||[];list.push(r);groups.set(r.period,list);}
 const periods=[...groups.keys()].sort().reverse(),tests=rows.filter(r=>r.test).length;
 add(1,{"0":"BSC Sustentável","1":"SOLMAR CELERIS","2":"Indicadores • todos os períodos","3":"Atualizado em "+stamp+(tests?" | CONTÉM DADOS DE TESTE":"")});
 const card=(title:string,blocks:{title:string;body:string}[])=>{const fields:Record<string,string>={"0":title};blocks.forEach((b,i)=>{fields[String(2*i+1)]=b.title;fields[String(2*i+2)]=b.body;});add(13,fields);};
 for(const period of periods){
  const list=groups.get(period)!,met=list.filter(x=>bscStatus(x)==="Meta atingida").length,unknown=list.filter(x=>bscStatus(x)==="Sem comparação").length;
  card("Visão geral • "+period,[{title:"Indicadores",body:list.length+" registros\n"+list.filter(x=>x.test).length+" de teste"},{title:"Metas atingidas",body:met+" de "+(list.length-unknown)+" comparáveis"},{title:"Acompanhamento",body:(list.length-unknown-met)+" fora da meta\n"+unknown+" sem comparação"}]);
  const perspectives=new Map<string,BscRow[]>();for(const r of list){const a=perspectives.get(r.perspective)||[];a.push(r);perspectives.set(r.perspective,a);}
  for(const [perspective,items] of perspectives)for(let i=0;i<items.length;i+=3)card(perspective+" • "+period+(items.length>3?" • "+(Math.floor(i/3)+1)+"/"+Math.ceil(items.length/3):""),items.slice(i,i+3).map(r=>({title:bscStatus(r),body:r.name+"\n\nResultado: "+bscMetric(r.result,r.unit)+"\nMeta: "+bscMetric(r.meta,r.unit)+"\n"+[r.sector,r.dimension].filter(Boolean).join(" · ")+(r.test?"\nDADO DE TESTE":"")})));
 }
 if(slides.length>400)throw Error("bsc_report_too_large");
 const shapeList=(layout:string,fields:Record<string,string>,n:number)=>{
  const shapes=[...layout.matchAll(/<p:sp(?:\s[^>]*)?>[\s\S]*?<\/p:sp>/g)].map(m=>m[0]);
  const found=new Set<string>();let id=2;
  const out=shapes.flatMap(s=>{
   const ph=s.match(/<p:ph\b[^>]*\/>/)?.[0];if(!ph)return [];
   const idx=ph.match(/\bidx="([^"]+)"/)?.[1]||"0",type=ph.match(/\btype="([^"]+)"/)?.[1]||"body";
   found.add(idx);
   const value=type==="sldNum"?String(n):fields[idx]||"";
   const run=s.match(/<a:defRPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:defRPr>)/)?.[0];
   if(!run||!s.includes("<p:txBody>"))throw Error("bsc_template_text_style_missing");
   const rPr=run.replace(/^<a:defRPr/,"<a:rPr").replace(/<\/a:defRPr>$/,"</a:rPr>");
   const body=s.match(/<a:bodyPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:bodyPr>)/)?.[0]||'<a:bodyPr wrap="square"/>';
   const fitted=body.endsWith("/>")?body.slice(0,-2)+"><a:normAutofit/></a:bodyPr>":body.replace(/<a:(?:noAutofit|normAutofit|spAutoFit)\b[^>]*\/>/g,"").replace("</a:bodyPr>","<a:normAutofit/></a:bodyPr>");
   const lines=value.split(/\r?\n/).map(v=>'<a:p><a:pPr><a:buNone/></a:pPr><a:r>'+rPr+'<a:t xml:space="preserve">'+bscEsc(v)+'</a:t></a:r></a:p>').join("");
   return [s.replace(/(<p:cNvPr\b[^>]*\bid=")[^"]+/,(_m,prefix)=>prefix+id++).replace(/<p:txBody>[\s\S]*?<\/p:txBody>/,"<p:txBody>"+fitted+"<a:lstStyle/>"+lines+"</p:txBody>")];
  });
  if(Object.keys(fields).some(idx=>!found.has(idx)))throw Error("bsc_template_fields_changed");
  return out.join("");
 };
 let pres=await get("ppt/presentation.xml"),rels=await get("ppt/_rels/presentation.xml.rels"),ct=await get("[Content_Types].xml");
 for(const path of Object.keys(zip.files))if(/^ppt\/(?:slides|notesSlides)\//.test(path))zip.remove(path);
 rels=rels.replace(/<Relationship\b[^>]*\/>/g,m=>/\bType="[^"]*\/slide"/.test(m)? "":m);
 ct=ct.replace(/<Override\b[^>]*\/>/g,m=>/\bPartName="\/ppt\/(?:slides|notesSlides)\//.test(m)?"":m);
 let ids="",newRels="",overrides="";
 for(let i=0;i<slides.length;i++){
  const s=slides[i],n=i+1,rid="rIdBsc"+n,layout=s.layout===1?cover:cards;
  const namespaces=layout.match(/<p:sldLayout\b[^>]*>/)?.[0].match(/xmlns(?::[\w.-]+)?="[^"]+"/g)?.join(" ")||'xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"';
  const xml='<p:sld '+namespaces+'><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'+shapeList(layout,s.fields,n)+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
  zip.file("ppt/slides/slide"+n+".xml",xml);zip.file("ppt/slides/_rels/slide"+n+".xml.rels",'<Relationships xmlns="'+REL+'"><Relationship Id="rId1" Type="'+R+'/slideLayout" Target="../slideLayouts/slideLayout'+s.layout+'.xml"/></Relationships>');
  ids+='<p:sldId id="'+(255+n)+'" r:id="'+rid+'"/>';newRels+='<Relationship Id="'+rid+'" Type="'+R+'/slide" Target="slides/slide'+n+'.xml"/>';overrides+='<Override PartName="/ppt/slides/slide'+n+'.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>';
 }
 if(!/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/.test(pres))throw Error("bsc_template_slide_list_missing");
 pres=pres.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/,"<p:sldIdLst>"+ids+"</p:sldIdLst>");
 // The template's presentation-level extensions can refer to old slide IDs.
 pres=pres.replace(/<p:extLst>[\s\S]*?<\/p:extLst>/g,"");
 zip.file("ppt/presentation.xml",pres);zip.file("ppt/_rels/presentation.xml.rels",rels.replace("</Relationships>",newRels+"</Relationships>"));zip.file("[Content_Types].xml",ct.replace("</Types>",overrides+"</Types>"));
 if(zip.file("docProps/app.xml"))zip.file("docProps/app.xml",(await get("docProps/app.xml")).replace(/<Slides>\d+<\/Slides>/,"<Slides>"+slides.length+"</Slides>"));
 return {bytes:await zip.generateAsync({type:"uint8array",compression:"DEFLATE",compressionOptions:{level:3}}),slides:slides.length};
}
async function syncInstitutionalBsc(admin:any,token:string){
 const now=new Date().toISOString(),lease=new Date(Date.now()+180000).toISOString(),table="solmaria_bsc_sync";
 const claim=await admin.from(table).update({lease_until:lease,last_checked_at:now}).eq("id",1).lt("lease_until",now).select("last_hash").maybeSingle();
 if(claim.error)throw Error("bsc_sync_state_unavailable");
 if(!claim.data)return {status:"busy",file_id:BSC_REPORT};
 try{
  const config=(await workflowRow(admin)).config;
  if(config.inventory_folder!==BSC_FOLDER)throw Error("bsc_inventory_folder_changed");
  const meta=async(id:string)=>await (await google(token,"https://www.googleapis.com/drive/v3/files/"+id+"?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed,version,headRevisionId,webViewLink,appProperties")).json();
  const [source,target,template]=await Promise.all([meta(BSC_SOURCE),meta(BSC_REPORT),meta(BSC_TEMPLATE)]);
  if(source.trashed||source.mimeType!=="application/vnd.google-apps.spreadsheet"||!source.parents?.includes(BSC_FOLDER)||target.trashed||!target.parents?.includes(BSC_FOLDER)||!["text/html",BSC_MIME].includes(target.mimeType)||template.trashed||template.mimeType!==BSC_MIME)throw Error("bsc_drive_files_changed");
  const endpoint="https://sheets.googleapis.com/v4/spreadsheets/"+BSC_SOURCE;
  const metadata=await (await google(token,endpoint+"?fields=sheets(properties(title,gridProperties(rowCount,columnCount)) )".replace(" )",")"))).json();
  const tab=(metadata.sheets||[]).find((s:any)=>s.properties?.title==="Dados BSC")?.properties;
  const count=Number(tab?.gridProperties?.rowCount);if(!Number.isInteger(count)||count<2||count>5000||Number(tab.gridProperties.columnCount)<21)throw Error("bsc_sheet_bounds_invalid");
  const data=await (await google(token,endpoint+"/values/"+encodeURIComponent("'Dados BSC'!A1:U"+count)+"?valueRenderOption=UNFORMATTED_VALUE")).json();
  const values=Array.isArray(data.values)?data.values:[],rows=bscRows(values);
  const digest=await hash(JSON.stringify({template:template.version,values,format:1}));
  if(target.mimeType===BSC_MIME&&target.name===BSC_NAME&&target.appProperties?.bsc_hash===digest){await admin.from(table).update({last_hash:digest,last_error:null}).eq("id",1).eq("lease_until",lease);return {status:"unchanged",file_id:BSC_REPORT,link:target.webViewLink||"https://drive.google.com/open?id="+BSC_REPORT};}
  const original=await google(token,"https://www.googleapis.com/drive/v3/files/"+BSC_TEMPLATE+"?alt=media&supportsAllDrives=true");
  const bytes=new Uint8Array(await original.arrayBuffer());if(bytes.length>10*1024*1024)throw Error("bsc_template_too_large");
  const stamp=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short",timeStyle:"short"}).format(new Date());
  const deck=await renderBscPptx(bytes,rows,stamp);if(deck.bytes.length>20*1024*1024)throw Error("bsc_report_too_large");
  // Preserve the old HTML revision on first conversion. Never delete the original file.
  if(target.mimeType==="text/html"&&target.headRevisionId){
   await google(token,"https://www.googleapis.com/drive/v3/files/"+BSC_REPORT+"/revisions/"+encodeURIComponent(target.headRevisionId),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({keepForever:true})});
  }
  const boundary="Bsc_"+crypto.randomUUID().replaceAll("-",""),enc=new TextEncoder();
  const start=enc.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify({name:BSC_NAME,mimeType:BSC_MIME,appProperties:{bsc_hash:digest,bsc_source:BSC_SOURCE}})+"\r\n--"+boundary+"\r\nContent-Type: "+BSC_MIME+"\r\n\r\n"),end=enc.encode("\r\n--"+boundary+"--"),payload=new Uint8Array(start.length+deck.bytes.length+end.length);
  payload.set(start);payload.set(deck.bytes,start.length);payload.set(end,start.length+deck.bytes.length);
  const saved=await (await google(token,"https://www.googleapis.com/upload/drive/v3/files/"+BSC_REPORT+"?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink",{method:"PATCH",headers:{"Content-Type":"multipart/related; boundary="+boundary},body:payload})).json();
  if(saved.id!==BSC_REPORT||saved.name!==BSC_NAME||saved.mimeType!==BSC_MIME)throw Error("bsc_drive_save_not_confirmed");
  await admin.from(table).update({last_hash:digest,last_synced_at:new Date().toISOString(),last_error:null}).eq("id",1).eq("lease_until",lease);
  return {status:"updated",file_id:BSC_REPORT,link:saved.webViewLink||"https://drive.google.com/open?id="+BSC_REPORT,indicators:rows.length,slides:deck.slides};
 }catch(e){const code=e instanceof Error?e.message:"bsc_sync_failed";await admin.from(table).update({last_error:code.slice(0,150)}).eq("id",1).eq("lease_until",lease);throw e;}
 finally{await admin.from(table).update({lease_until:"1970-01-01T00:00:00Z"}).eq("id",1).eq("lease_until",lease);}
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
  const admin = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });
  if(body.action==="bsc_sync_scheduled"){
    if(!/^Bearer [a-f0-9]{64}$/.test(authorization))return response(403,{error:"scheduler_unauthorized"},origin);
    const {data,error}=await admin.from("solmaria_bsc_sync").select("scheduler_secret").eq("id",1).maybeSingle();
    if(error||!data||await hash(authorization.slice(7))!==await hash(data.scheduler_secret))return response(403,{error:"scheduler_unauthorized"},origin);
    try{return response(200,await syncInstitutionalBsc(admin,await getToken(admin)),origin);}
    catch(e){const code=e instanceof Error?e.message:"bsc_sync_failed";console.error("bsc_sync_error",code);await admin.from("solmaria_bsc_sync").update({last_error:code.slice(0,150),last_checked_at:new Date().toISOString()}).eq("id",1);return response(502,{error:code},origin);}
  }
  const machine=body.scheduler===true;
  let user:{id:string};
  if(machine){
    if(!workflowMachineActions.has(String(body.action))||!/^Bearer [a-f0-9]{64}$/.test(authorization))return response(403,{error:"scheduler_unauthorized"},origin);
    const {data:row,error}=await admin.from(pilotTable).select("id,pilot_owner").eq("scheduler_secret",authorization.slice(7)).maybeSingle();
    if(error||!row)return response(403,{error:"scheduler_unauthorized"},origin);
    if(!row.pilot_owner)return response(200,{skip:true},origin);
    user={id:row.pilot_owner};body._pilot_id=row.id;
  }else{
    const userClient=createClient(projectUrl,anonKey,{global:{headers:{Authorization:authorization}},auth:{persistSession:false}});
    const {data:{user:authenticated}}=await userClient.auth.getUser();
    if(!authenticated)return response(401,{error:"unauthorized"},origin);
    user=authenticated;
  }
  const {data:profile}=await admin.from("profiles").select("status,role").eq("user_id",user.id).maybeSingle();
  if(profile?.status!=="active")return response(403,{error:"active_member_required"},origin);
  const isAdmin=profile.role==="admin";
  if(machine&&!isAdmin)return response(403,{error:"scheduler_owner_no_longer_admin"},origin);

  try {
    const workflow=await handleWorkflow(admin,user.id,isAdmin,machine,body,origin);if(workflow)return workflow;
    if(machine)return response(403,{error:"scheduler_unauthorized"},origin);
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
      if(data&&body.verify_connection===true){
        try{await getToken(admin);}catch(cause){
          if(cause instanceof Error&&cause.message==="google_reauthorization_required")return response(200,{connected:false,reauthorization_required:true,connection:null,can_manage:isAdmin},origin);
          throw cause;
        }
      }
      return response(200, { connected: Boolean(data), connection: data || null, can_manage: isAdmin }, origin);
    }
    if (body.action === "disconnect") {
      if (!isAdmin) return response(403, { error: "admin_required_to_disconnect_drive" }, origin);
      const { error } = await admin.from("google_drive_institutional_connection").delete().eq("id", "institutional");
      if (error) throw new Error("disconnect_failed");
      return response(200, { disconnected: true }, origin);
    }
    const token = await getToken(admin);
    if(body.action==="diary_status"||body.action==="diary_append"){
      try{
        return response(200,await diaryAction(body,(url,init)=>google(token,url,init)),origin);
      }catch(e){
        return response(409,{error:e instanceof Error?e.message:"Falha ao atualizar o diário."},origin);
      }
    }
    if(body.action==="bsc_sync_now"){
      if(!isAdmin||body.confirm!==true)return response(403,{error:"admin_confirmation_required"},origin);
      return response(200,await syncInstitutionalBsc(admin,token),origin);
    }
    if(body.action==="bsc_sync_status"){
      const {data,error}=await admin.from("solmaria_bsc_sync").select("last_checked_at,last_synced_at,last_error").eq("id",1).maybeSingle();
      if(error)throw Error("bsc_sync_state_unavailable");
      return response(200,{...data,file_id:BSC_REPORT,link:"https://drive.google.com/open?id="+BSC_REPORT},origin);
    }

    // Inventory commands are scoped to native spreadsheets immediately inside the configured folder.
    if (["inventory_list","inventory_snapshot","inventory_patch","inventory_dashboard"].includes(String(body.action))) {
      const folderId=(await workflowRow(admin)).config.inventory_folder;
      if(!workflowId(folderId))return response(409,{error:"Configure a pasta de Inventário."},origin);
      const sheetMime="application/vnd.google-apps.spreadsheet";
      const q="'"+folderId+"' in parents and trashed=false";
      const listing=await (await google(token,"https://www.googleapis.com/drive/v3/files?"+new URLSearchParams({q,fields:"nextPageToken,files(id,name,mimeType,webViewLink,version)",pageSize:"100",supportsAllDrives:"true",includeItemsFromAllDrives:"true"}))).json();
      const files=Array.isArray(listing.files)?listing.files:[];
      if(body.action==="inventory_list")return response(200,{folder_id:folderId,files,partial:!!listing.nextPageToken},origin);
      if(listing.nextPageToken)return response(409,{error:"A pasta contém mais de 100 itens; organize os arquivos antes de editar."},origin);
      const selected=files.find((f:any)=>f.id===body.sheet_id&&f.mimeType===sheetMime);
      if(!selected)return response(403,{error:"Selecione uma planilha Google existente na pasta configurada. Para XLSX, converta primeiro no Google Sheets."},origin);
      const sheetId=selected.id;
      const endpoint="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(sheetId);
      const metadata=await (await google(token,endpoint+"?fields=spreadsheetId,properties(title),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)) )".replace(" )",")"))).json();
      const tabs=(metadata.sheets||[]).map((s:any)=>s.properties).filter((s:any)=>s?.gridProperties);
      const tab=tabs.find((s:any)=>String(s.sheetId)===String(body.tab_id));
      if(!tab)return response(200,{sheet_id:sheetId,title:selected.name,tabs:tabs.map((s:any)=>({id:s.sheetId,title:s.title}))},origin);
      const rows=Math.min(1000,Number(tab.gridProperties.rowCount)),cols=Math.min(52,Number(tab.gridProperties.columnCount));
      const colName=(n:number)=>{let v="";while(n>0){n--;v=String.fromCharCode(65+n%26)+v;n=Math.floor(n/26);}return v;};
      const range="'"+String(tab.title).replaceAll("'","''")+"'!A1:"+colName(cols)+rows;
      const valuesEndpoint=endpoint+"/values/"+encodeURIComponent(range);
      const read=async(render:string)=>await (await google(token,valuesEndpoint+"?valueRenderOption="+render)).json();
      const data=await read("FORMULA"),values=Array.isArray(data.values)?data.values:[];
      const revision=await hash(JSON.stringify({sheetId,tab:tab.sheetId,values}));
      const partial=values.length>=rows&&tab.gridProperties.rowCount>rows||values.some((r:any)=>r.length>=cols)&&tab.gridProperties.columnCount>cols;
      if(body.action==="inventory_snapshot"){
       const computed=await read("UNFORMATTED_VALUE");
       return response(200,{sheet_id:sheetId,title:selected.name,tab_id:tab.sheetId,tab_title:tab.title,tabs:tabs.map((s:any)=>({id:s.sheetId,title:s.title})),values,computed:computed.values||[],revision,partial,rows,cols},origin);
      }
      if(!isAdmin)return response(403,{error:"Somente administradores podem modificar os arquivos de inventário."},origin);
      if(body.action==="inventory_patch"){
       if(body.confirm!==true||body.revision!==revision)return response(409,{error:"A planilha mudou ou a confirmação não corresponde à prévia. Releia e gere nova proposta."},origin);
       if(partial)return response(409,{error:"A leitura parcial não permite alterações seguras."},origin);
       const changes=Array.isArray(body.changes)?body.changes:[];
       if(!changes.length||changes.length>35)return response(400,{error:"Confirme entre 1 e 35 células por operação."},origin);
       const seen=new Set<string>(),batch:any[]=[];
       for(const change of changes){
        const cell=String(change.cell||"").toUpperCase(),match=cell.match(/^([A-Z]{1,2})([1-9]\d{0,3})$/);
        if(!match||seen.has(cell))return response(400,{error:"Célula inválida ou repetida."},origin);
        seen.add(cell);
        const col=[...match[1]].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0),row=Number(match[2]),old=values[row-1]?.[col-1]??"",value=change.value;
        if(row<2||row>Math.min(rows,Math.max(2,values.length+1))||col>cols||!String(values[0]?.[col-1]??"").trim()||typeof old==="string"&&old.startsWith("=")||JSON.stringify(change.old??"")!==JSON.stringify(old))return response(409,{error:"Célula "+cell+" fora da tabela, fórmula protegida ou valor alterado."},origin);
        if(!["string","number","boolean"].includes(typeof value)||typeof value==="number"&&!Number.isFinite(value)||typeof value==="string"&&(!value.trim()||value.length>2000||/^\s*=/.test(value)))return response(400,{error:"Valor inválido em "+cell+". Exclusão e fórmulas não são permitidas."},origin);
        batch.push({range:"'"+String(tab.title).replaceAll("'","''")+"'!"+cell,values:[[value]]});
       }
       const result=await (await google(token,endpoint+"/values:batchUpdate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({valueInputOption:"RAW",data:batch})})).json();
       let bsc_sync="not_applicable";
       if(sheetId===BSC_SOURCE)try{bsc_sync=(await syncInstitutionalBsc(admin,token)).status;}catch(cause){bsc_sync="failed";console.error("bsc_sync_after_inventory",cause instanceof Error?cause.message:"unknown");}
       return response(200,{updated:result.totalUpdatedCells??0,bsc_sync,sheet_url:"https://docs.google.com/spreadsheets/d/"+sheetId+"/edit#gid="+tab.sheetId},origin);
      }
      if(body.confirm!==true)return response(400,{error:"Confirme a criação do dashboard."},origin);
      const dashboardName="BSC Sustentável.html";
      if(files.some((f:any)=>f.mimeType==="text/html"||/\.html?$/i.test(f.name)))return response(409,{error:"Já existe dashboard HTML na pasta. Abra o existente; não será sobrescrito."},origin);
      if(!/bsc|sustentabilidade|indicadores/i.test(tab.title))return response(400,{error:"Selecione a guia de indicadores BSC/Sustentabilidade para criar o dashboard."},origin);
      const computed=await read("UNFORMATTED_VALUE"),table=Array.isArray(computed.values)?computed.values:[];
      const esc=(v:unknown)=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
      const headers=table[0]||[],bodyRows=table.slice(1).filter((r:any)=>r.some((v:any)=>v!==""&&v!==null));
      const html="<!doctype html><html lang='pt-BR'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>BSC Sustentável</title><style>body{font:16px system-ui;background:#f1f5f9;color:#17344b;margin:0;padding:32px}header{display:flex;justify-content:space-between;align-items:center}main{background:white;border-radius:16px;padding:24px;margin-top:24px;overflow:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:12px;border-bottom:1px solid #dbe4eb}th{background:#17344b;color:white}a{color:#126ca1}small{color:#536b7d}</style><header><div><h1>BSC Sustentável — SolMar Celeris</h1><small>Retrato dos indicadores da guia "+esc(tab.title)+"; não é uma conexão ao vivo. Consulte a planilha para os valores atualizados.</small></div><a href='https://docs.google.com/spreadsheets/d/"+sheetId+"/edit#gid="+tab.sheetId+"'>Abrir planilha</a></header><main><h2>Indicadores registrados</h2><p>"+bodyRows.length+" registros disponíveis na leitura"+(partial?" parcial":"")+".</p><table><thead><tr>"+headers.map((v:any)=>"<th>"+esc(v)+"</th>").join("")+"</tr></thead><tbody>"+bodyRows.map((r:any)=>"<tr>"+headers.map((_:any,i:number)=>"<td>"+esc(r[i])+"</td>").join("")+"</tr>").join("")+"</tbody></table></main></html>";
      const boundary="SolMar_"+crypto.randomUUID().replaceAll("-","");
      const payload="--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify({name:dashboardName,mimeType:"text/html",parents:[folderId]})+"\r\n--"+boundary+"\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n"+html+"\r\n--"+boundary+"--";
      const saved=await (await google(token,"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body:payload})).json();
      if(!saved.id)throw Error("O Drive não confirmou a criação do dashboard.");
      return response(200,{html_url:saved.webViewLink||"https://drive.google.com/open?id="+saved.id},origin);
    }

    if (body.action === "save_inventory_files") {
      if (!isAdmin || body.confirm_inventory_save !== true) return response(403,{error:"Confirmação de administrador obrigatória."},origin);
      const folderId=(await workflowRow(admin)).config.inventory_folder,sheetName="Inventário Geral — SolMar Celeris",htmlName="BSC Sustentável.html";
      const officeMime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",sheetMime="application/vnd.google-apps.spreadsheet";
      const decode=(value:unknown)=>{
        if(typeof value!=="string"||!value||value.length>2796204||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error("Arquivo inválido ou superior a 2 MB.");
        const bytes=fromB64(value);if(bytes.length>2*1024*1024)throw Error("Arquivo superior a 2 MB.");return bytes;
      };
      const workbook=decode(body.xlsx),htmlBytes=decode(body.html);
      if(workbook[0]!==80||workbook[1]!==75)return response(415,{error:"A planilha deve ser um XLSX válido."},origin);
      const html=new TextDecoder("utf-8",{fatal:true}).decode(htmlBytes);
      if(!/<(?:!doctype\s+html|html\b)/i.test(html)||!html.includes("__SOLMAR_INVENTORY_SHEET_ID__"))return response(422,{error:"O HTML deve ser um documento válido e conter o marcador __SOLMAR_INVENTORY_SHEET_ID__. Peça à IA que corrija o arquivo antes de salvar."},origin);
      const folder=await (await google(token,"https://www.googleapis.com/drive/v3/files/"+folderId+"?fields=id,mimeType,trashed&supportsAllDrives=true")).json();
      if(folder.mimeType!=="application/vnd.google-apps.folder"||folder.trashed)return response(409,{error:"Pasta de inventário indisponível."},origin);
      const q="'"+folderId+"' in parents and trashed = false and (name = '"+sheetName+"' or name = '"+htmlName+"' or name = '"+sheetName+".xlsx')";
      const existing=await (await google(token,"https://www.googleapis.com/drive/v3/files?"+new URLSearchParams({q,fields:"nextPageToken,files(id,name,webViewLink)",supportsAllDrives:"true",includeItemsFromAllDrives:"true",pageSize:"100"}))).json();
      if(existing.files?.length||existing.nextPageToken)return response(409,{error:"Já existe arquivo com o nome de destino. Nenhum arquivo foi sobrescrito."},origin);
      async function upload(name:string,media:Uint8Array,sourceMime:string,targetMime:string){
        const boundary="TeamCeleris_"+crypto.randomUUID().replaceAll("-",""),enc=new TextEncoder();
        const head=enc.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify({name,mimeType:targetMime,parents:[folderId]})+"\r\n--"+boundary+"\r\nContent-Type: "+sourceMime+"\r\n\r\n");
        const tail=enc.encode("\r\n--"+boundary+"--"),payload=new Uint8Array(head.length+media.length+tail.length);
        payload.set(head);payload.set(media,head.length);payload.set(tail,head.length+media.length);
        return await (await google(token,"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body:payload})).json();
      }
      const sheet=await upload(sheetName,workbook,officeMime,sheetMime);
      if(typeof sheet.id!=="string"||! /^[A-Za-z0-9_-]+$/.test(sheet.id)||sheet.mimeType!==sheetMime)return response(502,{error:"O Drive não confirmou a conversão. Confira a pasta antes de tentar novamente."},origin);
      const sheet_url="https://docs.google.com/spreadsheets/d/"+sheet.id+"/edit";
      try{
        const finalHtml=new TextEncoder().encode(html.replaceAll("__SOLMAR_INVENTORY_SHEET_ID__",sheet.id));
        const dashboard=await upload(htmlName,finalHtml,"text/html","text/html");
        if(!dashboard.id)throw Error("HTML não confirmado.");
        return response(200,{sheet_url,html_url:"https://drive.google.com/open?id="+dashboard.id},origin);
      }catch{
        return response(200,{sheet_url,message:"A planilha foi criada em "+sheet_url+", mas o HTML não foi salvo. Confira a pasta; não repita a criação da planilha."},origin);
      }
    }

    if (body.action === "save_institutional_presentation") {
      if(body.confirm!==true)return response(400,{error:"Confirme o salvamento da apresentação."},origin);
      const folderId=typeof body.folder_id==="string"?body.folder_id:"",name=typeof body.name==="string"?body.name.trim():"",mime="application/vnd.openxmlformats-officedocument.presentationml.presentation";
      if(!/^[A-Za-z0-9_-]{10,200}$/.test(folderId)||!name||name.length>150||!name.toLowerCase().endsWith(".pptx")||/[\\/:*?"<>|\r\n]/.test(name))return response(400,{error:"Pasta ou nome inválido."},origin);
      if(typeof body.pptx!=="string"||body.pptx.length>27962028||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.pptx))return response(400,{error:"PPTX inválido ou superior a 20 MB."},origin);
      const media=fromB64(body.pptx);if(media.length<22||media.length>20*1024*1024||media[0]!==80||media[1]!==75||media[2]!==3||media[3]!==4)return response(415,{error:"Arquivo PowerPoint inválido."},origin);
      const folder=await (await google(token,"https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(folderId)+"?fields=id,mimeType,trashed&supportsAllDrives=true")).json();
      if(folder.mimeType!=="application/vnd.google-apps.folder"||folder.trashed)return response(409,{error:"Pasta de destino indisponível."},origin);
      const boundary="SolMar_"+crypto.randomUUID().replaceAll("-",""),enc=new TextEncoder();
      const head=enc.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify({name,mimeType:mime,parents:[folderId]})+"\r\n--"+boundary+"\r\nContent-Type: "+mime+"\r\n\r\n"),tail=enc.encode("\r\n--"+boundary+"--"),payload=new Uint8Array(head.length+media.length+tail.length);
      payload.set(head);payload.set(media,head.length);payload.set(tail,head.length+media.length);
      const file=await (await google(token,"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,parents",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body:payload})).json();
      if(!file.id)return response(502,{error:"O Drive não confirmou a criação do arquivo."},origin);
      return response(200,{file},origin);
    }

    if (body.action === "get_item") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_file_id" }, origin);
      const result = await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,parents,webViewLink,trashed");
      const item = await result.json();
      if (item.trashed) return response(404, { error: "drive_item_is_trashed" }, origin);
      return response(200, { item }, origin);
    }

    if (body.action === "inspect_ata_template" || body.action === "fill_ata_template") {
      const templateId = "1xqDHpqavuCdvbpe-RQ92rmMhd9ILEzuK";
      const folderId = "1Wi3C716LxJE9rbUSkaty2LJraV8SKtNq";
      if (body.file_id !== templateId) return response(400,{error:"invalid_ata_template"},origin);
      const meta=await (await google(token,"https://www.googleapis.com/drive/v3/files/"+templateId+"?fields=id,name,mimeType,size,trashed")).json();
      const officeMime="application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      if(meta.trashed||![officeMime,"application/vnd.google-apps.document"].includes(meta.mimeType))return response(415,{error:"O template da ata precisa ser Word ou Google Docs."},origin);
      if(Number(meta.size||0)>15*1024*1024)return response(413,{error:"Template muito grande."},origin);
      const url=meta.mimeType===officeMime?"https://www.googleapis.com/drive/v3/files/"+templateId+"?alt=media":"https://www.googleapis.com/drive/v3/files/"+templateId+"/export?mimeType="+encodeURIComponent(officeMime);
      const bytes=new Uint8Array(await (await google(token,url)).arrayBuffer());
      if(!bytes.length||bytes.length>15*1024*1024)return response(413,{error:"Template inválido ou muito grande."},origin);
      const zip=await JSZip.loadAsync(bytes);
      const paths=Object.keys(zip.files).filter(p=>p==="word/document.xml"||/^word\/(?:header|footer)\d*\.xml$/.test(p));
      const decode=(s:string)=>s.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,"&");
      const escape=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
      const tags=(xml:string,tag:string)=>{
        const result:{start:number;end:number}[]=[];let depth=0,start=0;
        for(const m of xml.matchAll(new RegExp("<"+tag+"(?:\\s[^>]*)?>|</"+tag+">","g"))){
          if(m[0].startsWith("</")){if(--depth===0)result.push({start,end:(m.index||0)+m[0].length});}
          else if(!m[0].endsWith("/>")&&depth++===0)start=m.index||0;
        }
        return result;
      };
      const plain=(xml:string)=>[...xml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m=>decode(m[1])).join("");
      const tokenPattern=/\{\{\s*[^{}\r\n]{1,120}\s*\}\}|\[\[?[A-ZÀ-ÖØ-Þa-zà-öø-ÿ0-9_][A-ZÀ-ÖØ-Þa-zà-öø-ÿ0-9_ .()/:-]{0,100}\]\]?/g;
      const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
      // Recognize ordinary institutional minute labels, even without placeholder tokens.
      const inlineLabels=/^(?:data(?: da reuni[aã]o)?|hor[aá]rio(?: da reuni[aã]o)?|local(?: da reuni[aã]o)?|participantes(?: presenciais| on[- ]line| remotos)?|presentes|ausentes|assunto(?: tratado)?|t[ií]tulo(?: da reuni[aã]o)?|nome da reuni[aã]o|autor(?:\(a\))?|respons[aá]vel|secret[aá]rio(?:\(a\))?|coordenador(?:\(a\))?|setor|n[uú]mero(?: da ata)?|dura[cç][aã]o|modalidade|data de elabora[cç][aã]o|elaborado por|revisado por|revisor(?:\(a\))?)$/i;
      const sectionLabels=/^(?:pauta(?:s| da reuni[aã]o)?|observa[cç][oõ]es|discuss[oõ]es|delibera[cç][oõ]es|decis[oõ]es|encaminhamentos(?: e pontos pendentes)?|pend[eê]ncias|a[cç][oõ]es|pr[oó]ximos passos|resolu[cç][aã]o|resolu[cç][oõ]es|conclus[aã]o|considera[cç][oõ]es finais|objetivo(?:s)?|desenvolvimento|registro da reuni[aã]o|resumo(?: da reuni[aã]o)?|assuntos(?: tratados)?|atividades|plano de a[cç][aã]o|respons[aá]veis e prazos)$/i;
      const paragraphLabel=(text:string)=>{
        const t=text.trim();
        const m=t.match(/^([^:\r\n]{1,100}):\s*([\s\S]*)$/);
        const name=(m?m[1]:t).trim().replace(/^\d+[.)]\s*/,"");
        if(inlineLabels.test(name)&&(m||name.length===t.length))return {label:name,kind:"inline",prefix:m?t.slice(0,t.indexOf(":")+1):t+":",value:m?m[2]:""};
        if(sectionLabels.test(name))return {label:name,kind:"section",prefix:m?t.slice(0,t.indexOf(":")+1):t,value:m?m[2]:""};
        return null;
      };
      const paragraphs=(xml:string)=>tags(xml,"w:p").map(p=>({...p,text:plain(xml.slice(p.start,p.end)).trim()}));
      const markers=new Set<string>(),labels=new Set<string>();
      const xmls=new Map<string,string>();
      const blank=(s:string)=>!s.trim()||/^[_ .\-–…]{2,}$/.test(s.trim())||/^(?:preencher|a preencher|inserir|informar|digite|descrever|texto aqui|clique aqui)(?:[\s.:].*)?$/i.test(s.trim());
      const cells=(row:string)=>tags(row,"w:tc").map(c=>({...c,text:plain(row.slice(c.start,c.end)).trim()}));
      function scanRows(xml:string){
        const out:{label:string;start:number;end:number}[]=[];
        for(const table of tags(xml,"w:tbl")){
          const t=xml.slice(table.start,table.end),rows=tags(t,"w:tr");
          for(let r=0;r<rows.length;r++){
            const row=rows[r],c=cells(t.slice(row.start,row.end));
            for(let i=0;i<c.length-1;i++)if(c[i].text&&blank(c[i+1].text)&&!blank(c[i].text)&&!c[i].text.includes("[")&&!c[i].text.includes("{{")){
              out.push({label:c[i].text,start:table.start+row.start+c[i+1].start,end:table.start+row.start+c[i+1].end});i++;
            }
            if(r>0&&c.length===1&&blank(c[0].text)){
              const prev=rows[r-1],p=cells(t.slice(prev.start,prev.end));
              if(p.length===1&&p[0].text&&!blank(p[0].text)&&p[0].text.length<=120&&!p[0].text.includes("[")&&!p[0].text.includes("{{"))out.push({label:p[0].text,start:table.start+row.start+c[0].start,end:table.start+row.start+c[0].end});
            }
          }
        }
        return out;
      }
      for(const path of paths){
        const xml=await zip.file(path)!.async("string");xmls.set(path,xml);
        for(const p of paragraphs(xml))for(const m of p.text.matchAll(tokenPattern))markers.add(m[0]);
        for(const item of scanRows(xml))if(item.label.length<=120)labels.add(item.label);
        for(const p of paragraphs(xml)){
          const field=paragraphLabel(p.text);
          if(!field)continue;
          if([...p.text.matchAll(tokenPattern)].length)continue;
          if([...labels].some(l=>norm(l).replace(/:$/,"")===norm(field.label)))continue;
          labels.add(field.label);
        }
      }
      const isPhoto=(l:string)=>/(?:IMAGEM|IMAGENS|FOTO|FOTOGRAF|REGISTRO.?FOTOGRAFICO)/i.test(l.normalize("NFD").replace(/[\u0300-\u036f]/g,""));
      const modelLabels=[...new Set([...markers,...labels])].filter(l=>!isPhoto(l)).slice(0,100);
      if(!modelLabels.length)return response(422,{error:"O modelo foi aberto, mas não contém rótulos reconhecíveis de ata. Use títulos como Data:, Participantes:, Pauta: ou Observações:, ou marcadores {{CAMPO}}.",detected_text:paragraphs(xmls.get("word/document.xml")||"").map(p=>p.text).filter(Boolean).slice(0,20)},origin);
      if(body.action==="inspect_ata_template")return response(200,{template_name:meta.name,labels:modelLabels,...(body.include_preview===true?{preview_docx:toB64(bytes)}:{})},origin);
      if(body.parent_folder_id!==folderId)return response(400,{error:"Destino da ata deve ser a pasta institucional."},origin);
      const folder=await (await google(token,"https://www.googleapis.com/drive/v3/files/"+folderId+"?fields=id,mimeType,trashed")).json();
      if(folder.trashed||folder.mimeType!=="application/vnd.google-apps.folder")return response(409,{error:"Pasta institucional de atas indisponível."},origin);
      const name=typeof body.name==="string"?body.name.trim().slice(0,175):"";
      const rawFields=Array.isArray(body.fields)?body.fields:[];
      const values=new Map<string,string>();
      for(const f of rawFields)if(modelLabels.includes(f?.label)&&typeof f.value==="string"&&f.value.trim())values.set(f.label,f.value.trim().slice(0,12000));
      if(!name||!values.size)return response(400,{error:"Campos ou nome da ata inválidos."},origin);
      const xmlText=(s:string)=>s.split(/\r?\n/).map(escape).join('</w:t><w:br/><w:t xml:space="preserve">');
      const filled=new Set<string>();
      // Replace markers even if Word has split them across several runs. Only touch w:t nodes.
      function replaceParagraph(p:string){
        const nodes=[...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)];
        const strings=nodes.map(m=>decode(m[1])),starts:number[]=[];let offset=0;
        for(const s of strings){starts.push(offset);offset+=s.length;}
        const all=strings.join("");
        const edits=[...all.matchAll(tokenPattern)].filter(m=>values.has(m[0])||isPhoto(m[0])).reverse();
        for(const m of edits){
          const a=m.index||0,b=a+m[0].length;const first=starts.findIndex((s,i)=>a>=s&&a<s+strings[i].length);
          let last=first;while(last+1<starts.length&&starts[last]+strings[last].length<b)last++;
          if(first<0)continue;
          const left=a-starts[first],right=b-starts[last];
          const replacement=values.get(m[0])||"";
          if(first===last)strings[first]=strings[first].slice(0,left)+replacement+strings[first].slice(right);
          else{strings[first]=strings[first].slice(0,left)+replacement;for(let i=first+1;i<last;i++)strings[i]="";strings[last]=strings[last].slice(right);}
          if(values.has(m[0]))filled.add(m[0]);
        }
        let i=0;return p.replace(/<w:t\b[^>]*>[\s\S]*?<\/w:t>/g,()=>'<w:t xml:space="preserve">'+xmlText(strings[i++])+"</w:t>");
      }
      const paragraphRun=(value:string)=>'<w:r><w:t xml:space="preserve">'+xmlText(value)+'</w:t></w:r>';
      const newParagraph=(value:string)=>'<w:p>'+paragraphRun(value)+'</w:p>';
      function appendValue(p:string,value:string){return p.replace(/<\/w:p>$/,paragraphRun(value)+"</w:p>");}
      function replaceInline(p:string,prefix:string,value:string){
        const nodes=[...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)];
        let remaining=prefix.length;
        // Preserve the formatting of the label; remove only the previous value from text runs.
        const trimmed=p.replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g,(_full,raw)=>{
          const text=decode(raw),keep=text.slice(0,Math.max(0,remaining));
          remaining-=keep.length;
          return '<w:t xml:space="preserve">'+escape(keep)+'</w:t>';
        });
        const existing=plain(trimmed).trim();
        return appendValue(trimmed,(existing.endsWith(":")?"":":")+" "+value);
      }
      for(const [path,original] of xmls){
        let xml=original;
        if(path==="word/document.xml"){
          const examples=/^(?:\d+\)\s*Pauta\s+\d+|\d+\.\s*Observa[cç][aã]o\s+\d+|Encaminhamento|…|\.\.\.)$/i;
          for(const p of paragraphs(xml).reverse())if(examples.test(p.text)&&!/<w:(?:drawing|pict|object|sectPr|fldChar)\b/.test(xml.slice(p.start,p.end)))xml=xml.slice(0,p.start)+xml.slice(p.end);
        }
        for(const item of scanRows(xml).sort((a,b)=>b.start-a.start)){
          const value=values.get(item.label);if(!value)continue;
          const cell=xml.slice(item.start,item.end),paragraph=tags(cell,"w:p")[0];if(!paragraph)continue;
          const p=cell.slice(paragraph.start,paragraph.end);
          const run='<w:r><w:t xml:space="preserve">'+xmlText(value)+'</w:t></w:r>';
          const updated=p.replace(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g,"").replace(/<\/w:p>$/,run+"</w:p>");
          xml=xml.slice(0,item.start)+cell.slice(0,paragraph.start)+updated+cell.slice(paragraph.end)+xml.slice(item.end);filled.add(item.label);
        }
        for(const p of tags(xml,"w:p").sort((a,b)=>b.start-a.start)){
          const originalP=xml.slice(p.start,p.end);
          if([...plain(originalP).matchAll(tokenPattern)].some(m=>values.has(m[0])||isPhoto(m[0])))xml=xml.slice(0,p.start)+replaceParagraph(originalP)+xml.slice(p.end);
        }
        // Fill plain text fields after marker/table processing. Do not duplicate
        // fields already filled in tables or markers; preserve original headings and logos.
        const ps=paragraphs(xml);
        for(let i=ps.length-1;i>=0;i--){
          const p=ps[i],f=paragraphLabel(p.text);
          if(!f||filled.has(f.label)||!values.has(f.label))continue;
          const value=values.get(f.label)!;
          const source=xml.slice(p.start,p.end);
          if(f.kind==="inline"||f.value){
            const updated=replaceInline(source,f.prefix,value);
            xml=xml.slice(0,p.start)+updated+xml.slice(p.end);
          }else{
            const next=ps[i+1];
            // When a section has a blank paragraph immediately after it, reuse it.
            // Otherwise insert a new paragraph after the heading, without deleting existing text.
            if(next&&blank(next.text)&&!/<w:(?:drawing|pict|object|sectPr|fldChar)\b/.test(xml.slice(next.start,next.end))&&/^\s*$/.test(xml.slice(p.end,next.start))){
              const target=xml.slice(next.start,next.end);
              xml=xml.slice(0,next.start)+appendValue(target,value)+xml.slice(next.end);
            }else{
              xml=xml.slice(0,p.end)+newParagraph(value)+xml.slice(p.end);
            }
          }
          filled.add(f.label);
        }
        zip.file(path,xml);
      }
      if(!filled.size||[...values.keys()].some(l=>!filled.has(l)))return response(409,{error:"Alguns campos do template não puderam ser preenchidos. Nenhuma ata foi salva.",missing:[...values.keys()].filter(l=>!filled.has(l))},origin);
      const images=Array.isArray(body.images)?body.images:[];
      if(images.length>4)return response(400,{error:"Limite de quatro imagens."},origin);
      if(images.length){
        let doc=await zip.file("word/document.xml")!.async("string");
        let rels=await zip.file("word/_rels/document.xml.rels")?.async("string")||'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
        let contentTypes=await zip.file("[Content_Types].xml")!.async("string");
        const ns=' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
        let appendix='<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>REGISTRO FOTOGRÁFICO</w:t></w:r></w:p>';
        for(let i=0;i<images.length;i++){
          const image=images[i],mime=image?.mime_type,b64=image?.base64;
          if(!["image/png","image/jpeg"].includes(mime)||typeof b64!=="string"||b64.length>6990510||!/^[A-Za-z0-9+/]+={0,2}$/.test(b64))return response(400,{error:"Imagem inválida. Use JPEG ou PNG até 5 MB."},origin);
          const data=fromB64(b64),png=mime==="image/png";
          let width=0,height=0;
          if(png&&data.length>=24&&data[0]===137&&data[1]===80&&data[2]===78&&data[3]===71){const view=new DataView(data.buffer,data.byteOffset,data.byteLength);width=view.getUint32(16);height=view.getUint32(20);}
          else if(!png&&data[0]===255&&data[1]===216){let p=2;while(p+9<data.length){if(data[p++]!==255)break;while(data[p]===255)p++;const tag=data[p++];if(tag===217||tag===218)break;const len=(data[p]<<8)|data[p+1];if(len<2||p+len>data.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(tag)){height=(data[p+3]<<8)|data[p+4];width=(data[p+5]<<8)|data[p+6];break;}p+=len;}}
          if(!width||!height||width>30000||height>30000)return response(400,{error:"Não foi possível ler as dimensões de uma imagem."},origin);
          const scale=Math.min(5.8*914400/width,7.0*914400/height,9525),cx=Math.round(width*scale),cy=Math.round(height*scale);
          const ext=png?"png":"jpg",id="rIdAta"+crypto.randomUUID().replaceAll("-",""),filename="ata_"+id+"."+ext;
          zip.file("word/media/"+filename,data);
          rels=rels.replace(/<\/Relationships>\s*$/,'<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/'+filename+'"/></Relationships>');
          if(!new RegExp('Extension="'+ext+'"','i').test(contentTypes))contentTypes=contentTypes.replace(/<\/Types>\s*$/,'<Default Extension="'+ext+'" ContentType="'+mime+'"/></Types>');
          const n=100000+i;
          appendix+='<w:p><w:r><w:drawing><wp:inline'+ns+' distT="0" distB="0" distL="0" distR="0"><wp:extent cx="'+cx+'" cy="'+cy+'"/><wp:docPr id="'+n+'" name="Foto '+(i+1)+'"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="'+n+'" name="Foto '+(i+1)+'"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="'+id+'"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="'+cx+'" cy="'+cy+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>'+escape("Foto "+(i+1)+" — "+String(image.name||"").slice(0,150))+'</w:t></w:r></w:p>';
        }
        const end=doc.lastIndexOf("</w:body>");
        const sectionMatch=doc.slice(0,end).match(/<w:sectPr(?:\s[^>]*)?>[\s\S]*?<\/w:sectPr>\s*$/);
        const section=sectionMatch?.index??-1;
        if(end<0)return response(415,{error:"Documento Word inválido."},origin);
        const pos=section>=0&&section<end?section:end;
        doc=doc.slice(0,pos)+appendix+doc.slice(pos);
        zip.file("word/document.xml",doc);zip.file("word/_rels/document.xml.rels",rels);zip.file("[Content_Types].xml",contentTypes);
      }
      const output=await zip.generateAsync({type:"uint8array",compression:"DEFLATE"});
      const boundary="TeamCeleris_"+crypto.randomUUID().replaceAll("-",""),enc=new TextEncoder();
      const head=enc.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify({name:name.toLowerCase().endsWith(".docx")?name:name+".docx",mimeType:officeMime,parents:[folderId]})+"\r\n--"+boundary+"\r\nContent-Type: "+officeMime+"\r\n\r\n");
      const tail=enc.encode("\r\n--"+boundary+"--");
      const upload=new Uint8Array(head.length+output.length+tail.length);upload.set(head);upload.set(output,head.length);upload.set(tail,head.length+output.length);
      const file=await (await google(token,"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,parents",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body:upload})).json();
      return response(200,{file,filled_count:filled.size,images_count:images.length},origin);
    }

    if (body.action === "inspect_document_template") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_document_id" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,trashed")).json();
      if (metadata.mimeType !== "application/vnd.google-apps.document" || metadata.trashed) return response(415, { error: "template_must_be_a_google_document" }, origin);
      const document = await (await google(token, "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + "?includeTabsContent=true")).json();
      const bodyContent = document.tabs?.[0]?.documentTab?.body?.content || document.body?.content || [];
      const textOf = (content: any[]): string => (content || []).map((element: any) => {
        if (element.paragraph) return (element.paragraph.elements || []).map((part: any) => part.textRun?.content || "").join("");
        if (element.table) return (element.table.tableRows || []).map((row: any) => (row.tableCells || []).map((cell: any) => textOf(cell.content || [])).join(" | ")).join("\n");
        return "";
      }).join("").replace(/\n+$/g, "");
      const placeholder = (value: string) => {
        const v = value.trim();
        return !v || /^\{\{[^}]+\}\}$/.test(v) || /^\[\[?[^\]]+\]\]?$/.test(v) ||
          /^[_ .-]{3,}$/.test(v) || /^(preencher|a preencher|inserir|informar|descrever|indicar|especificar|digite|exemplo:)\b/i.test(v);
      };
      const tables: any[] = [];
      const slots: any[] = [];
      const walk = (content: any[], path: number[] = []) => {
        for (const [elementIndex, element] of (content || []).entries()) {
          if (!element.table) continue;
          const tableIndex = tables.length;
          const rows = (element.table.tableRows || []).map((row: any, rowIndex: number) => {
            const cells = (row.tableCells || []).map((cell: any, columnIndex: number) => ({
              column_index: columnIndex,
              text: textOf(cell.content || []).trim().slice(0, 500),
              blank: placeholder(textOf(cell.content || [])),
            }));
            for (let columnIndex = 0; columnIndex < cells.length - 1; columnIndex++) {
              const label = cells[columnIndex].text;
              const value = cells[columnIndex + 1];
              if (label && value.blank) slots.push({ label, table_index: tableIndex, row_index: rowIndex, column_index: columnIndex + 1 });
            }
            return { row_index: rowIndex, cells };
          });
          tables.push({ table_index: tableIndex, start_index: element.startIndex, rows });
          for (const [rowIndex, row] of (element.table.tableRows || []).entries()) {
            for (const [columnIndex, cell] of (row.tableCells || []).entries()) {
              walk(cell.content || [], [...path, tableIndex, rowIndex, columnIndex]);
            }
          }
        }
      };
      walk(bodyContent);
      const bodyText = textOf(bodyContent).slice(0, 30000);
      return response(200, {
        document: { id: metadata.id, name: metadata.name, title: document.title },
        layout: { text: bodyText, tables, fillable_fields: slots },
      }, origin);
    }
    if (body.action === "fill_document_template") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const inputFields = Array.isArray(body.fields) ? body.fields.slice(0, 120) : [];
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !inputFields.length) return response(400, { error: "document_and_fields_required" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,trashed")).json();
      if (metadata.mimeType !== "application/vnd.google-apps.document" || metadata.trashed) return response(415, { error: "only_active_google_documents_can_be_filled" }, origin);
      const fields = inputFields.map((field: any) => ({
        label: typeof field?.label === "string" ? field.label.trim().slice(0, 160) : "",
        value: typeof field?.value === "string" ? field.value.trim().slice(0, 12000) : "",
      })).filter((field: any) => field.label && field.value);
      const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const fieldMap = new Map(fields.map((field: any) => [normalize(field.label), field.value]));
      const aliases: Record<string, string[]> = {
        "titulo": ["title", "titulo do procedimento", "nome do procedimento", "nome do documento"],
        "numero": ["number", "pop numero", "identificador", "codigo", "código"],
        "objetivo": ["objective", "finalidade"],
        "procedimento": ["procedure", "procedimentos", "etapas", "passo a passo", "descricao do procedimento", "procedimento operacional", "execucao do procedimento"],
        "procedure": ["procedimento", "procedimentos", "etapas", "passo a passo", "descricao do procedimento", "procedimento operacional", "execucao do procedimento"],
        "etapas do procedimento": ["procedimento", "procedure", "passo a passo"],
        "descricao do procedimento": ["procedimento", "procedure", "etapas do procedimento"],
        "elaborado por": ["autor", "author", "responsavel pela elaboracao", "responsável pela elaboração"],
        "autor": ["elaborado por", "responsavel pela elaboracao", "responsável pela elaboração"],
        "revisado por": ["revisor", "reviewer", "responsavel pela revisao", "responsável pela revisão"],
        "revisor": ["revisado por", "responsavel pela revisao", "responsável pela revisão"],
        "link": ["link de referencia", "link de referência", "referencia", "referência", "url"],
        "data": ["data da reuniao", "data da reunião", "meeting date"],
      };
      const findValue = (label: string) => {
        const key = normalize(label);
        if (/^(?:pop ?)?procedimentos?$/.test(key)) {
          for (const [candidate,value] of fieldMap.entries()) if (/^(?:pop ?)?procedimentos?$/.test(candidate)) return value;
          return "";
        }
        if (fieldMap.has(key)) return fieldMap.get(key) || "";
        for (const alias of aliases[key] || []) {
          const value = fieldMap.get(normalize(alias));
          if (value) return value;
        }
        for (const [candidate, value] of fieldMap.entries()) {
          if (candidate && (candidate.includes(key) || key.includes(candidate)) && Math.min(candidate.length, key.length) > 3) return value;
        }
        return "";
      };
      const document = await (await google(token, "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + "?includeTabsContent=true")).json();
      const bodyContent = document.tabs?.[0]?.documentTab?.body?.content || document.body?.content || [];
      const textOf = (content: any[]): string => (content || []).map((element: any) => {
        if (element.paragraph) return (element.paragraph.elements || []).map((part: any) => part.textRun?.content || "").join("");
        if (element.table) return (element.table.tableRows || []).map((row: any) => (row.tableCells || []).map((cell: any) => textOf(cell.content || [])).join(" | ")).join("\n");
        return "";
      }).join("");
      const isPlaceholder = (value: string) => {
        const v = value.trim();
        return !v || /^\{\{[^}]+\}\}$/.test(v) || /^\[\[?[^\]]+\]\]?$/.test(v) ||
          /^[_ .-]{3,}$/.test(v) || /^(preencher|a preencher|inserir|informar|descrever|indicar|especificar|digite|exemplo:)\b/i.test(v);
      };
      const insertions: Array<{ index: number; text: string; label: string }> = [];
      const replacements: Array<{ searchText: string; replaceText: string; label: string }> = [];
      const filledLabels: string[] = [];
      const inspect = (content: any[]) => {
        for (const element of content || []) {
          if (!element.table) continue;
          for (const row of element.table.tableRows || []) {
            const cells = row.tableCells || [];
            for (let columnIndex = 0; columnIndex < cells.length - 1; columnIndex++) {
              const label = textOf(cells[columnIndex].content || []).trim();
              const valueCell = cells[columnIndex + 1];
              const currentText = textOf(valueCell.content || []).trim();
              if (!label) continue;
              const value = findValue(label);
              if (!value) continue;
              if (isPlaceholder(currentText)) {
                if (currentText) {
                  replacements.push({ searchText: currentText, replaceText: value, label });
                } else {
                  const paragraph = (valueCell.content || []).find((item: any) => item.paragraph);
                  const index = Number(paragraph?.startIndex ?? (Number(valueCell.startIndex) + 1));
                  if (Number.isFinite(index) && index > 0) insertions.push({ index, text: value, label });
                }
                filledLabels.push(label);
                columnIndex++;
              }
            }
            for (const cell of cells) inspect(cell.content || []);
          }
        }
      };
      inspect(bodyContent);
      // Preenche seções em que o título (ex.: PROCEDIMENTO) aparece sozinho e o conteúdo fica abaixo.
      const procedureValue = findValue("PROCEDIMENTO") || findValue("ETAPAS DO PROCEDIMENTO") || "";
      const isProcedureHeading = (value: string) => {
        const cleaned = value.replace(/\n/g, " ").replace(/^\s*\d+(?:\.\d+)*\s*/, "").replace(/:$/, "").trim();
        const key = normalize(cleaned);
        return key.startsWith("procedimento") ||
          key.startsWith("etapas do procedimento") ||
          key.startsWith("descricao do procedimento") ||
          key.startsWith("metodo operacional") ||
          key === "execucao" ||
          key.startsWith("execucao do procedimento") ||
          key.includes("passo a passo");
      };
      const sectionParagraphText = (element: any) => (element?.paragraph?.elements || [])
        .map((part: any) => part.textRun?.content || "").join("").replace(/\n+$/g, "").trim();
      const sectionParagraphIndex = (element: any) =>
        Number(element?.startIndex ?? element?.paragraph?.elements?.[0]?.startIndex ?? 0);
      const isSectionPlaceholder = (value: string) => {
        const v = value.trim();
        return !v || /^[_ .-]{3,}$/.test(v) || /^\{\{[^}]+\}\}$/.test(v) ||
          /^\[\[?[^\]]+\]\]?$/.test(v) ||
          /^(preencher|a preencher|inserir|informar|descrever|indicar|especificar|digite|exemplo:)\b/i.test(v);
      };
      const fillProcedureSections = (content: any[]) => {
        const items = content || [];
        for (let i = 0; i < items.length; i++) {
          const element = items[i];
          if (element.paragraph && procedureValue && isProcedureHeading(sectionParagraphText(element))) {
            const next = items[i + 1];
            if (next?.paragraph) {
              const nextText = sectionParagraphText(next);
              if (isSectionPlaceholder(nextText)) {
                if (nextText) replacements.push({ searchText: nextText, replaceText: procedureValue, label: "PROCEDIMENTO" });
                else {
                  const index = sectionParagraphIndex(next);
                  if (index > 0) insertions.push({ index, text: procedureValue + "\n", label: "PROCEDIMENTO" });
                }
                filledLabels.push("PROCEDIMENTO");
              }
            }
            if (next?.table) {
              let placed = false;
              for (const row of next.table.tableRows || []) {
                for (const cell of row.tableCells || []) {
                  const cellText = textOf(cell.content || []).trim();
                  if (!isSectionPlaceholder(cellText)) continue;
                  const paragraph = (cell.content || []).find((item: any) => item.paragraph);
                  if (!paragraph) continue;
                  if (cellText) replacements.push({ searchText: cellText, replaceText: procedureValue, label: "PROCEDIMENTO" });
                  else {
                    const index = sectionParagraphIndex(paragraph) || Number(cell.startIndex) + 1;
                    if (index > 0) insertions.push({ index, text: procedureValue + "\n", label: "PROCEDIMENTO" });
                  }
                  filledLabels.push("PROCEDIMENTO");
                  placed = true;
                  break;
                }
                if (placed) break;
              }
            }
          }
          if (element.table && procedureValue) {
            const rows = element.table.tableRows || [];
            for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
              const row = rows[rowIndex];
              const cells = row.tableCells || [];
              const headingCell = cells.find((cell: any) => isProcedureHeading(textOf(cell.content || [])));
              if (headingCell) {
                const rowCandidates = [row, rows[rowIndex + 1]].filter(Boolean);
                let placed = false;
                for (const candidateRow of rowCandidates) {
                  for (const cell of candidateRow.tableCells || []) {
                    const cellText = textOf(cell.content || []).trim();
                    if (isProcedureHeading(cellText)) continue;
                    if (!isSectionPlaceholder(cellText)) continue;
                    const paragraph = (cell.content || []).find((item: any) => item.paragraph);
                    if (!paragraph) continue;
                    if (cellText) replacements.push({ searchText: cellText, replaceText: procedureValue, label: "PROCEDIMENTO" });
                    else {
                      const index = sectionParagraphIndex(paragraph) || Number(cell.startIndex) + 1;
                      if (index > 0) insertions.push({ index, text: procedureValue + "\n", label: "PROCEDIMENTO" });
                    }
                    filledLabels.push("PROCEDIMENTO");
                    placed = true;
                    break;
                  }
                  if (placed) break;
                }
              }
              for (const cell of cells) fillProcedureSections(cell.content || []);
            }
          }
        }
      };
      fillProcedureSections(bodyContent);
      // Fallback: se o mecanismo de célula/parágrafo adjacente não gerou uma inserção,
      // insere o texto imediatamente após o título existente da seção PROCEDIMENTO.
      const procedureField = fields.find((field: any) => /procedimento|passo a passo|etapas|execucao|metodo operacional/.test(normalize(field.label)));
      const procedureValueForFallback = procedureField?.value || "";
      if (procedureField && !procedureValueForFallback.trim()) {
        return response(422, {
          error: "procedure_content_empty",
          message: "A proposta chegou sem conteúdo para o campo PROCEDIMENTO. O documento não será finalizado.",
          procedure_filled: false,
          filled_count: 0,
        }, origin);
      }
      const procedureWriteQueued = () =>
        insertions.some((item) => normalize(item.label).includes("procedimento")) ||
        replacements.some((item) => normalize(item.label).includes("procedimento"));
      const findProcedureHeadingEnd = (content: any[]): number => {
        for (const element of content || []) {
          if (element.paragraph && isProcedureHeading(sectionParagraphText(element))) {
            const endIndex = Number(element.endIndex ??
              element.paragraph.elements?.[element.paragraph.elements.length - 1]?.endIndex ?? 0);
            if (endIndex > 1) return endIndex - 1;
          }
          if (element.table) {
            for (const row of element.table.tableRows || []) {
              for (const cell of row.tableCells || []) {
                const found = findProcedureHeadingEnd(cell.content || []);
                if (found > 1) return found;
              }
            }
          }
        }
        return 0;
      };
      if (procedureField && !procedureWriteQueued()) {
        const headingEnd = findProcedureHeadingEnd(bodyContent);
        if (headingEnd > 1) {
          insertions.push({ index: headingEnd, text: "\n" + procedureValueForFallback, label: "PROCEDIMENTO" });
          filledLabels.push("PROCEDIMENTO");
        } else {
          return response(409, {
            error: "procedure_section_not_found",
            message: "A seção PROCEDIMENTO não foi localizada no template. Nenhum documento final será entregue.",
            procedure_filled: false,
            filled_count: 0,
          }, origin);
        }
      }
      // Explicit {{FIELD}} placeholders outside tables are also supported without reconstructing the document.
      const replaceTokens = (content: any[]) => {
        for (const element of content || []) {
          if (element.paragraph) {
            const text = (element.paragraph.elements || []).map((part: any) => part.textRun?.content || "").join("");
            for (const match of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
              const value = findValue(match[1]);
              if (value) replacements.push({ searchText: match[0], replaceText: value, label: match[1] });
            }
          }
          if (element.table) for (const row of element.table.tableRows || []) for (const cell of row.tableCells || []) replaceTokens(cell.content || []);
        }
      };
      replaceTokens(bodyContent);
      const requests: any[] = [];
      const uniqueInsertions = new Map<number, { index: number; text: string; label: string }>();
      for (const insertion of insertions) {
        const existing = uniqueInsertions.get(insertion.index);
        if (!existing || (insertion.label === "PROCEDIMENTO" && existing.label !== "PROCEDIMENTO")) {
          uniqueInsertions.set(insertion.index, insertion);
        }
      }
      insertions.splice(0, insertions.length, ...uniqueInsertions.values());
      // Inserções com índices são aplicadas primeiro, da maior posição para a menor.
      // As substituições textuais ficam por último porque podem deslocar índices do documento.
      insertions.sort((a, b) => b.index - a.index);
      for (const insertion of insertions) {
        requests.push({ insertText: { location: { index: insertion.index }, text: insertion.text } });
      }
      for (const replacement of replacements) {
        requests.push({ replaceAllText: { containsText: { text: replacement.searchText, matchCase: true }, replaceText: replacement.replaceText } });
        filledLabels.push(replacement.label);
      }
      if (!requests.length) return response(409, { error: "template_fields_not_found", message: "Não encontrei campos vazios ao lado dos rótulos do template. O modelo precisa conter células de preenchimento vazias ou marcadores {{CAMPO}}.", filled_count: 0 }, origin);
      await google(token, "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + ":batchUpdate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requests }),
      });
      const uniqueLabels = [...new Set(filledLabels)];
      let procedureFilled = !procedureField;
      if (procedureField) {
        const verifyDocument = await (await google(token,
          "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + "?includeTabsContent=true"
        )).json();
        const verifyBody = verifyDocument.tabs?.[0]?.documentTab?.body?.content || verifyDocument.body?.content || [];
        const verifiedText = normalize(textOf(verifyBody));
        const expectedText = normalize(procedureValueForFallback).slice(0, 80);
        procedureFilled = expectedText.length >= 20 && verifiedText.includes(expectedText);
        if (!procedureFilled) {
          return response(409, {
            error: "procedure_post_write_verification_failed",
            message: "O Google Docs não confirmou a gravação do conteúdo de PROCEDIMENTO. O documento não será considerado concluído.",
            procedure_filled: false,
            filled_count: uniqueLabels.length,
            filled_labels: uniqueLabels,
          }, origin);
        }
      }
      return response(200, {
        filled_count: uniqueLabels.length,
        filled_labels: uniqueLabels,
        procedure_filled: procedureFilled,
        document_id: id,
      }, origin);
    }
    if (body.action === "inspect_office_template") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_document_id" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,size,trashed")).json();
      if (metadata.mimeType !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || metadata.trashed) return response(415, { error: "template_must_be_an_active_docx" }, origin);
      if (Number(metadata.size || 0) > 15 * 1024 * 1024) return response(413, { error: "docx_template_exceeds_15mb_limit" }, origin);
      const media = new Uint8Array(await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?alt=media")).arrayBuffer());
      const zip = await JSZip.loadAsync(media);
      const xml = await zip.file("word/document.xml")?.async("string");
      if (!xml) return response(415, { error: "invalid_docx_package" }, origin);
      const getElements = (source: string, tag: string) => {
        const matcher = new RegExp("<" + tag + "(?:\\s[^>]*)?>|</" + tag + ">", "g");
        const result: Array<{ start:number; end:number }> = [];
        let depth=0,start=-1;
        for (const match of source.matchAll(matcher)) {
          const token=match[0], pos=match.index ?? 0;
          if(token.startsWith("</")){depth--;if(depth===0)result.push({start,end:pos+token.length});}
          else if(!token.endsWith("/>")){if(depth===0)start=pos;depth++;}
        }
        return result;
      };
      const decodeXml=(value:string)=>value.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,"&");
      const textOf=(source:string)=>([...source.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]).map(match=>decodeXml(match[1])).join("").trim();
      const isBlank=(value:string)=>!value||/^\{\{[^}]+\}\}$/.test(value)||/^\[\[?[^\]]+\]\]?$/.test(value)||/^[_ .-]{3,}$/.test(value)||/^(preencher|informar|inserir|descrever|indicar|digite|exemplo:)\b/i.test(value);
      const tables:any[]=[];
      const slots:any[]=[];
      for(const [tableIndex,table] of getElements(xml,"w:tbl").entries()){
        const tableXml=xml.slice(table.start,table.end);
        const rows=getElements(tableXml,"w:tr").map((row,rowIndex)=>{
          const rowXml=tableXml.slice(row.start,row.end);
          const cells=getElements(rowXml,"w:tc").map((cell,columnIndex)=>({
            column_index:columnIndex,
            text:textOf(rowXml.slice(cell.start,cell.end)),
            blank:isBlank(textOf(rowXml.slice(cell.start,cell.end)))
          }));
          for(let i=0;i<cells.length-1;i++){
            if(cells[i].text&&cells[i+1].blank)slots.push({label:cells[i].text,table_index:tableIndex,row_index:rowIndex,column_index:i+1});
          }
          return {row_index:rowIndex,cells};
        });
        for (let rowIndex=0;rowIndex<rows.length;rowIndex++) {
          const row=rows[rowIndex];
          const previous=rows[rowIndex-1];
          for (const cell of row.cells) {
            const marker=/^\[\[?POPPROCEDIMENTOS\]\]?$/i.test(cell.text);
            const section=row.cells.length===1&&cell.blank&&previous?.cells.length===1&&/^PROCEDIMENTOS?$/i.test(previous.cells[0].text.trim());
            if ((marker||section)&&!slots.some(slot=>slot.table_index===tableIndex&&slot.row_index===rowIndex&&slot.column_index===cell.column_index)) slots.push({label:marker?cell.text:previous.cells[0].text,table_index:tableIndex,row_index:rowIndex,column_index:cell.column_index});
          }
        }
        tables.push({table_index:tableIndex,rows});
      }
      return response(200,{document:{id:metadata.id,name:metadata.name},layout:{tables,fillable_fields:slots},...(body.include_preview===true?{preview_docx:toB64(media)}:{})},origin);
    }
    if (body.action === "fill_office_template") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      const inputFields = Array.isArray(body.fields) ? body.fields.slice(0, 120) : [];
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !name || !/^[A-Za-z0-9_-]{5,200}$/.test(parentId) || !inputFields.length) return response(400, { error: "template_name_destination_and_fields_required" }, origin);
      const source = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,size,trashed")).json();
      if (source.mimeType !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || source.trashed) return response(415, { error: "only_active_docx_templates_are_supported" }, origin);
      if (Number(source.size || 0) > 15 * 1024 * 1024) return response(413, { error: "docx_template_exceeds_15mb_limit" }, origin);
      const destination = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(parentId) + "?fields=id,mimeType,trashed")).json();
      if (destination.mimeType !== "application/vnd.google-apps.folder" || destination.trashed) return response(409, { error: "invalid_docx_output_destination" }, origin);
      const fields = inputFields.map((field: any) => ({
        label: typeof field?.label === "string" ? field.label.trim().slice(0, 160) : "",
        value: typeof field?.value === "string" ? field.value.trim().slice(0, 12000) : "",
      })).filter((field: any) => field.label && field.value);
      const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const fieldMap = new Map(fields.map((field: any) => [normalize(field.label), field.value]));
      const aliases: Record<string, string[]> = {
        "titulo": ["title", "titulo do procedimento", "nome do procedimento", "nome do documento"],
        "numero": ["number", "pop numero", "identificador", "codigo"],
        "objetivo": ["objective", "finalidade"],
        "elaborado por": ["autor", "author", "responsavel pela elaboracao"],
        "autor": ["elaborado por", "responsavel pela elaboracao"],
        "revisado por": ["revisor", "reviewer", "responsavel pela revisao"],
        "revisor": ["revisado por", "responsavel pela revisao"],
        "link": ["link de referencia", "referencia", "url"],
        "data": ["data da reuniao", "meeting date"],
      };
      const findValue = (label: string) => {
        const key = normalize(label);
        if (fieldMap.has(key)) return fieldMap.get(key) || "";
        for (const alias of aliases[key] || []) {
          const value = fieldMap.get(normalize(alias));
          if (value) return value;
        }
        for (const [candidate, value] of fieldMap.entries()) {
          if (candidate && (candidate.includes(key) || key.includes(candidate)) && Math.min(candidate.length, key.length) > 3) return value;
        }
        return "";
      };
      const media = new Uint8Array(await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?alt=media")).arrayBuffer());
      if (!media.byteLength || media.byteLength > 15 * 1024 * 1024) return response(413, { error: "docx_template_exceeds_15mb_limit" }, origin);
      const zip = await JSZip.loadAsync(media);
      const xmlFiles = Object.keys(zip.files).filter((path) =>
        path === "word/document.xml" || /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/.test(path)
      );
      if (!xmlFiles.includes("word/document.xml")) return response(415, { error: "invalid_docx_package_missing_document_xml" }, origin);
      const decodeXml = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
      const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
      const getElements = (xml: string, tag: string) => {
        const matcher = new RegExp("<" + tag + "(?:\\s[^>]*)?>|</" + tag + ">", "g");
        const result: Array<{ start: number; end: number; innerStart: number; innerEnd: number }> = [];
        let depth = 0;
        let start = -1;
        let innerStart = -1;
        for (const match of xml.matchAll(matcher)) {
          const token = match[0];
          const position = match.index ?? 0;
          if (token.startsWith("</")) {
            depth--;
            if (depth === 0) result.push({ start, end: position + token.length, innerStart, innerEnd: position });
          } else if (!token.endsWith("/>")) {
            if (depth === 0) {
              start = position;
              innerStart = position + token.length;
            }
            depth++;
          }
        }
        return result;
      };
      const textOfCell = (xml: string) => [...xml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((match) => decodeXml(match[1])).join("").trim();
      const isPlaceholder = (value: string) => {
        const v = value.trim();
        return !v || /^\{\{[^}]+\}\}$/.test(v) || /^\[\[?[^\]]+\]\]?$/.test(v) ||
          /^[_ .-]{3,}$/.test(v) || /^(preencher|a preencher|inserir|informar|descrever|indicar|especificar|digite|exemplo:)\b/i.test(v);
      };
      const valueRun = (value: string) => {
        const parts = value.split(/\r?\n/);
        return "<w:r><w:t xml:space=\"preserve\">" + escapeXml(parts[0]) + "</w:t>" +
          parts.slice(1).map((part) => "<w:br/><w:t xml:space=\"preserve\">" + escapeXml(part) + "</w:t>").join("") +
          "</w:r>";
      };
      const writeCell = (cellXml: string, value: string) => {
        const paragraphs = getElements(cellXml, "w:p");
        if (!paragraphs.length) return null;
        const p = paragraphs[0];
        let paragraphXml = cellXml.slice(p.start, p.end);
        const firstRun = paragraphXml.match(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/);
        const runProperties = firstRun?.[0].match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/)?.[0] || "";
        const lines = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        const contentRuns = lines.map((line, index) =>
          (index ? "<w:br/>" : "") + "<w:t xml:space=\"preserve\">" + escapeXml(line) + "</w:t>"
        ).join("");
        const replacementRun = "<w:r>" + runProperties + contentRuns + "</w:r>";
        if (firstRun) {
          let first = true;
          paragraphXml = paragraphXml.replace(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g, () => {
            if (first) { first = false; return replacementRun; }
            return "";
          });
        } else {
          paragraphXml = paragraphXml.replace(/<\/w:p>$/, replacementRun + "</w:p>");
        }
        return cellXml.slice(0, p.start) + paragraphXml + cellXml.slice(p.end);
      };
      let totalFilled = 0;
      const filledLabels: string[] = [];
      for (const path of xmlFiles) {
        let xml = await zip.file(path)!.async("string");
        if(id==="1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl"){
          const values=new Map(fields.map((f:any)=>[f.label,f.value]));
          const parse=(key:string)=>{try{const a=JSON.parse(String(values.get(key)||"[]"));return Array.isArray(a)?a:[];}catch{return [];}};
          const materials=parse("Materiais").filter((m:any)=>typeof m?.name==="string"&&m.name.trim());
          const steps=parse("PROCEDIMENTOS").filter((s:any)=>typeof s==="string"&&s.trim());
          if(!steps.length)return response(400,{error:"Preencha as etapas do POP."},origin);
          const marks:Record<string,string>={POPNUMERO:"NÚMERO",POPTITULO:"TÍTULO",POPDATA:"Data",POPLOCAL:"Local",POPSETOR:"Setor",POPRESPONSAVEL:"Responsável",POPVERSÃO:"Versão do arquivo",POPACOESCORRETIVAS:"Ações corretivas",POPAUTOR:"Elaboração",POPPERIODICIDADE:"Periodicidade da revisão"};
          const rowText=(r:string)=>textOfCell(r);
          const replaceTokens=(p:string,lookup:(key:string)=>string)=>{const nodes=[...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)];const strings=nodes.map(m=>decodeXml(m[1]));const full=strings.join("");const matches=[...full.matchAll(/\[(POP[A-ZÀ-ÖØ-Þ0-9]+)\]/gi)].reverse();let out=p;
            for(const match of matches){const start=match.index||0,end=start+match[0].length;let offset=0,inserted=false;const value=lookup(match[1]);out=out.replace(/<w:t\b([^>]*)>([\s\S]*?)<\/w:t>/g,(whole,attrs,raw)=>{const t=decodeXml(raw),a=offset;offset+=t.length;if(offset<=start||a>=end)return whole;const next=t.slice(0,Math.max(0,start-a))+(inserted?"":value)+t.slice(Math.max(0,end-a));inserted=true;return '<w:t'+attrs+'>'+escapeXml(next)+'</w:t>';});totalFilled++;}
            return out;};
          if(path==="word/document.xml"){
            const rows=getElements(xml,"w:tr");const materialRows=rows.filter(r=>/\[POPMATERIAL\d+\]/.test(rowText(xml.slice(r.start,r.end))));const stepRows=rows.filter(r=>/\[POPETAPA\d+\]/.test(rowText(xml.slice(r.start,r.end))));
            if(!materialRows.length||!stepRows.length)return response(409,{error:"Estrutura do novo POP não identificada."},origin);
            const rowTemplate=xml.slice(materialRows[0].start,materialRows[0].end),stepTemplate=xml.slice(stepRows[0].start,stepRows[0].end);
            const count=Math.max(1,Math.ceil(materials.length/2));
            let materialXml="";for(let i=0;i<count;i++){materialXml+=replaceTokens(rowTemplate,key=>{const right=/05$/.test(key),m=materials[i+(right?count:0)];return String(key.includes("QTD")?m?.quantity||"":m?.name||"");});}
            let stepXml="";for(let i=0;i<steps.length;i++){const row=stepTemplate.replace(/(<w:t\b[^>]*>)1\s*-\s*/g,"$1"+(i+1)+" - ");stepXml+=replaceTokens(row,()=>String(steps[i]));}
            const edits=[{start:materialRows[0].start,end:materialRows[materialRows.length-1].end,value:materialXml},{start:stepRows[0].start,end:stepRows[stepRows.length-1].end,value:stepXml}].sort((a,b)=>b.start-a.start);
            for(const e of edits)xml=xml.slice(0,e.start)+e.value+xml.slice(e.end);
          }
          for(const p of getElements(xml,"w:p").reverse()){const old=xml.slice(p.start,p.end);const next=replaceTokens(old,key=>String(values.get(marks[key])||"[INFORMAR]"));xml=xml.slice(0,p.start)+next+xml.slice(p.end);}
          zip.file(path,xml);filledLabels.push("PROCEDIMENTOS");continue;
        }
        const rows = getElements(xml, "w:tr").sort((a, b) => b.start - a.start);
        for (const row of rows) {
          let rowXml = xml.slice(row.start, row.end);
          const cells = getElements(rowXml, "w:tc");
          for (let i = 0; i < cells.length - 1; i++) {
            const currentCells = getElements(rowXml, "w:tc");
            const left = currentCells[i];
            const right = currentCells[i + 1];
            const label = textOfCell(rowXml.slice(left.start, left.end));
            const targetXml = rowXml.slice(right.start, right.end);
            const currentValue = textOfCell(targetXml);
            if (!label || !isPlaceholder(currentValue)) continue;
            const value = findValue(label);
            if (!value) continue;
            const updatedCell = writeCell(targetXml, value);
            if (!updatedCell) continue;
            rowXml = rowXml.slice(0, right.start) + updatedCell + rowXml.slice(right.end);
            totalFilled++;
            filledLabels.push(label);
            i++;
          }
          xml = xml.slice(0, row.start) + rowXml + xml.slice(row.end);
        }
        // Também preenche áreas em que o rótulo ocupa uma linha e o espaço de conteúdo fica na linha seguinte.
        // Só escreve quando a linha seguinte tem exatamente uma célula vazia, evitando sobrescrever outros campos.
        const tablesForSections = getElements(xml, "w:tbl").sort((a, b) => b.start - a.start);
        for (const table of tablesForSections) {
          let tableXml = xml.slice(table.start, table.end);
          const sectionRows = getElements(tableXml, "w:tr");
          for (let rowIndex = sectionRows.length - 2; rowIndex >= 0; rowIndex--) {
            const currentRow = sectionRows[rowIndex];
            const nextRow = getElements(tableXml, "w:tr")[rowIndex + 1];
            if (!nextRow) continue;
            const currentRowXml = tableXml.slice(currentRow.start, currentRow.end);
            const currentCells = getElements(currentRowXml, "w:tc");
            const sectionLabel = currentCells.map((cell) => textOfCell(currentRowXml.slice(cell.start, cell.end))).find((label) =>
              /^(?:pop ?)?(?:procedimentos?|passo a passo|etapas|execucao|metodo operacional)$/.test(normalize(label))
            );
            if (!sectionLabel) continue;
            const value = findValue(sectionLabel);
            if (!value) continue;
            const nextRowXml = tableXml.slice(nextRow.start, nextRow.end);
            const nextCells = getElements(nextRowXml, "w:tc");
            const blankCells = nextCells.filter((cell) => isPlaceholder(textOfCell(nextRowXml.slice(cell.start, cell.end))));
            if (blankCells.length !== 1) continue;
            const targetCell = blankCells[0];
            const updatedCell = writeCell(nextRowXml.slice(targetCell.start, targetCell.end), value);
            if (!updatedCell) continue;
            const updatedRow = nextRowXml.slice(0, targetCell.start) + updatedCell + nextRowXml.slice(targetCell.end);
            tableXml = tableXml.slice(0, nextRow.start) + updatedRow + tableXml.slice(nextRow.end);
            totalFilled++;
            filledLabels.push(sectionLabel);
          }
          xml = xml.slice(0, table.start) + tableXml + xml.slice(table.end);
        }
        for (const cell of getElements(xml,"w:tc").sort((a,b)=>b.start-a.start)) {
          const cellXml=xml.slice(cell.start,cell.end);
          const label=textOfCell(cellXml);
          if (!/^\[\[?POPPROCEDIMENTOS\]\]?$/i.test(label)) continue;
          const value=findValue(label);
          if (!value) continue;
          const updated=writeCell(cellXml,value);
          if (!updated) continue;
          xml=xml.slice(0,cell.start)+updated+xml.slice(cell.end);
          totalFilled++; filledLabels.push(label);
        }
        zip.file(path, xml);
        xml = xml.replace(/<w:t\b([^>]*)>([\s\S]*?)<\/w:t>/g, (full, attrs, rawText) => {
          const decoded = decodeXml(rawText);
          const next = decoded.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (token, label) => {
            const value = findValue(label);
            if (!value) return token;
            totalFilled++;
            filledLabels.push(label);
            return value;
          });
          return "<w:t" + attrs + ">" + escapeXml(next) + "</w:t>";
        });
        zip.file(path, xml);
      }
      if (!totalFilled) return response(409, { error: "template_fields_not_found", message: "Não encontrei células de preenchimento com rótulos correspondentes no Word. O arquivo original foi preservado.", filled_count: 0 }, origin);
      if (fields.some(field=>/^(?:pop ?)?procedimentos?$/.test(normalize(field.label)))&&!filledLabels.some(label=>/^(?:pop ?)?procedimentos?$/.test(normalize(label)))) return response(409,{error:"procedure_field_not_filled",message:"Não foi possível preencher a célula PROCEDIMENTOS. Nenhum arquivo incompleto foi salvo."},origin);
      const outputBytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
      const outputName = name.toLowerCase().endsWith(".docx") ? name : name + ".docx";
      const boundary = "TeamCeleris_" + crypto.randomUUID().replaceAll("-", "");
      const encoder = new TextEncoder();
      const metadataPart = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({ name: outputName, mimeType: source.mimeType, parents: [parentId] }) + "\r\n--" + boundary +
        "\r\nContent-Type: " + source.mimeType + "\r\n\r\n";
      const ending = "\r\n--" + boundary + "--";
      const metadataBytes = encoder.encode(metadataPart);
      const endBytes = encoder.encode(ending);
      const uploadBody = new Uint8Array(metadataBytes.length + outputBytes.length + endBytes.length);
      uploadBody.set(metadataBytes, 0);
      uploadBody.set(outputBytes, metadataBytes.length);
      uploadBody.set(endBytes, metadataBytes.length + outputBytes.length);
      const created = await (await google(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,parents", {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body: uploadBody,
      })).json();
      return response(200, { file: created, filled_count: totalFilled, filled_labels: [...new Set(filledLabels)], template_preserved: true }, origin);
    }
    if (body.action === "import_office_template") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !name || !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "file_name_and_destination_required" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,size")).json();
      const targetMime = metadata.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ? "application/vnd.google-apps.document"
        : metadata.mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          ? "application/vnd.google-apps.presentation"
          : "";
      if (!targetMime) return response(415, { error: "only_docx_and_pptx_templates_can_be_imported" }, origin);
      const destination = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(parentId) + "?fields=id,mimeType,trashed")).json();
      if (destination.mimeType !== "application/vnd.google-apps.folder" || destination.trashed) return response(409, { error: "invalid_office_import_destination" }, origin);
      if (Number(metadata.size || 0) > 10 * 1024 * 1024) return response(413, { error: "office_template_exceeds_10mb_limit" }, origin);
      const mediaResponse = await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?alt=media");
      const media = new Uint8Array(await mediaResponse.arrayBuffer());
      if (!media.byteLength || media.byteLength > 10 * 1024 * 1024) return response(413, { error: "office_template_exceeds_10mb_limit" }, origin);
      const boundary = "TeamCeleris_" + crypto.randomUUID().replaceAll("-", "");
      const encoder = new TextEncoder();
      const metadataPart = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({ name, mimeType: targetMime, parents: [parentId] }) + "\r\n--" + boundary +
        "\r\nContent-Type: " + metadata.mimeType + "\r\n\r\n";
      const ending = "\r\n--" + boundary + "--";
      const headBytes = encoder.encode(metadataPart);
      const endBytes = encoder.encode(ending);
      const uploadBody = new Uint8Array(headBytes.length + media.length + endBytes.length);
      uploadBody.set(headBytes, 0);
      uploadBody.set(media, headBytes.length);
      uploadBody.set(endBytes, headBytes.length + media.length);
      const created = await (await google(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,parents", {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body: uploadBody,
      })).json();
      return response(200, { file: created, converted_from: metadata.mimeType }, origin);
    }
    if (body.action === "export_workspace_file") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      const officeMime = typeof body.office_mime_type === "string" ? body.office_mime_type : "";
      const exportTypes: Record<string, { workspace: string; extension: string }> = {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { workspace: "application/vnd.google-apps.document", extension: ".docx" },
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": { workspace: "application/vnd.google-apps.presentation", extension: ".pptx" },
      };
      const config = exportTypes[officeMime];
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !name || !/^[A-Za-z0-9_-]{5,200}$/.test(parentId) || !config) return response(400, { error: "invalid_office_export_request" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType")).json();
      if (metadata.mimeType !== config.workspace) return response(415, { error: "workspace_file_type_does_not_match_export" }, origin);
      const destination = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(parentId) + "?fields=id,mimeType,trashed")).json();
      if (destination.mimeType !== "application/vnd.google-apps.folder" || destination.trashed) return response(409, { error: "invalid_office_export_destination" }, origin);
      const exported = await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "/export?mimeType=" + encodeURIComponent(officeMime));
      const media = new Uint8Array(await exported.arrayBuffer());
      if (!media.byteLength || media.byteLength > 25 * 1024 * 1024) return response(413, { error: "exported_office_file_too_large" }, origin);
      const boundary = "TeamCeleris_" + crypto.randomUUID().replaceAll("-", "");
      const encoder = new TextEncoder();
      const safeName = name.toLowerCase().endsWith(config.extension) ? name : name + config.extension;
      const metadataPart = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({ name: safeName, mimeType: officeMime, parents: [parentId] }) + "\r\n--" + boundary +
        "\r\nContent-Type: " + officeMime + "\r\n\r\n";
      const ending = "\r\n--" + boundary + "--";
      const headBytes = encoder.encode(metadataPart);
      const endBytes = encoder.encode(ending);
      const uploadBody = new Uint8Array(headBytes.length + media.length + endBytes.length);
      uploadBody.set(headBytes, 0);
      uploadBody.set(media, headBytes.length);
      uploadBody.set(endBytes, headBytes.length + media.length);
      const created = await (await google(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,parents", {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body: uploadBody,
      })).json();
      return response(200, { file: created }, origin);
    }
    if (body.action === "append_presentation_slides") {
      const id = typeof body.presentation_id === "string" ? body.presentation_id : "";
      const slides = Array.isArray(body.slides) ? body.slides.slice(0, 15) : [];
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || slides.length < 3) return response(400, { error: "invalid_presentation_or_slides" }, origin);
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,webViewLink")).json();
      if (metadata.mimeType !== "application/vnd.google-apps.presentation") return response(415, { error: "only_google_presentations_can_receive_slides" }, origin);
      const requests: Array<Record<string, unknown>> = [];
      for (const raw of slides) {
        const title = typeof raw?.title === "string" ? raw.title.trim().slice(0, 180) : "";
        const bodyText = typeof raw?.body === "string" ? raw.body.trim().slice(0, 4000) : "";
        if (!title && !bodyText) continue;
        const unique = crypto.randomUUID().replaceAll("-", "");
        const pageId = "celeris_slide_" + unique.slice(0, 18);
        const titleId = "celeris_title_" + unique.slice(0, 18);
        const bodyId = "celeris_body_" + unique.slice(0, 18);
        requests.push({
          createSlide: {
            objectId: pageId,
            slideLayoutReference: { predefinedLayout: "TITLE_AND_BODY" },
            placeholderIdMappings: [
              { layoutPlaceholder: { type: "TITLE", index: 0 }, objectId: titleId },
              { layoutPlaceholder: { type: "BODY", index: 0 }, objectId: bodyId },
            ],
          },
        });
        if (title) requests.push({ insertText: { objectId: titleId, text: title } });
        if (bodyText) requests.push({ insertText: { objectId: bodyId, text: bodyText } });
      }
      if (!requests.length) return response(400, { error: "presentation_has_no_nonempty_slides" }, origin);
      await google(token, "https://slides.googleapis.com/v1/presentations/" + encodeURIComponent(id) + ":batchUpdate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requests }),
      });
      return response(200, { file: { id, name: metadata.name, mimeType: metadata.mimeType, webViewLink: "https://docs.google.com/presentation/d/" + id + "/edit" }, slides_added: requests.filter((request) => "createSlide" in request).length }, origin);
    }
    if (body.action === "list_folders") {
      const search = typeof body.search === "string" ? body.search.trim().slice(0, 100) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      const clauses = ["mimeType = 'application/vnd.google-apps.folder'", "trashed = false"];
      if (parentId) {
        if (parentId !== "root" && !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "invalid_parent_folder_id" }, origin);
        clauses.push("'" + parentId.replaceAll("'", "\\'") + "' in parents");
      }
      if (search) clauses.push("name contains '" + search.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'");
      const params = new URLSearchParams({ q: clauses.join(" and "), pageSize: "100", orderBy: "name", fields: "files(id,name,mimeType,modifiedTime,webViewLink,parents),nextPageToken", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
      const result = await google(token, "https://www.googleapis.com/drive/v3/files?" + params);
      return response(200, await result.json(), origin);
    }
    if (body.action === "start_scan") {
      const folderId = typeof body.folder_id === "string" ? body.folder_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(folderId)) return response(400, { error: "invalid_folder_id" }, origin);
      const folder = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(folderId) + "?fields=id,name,mimeType,webViewLink")).json();
      if (folder.mimeType !== "application/vnd.google-apps.folder") return response(400, { error: "selected_item_is_not_a_folder" }, origin);
      const { data: scan, error: scanError } = await admin.from("solmaria_drive_scans").insert({ root_folder_id: folder.id, root_folder_name: folder.name, created_by: user.id, status: "queued" }).select("*").single();
      if (scanError || !scan) throw new Error("drive_scan_create_failed");
      const { error: queueError } = await admin.from("solmaria_drive_scan_queue").insert({ scan_id: scan.id, folder_id: folder.id, folder_name: folder.name, folder_path: [folder.name], state: "pending" });
      if (queueError) { await admin.from("solmaria_drive_scans").delete().eq("id", scan.id); throw new Error("drive_scan_queue_create_failed"); }
      return response(200, { scan }, origin);
    }
    if (["scan_status", "scan_files", "scan_step", "read_scan_file", "save_scan_file_content", "save_scan_analysis", "list_actions", "propose_actions", "execute_action", "reject_action"].includes(String(body.action))) {
      const scanId = typeof body.scan_id === "string" ? body.scan_id : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scanId)) return response(400, { error: "invalid_scan_id" }, origin);
      const { data: scan, error: scanError } = await admin.from("solmaria_drive_scans").select("*").eq("id", scanId).maybeSingle();
      if (scanError || !scan) return response(404, { error: "drive_scan_not_found" }, origin);
      if (scan.created_by !== user.id && !isAdmin) return response(403, { error: "drive_scan_forbidden" }, origin);
      if (body.action === "scan_status") {
        const { count: pending } = await admin.from("solmaria_drive_scan_queue").select("id", { count: "exact", head: true }).eq("scan_id", scanId).in("state", ["pending", "processing"]);
        return response(200, { scan, pending_folders: pending || 0 }, origin);
      }

      if (body.action === "read_scan_file") {
        const fileId = typeof body.file_id === "string" ? body.file_id : "";
        if (!/^[A-Za-z0-9_-]{5,200}$/.test(fileId)) return response(400, { error: "invalid_file_id" }, origin);
        const { data: indexed, error: indexedError } = await admin.from("solmaria_drive_scan_files").select("file_id,name,mime_type,metadata").eq("scan_id", scanId).eq("file_id", fileId).maybeSingle();
        if (indexedError || !indexed) return response(404, { error: "indexed_drive_file_not_found" }, origin);
        let url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media";
        let contentType = indexed.mime_type || "application/octet-stream";
        if (contentType === "application/vnd.google-apps.document") { url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "/export?mimeType=text%2Fplain"; contentType = "text/plain"; }
        else if (contentType === "application/vnd.google-apps.spreadsheet") { url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "/export?mimeType=text%2Fcsv"; contentType = "text/csv"; }
        else if (contentType === "application/vnd.google-apps.presentation") { url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "/export?mimeType=application%2Fpdf"; contentType = "application/pdf"; }
        const downloaded = await google(token, url);
        const length = Number(downloaded.headers.get("content-length") || 0);
        if (length > 10 * 1024 * 1024) return response(413, { error: "drive_file_exceeds_10mb_processing_limit", file_id: fileId }, origin);
        const bytes = await downloaded.arrayBuffer();
        if (bytes.byteLength > 10 * 1024 * 1024) return response(413, { error: "drive_file_exceeds_10mb_processing_limit", file_id: fileId }, origin);
        return new Response(bytes, { status: 200, headers: {
          "Content-Type": contentType, "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
          "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Expose-Headers": "X-File-Name, X-Source-Mime-Type",
          "X-File-Name": encodeURIComponent(indexed.name), "X-Source-Mime-Type": contentType, "Vary": "Origin",
        }});
      }
      if (body.action === "save_scan_file_content") {
        const fileId = typeof body.file_id === "string" ? body.file_id : "";
        const extracted = typeof body.extracted_text === "string" ? body.extracted_text.slice(0, 100000) : "";
        const processingStatus = body.processing_status === "failed" ? "failed" : "completed";
        if (!/^[A-Za-z0-9_-]{5,200}$/.test(fileId)) return response(400, { error: "invalid_file_id" }, origin);
        const { data: saved, error: saveError } = await admin.from("solmaria_drive_scan_files").update({
          extracted_text: extracted, processing_status: processingStatus,
          processing_error: typeof body.processing_error === "string" ? body.processing_error.slice(0, 1000) : null,
          processed_at: new Date().toISOString(),
        }).eq("scan_id", scanId).eq("file_id", fileId).select("file_id,processing_status").maybeSingle();
        if (saveError || !saved) throw new Error("drive_file_content_save_failed");
        return response(200, { saved }, origin);
      }
      if (body.action === "save_scan_analysis") {
        const analysis = typeof body.analysis_markdown === "string" ? body.analysis_markdown.slice(0, 100000) : "";
        if (!analysis) return response(400, { error: "analysis_required" }, origin);
        const { error: saveError } = await admin.from("solmaria_drive_scans").update({ analysis_markdown: analysis, analyzed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", scanId);
        if (saveError) throw new Error("drive_scan_analysis_save_failed");
        return response(200, { saved: true }, origin);
      }
      if (body.action === "list_actions") {
        const { data, error } = await admin.from("solmaria_drive_actions").select("id,action_type,title,description,payload,status,result,error_message,created_at,executed_at").eq("scan_id", scanId).order("created_at");
        if (error) throw new Error("drive_actions_read_failed");
        return response(200, { actions: data || [] }, origin);
      }
      if (body.action === "propose_actions") {
        const proposed = Array.isArray(body.actions) ? body.actions.slice(0, 20) as Record<string, unknown>[] : [];
        const { data: files } = await admin.from("solmaria_drive_scan_files").select("file_id").eq("scan_id", scanId);
        const fileIds = new Set((files || []).map((x: any) => x.file_id));
        const { data: folders } = await admin.from("solmaria_drive_scan_queue").select("folder_id").eq("scan_id", scanId);
        const folderIds = new Set((folders || []).map((x: any) => x.folder_id));
        const rows: Record<string, unknown>[] = [];
        for (const item of proposed) {
          const type = String(item.action_type || "");
          const title = typeof item.title === "string" ? item.title.trim().slice(0, 180) : "";
          const description = typeof item.description === "string" ? item.description.trim().slice(0, 1000) : "";
          const raw = item.payload && typeof item.payload === "object" ? item.payload as Record<string, unknown> : {};
          if (!title || !["create_folder", "create_doc", "copy_file", "rename_file", "move_file"].includes(type)) continue;
          const payload: Record<string, unknown> = {};
          if (type === "create_folder" || type === "create_doc") {
            const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 180) : "";
            const parent = typeof raw.parent_folder_id === "string" ? raw.parent_folder_id : scan.root_folder_id;
            if (!name || !folderIds.has(parent)) continue;
            payload.name = name; payload.parent_folder_id = parent;
            if (type === "create_doc") {
              const content = typeof raw.content === "string" ? raw.content.slice(0, 30000) : "";
              if (!content) continue;
              payload.content = content;
            }
          } else {
            const fileId = typeof raw.file_id === "string" ? raw.file_id : "";
            if (!fileIds.has(fileId)) continue;
            payload.file_id = fileId;
            if (type === "copy_file") {
              const parent = typeof raw.parent_folder_id === "string" ? raw.parent_folder_id : scan.root_folder_id;
              if (!folderIds.has(parent)) continue;
              payload.parent_folder_id = parent;
              if (typeof raw.name === "string") payload.name = raw.name.trim().slice(0, 180);
            } else if (type === "rename_file") {
              const name = typeof raw.new_name === "string" ? raw.new_name.trim().slice(0, 180) : "";
              if (!name) continue;
              payload.new_name = name;
            } else {
              const target = typeof raw.target_folder_id === "string" ? raw.target_folder_id : "";
              if (!folderIds.has(target)) continue;
              payload.target_folder_id = target;
            }
          }
          rows.push({ scan_id: scanId, proposed_by: user.id, action_type: type, title, description, payload, status: "pending" });
        }
        if (!rows.length) return response(400, { error: "no_valid_actions" }, origin);
        const { data, error } = await admin.from("solmaria_drive_actions").insert(rows).select("id,action_type,title,description,payload,status,created_at");
        if (error) throw new Error("drive_actions_create_failed");
        return response(200, { actions: data || [] }, origin);
      }
      if (body.action === "reject_action") {
        const actionId = typeof body.action_id === "string" ? body.action_id : "";
        const { data, error } = await admin.from("solmaria_drive_actions").update({ status: "rejected", updated_at: new Date().toISOString() }).eq("id", actionId).eq("scan_id", scanId).eq("status", "pending").select("id,status").maybeSingle();
        if (error || !data) return response(409, { error: "action_not_pending" }, origin);
        return response(200, { action: data }, origin);
      }
      if (body.action === "execute_action") {
        const actionId = typeof body.action_id === "string" ? body.action_id : "";
        if (body.confirmed !== true || !/^[0-9a-f-]{36}$/i.test(actionId)) return response(400, { error: "explicit_confirmation_required" }, origin);
        const { data: pending } = await admin.from("solmaria_drive_actions").select("*").eq("id", actionId).eq("scan_id", scanId).eq("status", "pending").maybeSingle();
        if (!pending) return response(409, { error: "action_not_pending" }, origin);
        const { data: action } = await admin.from("solmaria_drive_actions").update({ status: "executing", approved_by: user.id, approved_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", actionId).eq("status", "pending").select("*").maybeSingle();
        if (!action) return response(409, { error: "action_already_claimed" }, origin);
        const p = action.payload as Record<string, unknown>;
        try {
          let result: Record<string, unknown>;
          const parent = String(p.parent_folder_id || scan.root_folder_id);
          if (action.action_type === "create_folder") {
            result = await (await google(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: p.name, mimeType: "application/vnd.google-apps.folder", parents: [parent] }) })).json();
          } else if (action.action_type === "create_doc") {
            result = await (await google(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: p.name, mimeType: "application/vnd.google-apps.document", parents: [parent] }) })).json();
            await google(token, "https://docs.googleapis.com/v1/documents/" + result.id + ":batchUpdate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text: String(p.content || "") } }] }) });
          } else if (action.action_type === "copy_file") {
            result = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(String(p.file_id)) + "/copy?fields=id,name,mimeType,webViewLink", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(p.name ? { name: p.name } : {}), parents: [parent] }) })).json();
          } else if (action.action_type === "rename_file") {
            result = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(String(p.file_id)) + "?fields=id,name,mimeType,webViewLink", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: p.new_name }) })).json();
          } else if (action.action_type === "move_file") {
            const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(String(p.file_id)) + "?fields=id,parents")).json();
            const params = new URLSearchParams({ addParents: String(p.target_folder_id), removeParents: (meta.parents || []).join(","), fields: "id,name,mimeType,webViewLink,parents" });
            result = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(String(p.file_id)) + "?" + params, { method: "PATCH" })).json();
          } else throw new Error("unsupported_drive_action");
          const { data: done, error } = await admin.from("solmaria_drive_actions").update({ status: "executed", result, executed_at: new Date().toISOString(), updated_at: new Date().toISOString(), error_message: null }).eq("id", actionId).select("id,status,result,executed_at").single();
          if (error) throw new Error("drive_action_audit_update_failed");
          return response(200, { action: done }, origin);
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "drive_action_failed";
          await admin.from("solmaria_drive_actions").update({ status: "failed", error_message: message.slice(0, 1000), updated_at: new Date().toISOString() }).eq("id", actionId);
          throw cause;
        }
      }

      if (body.action === "scan_files") {
        const offset = Math.max(0, Math.min(1000000, Number(body.offset) || 0));
        const pageLimit = Math.max(1, Math.min(100, Number(body.limit) || 100));
        const { data: indexed, error: filesError, count } = await admin.from("solmaria_drive_scan_files").select("file_id,name,mime_type,parent_id,folder_path,modified_time,size_bytes,web_view_link,md5_checksum,metadata,extracted_text,processing_status,processing_error,processed_at", { count: "exact" }).eq("scan_id", scanId).order("name").range(offset, offset + pageLimit - 1);
        if (filesError) throw new Error("drive_scan_files_read_failed");
        return response(200, { files: indexed || [], total: count || 0, offset }, origin);
      }
      if (scan.status === "completed") return response(200, { scan, done: true }, origin);
      await admin.from("solmaria_drive_scans").update({ status: "running", started_at: scan.started_at || new Date().toISOString(), error_message: null, updated_at: new Date().toISOString() }).eq("id", scanId);
      const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      await admin.from("solmaria_drive_scan_queue").update({ state: "pending", claimed_at: null, updated_at: new Date().toISOString() }).eq("scan_id", scanId).eq("state", "processing").lt("claimed_at", staleBefore);
      const { data: queue, error: queueReadError } = await admin.from("solmaria_drive_scan_queue").select("*").eq("scan_id", scanId).eq("state", "pending").order("created_at").limit(1);
      if (queueReadError) throw new Error("drive_scan_queue_read_failed");
      if (!queue?.length) {
        const { count: remaining } = await admin.from("solmaria_drive_scan_queue").select("id", { count: "exact", head: true }).eq("scan_id", scanId).in("state", ["pending", "processing"]);
        if (!remaining) {
          const { data: finished } = await admin.from("solmaria_drive_scans").update({ status: "completed", completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", scanId).select("*").single();
          return response(200, { scan: finished || scan, done: true }, origin);
        }
        return response(200, { scan, done: false, waiting: true }, origin);
      }
      const task = queue[0];
      await admin.from("solmaria_drive_scan_queue").update({ state: "processing", claimed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", task.id);
      try {
        const params = new URLSearchParams({ q: "'" + task.folder_id.replaceAll("'", "\\'") + "' in parents and trashed = false", pageSize: "1000", orderBy: "name", fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,parents,size,md5Checksum,description,shortcutDetails)", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
        if (task.page_token) params.set("pageToken", task.page_token);
        const page = await (await google(token, "https://www.googleapis.com/drive/v3/files?" + params)).json();
        const entries = Array.isArray(page.files) ? page.files : [];
        const subfolders = entries.filter((item: any) => item.mimeType === "application/vnd.google-apps.folder");
        const regularFiles = entries.filter((item: any) => item.mimeType !== "application/vnd.google-apps.folder");
        if (subfolders.length) {
          const { data: addedFolders, error: addFoldersError } = await admin.from("solmaria_drive_scan_queue").upsert(subfolders.map((item: any) => ({ scan_id: scanId, folder_id: item.id, folder_name: item.name, folder_path: [...(task.folder_path || []), item.name], state: "pending" })), { onConflict: "scan_id,folder_id", ignoreDuplicates: true }).select("id");
          if (addFoldersError) throw new Error("drive_scan_subfolder_queue_failed");
          if (addedFolders?.length) await admin.from("solmaria_drive_scans").update({ total_folders: scan.total_folders + addedFolders.length, updated_at: new Date().toISOString() }).eq("id", scanId);
        }
        if (regularFiles.length) {
          const rows = regularFiles.map((item: any) => ({ scan_id: scanId, file_id: item.id, name: item.name, mime_type: item.mimeType || "application/octet-stream", parent_id: task.folder_id, folder_path: task.folder_path || [], modified_time: item.modifiedTime || null, size_bytes: item.size ? Number(item.size) : null, web_view_link: item.webViewLink || null, md5_checksum: item.md5Checksum || null, metadata: item }));
          const { data: inserted, error: insertError } = await admin.from("solmaria_drive_scan_files").upsert(rows, { onConflict: "scan_id,file_id", ignoreDuplicates: true }).select("id");
          if (insertError) throw new Error("drive_scan_file_index_failed");
          if (inserted?.length) await admin.from("solmaria_drive_scans").update({ total_files: scan.total_files + inserted.length, updated_at: new Date().toISOString() }).eq("id", scanId);
        }
        if (page.nextPageToken) await admin.from("solmaria_drive_scan_queue").update({ page_token: page.nextPageToken, state: "pending", claimed_at: null, updated_at: new Date().toISOString() }).eq("id", task.id);
        else {
          await admin.from("solmaria_drive_scan_queue").update({ state: "done", claimed_at: null, updated_at: new Date().toISOString() }).eq("id", task.id);
          await admin.from("solmaria_drive_scans").update({ processed_folders: scan.processed_folders + 1, updated_at: new Date().toISOString() }).eq("id", scanId);
        }
        const { count: remaining } = await admin.from("solmaria_drive_scan_queue").select("id", { count: "exact", head: true }).eq("scan_id", scanId).in("state", ["pending", "processing"]);
        const { data: fresh } = await admin.from("solmaria_drive_scans").select("*").eq("id", scanId).single();
        let updatedScan = fresh || scan;
        if (!remaining) {
          const { data: finished } = await admin.from("solmaria_drive_scans").update({ status: "completed", completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", scanId).select("*").single();
          updatedScan = finished || updatedScan;
        }
        return response(200, { scan: updatedScan, done: !remaining, page_files: regularFiles.length, page_folders: subfolders.length }, origin);
      } catch (scanError) {
        const reason = scanError instanceof Error ? scanError.message : "drive_scan_step_failed";
        await admin.from("solmaria_drive_scan_queue").update({ state: "pending", claimed_at: null, updated_at: new Date().toISOString() }).eq("id", task.id);
        await admin.from("solmaria_drive_scans").update({ status: "failed", error_message: reason, updated_at: new Date().toISOString() }).eq("id", scanId);
        throw scanError;
      }
    }

    if (body.action === "list_files") {
      const search = typeof body.search === "string" ? body.search.trim().slice(0, 100) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      const clauses = ["trashed = false"];
      if (parentId) {
        if (parentId !== "root" && !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "invalid_parent_folder_id" }, origin);
        clauses.push("'" + parentId.replaceAll("'", "\\'") + "' in parents");
      }
      if (search) clauses.push("name contains '" + search.replaceAll("\\\\", "\\\\\\\\").replaceAll("'", "\\\\'") + "'");
      const params = new URLSearchParams({ q: clauses.join(" and "), pageSize: "100", orderBy: "modifiedTime desc", fields: "files(id,name,mimeType,modifiedTime,webViewLink,parents,size),nextPageToken", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
      const result = await google(token, "https://www.googleapis.com/drive/v3/files?" + params);
      return response(200, await result.json(), origin);
    }
    if (body.action === "read_file_ai") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_file_id" }, origin);
      const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,webViewLink,size")).json();
      let url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?alt=media";
      let mimeType = meta.mimeType || "application/octet-stream";
      if (mimeType === "application/vnd.google-apps.document") { const visual = id === "1_b30kaJB3kkXOM3ZyF5iM6djs4Wmb9Q1" && body.visual_reference === true; mimeType = visual ? "application/pdf" : "text/plain"; url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "/export?mimeType=" + encodeURIComponent(mimeType); }
      else if (mimeType === "application/vnd.google-apps.spreadsheet") { url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "/export?mimeType=text%2Fcsv"; mimeType = "text/csv"; }
      else if (["application/vnd.google-apps.presentation", "application/vnd.google-apps.drawing"].includes(mimeType)) { url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "/export?mimeType=application%2Fpdf"; mimeType = "application/pdf"; }
      else if (mimeType.startsWith("application/vnd.google-apps.")) return response(415, { error: "google_workspace_format_not_supported_for_ai", file: meta }, origin);
      const downloaded = await google(token, url);
      const declaredSize = Number(downloaded.headers.get("content-length") || meta.size || 0);
      if (declaredSize > 10 * 1024 * 1024) return response(413, { error: "drive_file_exceeds_10mb_ai_limit", file: meta }, origin);
      // Stream the fixed institutional visual reference to the authenticated
      // server caller. Keep JSON/base64 compatibility for existing clients.
      if (id === "1_b30kaJB3kkXOM3ZyF5iM6djs4Wmb9Q1" && body.visual_reference === true && body.binary_response === true) {
        if (!isAdmin) return response(403, { error: "admin_required_for_visual_reference" }, origin);
        if (!downloaded.body) return response(502, { error: "drive_file_empty" }, origin);
        let received = 0;
        const bounded = downloaded.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > 10 * 1024 * 1024) {
              controller.error(new Error("drive_file_exceeds_10mb_ai_limit"));
              return;
            }
            controller.enqueue(chunk);
          },
        }));
        return new Response(bounded, {
          status: 200,
          headers: { "Content-Type": mimeType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        });
      }
      const bytes = new Uint8Array(await downloaded.arrayBuffer());
      if (bytes.byteLength > 10 * 1024 * 1024) return response(413, { error: "drive_file_exceeds_10mb_ai_limit", file: meta }, origin);
      return response(200, { file: meta, mime_type: mimeType, content_base64: toB64(bytes) }, origin);
    }
    if (body.action === "read_file") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_file_id" }, origin);
      const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,webViewLink")).json();
      let url = "";
      if (meta.mimeType === "application/vnd.google-apps.document") url = "https://www.googleapis.com/drive/v3/files/" + id + "/export?mimeType=text%2Fplain";
      else if (meta.mimeType === "application/vnd.google-apps.spreadsheet") url = "https://www.googleapis.com/drive/v3/files/" + id + "/export?mimeType=text%2Fcsv";
      else if (["text/plain", "text/csv", "text/markdown"].includes(meta.mimeType)) url = "https://www.googleapis.com/drive/v3/files/" + id + "?alt=media";
      else return response(200, { file: meta, content: "", preview_supported: false, preview_message: "A pré-visualização textual não está disponível para este formato. Abra o original no Google Drive ou peça à SolMarIA para analisá-lo." }, origin);
      const content = await (await google(token, url)).text();
      if (content.length > 1000000) return response(413, { error: "file_too_large_for_preview" }, origin);
      return response(200, { file: meta, content, preview_supported: true }, origin);
    }
    if (body.action === "create_folder") {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      if (!name || !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "folder_name_and_parent_required" }, origin);
      const folder = await (await google(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink,parents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }) })).json();
      return response(200, { file: folder }, origin);
    }
    if (body.action === "rename_file") {
      const id = typeof body.file_id === "string" ? body.file_id : ""; const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !name) return response(400, { error: "file_id_and_name_required" }, origin);
      const file = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType,webViewLink,parents", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) })).json(); return response(200, { file }, origin);
    }
    if (body.action === "trash_file") {
      const id = typeof body.file_id === "string" ? body.file_id : ""; if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) return response(400, { error: "invalid_file_id" }, origin);
      const file = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,trashed", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) })).json(); return response(200, { file, trashed: true }, origin);
    }
    if (body.action === "move_file") {
      const id = typeof body.file_id === "string" ? body.file_id : "", target = typeof body.target_folder_id === "string" ? body.target_folder_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !/^[A-Za-z0-9_-]{5,200}$/.test(target)) return response(400, { error: "file_and_target_folder_required" }, origin);
      const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,parents")).json(); const params = new URLSearchParams({ addParents: target, removeParents: (meta.parents || []).join(","), fields: "id,name,mimeType,webViewLink,parents" });
      const file = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?" + params, { method: "PATCH" })).json(); return response(200, { file }, origin);
    }
    if (body.action === "append_doc") {
      const id = typeof body.file_id === "string" ? body.file_id : "", content = typeof body.content === "string" ? body.content.trim().slice(0, 30000) : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !content) return response(400, { error: "file_id_and_content_required" }, origin);
      const meta = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType")).json(); if (meta.mimeType !== "application/vnd.google-apps.document") return response(415, { error: "only_google_docs_can_receive_diary_entries" }, origin);
      const doc = await (await google(token, "https://docs.googleapis.com/v1/documents/" + id)).json(), blocks = doc.body?.content || [], endIndex = blocks.length ? Number(blocks[blocks.length - 1].endIndex || 2) : 2;
      const stamp = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }), entry = "\n\n" + stamp + "\n" + content;
      await google(token, "https://docs.googleapis.com/v1/documents/" + id + ":batchUpdate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests: [{ insertText: { location: { index: Math.max(1, endIndex - 1) }, text: entry } }] }) }); return response(200, { appended: true, title: meta.name }, origin);
    }
    if (body.action === "copy_file") {
      const id = typeof body.file_id === "string" ? body.file_id : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !name || !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "file_name_and_destination_required" }, origin);
      const copied = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "/copy?fields=id,name,mimeType,webViewLink,parents", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, parents: [parentId] }),
      })).json();
      return response(200, { file: copied }, origin);
    }
    if (body.action === "create_doc") {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 180) : "";
      const content = typeof body.content === "string" ? body.content.slice(0, 100000) : "";
      if (!name || !content) return response(400, { error: "name_and_content_required" }, origin);
      const parentId = typeof body.parent_folder_id === "string" ? body.parent_folder_id : "";
      if (parentId && !/^[A-Za-z0-9_-]{5,200}$/.test(parentId)) return response(400, { error: "invalid_parent_folder_id" }, origin);
      const created = await (await google(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.document", ...(parentId ? { parents: [parentId] } : {}) }),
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
      const metadata = await (await google(token, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?fields=id,name,mimeType")).json();
      if (metadata.mimeType !== "application/vnd.google-apps.document") return response(415, { error: "only_google_docs_can_be_updated" }, origin);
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
