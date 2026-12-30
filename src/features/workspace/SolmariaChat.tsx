import SolmariaDiary from "./SolmariaDiary";
import {isAudioFile} from "./solmariaAudio";
import {BookOpen} from "lucide-react";
import { MAX_ATTACHMENTS, ATTACHMENT_ACCEPT, mapAttachments, isArchive } from "./solmariaAttachments";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import SolmariaPromptForm from "./SolmariaPromptForm";
import SolmariaPresentationStudio from "./SolmariaPresentationStudio";
import SolmariaMarketing, {type MarketingBrief} from "./SolmariaMarketing";
import SolmariaInventory from "./SolmariaInventory";
import { prepareResourceWrite, type ResourceWrite } from "./resourceWrites";
import SolmariaChatArtifacts, { ChatText, AttachmentPreview, LocalAttachmentPreview, type ChatArtifact } from "./SolmariaChatArtifacts";
import { Plug, Video, ArrowUp, Bot, FileText, History, LoaderCircle, MessageSquare, Mic, Square, Package, PanelLeftClose, PanelLeftOpen, Plus, Trash2, X, Search, MoreHorizontal, Presentation, Megaphone, PenLine } from "lucide-react";

type TaskType = "create_document" | "update_document" | "create_folder" | "rename_file" | "move_file" | "trash_file";
type Message = { role: "user" | "assistant"; content: string; files?: string[]; url?: string; artifactToken?:string; credits?:number|null; marketingMedia?:boolean; marketingOutput?:boolean; pilotDraft?:boolean; marketingSaved?:{name:string;url:string;id:string}[] };
type Conversation = { id: string; title: string; messages: Message[] };
type Suggestion = { title:string; documentType:string; prompt:string; task?:TaskType };
type PromptForm = {kind:"document"|"video"|"video_edit"|"instagram"|"resources"|"resource_write"|"inventory_files";title:string;prompt:string;suggestion?:Suggestion};
type Completion = { id:string; message:string; name?:string; url?:string };
type DocumentProposal = {operation:string;title:string;destination_folder_name?:string;template_file_name?:string;target_file_name?:string;fields?:{label:string;value:string}[];slides?:{title:string;body:string}[];content?:string;notes?:string[];[key:string]:unknown};
const POP_TEMPLATE="https://docs.google.com/document/d/1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl/edit";
const ATA_TEMPLATE="1xqDHpqavuCdvbpe-RQ92rmMhd9ILEzuK",ATA_DESTINATION="1Wi3C716LxJE9rbUSkaty2LJraV8SKtNq";
const INSTAGRAM_MANUAL="https://docs.google.com/document/d/1_b30kaJB3kkXOM3ZyF5iM6djs4Wmb9Q1/edit";
const sectors=["Gestão","Financeiro","Marketing","Mecânica Naval","Elétrica","Telemetria"];
function promptFor(s:Suggestion){
 if(s.task==="update_document")return s.prompt+"\n\nDocumento a atualizar (link): \nSetor: \nAlterações solicitadas: ";
 if(s.documentType==="POP")return s.prompt+" Preserve o template institucional.\n\nTipo de documento: POP\nNÚMERO: \nTÍTULO: [identificar pelo material ou informar]\nData: "+todayBR()+"\nLocal: \nSetor: \nResponsável: \nVersão do arquivo: v01\nMateriais: []\nPROCEDIMENTOS: []\nAções corretivas: \nElaboração: \nPeriodicidade da revisão: \nTemplate (link): "+POP_TEMPLATE+"\nPasta de destino (link): ";
 if(s.documentType==="Ata de reunião")return s.prompt+" Preserve o template original, utilize exclusivamente os fatos registrados, não invente presenças ou decisões. Inclua as imagens opcionais como registro fotográfico.\n\nTipo de documento: Ata de reunião\nSetor: \nTítulo: [identificar pelo material ou informar]\nData da reunião: "+todayBR()+"\nTemplate (link): https://docs.google.com/document/d/"+ATA_TEMPLATE+"/edit\nPasta de destino (link): https://drive.google.com/drive/folders/"+ATA_DESTINATION+"\nInformações adicionais: ";
 const meeting=s.documentType==="Apresentação PowerPoint";
 return s.prompt+"\n\nTipo de documento: "+s.documentType+"\nSetor: \nTítulo: [identificar pelo material ou informar]"+(meeting?"\nData da reunião: ":"\nData: ")+"\nAutor(a): \nRevisor(a): \nLink de referência: \nTemplate (link): "+""+"\nPasta de destino (link): \nInformações adicionais: ";
}
const popDocumentLabels=["TÍTULO","NÚMERO","OBJETIVO","Rev.","Data","Destaques","Motivação","Autor(a)","Revisor(a)","Documento","Link de acesso","PROCEDIMENTOS"];
const popFieldBoundaries=[...popDocumentLabels,"Tipo de documento","Setor","Versão do arquivo","Template (link)","Pasta de destino (link)","Informações adicionais"];
function readPopFields(text:string){
 const values:Record<string,string>={};let current="";
 for(const line of text.split(/\r?\n/)){
  const boundary=popFieldBoundaries.find(label=>line.trimStart().toLocaleLowerCase("pt-BR").startsWith(label.toLocaleLowerCase("pt-BR")+":"));
  if(boundary){current=boundary;values[current]=line.trimStart().slice(boundary.length+1).trimStart();}
  else if(current)values[current]+="\n"+line;
 }
 return popDocumentLabels.map(label=>({label,value:(values[label]||"").trim()})).filter(f=>f.value&&!/^\[[^\]\n]*\]$/.test(f.value));
}
function readAtaFields(text:string){
 const fields:{label:string;value:string}[]=[];let current:{label:string;value:string}|undefined;
 for(const line of text.split(/\r?\n/)){
  const match=line.match(/^Campo do modelo — (.+?) \| valor:\s*(.*)$/);
  if(match){current={label:match[1],value:match[2]};fields.push(current);}
  else if(/^(?:Tipo de documento|Setor|Título|Data da reunião|Template \(link\)|Pasta de destino \(link\)|Informações adicionais):/i.test(line))current=undefined;
  else if(current)current.value+="\n"+line;
 }
 return fields.map(f=>({...f,value:f.value.trim()})).filter(f=>f.value);
}
function readField(text:string,label:string){
 const line=text.split(/\r?\n/).find(l=>l.trim().toLocaleLowerCase("pt-BR").startsWith(label.toLocaleLowerCase("pt-BR")+":"));
 const value=line?.slice(line.indexOf(":")+1).trim()||"";
 return /^\[.*\]$/.test(value)?"":value;
}
function validTitle(value:string){return !!value.trim()&&!/^(?:\[.*\]|não informado|não identificad[oa]|a informar|indefinido|n\/a)$/i.test(value.trim());}
function todayBR(){return new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",year:"numeric"}).format(new Date());}
function today(){return dateValue(todayBR());}
function dateValue(value:string){const match=value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);return match?match[3]+"-"+match[2]+"-"+match[1]:value;}

type InstagramApproval={token:string;username:string;caption:string;type:string;items:{url:string;type:string}[]};
type Connector = {id:string;name:string;description?:string};
function ConnectorIcon({name,size=18}:{name:string;size?:number}){
 const icon=/^instagram(?:\s|$)/i.test(name)?"instagram":/^google drive$/i.test(name)?"google-drive":"";
 return icon?<img src={"/assets/connectors/"+icon+".svg"} alt="" aria-hidden="true" width={size} height={size} style={{display:"inline-block",width:size,height:size,flex:"0 0 "+size+"px",objectFit:"contain",verticalAlign:"middle"}}/>:<Plug size={size} aria-hidden="true"/>;
}
type Props = {
 client:SupabaseClient; userId:string; connected:boolean; locked:boolean; isAdmin:boolean;
 request:(payload:Record<string,unknown>)=>Promise<any>;
 encodeAttachment:(file:File)=>Promise<{name:string;mime_type:string;base64:string}>;
 encodeManusAttachment:(file:File)=>Promise<{name:string;mime_type:string;base64?:string;upload_token?:string}>;
 suggestions:Suggestion[]; updatePrompt:string;
 onSwitchDrive:()=>void;
 driveChecking:boolean;
 driveSwitching:boolean;
 completion:Completion|null;
 initialResources?:boolean;
 initialDashboard?:boolean;
 manusUsage?:{credits:number|null;status:string}|null;
 headerActions?:ReactNode;
 creditPanel?:ReactNode;
};
function parseMessages(value:unknown):Message[]{
 if(!Array.isArray(value))return [];
 return value.filter((m:any)=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string").map((m:any)=>({role:m.role,content:m.content,files:Array.isArray(m.files)?m.files.filter((x:unknown)=>typeof x==="string"):undefined,url:typeof m.url==="string"&&/^https:\/\/(?:drive|docs)\.google\.com\//.test(m.url)?m.url:undefined,artifactToken:typeof m.artifactToken==="string"?m.artifactToken:undefined,marketingMedia:m.marketingMedia===true,marketingOutput:m.marketingOutput===true,pilotDraft:m.pilotDraft===true,marketingSaved:Array.isArray(m.marketingSaved)?m.marketingSaved.filter((f:any)=>typeof f?.name==="string"&&typeof f?.id==="string"&&typeof f?.url==="string"&&/^https:\/\/drive\.google\.com\//.test(f.url)):undefined,credits:typeof m.credits==="number"&&Number.isSafeInteger(m.credits)&&m.credits>=0?m.credits:m.credits===null?null:undefined}));
}
export default function SolmariaChat({client,userId,connected,locked,isAdmin,request,encodeAttachment,encodeManusAttachment,suggestions,updatePrompt,onSwitchDrive,driveChecking,driveSwitching,completion,initialResources=false,initialDashboard=false,manusUsage,headerActions,creditPanel}:Props){
 const [conversations,setConversations]=useState<Conversation[]>([]);
 const [active,setActive]=useState<string|null>(null);
 const [draft,setDraft]=useState(initialResources?"Analise a situação atual dos recursos e da sustentabilidade da equipe. Identifique prioridades de estoque, patrimônio, reaproveitamento, compras, perdas e capacitação, com base nos registros disponíveis.":"");
 const [resourcesMode,setResourcesMode]=useState(initialResources);
 const [marketingMode,setMarketingMode]=useState(false),[marketingSkill,setMarketingSkill]=useState("auto"),[marketingRead,setMarketingRead]=useState(false),[marketingSource,setMarketingSource]=useState<string|null>(null),[marketingFormat,setMarketingFormat]=useState("post");
 const [inventoryOpen,setInventoryOpen]=useState(initialResources);
 const [inventoryInitialDashboard,setInventoryInitialDashboard]=useState(initialDashboard);
 const [marketingOpen,setMarketingOpen]=useState(false),[marketingDirs,setMarketingDirs]=useState<string[]|undefined>(undefined);
 const [inventoryFilesMode,setInventoryFilesMode]=useState(false);
 const [pilotNotice,setPilotNotice]=useState<string|null>(null);
 const [resourceWriteMode,setResourceWriteMode]=useState(false);
 const [resourceApproval,setResourceApproval]=useState<ResourceWrite|null>(null);
 const [promptForm,setPromptForm]=useState<PromptForm|null>(null);
 const [diaryOpen,setDiaryOpen]=useState(false);
 const [presentationOpen,setPresentationOpen]=useState(false);
 const [documentationOpen,setDocumentationOpen]=useState(false);
 const documentationDialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{if(documentationOpen)documentationDialog.current?.showModal();},[documentationOpen]);
 const [integrationsOpen,setIntegrationsOpen]=useState(false);
 const [historySearchOpen,setHistorySearchOpen]=useState(false);
 const [historySearch,setHistorySearch]=useState("");
 const [moreToolsOpen,setMoreToolsOpen]=useState(false);
 const [connectors,setConnectors]=useState<Connector[]>([]);
 const [connectorIds,setConnectorIds]=useState<string[]>([]);
 const [connectorsLoading,setConnectorsLoading]=useState(false);
 const [connectorError,setConnectorError]=useState("");
 const [instagramPromptReady,setInstagramPromptReady]=useState(false);
 const connectorRequestVersion=useRef(0);
 const connectorRequestRef=useRef(request);
 connectorRequestRef.current=request;
 const [videoMode,setVideoMode]=useState<false|"video"|"video_edit">(false);
 const [selected,setSelected]=useState<Suggestion|null>(null);
 const [files,setFiles]=useState<File[]>([]);
 const [busy,setBusy]=useState(false);
 const [voicePhase,setVoicePhase]=useState<"idle"|"permission"|"recording"|"transcribing">("idle");
 const [voiceSeconds,setVoiceSeconds]=useState(0);
 const voicePhaseRef=useRef<"idle"|"permission"|"recording"|"transcribing">("idle");
 const voiceRun=useRef(0);
 const voiceRecorder=useRef<MediaRecorder|null>(null);
 const voiceStream=useRef<MediaStream|null>(null);
 const voiceChunks=useRef<Blob[]>([]);
 const voiceBytes=useRef(0);
 const voiceTimer=useRef<ReturnType<typeof setInterval>|null>(null);
 const voiceBusy=voicePhase!=="idle";
 const [artifactCache,setArtifactCache]=useState<Record<string,ChatArtifact[]>>({});
 const [localAttachments,setLocalAttachments]=useState<Record<string,File[]>>({});
 const [instagramHistory,setInstagramHistory]=useState<Record<string,InstagramApproval>>({});
 const [proposal,setProposal]=useState<DocumentProposal|null>(null);
 const [instagramApproval,setInstagramApproval]=useState<InstagramApproval|null>(null);
 const [proposalImages,setProposalImages]=useState<File[]>([]);
 const busyRef=useRef(false);
 const [historyOpen,setHistoryOpen]=useState(()=>typeof window==="undefined"||!window.matchMedia("(max-width:760px)").matches);
 const [error,setError]=useState("");
 const [historyError,setHistoryError]=useState("");
 const [historyLoading,setHistoryLoading]=useState(true);
 const input=useRef<HTMLTextAreaElement>(null);
 const attach=useRef<HTMLInputElement>(null);
 const scroll=useRef<HTMLDivElement>(null);
 const lastCompletion=useRef("");
 const workflowConversation=useRef<string|null>(null);
 const current=conversations.find(c=>c.id===active);
 const messages=current?.messages||[];
 const options=[...suggestions.filter(s=>!["Documento livre","Relatório técnico preliminar"].includes(s.documentType)),{title:"Atualizar documento",documentType:"Documento livre",prompt:updatePrompt,task:"update_document" as const}];
 useEffect(()=>{
  let alive=true;
  setHistoryLoading(true);
  void (async()=>{
   try{
    const {data,error}=await client.from("solmaria_conversations").select("id,title,messages").eq("user_id",userId).order("updated_at",{ascending:false}).limit(80);
    if(!alive)return;
    if(error){setHistoryError("Não foi possível carregar o histórico. As novas conversas continuarão disponíveis nesta sessão.");return;}
    setConversations(old=>{const known=new Set(old.map(c=>c.id));return [...old,...(data||[]).filter(c=>!known.has(c.id)).map(c=>({id:c.id,title:c.title||"Conversa",messages:parseMessages(c.messages)}))];});
   }catch{if(alive)setHistoryError("Histórico indisponível nesta sessão.");}
   finally{if(alive)setHistoryLoading(false);}
  })();
  return ()=>{alive=false;};
 },[client,userId]);
 useEffect(()=>{if(!isAdmin)return;let alive=true;const check=async()=>{try{const r=await connectorRequestRef.current({action:"workflow_settings"});if(alive){const key="solmaria-pilot-seen:"+userId;let seen:string[]=[];try{const raw=localStorage.getItem(key);if(raw){try{const value=JSON.parse(raw);seen=Array.isArray(value)?value:typeof value==="string"?[value]:[raw];}catch{seen=[raw];}}}catch{}const results=Array.isArray(r.pilot_results)?r.pilot_results:[r.last_result];const next=results.find((p:any)=>typeof p?.conversation_id==="string"&&!seen.includes(p.conversation_id));setPilotNotice(next?.conversation_id||null);}}catch{}};void check();const timer=window.setInterval(check,60000);return()=>{alive=false;window.clearInterval(timer);};},[isAdmin,userId]);
 useEffect(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[active,messages.length,busy,proposal,instagramApproval]);
 async function persist(conversation:Conversation){
  try{
   const {error}=await client.from("solmaria_conversations").upsert({id:conversation.id,user_id:userId,title:conversation.title,messages:conversation.messages,updated_at:new Date().toISOString()});
   if(error)throw error;
  }catch{setHistoryError("Não foi possível salvar o histórico. A conversa continua disponível nesta sessão.");}
 }
 function store(conversation:Conversation){
  setConversations(old=>[conversation,...old.filter(c=>c.id!==conversation.id)]);
 }
 useEffect(()=>{
  if(!completion||completion.id===lastCompletion.current)return;
  lastCompletion.current=completion.id;
  const target=conversations.find(c=>c.id===workflowConversation.current);
  if(!target)return;
  const next={...target,messages:[...target.messages,{role:"assistant" as const,content:completion.message+(completion.name?"\n"+completion.name:""),url:completion.url}]};
  store(next);void persist(next);
 },[completion]);
 function updateVoicePhase(phase:typeof voicePhase){
  voicePhaseRef.current=phase;setVoicePhase(phase);
 }
 function releaseVoice(){
  if(voiceTimer.current!==null){clearInterval(voiceTimer.current);voiceTimer.current=null;}
  voiceStream.current?.getTracks().forEach(track=>track.stop());voiceStream.current=null;
 }
 function cancelVoice(){
  voiceRun.current++;
  const recorder=voiceRecorder.current;voiceRecorder.current=null;
  if(recorder){recorder.ondataavailable=null;recorder.onstop=null;recorder.onerror=null;if(recorder.state!=="inactive")try{recorder.stop();}catch{}}
  releaseVoice();voiceChunks.current=[];voiceBytes.current=0;setVoiceSeconds(0);updateVoicePhase("idle");
 }
 useEffect(()=>()=>{voiceRun.current++;const recorder=voiceRecorder.current;if(recorder){recorder.ondataavailable=null;recorder.onstop=null;recorder.onerror=null;if(recorder.state!=="inactive")try{recorder.stop();}catch{}}releaseVoice();voiceRecorder.current=null;voiceChunks.current=[];voicePhaseRef.current="idle";},[]);
 useEffect(()=>{if(locked&&voicePhaseRef.current!=="idle")cancelVoice();},[locked]);
 function stopVoice(){
  const recorder=voiceRecorder.current;
  if(!recorder||recorder.state==="inactive")return;
  try{recorder.stop();if(voiceTimer.current!==null){clearInterval(voiceTimer.current);voiceTimer.current=null;}updateVoicePhase("transcribing");}
  catch{cancelVoice();setError("Não foi possível finalizar a gravação.");}
 }
 async function transcribe(file:File){
 const audio=await encodeManusAttachment(file);
 const r=await request({action:"transcribe_audio",audio});
 if(typeof r.transcript!=="string"||!r.transcript.trim())throw Error("Não foi possível identificar fala.");
 return r.transcript.trim();
 }
 async function transcribeFile(file:File){
 if(voicePhaseRef.current!=="idle")return;
 const run=++voiceRun.current;
 setError("");updateVoicePhase("transcribing");
 try{
 const text=await transcribe(file);
 if(run!==voiceRun.current)return;
 setDraft(old=>[old,text].filter(Boolean).join("\n"));
 setFiles(old=>old.filter(f=>f!==file));
 requestAnimationFrame(()=>input.current?.focus());
 }catch(e){if(run===voiceRun.current)setError(e instanceof Error?e.message:"Falha na transcrição.")}
 finally{if(run===voiceRun.current)updateVoicePhase("idle")}
 }
 async function startVoice(){
  if(voicePhaseRef.current!=="idle"||busyRef.current||locked||proposal||instagramApproval||resourceApproval)return;
  if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==="undefined"){setError("Este navegador não oferece gravação de áudio. Use o Chrome, Edge ou Safari atualizado em HTTPS.");return;}
  const run=++voiceRun.current;
  setError("");setVoiceSeconds(0);updateVoicePhase("permission");
  try{
   const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
   if(run!==voiceRun.current){stream.getTracks().forEach(track=>track.stop());return;}
   voiceStream.current=stream;voiceChunks.current=[];voiceBytes.current=0;
   const mimeType=["audio/ogg;codecs=opus","audio/mp4","audio/webm;codecs=opus","audio/webm","audio/ogg"].find(type=>MediaRecorder.isTypeSupported(type));
   const recorder=new MediaRecorder(stream,{...(mimeType?{mimeType}:{}),audioBitsPerSecond:48000});
   voiceRecorder.current=recorder;
   recorder.ondataavailable=event=>{
    if(run!==voiceRun.current||!event.data.size)return;
    voiceBytes.current+=event.data.size;voiceChunks.current.push(event.data);
    if(voiceBytes.current>=4*1024*1024&&recorder.state==="recording")stopVoice();
   };
   recorder.onerror=()=>{if(run===voiceRun.current){cancelVoice();setError("A gravação de áudio falhou. Verifique o microfone e tente novamente.");}};
   recorder.onstop=()=>{
    if(run!==voiceRun.current)return;
    releaseVoice();voiceRecorder.current=null;
    const mime=(recorder.mimeType||mimeType||"audio/webm").split(";")[0].toLowerCase();
    const blob=new Blob(voiceChunks.current,{type:mime});
    voiceChunks.current=[];voiceBytes.current=0;
    updateVoicePhase("transcribing");
    void (async()=>{
     try{
      if(!blob.size)throw Error("Nenhum áudio foi gravado.");
      const ext=mime==="audio/mp4"?"m4a":mime==="audio/ogg"?"ogg":mime==="audio/mpeg"?"mp3":mime==="audio/wav"?"wav":"webm";
      const file=new File([blob],"ditado-"+Date.now()+"."+ext,{type:mime});
      const encoded=await encodeManusAttachment(file);
      if(run!==voiceRun.current)return;
      const result=await request({action:"transcribe_audio",audio:encoded});
      if(run!==voiceRun.current)return;
      if(typeof result.transcript!=="string"||!result.transcript.trim())throw Error("Não foi possível transcrever a fala. Tente gravar novamente.");
      const transcript=result.transcript.trim();
      setDraft(old=>old+(old.trim()?"\n":"")+transcript);
      requestAnimationFrame(()=>{input.current?.focus();input.current?.setSelectionRange(input.current.value.length,input.current.value.length);});
     }catch(cause){if(run===voiceRun.current)setError(cause instanceof Error?cause.message:"Não foi possível transcrever o áudio.");}
     finally{if(run===voiceRun.current){setVoiceSeconds(0);updateVoicePhase("idle");}}
    })();
   };
   recorder.start(1000);updateVoicePhase("recording");
   const started=Date.now();
   voiceTimer.current=setInterval(()=>{
    if(run!==voiceRun.current)return;
    const seconds=Math.floor((Date.now()-started)/1000);setVoiceSeconds(seconds);
    if(seconds>=300)stopVoice();
   },250);
  }catch(cause){if(run!==voiceRun.current)return;cancelVoice();setError(cause instanceof DOMException&&cause.name==="NotAllowedError"?"Permita o acesso ao microfone nas configurações do navegador.":"Não foi possível acessar ou iniciar o microfone.");}
 }
 function newChat(){
  if(voicePhaseRef.current!=="idle"||busyRef.current||locked||proposal||instagramApproval||resourceApproval)return;
  setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);setInventoryFilesMode(false);setActive(null);setDraft("");setSelected(null);setFiles([]);setError("");setProposal(null);setConnectorIds([]);setVideoMode(false);setInstagramPromptReady(false);setResourcesMode(false);
  input.current?.focus();
 }
 function selectConversation(id:string){
  if(voicePhaseRef.current!=="idle"||busyRef.current||locked||proposal||instagramApproval||resourceApproval)return;
  setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);setInventoryFilesMode(false);setActive(id);setDraft("");setSelected(null);setFiles([]);setError("");setProposal(null);setConnectorIds([]);setVideoMode(false);setInstagramPromptReady(false);setResourcesMode(false);
  if(window.matchMedia("(max-width:760px)").matches)setHistoryOpen(false);
 }
 async function deleteConversation(id:string){
  if(voicePhaseRef.current!=="idle"||busyRef.current||locked||proposal||instagramApproval||resourceApproval||!window.confirm("Excluir esta conversa do histórico da SolMar.IA?"))return;
  const {error}=await client.from("solmaria_conversations").delete().eq("id",id).eq("user_id",userId);
  if(error){setHistoryError("Não foi possível excluir a conversa do histórico.");return;}
  setConversations(old=>old.filter(c=>c.id!==id));if(active===id)newChat();
 }
 async function refreshConnectors(){
  if(!isAdmin)return;
  const run=++connectorRequestVersion.current;
  setConnectorsLoading(true);setConnectorError("");
  try{
   const result=await connectorRequestRef.current({action:"list_connectors"});
   if(run!==connectorRequestVersion.current)return;
   const list:Connector[]=Array.isArray(result.connectors)?result.connectors.filter((c:any)=>typeof c?.id==="string"&&typeof c?.name==="string"):[];
   setConnectors(list);setConnectorIds(old=>old.filter(id=>list.some(c=>c.id===id)));
  }catch(cause){if(run===connectorRequestVersion.current){setConnectorError(cause instanceof Error?cause.message:"Não foi possível listar os conectores.");}}
  finally{if(run===connectorRequestVersion.current)setConnectorsLoading(false);}
 }
 useEffect(()=>{
  if(isAdmin)void refreshConnectors();
  else{setConnectors([]);setConnectorIds([]);setConnectorsLoading(false);setInstagramPromptReady(false);}
  const refresh=()=>{if(isAdmin&&document.visibilityState==="visible")void refreshConnectors();};
  window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);
  return ()=>{connectorRequestVersion.current++;window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh);};
 },[isAdmin,userId]);
 function openIntegrations(){setIntegrationsOpen(true);void refreshConnectors();}
 const shortcutDisabled=voiceBusy||busy||locked||Boolean(proposal||instagramApproval||resourceApproval);
 function chooseMarketing(){
  if(shortcutDisabled)return;
  setIntegrationsOpen(false);setMarketingOpen(true);
 }
 function applyMarketingBrief(b:MarketingBrief){
  setMarketingMode(true);setMarketingSource(null);setMarketingSkill(b.skill);setMarketingRead(b.readInstagram);setMarketingDirs(b.directoryIds);setSelected(null);setInstagramPromptReady(false);setResourcesMode(false);setInventoryFilesMode(false);setVideoMode(false);setConnectorIds([]);setDraft(b.prompt);setFiles(b.files);setMarketingOpen(false);setError("");requestAnimationFrame(()=>input.current?.focus());
 }
 async function openPilotConversation(id:string){
  if(shortcutDisabled)return;
  const {data,error}=await client.from("solmaria_conversations").select("id,title,messages").eq("id",id).eq("user_id",userId).maybeSingle();
  if(error||!data){setError("Não foi possível abrir o conteúdo do piloto.");return;}
  store({id:data.id,title:data.title,messages:parseMessages(data.messages)});setMarketingOpen(false);setPilotNotice(null);try{const key="solmaria-pilot-seen:"+userId,raw=localStorage.getItem(key);let seen:string[]=[];if(raw){try{const parsed=JSON.parse(raw);seen=Array.isArray(parsed)?parsed:[raw];}catch{seen=[raw];}}localStorage.setItem(key,JSON.stringify([...new Set([...seen,id])].slice(-100)));}catch{}selectConversation(id);
 }
 function chooseMarketingPublish(m:Message){
  if(shortcutDisabled||!isAdmin||!connected||!m.artifactToken)return;
  const ig=connectors.find(c=>/^instagram(?:\s|$)/i.test(c.name));if(!ig){setError("Conecte o Instagram institucional antes de preparar a publicação.");openIntegrations();return;}
  if((draft.trim()||files.length)&&!window.confirm("Substituir o texto e os anexos pendentes pelo rascunho de publicação desta mídia?"))return;
  setMarketingMode(true);setMarketingSource(m.artifactToken);setMarketingRead(false);setMarketingFormat("post");setSelected(null);setResourcesMode(false);setVideoMode(false);setInstagramPromptReady(false);setConnectorIds([]);setFiles([]);setDraft("Utilize a mídia final já gerada e a legenda sugerida na tarefa anterior. Não altere a mídia. Legenda ou ajustes opcionais: ");setError("");requestAnimationFrame(()=>input.current?.focus());
 }
 function chooseResources(){if(shortcutDisabled)return;setIntegrationsOpen(false);setInventoryInitialDashboard(false);setInventoryOpen(true);}
 function chooseInventoryFiles(){
  if(shortcutDisabled||!isAdmin)return;
  setPromptForm({kind:"inventory_files",title:"Gerar planilha e BSC",prompt:"Gere efetivamente a planilha Inventário Geral e o arquivo BSC Sustentável.html. Use as fontes fornecidas. Entregue ambos para conferência e salvamento na pasta configurada.\n\nObjetivo: \nDados e requisitos: \nOrientações adicionais: "});
 }
 function useConnectorShortcut(c:Connector){
  if(shortcutDisabled||!isAdmin)return;
  if(/^instagram(?:\s|$)/i.test(c.name)){chooseInstagram();return;}
  if(instagramPromptReady&&!window.confirm("Trocar o conector da publicação atual? O texto e os anexos serão mantidos, mas a publicação no Instagram será desativada."))return;
  setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);setResourcesMode(false);setInstagramPromptReady(false);setSelected(null);setVideoMode(false);setConnectorIds([c.id]);setError("");
  requestAnimationFrame(()=>input.current?.focus());
 }
 function toggleConnector(id:string){
  if(!isAdmin||busy||locked)return;
  if(instagramPromptReady&&!window.confirm("Alterar os conectores da publicação atual? A autorização de publicar será desativada."))return;
  setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);setResourcesMode(false);setInstagramPromptReady(false);setSelected(null);setVideoMode(false);
  setConnectorIds(old=>old.includes(id)?old.filter(x=>x!==id):old.length<4?[...old,id]:old);
 }
 function chooseInstagram(){
  const ig=connectors.find(c=>/^instagram(?:\s|$)/i.test(c.name));
  if(!isAdmin||!ig){setError("Conecte o Instagram institucional antes de publicar.");return;}
  if(!connected){setError("Conecte o Drive institucional para consultar o Manual de Identidade Visual.");return;}
  setIntegrationsOpen(false);
  setPromptForm({kind:"instagram",title:"Publicar no Instagram",prompt:"Prepare uma publicação para o Instagram da SolMar Celeris seguindo integralmente o Manual de Identidade Visual institucional. Crie a arte e a legenda, consulte as publicações anteriores de @solmar.celeris e utilize os anexos como referência. Inclua a logo oficial, preserve o padrão visual e o tom institucional das legendas. Se houver vídeo, prepare um Reel com capa. Apresente todas as mídias no chat. Não publique antes da aprovação nativa.\n\nFormato (post, carrossel, story ou Reel): \nTema: \nObjetivo: \nPúblico: \nMensagem principal: \nLegenda e hashtags: \nOrientações para a arte: \nMaterial de referência: \nManual de Identidade Visual (link): "+INSTAGRAM_MANUAL});
 }
 function choose(s:Suggestion){
  setDocumentationOpen(false);
  if(s.documentType==="Apresentação PowerPoint"&&s.task!=="update_document"){setPresentationOpen(true);return;}
  setPromptForm({kind:"document",title:s.title,prompt:promptFor(s),suggestion:s});
 }
 function applyPromptForm(prompt:string,attachments:File[]){
  if(!promptForm)return;
  const form=promptForm;
  setInventoryFilesMode(form.kind==="inventory_files");
  setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);setResourcesMode(false);setDraft(prompt);setFiles(attachments);setError("");
  setResourcesMode(form.kind==="resources"||form.kind==="resource_write");setResourceWriteMode(form.kind==="resource_write");
  setSelected(form.suggestion||null);
  setInstagramPromptReady(form.kind==="instagram");
  setVideoMode(form.kind==="video"||form.kind==="video_edit"?form.kind:false);
  if(form.kind!=="instagram")setConnectorIds([]);
  if(form.kind==="instagram"){
   const ig=connectors.find(c=>/^instagram(?:\s|$)/i.test(c.name));
   setConnectorIds(isAdmin&&ig?[ig.id]:[]);
  }
  setPromptForm(null);
  requestAnimationFrame(()=>input.current?.focus());
 }
 function addFiles(list:FileList|null){
  if(!list)return;
  const incoming=Array.from(list);
  if(incoming.some(f=>f.size>512*1024*1024)){setError("A Manus aceita arquivos de até 512 MB.");return;}
  if(selected?.documentType==="Ata de reunião"&&[...files,...incoming].filter(f=>["image/png","image/jpeg"].includes(f.type)).length>4){setError("O modelo Word da ata permite incorporar quatro fotos; envie imagens adicionais como ZIP para análise.");return;}
  if(selected?.documentType==="Ata de reunião"&&incoming.some(f=>["image/png","image/jpeg"].includes(f.type)&&f.size>5*1024*1024)){setError("Fotos incorporadas à ata Word ainda precisam ter até 5 MB. Outros anexos aceitam até 512 MB.");return;}
  if(files.length+incoming.length>MAX_ATTACHMENTS){setError("Anexe até "+MAX_ATTACHMENTS+" arquivos ou use um ZIP.");return;}
  setFiles(old=>[...old,...incoming]);if(instagramPromptReady&&incoming.some(f=>/^video\//i.test(f.type)||/\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(f.name)))setDraft(old=>old.replace(/^Formato \(post, carrossel, story ou Reel\):[^\r\n]*/mi,"Formato (post, carrossel, story ou Reel): Reel"));setError("");if(attach.current)attach.current.value="";
 }
 async function send(event:FormEvent){
  event.preventDefault();
  const text=draft.trim();
  if(!text||voicePhaseRef.current!=="idle"||busyRef.current||locked||(selected&&!connected))return;
  if(text.length>50000){setError("A mensagem excede 50.000 caracteres. Revise o texto ou envie o material adicional como anexo.");return;}
  const chosen=selected;
  if(chosen?.documentType==="Ata de reunião"&&files.filter(f=>["image/png","image/jpeg"].includes(f.type)).length>4){setError("O modelo Word da ata aceita quatro fotos incorporadas. Reúna as demais em ZIP como referência.");return;}
  const inventoryFiles=!marketingMode&&!chosen&&(inventoryFilesMode||text.includes("1cl_OxDNUFCij2LmKpF1vsREosQ6se3fi")&&/planilha|google sheets/i.test(text)&&/html/i.test(text));
  if(inventoryFiles&&(!isAdmin||!connected)){setError("Conecte o Drive institucional e utilize uma conta administradora para preparar os arquivos de inventário.");return;}
  if(inventoryFiles&&!window.confirm("Autoriza a consulta da pasta Financeiro / Inventário e do Manual de Identidade Visual para gerar os dois arquivos? O salvamento exigirá uma confirmação separada. Nenhuma publicação da planilha será feita."))return;
  const chosenResources=resourcesMode&&!chosen&&!inventoryFiles;
  if(chosenResources&&!window.confirm("Autoriza o envio à Manus dos registros institucionais de recursos e sustentabilidade necessários à análise? A IA não altera o banco sem sua aprovação de cada registro."))return;
  if(chosen&&(chosen.task||"create_document")==="create_document"){
   const chosenSector=readField(text,"Setor");
   if(!sectors.some(s=>s.toLocaleLowerCase("pt-BR")===chosenSector.toLocaleLowerCase("pt-BR"))){setError("Selecione um setor válido no formulário ou informe o nome exato no prompt: "+sectors.join(", ")+".");return;}
   if(!validTitle(readField(text,"Título"))){setError("Confira o título do documento no prompt antes de enviar.");return;}
   if(chosen.documentType==="POP"||chosen.documentType==="Ata de reunião"){
    const date=readField(text,chosen.documentType==="POP"?"Data":"Data da reunião");
    const iso=dateValue(date);
    const parsed=new Date(iso+"T00:00:00Z");
    if(!/^\d{2}\/\d{2}\/\d{4}$/.test(date)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==iso){setError("Informe uma data válida no formato DD/MM/AAAA.");return;}
   }
  }
  const chosenMarketing=marketingMode&&!chosen&&!inventoryFiles;
  if(chosenMarketing&&!connected){setError("Conecte o Drive institucional antes de executar Marketing.");return;}
  const publishSource=chosenMarketing?marketingSource:null;
  const ig=connectors.find(c=>/^instagram(?:\s|$)/i.test(c.name));
  if(publishSource&&(!isAdmin||!connected||!ig)){setError("Conecte o Drive e o Instagram institucional com uma conta administradora.");return;}
  if(chosenMarketing&&marketingRead&&(!isAdmin||!ig)){setError("O Instagram institucional não está disponível para consulta.");return;}
  if(publishSource&&files.length){setError("Para publicar esta mídia utilize somente o resultado selecionado, sem anexos adicionais.");return;}
  const chosenConnectors=chosenMarketing?(isAdmin&&ig&&(marketingRead||publishSource)?[ig.id]:[]):isAdmin&&!chosen&&!inventoryFiles?[...connectorIds]:[];
  const brandAccess=chosenMarketing&&connected&&window.confirm("Autoriza consultar o Manual de Identidade Visual e a logo institucional para esta tarefa de marketing?");
  if(chosenMarketing&&!brandAccess){setError("Autorize a consulta das referências institucionais para executar Marketing.");return;}
  const chosenVideo=!chosen&&!inventoryFiles&&videoMode;
  if(chosenVideo==="video_edit"&&!files.some(f=>isArchive(f)||/^video\//i.test(f.type)||/\.(mp4|mov|webm|m4v|avi|mkv|mpeg|mpg|3gp)$/i.test(f.name))){setError("Anexe pelo menos um vídeo original ou um ZIP contendo vídeos para editar.");return;}
  const instagramPublish=(instagramPromptReady||!!publishSource)&&chosenConnectors.length===1&&connectors.some(c=>c.id===chosenConnectors[0]&&/^instagram(?:\s|$)/i.test(c.name));
  if(instagramPromptReady&&!instagramPublish){setError("O Instagram institucional não está selecionado. Atualize os conectores e reabra o formulário de publicação.");return;}
  if(instagramPublish&&!publishSource&&(!readField(text,"Tema")||!["post","carrossel","story","reel"].includes(readField(text,"Formato (post, carrossel, story ou Reel)").toLowerCase()))){setError("Confira o tema e o formato da publicação (post, carrossel, story ou Reel) no prompt.");return;}
  if(chosenConnectors.length&&!window.confirm(instagramPublish?"Autoriza a Manus a acessar o Instagram institucional? Ela poderá preparar publicações; a publicação efetiva exigirá sua confirmação da prévia.":"Autoriza a Manus a consultar os serviços selecionados? Use apenas contas institucionais. Alterações externas não são autorizadas."))return;
  const attachments=files;
  if(proposal||instagramApproval||resourceApproval){setError("Conclua ou descarte a prévia atual antes de enviar outra mensagem.");return;}
  const next:Conversation={id:current?.id||crypto.randomUUID(),title:current?.title||text.slice(0,75),messages:[...messages,{role:"user",content:text,files:attachments.map(f=>f.name)}]};
  if(attachments.length)setLocalAttachments(old=>({...old,[next.id+":"+messages.length]:attachments}));
  setActive(next.id);setDraft("");setFiles([]);setSelected(null);setConnectorIds([]);setVideoMode(false);setInstagramPromptReady(false);setMarketingSource(null);setError("");store(next);
  busyRef.current=true;setBusy(true);
  const savingUserTurn=persist(next);
  try{
   if(chosen){
    const task=chosen.task||"create_document";
    const encoded=await mapAttachments(attachments,encodeManusAttachment);
    const docType=chosen.documentType;
    const create=task==="create_document";
    const missing:string[]=[];
    const templateRef=readField(text,"Template (link)");
    const destinationRef=readField(text,"Pasta de destino (link)");
    const targetRef=readField(text,"Documento a atualizar (link)");
    const template=docType==="Ata de reunião"?ATA_TEMPLATE:templateRef||(docType==="POP"?"1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl":"");
    const destination=docType==="Ata de reunião"?ATA_DESTINATION:destinationRef;
    const target=targetRef;
    if(create&&!template)missing.push("Template (link)");
    if(create&&!destination)missing.push("Pasta de destino (link)");
    if(create&&!attachments.length&&docType!=="Ata de reunião")missing.push("Anexe o material de origem");
    if(!create&&!target)missing.push("Documento a atualizar (link)");
    if(!create&&!readField(text,"Alterações solicitadas"))missing.push("Alterações solicitadas");
    if(missing.length)throw Error("Complete no próprio prompt: "+missing.join("; ")+".");
    const rawSector=readField(text,"Setor");
    const sector=sectors.find(s=>s.toLocaleLowerCase("pt-BR")===rawSector.toLocaleLowerCase("pt-BR"))||rawSector;
    const title=readField(text,"Título");
    const result=await request({action:"prepare_task",task_type:task,document_type:docType,sector,instructions:text,destination_folder_ref:destination,target_file_ref:target,template_file_ref:template,naming:{procedure_title:title,meeting_name:title,document_title:title,version:readField(text,"Versão do arquivo")||"v01",meeting_date:dateValue(readField(text,"Data da reunião")||readField(text,"Data")||today())},document_metadata:{author:readField(text,"Autor(a)")||"",reviewer:readField(text,"Revisor(a)")||"",document_number:readField(text,"NÚMERO")||readField(text,"Número do POP")||"",reference_link:readField(text,"Link de acesso")||readField(text,"Link de referência")||""},confirmed_fields:docType==="POP"?readPopFields(text):docType==="Ata de reunião"?readAtaFields(text):undefined,attachments:encoded});
    if(!result.proposal)throw Error("A SolMar.IA não retornou uma proposta.");
    setProposalImages(docType==="Ata de reunião"?attachments.filter(f=>["image/png","image/jpeg"].includes(f.type)):[]);
    setProposal(result.proposal as DocumentProposal);
    const reply:Conversation={...next,messages:[...next.messages,{role:"assistant",content:"Preparei a prévia de "+result.proposal.title+". Revise o conteúdo abaixo. Nada será alterado no Drive até sua confirmação.",credits:result.credits??null}]};
    store(reply);await savingUserTurn;await persist(reply);
    return;
   }
   const encoded=await mapAttachments(attachments,encodeManusAttachment);
   const previous=[...messages].reverse().find(m=>m.role==="assistant"&&m.artifactToken)?.artifactToken;
   const result=await request({action:inventoryFiles?"inventory_files":chosenResources?"resources_chat":"chat",confirm_inventory_access:inventoryFiles,message:text,history:messages.slice(-12).map(m=>({role:m.role,content:m.content})),attachments:encoded,previous_chat_token:publishSource||(chosenConnectors.length&&!chosenMarketing||chosenResources?undefined:previous),connector_ids:chosenConnectors,confirm_connector_access:chosenConnectors.length>0,allow_instagram_publish:instagramPublish,tool:publishSource?"marketing_publish":chosenMarketing?"marketing":chosenVideo||undefined,marketing_skill:marketingSkill,media_directory_ids:marketingDirs,marketing_format:marketingFormat,confirm_brand_access:brandAccess,confirm_marketing_publish:!!publishSource,confirm_resources_access:chosenResources,resource_write:chosenResources&&resourceWriteMode});
   if(chosenResources&&resourceWriteMode&&result.resource_plan){
    const plan=await prepareResourceWrite(client,userId,isAdmin,result.resource_plan);
    setResourceApproval(plan);
   }
   if(result.instagram_approval){setInstagramApproval(result.instagram_approval as InstagramApproval);return;}
   if(result.proposal){setProposal(result.proposal as DocumentProposal);setProposalImages([]);}
   if(typeof result.reply!=="string"||!result.reply.trim())throw Error("A Manus não retornou uma resposta.");
   const artifactToken=typeof result.artifact_token==="string"?result.artifact_token:undefined;
   if(artifactToken&&Array.isArray(result.artifacts))setArtifactCache(old=>({...old,[artifactToken]:result.artifacts}));
   let archiveMessage="",marketingSaved:Message["marketingSaved"]=undefined;
   const marketingOutput=chosenMarketing&&!publishSource&&!!artifactToken&&Array.isArray(result.artifacts)&&result.artifacts.length>0;
   if(marketingOutput){try{const archive=await request({action:"save_marketing_outputs",artifact_token:artifactToken,confirm_save:true});marketingSaved=Array.isArray(archive.saved)?archive.saved:[];if(archive.errors?.length)archiveMessage="\n\nArquivamento incompleto: "+archive.errors.join("; ");}catch(e){archiveMessage="\n\nArquivamento não confirmado. Use o botão de salvar novamente. "+(e instanceof Error?e.message:"");}}
   const reply:Conversation={...next,messages:[...next.messages,{role:"assistant",content:result.reply+archiveMessage,artifactToken,marketingOutput,marketingSaved,marketingMedia:chosenMarketing&&!publishSource&&Array.isArray(result.artifacts)&&result.artifacts.some((f:any)=>/^(image|video)\//i.test(String(f.mime||""))||/\.(png|jpe?g|webp|mp4|mov|m4v)$/i.test(String(f.name||""))),credits:result.drive_lookup?undefined:result.credits??null}]};
   store(reply);await savingUserTurn;await persist(reply);setInventoryFilesMode(false);
  }catch(cause){setError(cause instanceof Error?cause.message:"Não foi possível enviar a mensagem.");setDraft(text);setSelected(chosen);setFiles(attachments);setConnectorIds(chosenConnectors);setVideoMode(chosenVideo);setMarketingSource(publishSource);setInstagramPromptReady(instagramPublish&&!publishSource);}
  finally{await savingUserTurn;busyRef.current=false;setBusy(false);}
 }
 async function saveMarketingAgain(m:Message,index:number){
  if(!current||!m.artifactToken||shortcutDisabled||!window.confirm("Conferir e arquivar os arquivos de Marketing na pasta institucional?"))return;
  const target=current;busyRef.current=true;setBusy(true);setError("");
  try{const result=await request({action:"save_marketing_outputs",artifact_token:m.artifactToken,confirm_save:true});const next={...target,messages:target.messages.map((item,i)=>i===index?{...item,marketingSaved:Array.isArray(result.saved)?result.saved:[]}:item)};store(next);await persist(next);if(result.errors?.length)setError(result.errors.join("; "));}catch(e){setError(e instanceof Error?e.message:"Arquivamento não confirmado.");}finally{busyRef.current=false;setBusy(false);}
 }
 async function confirmResourceWrite(){
  if(!resourceApproval||!current||busyRef.current||locked)return;
  busyRef.current=true;setBusy(true);setError("");
  const approved=resourceApproval;
  // Never retry a write automatically, even after a transport failure.
  setResourceApproval(null);
  try{
   const result=await approved.commit();
   const next:Conversation={...current,messages:[...messages,{role:"assistant",content:result}]};
   store(next);await persist(next);
  }catch(cause){setError((cause instanceof Error?cause.message:"Não foi possível confirmar o registro.")+" Consulte os dados antes de repetir a operação.");}
  finally{busyRef.current=false;setBusy(false);}
 }
 async function decideInstagram(accept:boolean){
  if(!instagramApproval||!current||!isAdmin||busyRef.current||locked)return;
  if(accept&&!window.confirm("Publicar agora no Instagram @"+instagramApproval.username+"? Confira a mídia e a legenda antes de confirmar."))return;
  busyRef.current=true;setBusy(true);setError("");
  try{
   const result=await request({action:"instagram_confirm",approval_token:instagramApproval.token,accept});
   setInstagramApproval(null);
   const artifactToken=typeof result.artifact_token==="string"?result.artifact_token:undefined;
   if(artifactToken&&Array.isArray(result.artifacts))setArtifactCache(old=>({...old,[artifactToken]:result.artifacts}));
   const message=typeof result.reply==="string"&&result.reply.trim()?result.reply:accept?"Confirmação encaminhada à Manus. Verifique o resultado no Instagram.":"Solicitação de não publicar encaminhada à Manus.";
   const next:Conversation={...current,messages:[...messages,{role:"assistant",content:message,artifactToken,credits:result.credits??null,marketingSaved:Array.isArray(result.marketing_saved)?result.marketing_saved:undefined}]};
   setInstagramHistory(old=>({...old,[current.id+":"+messages.length]:instagramApproval}));
   store(next);await persist(next);
  }catch(cause){setError((cause instanceof Error?cause.message:"Não foi possível concluir a confirmação.")+" Confira a tarefa na Manus antes de tentar publicar novamente.");}
  finally{busyRef.current=false;setBusy(false);}
 }
 async function saveProposal(){
  if(!proposal||!current||busyRef.current||locked)return;
  busyRef.current=true;setBusy(true);setError("");
  try{
   const result=await request({action:"execute",proposal,images:await Promise.all(proposalImages.map(encodeAttachment))});
   const file=result.file||{};
   const url=file.webViewLink||(file.id?"https://drive.google.com/open?id="+encodeURIComponent(file.id):undefined);
   const next:Conversation={...current,messages:[...messages,{role:"assistant",content:String(result.message||"Documento salvo no Drive.")+"\n"+String(file.name||proposal.title),url}]};
   store(next);setProposal(null);await persist(next);
  }catch(cause){setError(cause instanceof Error?cause.message:"Não foi possível salvar o documento.");}
  finally{busyRef.current=false;setBusy(false);}
 }
 return (
  <main className={"solmaria-chat-shell"+(historyOpen?" has-history":"")+(messages.length?"":" is-welcome")}>
   {historyOpen&&<aside className="solmaria-chat-history" aria-label="Histórico de conversas">
    <div className="solmaria-manus-brand"><span className="solmaria-manus-wordmark"><img src="/assets/solmaria-mark.svg" alt="" width={43} height={30}/><b>SolMar.IA</b></span><button type="button" className="solmaria-chat-icon" title="Buscar conversas" aria-label="Buscar conversas" aria-expanded={historySearchOpen} onClick={()=>{setHistorySearchOpen(v=>!v);setHistorySearch("");}}><Search size={17}/></button><button type="button" className="solmaria-chat-icon" title="Ocultar barra lateral" aria-label="Ocultar barra lateral" onClick={()=>setHistoryOpen(false)}><PanelLeftClose size={17}/></button></div>
    {historySearchOpen&&<input className="solmaria-manus-search" autoFocus placeholder="Buscar conversas" aria-label="Buscar conversas por título" value={historySearch} onChange={e=>setHistorySearch(e.target.value)}/>}
    <div className="solmaria-chat-history-top"><button type="button" onClick={()=>{setMoreToolsOpen(false);newChat();}} disabled={shortcutDisabled}><PenLine size={17}/> Nova tarefa</button></div>
    <div className="solmaria-chat-sidebar-scroll">
    <div className="solmaria-chat-drive-tools"><small>Minha SolMar.IA</small><button type="button" disabled={shortcutDisabled} onClick={openIntegrations}><Plug size={17}/> Conectores e habilidades</button><small>Explorar</small><button type="button" disabled={shortcutDisabled} onClick={chooseResources}><Package size={17}/> Inventário e BSC Sustentável</button><button type="button" disabled={shortcutDisabled} onClick={()=>chooseMarketing()}><Megaphone size={17}/> Marketing</button><button type="button" disabled={shortcutDisabled} onClick={()=>setDocumentationOpen(true)}><FileText size={17}/> Documentação</button></div>
    <div className="solmaria-chat-history-label"><History size={14}/> Recentes</div>
    <div className="solmaria-chat-history-items">{historyLoading&&<small>Carregando histórico…</small>}{!historyLoading&&!conversations.length&&<small>Nenhuma conversa ainda.</small>}{conversations.filter(c=>!historySearch.trim()||c.title.toLocaleLowerCase("pt-BR").includes(historySearch.trim().toLocaleLowerCase("pt-BR"))).map(c=><div className={"solmaria-chat-history-row"+(active===c.id?" is-active":"")} key={c.id}><button type="button" onClick={()=>selectConversation(c.id)} title={c.title} disabled={voiceBusy||busy||locked||Boolean(proposal||instagramApproval||resourceApproval)}><MessageSquare size={14}/><span>{c.title}</span></button><button type="button" className="solmaria-chat-icon" title="Excluir conversa" aria-label={"Excluir "+c.title} disabled={voiceBusy||busy||locked||Boolean(proposal||instagramApproval||resourceApproval)} onClick={()=>void deleteConversation(c.id)}><Trash2 size={13}/></button></div>)}</div>
    {historyError&&<small className="solmaria-chat-history-error" role="status">{historyError}</small>}
    </div>

    <div className="solmaria-manus-sidebar-footer"><img className="solmaria-manus-mark" src="/assets/solmaria-mark.svg" alt="" width={28} height={28}/><span>SolMar Celeris</span><button type="button" className="solmaria-chat-icon" title="Configurações de conectores" aria-label="Configurações de conectores" disabled={shortcutDisabled} onClick={openIntegrations}><Plug size={17}/></button></div>
   </aside>}
   <section className="solmaria-chat-main">
    <div className="solmaria-chat-topbar">{!historyOpen&&<button type="button" className="solmaria-chat-icon" title="Mostrar barra lateral" aria-label="Mostrar barra lateral" onClick={()=>setHistoryOpen(true)}><PanelLeftOpen size={19}/></button>}<span className="solmaria-manus-topbar-spacer" aria-hidden="true"/>{manusUsage&&<span className="solmaria-credit-label" role="status" title="Consumo real acumulado da última tarefa, em Célis">{manusUsage.credits===null?"Consumo não informado":manusUsage.credits.toLocaleString("pt-BR")+(manusUsage.credits===1?" Céli":" Célis")}{manusUsage.status==="running"?" · em uso":manusUsage.status==="waiting"?" · aguardando aprovação":manusUsage.status==="timeout"?" · última leitura":""}</span>}<div className="solmaria-manus-header-actions">{headerActions}</div></div>
    {creditPanel}
    {pilotNotice&&<div className="solmaria-marketing-publish"><strong>O piloto automático criou conteúdo.</strong><button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled} onClick={()=>void openPilotConversation(pilotNotice)}>Revisar e decidir se deseja publicar</button></div>}
    <div ref={scroll} className="solmaria-chat-scroll">
     {!messages.length?<div className="solmaria-chat-welcome">
      <h2>O que posso fazer por você?</h2>
      <div className="solmaria-chat-suggestions">
       <button type="button" disabled={shortcutDisabled} onClick={()=>setDocumentationOpen(true)}><FileText size={23}/><span>Documentação</span></button>
       <button type="button" disabled={shortcutDisabled} onClick={()=>setDiaryOpen(true)}><BookOpen size={23}/><span>Diário de atividades</span></button>
       <button type="button" disabled={shortcutDisabled} onClick={()=>chooseMarketing()}><Megaphone size={23}/><span>Marketing · Social Media</span></button>
       <button type="button" disabled={shortcutDisabled} onClick={()=>chooseResources()}><Package size={23}/><span>Controle de inventário e sustentabilidade</span></button>
       <button type="button" disabled={shortcutDisabled} onClick={()=>setMoreToolsOpen(v=>!v)} aria-expanded={moreToolsOpen}><MoreHorizontal size={23}/><span>Explore mais</span></button>
      </div>
      {moreToolsOpen&&<div className="solmaria-manus-more-tools"><button type="button" disabled={shortcutDisabled} onClick={openIntegrations}><Plug size={16}/> Conectores</button></div>}
     </div>:<div className="solmaria-chat-thread">{messages.map((m,i)=><article key={i} className={"solmaria-chat-message "+m.role}>{m.role==="assistant"&&<span className="solmaria-chat-avatar"><Bot size={19}/></span>}<div>{m.role==="assistant"?<ChatText content={m.content}/>:<p>{m.content}</p>}{m.role==="assistant"&&m.credits!==undefined&&<small className="solmaria-credit-label">{m.credits===null?"Consumo não informado":m.credits.toLocaleString("pt-BR")+(m.credits===1?" Céli":" Célis")+" · total da tarefa"}</small>}{m.artifactToken&&<SolmariaChatArtifacts key={m.artifactToken} token={m.artifactToken} initial={artifactCache[m.artifactToken]} request={request} canSaveInventory={isAdmin&&connected&&!m.marketingOutput&&!m.marketingMedia}/>}{m.marketingOutput&&!m.pilotDraft&&m.artifactToken&&<section className="solmaria-marketing-publish">{m.marketingSaved?.map(f=><a key={f.id} href={f.url} target="_blank" rel="noreferrer">{f.name} · Drive</a>)}<button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled||!connected} onClick={()=>void saveMarketingAgain(m,i)}>Conferir / salvar arquivos no Drive</button></section>}{m.pilotDraft&&<small>Rascunho do piloto · arquivamento somente após publicação confirmada.</small>}{!m.pilotDraft&&m.marketingSaved?.length&&!m.marketingOutput&&<section className="solmaria-marketing-publish">{m.marketingSaved.map(f=><a key={f.id} href={f.url} target="_blank" rel="noreferrer">{f.name} · Drive</a>)}</section>}{m.marketingMedia&&m.artifactToken&&isAdmin&&<div className="solmaria-marketing-publish"><span>Quer publicar este conteúdo?</span><button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled||!connected} onClick={()=>chooseMarketingPublish(m)}><ConnectorIcon name="Instagram" size={17}/> Preparar publicação no Instagram</button><small>Nada será publicado sem a sua aprovação da mídia e da legenda.</small></div>}{localAttachments[(active||"")+":"+i]?.length?localAttachments[(active||"")+":"+i].map((file,j)=><LocalAttachmentPreview key={j} file={file}/>):m.files?.map((f,j)=><small className="solmaria-chat-file" key={j}><FileText size={13}/>{f} · anexo da sessão anterior</small>)}{instagramHistory[(active||"")+":"+i]&&<div className="solmaria-chat-artifacts"><strong>Arte e legenda revisadas</strong>{instagramHistory[(active||"")+":"+i].items.map((item,j)=><AttachmentPreview key={j} name={"Arte "+(j+1)} mime={item.type==="video"?"video/mp4":"image/png"} url={item.url}/>)}<p>{instagramHistory[(active||"")+":"+i].caption}</p></div>}{m.url&&<a href={m.url} target="_blank" rel="noreferrer">Abrir no Google Drive</a>}</div></article>)}{resourceApproval&&<section className="solmaria-chat-proposal" aria-label="Confirmar registro de recursos"><strong>{resourceApproval.title}</strong><small>Revise os dados. Nada foi gravado ainda.</small>{resourceApproval.details.map((field,i)=><div key={i}><b>{field.label}</b><p>{field.value}</p></div>)}<div className="solmaria-chat-proposal-actions"><button type="button" className="solmaria-task-secondary" disabled={busy} onClick={()=>setResourceApproval(null)}>Descartar</button><button type="button" className="solmaria-task-primary" disabled={busy} onClick={()=>void confirmResourceWrite()}>Confirmar registro</button></div></section>}{instagramApproval&&<section className="solmaria-chat-proposal" aria-label="Prévia de publicação Instagram">
      <strong>Publicação pronta para aprovação</strong><small>@{instagramApproval.username} · {instagramApproval.type}</small>
      {instagramApproval.items.map((item,i)=><div key={i}>{item.type==="video"?<video src={item.url} controls playsInline preload="metadata" style={{maxWidth:"100%",maxHeight:440}}/>:<img src={item.url} alt={"Mídia "+(i+1)} referrerPolicy="no-referrer" style={{maxWidth:"100%",maxHeight:440,objectFit:"contain"}}/>}<a href={item.url} target="_blank" rel="noreferrer">Conferir mídia {i+1}</a></div>)}
      <b>Legenda</b><p style={{whiteSpace:"pre-wrap"}}>{instagramApproval.caption||"(Sem legenda)"}</p>
      <small>A publicação ainda não foi enviada. Confira a conta, todas as mídias e a legenda.</small>
      <div className="solmaria-chat-proposal-actions"><button type="button" className="solmaria-task-secondary" disabled={busy||!isAdmin} onClick={()=>void decideInstagram(false)}>Não publicar</button><button type="button" className="solmaria-task-primary" disabled={busy||!isAdmin} onClick={()=>void decideInstagram(true)}>Confirmar e publicar no Instagram</button></div>
     </section>}{proposal&&<section className="solmaria-chat-proposal" aria-label="Prévia do documento">
      <strong>{proposal.title}</strong>
      {proposal.operation==="delete_file"&&<small>Enviar à lixeira · nenhuma exclusão permanente</small>}
      {proposal.operation==="move_file"&&<small>Mover item</small>}
      {proposal.operation==="rename_file"&&<small>Renomear item</small>}
      {proposal.operation==="create_folder"&&<small>Criar pasta</small>}
      {proposal.template_file_name&&<small>Template: {proposal.template_file_name}</small>}
      {proposal.destination_folder_name&&<small>Destino: {proposal.destination_folder_name}</small>}{proposalImages.length>0&&<small>Imagens no documento: {proposalImages.map(f=>f.name).join(", ")}</small>}
      {proposal.target_file_name&&<small>Documento: {proposal.target_file_name}</small>}
      {proposal.fields?.map((field,i)=><div key={i}><b>{field.label}</b><p>{field.value}</p></div>)}
      {proposal.slides?.map((slide,i)=><div key={i}><b>{i+1}. {slide.title}</b><p>{slide.body}</p></div>)}
      {proposal.content&&<p>{proposal.content}</p>}
      {proposal.notes?.map((note,i)=><small key={i}>{note}</small>)}
      <div className="solmaria-chat-proposal-actions"><button type="button" className="solmaria-task-secondary" disabled={busy} onClick={()=>{setProposal(null);setProposalImages([]);}}>Descartar prévia</button><button type="button" className="solmaria-task-primary" disabled={busy} onClick={()=>void saveProposal()}>Confirmar e salvar no Drive</button></div>
     </section>}{busy&&<div className="solmaria-chat-thinking" role="status"><LoaderCircle className="solmaria-task-spin" size={18}/> SolMar.IA está processando…</div>}</div>}
    </div>
    <div className="solmaria-chat-bottom">
     {messages.length>0&&<div className="solmaria-chat-shortcuts" aria-label="Sugestões de prompts"><button type="button" disabled={shortcutDisabled} onClick={()=>chooseMarketing()}>Marketing</button><button type="button" disabled={shortcutDisabled} onClick={()=>setDocumentationOpen(true)}>Documentação</button><button type="button" disabled={shortcutDisabled} onClick={()=>setDiaryOpen(true)}>Diário de atividades</button></div>}
     {!connected&&<small role="status" className="solmaria-chat-history-error">Chat geral disponível. Conecte o Drive para as automações institucionais.</small>}
     {error&&<p className="solmaria-task-error" role="alert">{error}</p>}
     <form className="solmaria-chat-composer" onSubmit={event=>void send(event)}>
      {marketingMode&&<section className="solmaria-marketing-mode"><div className="solmaria-marketing-header"><Megaphone size={19}/><div><b>{marketingSource?"Preparar publicação":"Marketing · tarefa preparada"}</b><small>{marketingSource?"Instagram · revisão obrigatória":"Confira o prompt e os anexos antes de executar."}</small></div>{!marketingSource&&<button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled} onClick={chooseMarketing}>Editar briefing</button>}<button type="button" className="solmaria-chat-icon" disabled={shortcutDisabled} aria-label="Sair do modo Marketing" onClick={()=>{setMarketingMode(false);setMarketingSource(null);setMarketingRead(false);}}><X size={16}/></button></div>{marketingSource&&<label>Formato <select disabled={shortcutDisabled} value={marketingFormat} onChange={e=>setMarketingFormat(e.target.value)}><option value="post">Post</option><option value="carrossel">Carrossel</option><option value="story">Story</option><option value="reel">Reel</option></select></label>}</section>}
      {inventoryFilesMode&&<div className="solmaria-chat-selected"><Package size={14}/> Gerar planilha e BSC<button type="button" className="solmaria-chat-icon" disabled={shortcutDisabled} onClick={()=>setInventoryFilesMode(false)}><X size={14}/></button></div>}
      {resourcesMode&&<div className="solmaria-chat-selected"><Package size={14}/> Recursos e Sustentabilidade · {resourceWriteMode?"registro":"consulta"}<button type="button" className="solmaria-chat-icon" aria-label="Desativar consulta de recursos" disabled={shortcutDisabled} onClick={()=>{setResourcesMode(false);setInventoryFilesMode(false);}}><X size={14}/></button></div>}
      {videoMode&&<div className="solmaria-chat-selected"><Video size={14}/> {videoMode==="video_edit"?"Edição de vídeo":"Geração de vídeo"} <button type="button" className="solmaria-chat-icon" aria-label="Remover ferramenta de vídeo" onClick={()=>setVideoMode(false)}><X size={14}/></button></div>}
      {connectorIds.map(id=><div key={id} className="solmaria-chat-selected"><ConnectorIcon name={connectors.find(c=>c.id===id)?.name||"Conector"} size={16}/>{connectors.find(c=>c.id===id)?.name||"Conector"}<button type="button" className="solmaria-chat-icon" aria-label="Remover conector" onClick={()=>{setInstagramPromptReady(false);setConnectorIds(old=>old.filter(x=>x!==id));}}><X size={14}/></button></div>)}
      {selected&&<div className="solmaria-chat-selected"><FileText size={14}/>{selected.title}<button type="button" className="solmaria-chat-icon" aria-label="Remover tipo de atividade" onClick={()=>setSelected(null)}><X size={14}/></button></div>}
      {files.length>0&&<div className="solmaria-chat-files" aria-label="Anexos para enviar" tabIndex={0}>{files.map((f,i)=><div className="solmaria-chat-pending-file" key={i}><LocalAttachmentPreview file={f}/>{isAudioFile(f)&&<button className="sm-transcribe" type="button" disabled={shortcutDisabled} onClick={()=>void transcribeFile(f)}>Transcrever</button>}<button type="button" className="solmaria-chat-icon" disabled={voiceBusy||busy||locked||Boolean(proposal||instagramApproval||resourceApproval)} aria-label={"Remover "+f.name} onClick={()=>setFiles(old=>old.filter((_,j)=>i!==j))}><X size={14}/></button></div>)}</div>}
      {voiceBusy&&<div className={"solmaria-voice-status"+(voicePhase==="recording"?" is-recording":"")} role="status">
       {voicePhase==="recording"?<><span className="solmaria-voice-dot"/><span>Gravando · {Math.floor(voiceSeconds/60)}:{String(voiceSeconds%60).padStart(2,"0")}</span></>:<><LoaderCircle size={15} className="solmaria-task-spin"/><span>{voicePhase==="permission"?"Aguardando acesso ao microfone…":"Transcrevendo áudio com a Manus…"}</span></>}
       <button type="button" className="solmaria-chat-icon" title={voicePhase==="transcribing"?"Descartar resultado da transcrição":"Cancelar gravação"} aria-label={voicePhase==="transcribing"?"Descartar resultado da transcrição":"Cancelar gravação"} onClick={cancelVoice}><X size={16}/></button>
      </div>}
      <textarea ref={input} rows={selected||instagramPromptReady?8:2} value={draft} placeholder={marketingMode?"Descreva a campanha, conteúdo, análise ou edição…":resourcesMode&&resourceWriteMode?"Descreva o cadastro, movimentação ou ocorrência…":"Atribua uma tarefa à SolMar.IA…"} disabled={voiceBusy||busy||locked||Boolean(proposal||instagramApproval||resourceApproval)} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
      {draft.length>=8000&&<small className="solmaria-credit-label" role="status">{draft.length.toLocaleString("pt-BR")} / 50.000 caracteres{draft.length>50000?" · Reduza o texto antes de enviar":""}</small>}
       <div className="solmaria-chat-composer-actions"><input type="file" hidden multiple ref={attach} accept={ATTACHMENT_ACCEPT} onChange={e=>addFiles(e.target.files)}/><button type="button" className="solmaria-chat-icon" aria-label="Anexar arquivos" title="Anexar arquivos" disabled={voiceBusy||busy||locked||files.length>=MAX_ATTACHMENTS} onClick={()=>attach.current?.click()}><Plus size={19}/></button>{<div className="solmaria-connector-icons" aria-label="Conectores disponíveis">
      {connected&&<button type="button" title="Google Drive" aria-label="Google Drive" disabled={shortcutDisabled} onClick={openIntegrations}><ConnectorIcon name="Google Drive" size={17}/></button>}
      {!connectors.some(c=>/^instagram(?:\s|$)/i.test(c.name))&&<button type="button" title="Instagram · consultar disponibilidade" aria-label="Instagram · consultar disponibilidade" disabled={shortcutDisabled} onClick={openIntegrations}><ConnectorIcon name="Instagram" size={17}/></button>}
      {isAdmin&&connectors.map(connector=><button key={connector.id} type="button" title={connector.name} aria-label={connector.name} disabled={shortcutDisabled} aria-pressed={connectorIds.includes(connector.id)} onClick={()=>useConnectorShortcut(connector)}><ConnectorIcon name={connector.name} size={17}/></button>)}
     </div>}<button type="button" className="solmaria-chat-icon solmaria-manus-tools-button" title="Conectores e ferramentas" aria-label="Conectores e ferramentas" disabled={shortcutDisabled} onClick={openIntegrations}><Plug size={17}/></button><span className="solmaria-manus-composer-spacer"/><button type="button" className={"solmaria-chat-icon solmaria-voice-button"+(voicePhase==="recording"?" is-recording":"")} title={voicePhase==="recording"?"Parar e transcrever":"Gravar áudio e transcrever"} aria-label={voicePhase==="recording"?"Parar e transcrever":"Gravar áudio e transcrever"} disabled={busy||locked||Boolean(proposal||instagramApproval||resourceApproval)||voicePhase==="permission"||voicePhase==="transcribing"} onClick={()=>voicePhase==="recording"?stopVoice():void startVoice()}>{voicePhase==="recording"?<Square size={18} fill="currentColor"/>:<Mic size={20}/>}</button><button type="submit" className="solmaria-chat-send" disabled={!draft.trim()||voiceBusy||busy||locked||Boolean(selected&&!connected)||Boolean(proposal||instagramApproval||resourceApproval)} title={selected||videoMode||instagramPromptReady?"Confirmar e enviar prompt":"Enviar mensagem"} aria-label={selected||videoMode||instagramPromptReady?"Confirmar e enviar prompt":"Enviar mensagem"}><ArrowUp size={22}/></button></div>
     </form>
     {(selected||videoMode||instagramPromptReady||marketingMode||resourcesMode||inventoryFilesMode)&&<p className="solmaria-prompt-review-hint" role="status">{instagramPromptReady?"Confira e edite o prompt. Envie para gerar a arte e a legenda; a publicação só ocorrerá após aprovação da prévia.":"Confira e edite o prompt gerado. Clique em enviar para confirmar a execução."}</p>}
     <p className="solmaria-chat-disclaimer">Anexos são processados pela Manus. Revise as informações e confirme antes de alterar o Google Drive.</p>
    </div>
   </section>
   {inventoryOpen&&<SolmariaInventory initialDashboard={inventoryInitialDashboard} request={request} encodeAttachment={encodeManusAttachment} isAdmin={isAdmin} connected={connected} onClose={()=>setInventoryOpen(false)} onCreate={()=>{setInventoryOpen(false);chooseInventoryFiles();}}/>}
   {marketingOpen&&<SolmariaMarketing request={request} isAdmin={isAdmin} connected={connected} hasInstagram={connectors.some(c=>/^instagram(?:\s|$)/i.test(c.name))} initialFiles={files} initialDraft={draft} initialSkill={marketingSkill} onClose={()=>setMarketingOpen(false)} onGenerate={applyMarketingBrief} onOpenPilot={id=>void openPilotConversation(id)}/>}
   {documentationOpen&&<dialog ref={documentationDialog} className="solmaria-prompt-dialog solmaria-documentation-menu" onCancel={e=>{e.preventDefault();setDocumentationOpen(false);}}>
     <header className="solmaria-task-dialog-header"><div><p>SOLMAR.IA</p><h2>Documentação</h2></div><button type="button" className="solmaria-task-close" aria-label="Fechar" onClick={()=>setDocumentationOpen(false)}><X size={19}/></button></header>
     <div className="solmaria-documentation-body"><p>Escolha o documento que deseja elaborar ou atualizar.</p>
      {!connected&&!driveChecking&&<div className="solmaria-documentation-warning"><span>Google Drive indisponível. A edição pode ser iniciada, mas o salvamento exige uma conexão válida.</span>{isAdmin&&<button type="button" className="solmaria-task-secondary" disabled={driveSwitching} onClick={onSwitchDrive}>Reconectar Google Drive</button>}</div>}
      {options.map(s=><button key={s.title} type="button" className="solmaria-documentation-option" disabled={shortcutDisabled} onClick={()=>choose(s)}>{s.documentType==="Apresentação PowerPoint"?<Presentation size={24}/>:<FileText size={24}/>}<span><strong>{s.documentType==="POP"?"POP":s.documentType==="Ata de reunião"?"Ata de reunião":s.documentType==="Apresentação PowerPoint"?"Apresentações":s.title}</strong><small>{s.documentType==="POP"?"Procedimento Operacional Padrão":s.documentType==="Ata de reunião"?"Registro e organização de reuniões":s.documentType==="Apresentação PowerPoint"?"Editor de slides e geração automática":"Editar um documento existente"}</small></span></button>)}
     </div>
   </dialog>}
   {diaryOpen&&<SolmariaDiary encodeAttachment={encodeManusAttachment} connected={connected} request={request} transcribe={transcribe} initial={draft} close={()=>setDiaryOpen(false)}/>}
   {presentationOpen&&<SolmariaPresentationStudio client={client} connected={connected} request={request} encodeAttachment={encodeManusAttachment} initialFiles={files} onClose={()=>{setPresentationOpen(false);setDocumentationOpen(true);}}/>}
   {promptForm&&<SolmariaPromptForm title={promptForm.title} prompt={promptForm.prompt} files={files} client={client} connected={connected} request={request} encodeAttachment={encodeManusAttachment} onCancel={()=>{if(promptForm.kind==="document")setDocumentationOpen(true);setPromptForm(null);}} canReconnect={isAdmin} reconnecting={driveSwitching} onReconnect={onSwitchDrive} onGenerate={applyPromptForm}/>}
   {integrationsOpen&&<div className="solmaria-connectors-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setIntegrationsOpen(false);}}>
    <section className="solmaria-connectors-dialog" role="dialog" aria-modal="true" aria-label="Conectores da SolMar.IA">
     <header><div><strong>Conectores</strong><p>Gerencie as contas conectadas e selecione serviços para a próxima mensagem.</p></div><button type="button" className="solmaria-chat-icon" aria-label="Fechar conectores" onClick={()=>setIntegrationsOpen(false)}><X size={20}/></button></header>
     <div className="solmaria-connectors-list">
      <article><ConnectorIcon name="Google Drive" size={24}/><div><b>Google Drive</b><small>{driveChecking?"Verificando…":connected?"Conectado · institucional":"Não conectado ou autorização expirada"}</small><p>Localize pastas e arquivos pelo nome no chat. Alterações exigem confirmação.</p></div>{isAdmin&&<button type="button" className="solmaria-task-secondary" disabled={driveChecking||driveSwitching||shortcutDisabled} onClick={onSwitchDrive}>{driveSwitching?"Abrindo…":connected?"Trocar conta":"Conectar / reconectar"}</button>}</article>
      <article><Megaphone size={22}/><div><b>Marketing · Social Media</b><small>32 skills adaptadas</small><p>Planejamento, design, copy, análise, Reels e edição de vídeo. Publicação somente no Instagram mediante aprovação.</p></div><button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled} onClick={()=>chooseMarketing()}>Usar</button></article>
      {!connectors.some(c=>/^instagram(?:\s|$)/i.test(c.name))&&<article><ConnectorIcon name="Instagram" size={24}/><div><b>Instagram</b><small>{isAdmin?(connectorsLoading?"Verificando disponibilidade…":connectorError?"Falha na consulta · tente atualizar":"Não encontrado na lista autorizada"):"Disponível mediante autorização administrativa"}</small><p>Conta profissional. Publicações com aprovação e análise de métricas quando conectado.</p></div>{isAdmin&&<a href="https://manus.im/pt-br/connectors/instagram" target="_blank" rel="noreferrer">Conectar na Manus</a>}</article>}
      {isAdmin&&connectors.map(c=><article key={c.id}><ConnectorIcon name={c.name} size={24}/><div><b>{c.name}</b><small>Instalado na conta Manus</small><p>{c.description||"Integração externa para tarefas selecionadas."}</p></div><button type="button" aria-pressed={connectorIds.includes(c.id)} className="solmaria-task-secondary" disabled={busy||locked||Boolean(proposal||instagramApproval||resourceApproval)||(!connectorIds.includes(c.id)&&connectorIds.length>=4)} onClick={()=>toggleConnector(c.id)}>{connectorIds.includes(c.id)?"Selecionado":/^instagram(?:\s|$)/i.test(c.name)?"Consultar":"Selecionar"}</button>{/^instagram(?:\s|$)/i.test(c.name)&&<button type="button" className="solmaria-task-secondary" disabled={shortcutDisabled||!connected} onClick={chooseInstagram}>Publicar</button>}</article>)}
      {isAdmin&&<div className="solmaria-connectors-info"><p>Autorize Instagram, Canva, Runway, Kling, HeyGen, Higgsfield, Notion ou Google Calendar na Manus e atualize a lista. Use apenas contas institucionais.</p><a href="https://manus.im/app" target="_blank" rel="noreferrer">Abrir Manus</a><button type="button" className="solmaria-task-secondary" disabled={connectorsLoading} onClick={()=>void refreshConnectors()}>{connectorsLoading?"Consultando…":"Atualizar conectores"}</button>{connectorError&&<p role="alert">{connectorError}</p>}</div>}
      {!isAdmin&&<p className="solmaria-connectors-info">Conectores externos são reservados aos administradores nesta versão. O Drive institucional e as ferramentas gerais continuam disponíveis.</p>}
     </div>
     <footer><button type="button" className="solmaria-task-secondary" disabled={busy||locked||Boolean(proposal||instagramApproval||resourceApproval)||!isAdmin||!connected||!connectors.some(c=>/^instagram(?:\s|$)/i.test(c.name))} onClick={chooseInstagram}><ConnectorIcon name="Instagram" size={18}/> Publicar no Instagram</button><button type="button" className="solmaria-task-primary" onClick={()=>setIntegrationsOpen(false)}>Concluir</button></footer>
    </section>
   </div>}
  </main>
 );
}
