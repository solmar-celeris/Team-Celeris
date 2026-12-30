import {prepareAudio} from "./solmariaAudio";
import { MAX_ATTACHMENTS, ATTACHMENT_ACCEPT, mapAttachments, PROXY_UPLOAD_BYTES, MAX_ATTACHMENT_BYTES, isArchive } from "./solmariaAttachments";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ArrowLeft, Check, CheckCircle2, ChevronRight, ExternalLink,
  FileText, Folder, FolderOpen, LoaderCircle, Paperclip, Plus,
  ShieldCheck, X,
} from "lucide-react";
import "./solmaria-workspace.css";
import SolmariaDocumentStudio from "./SolmariaDocumentStudio";
import SolmariaChat from "./SolmariaChat";

type TaskType =
  | "create_document"
  | "update_document"
  | "create_folder"
  | "rename_file"
  | "move_file"
  | "trash_file";

type PickerMode = "destination" | "template" | "target";
type Step = "form" | "review" | "done";

type DriveItem = {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  modifiedTime?: string;
  parents?: string[];
};
type BrowserFolder = { id: string; name: string; mimeType: string };
type TemplateLayout = {
  text?: string;
  paragraphs?: string[];
  tables?: Array<{
    table_index?: number;
    rows?: Array<{
      row_index?: number;
      cells?: Array<{ column_index?: number; text?: string; blank?: boolean }>;
    }>;
  }>;
  fillable_fields?: Array<{
    label?: string;
    table_index?: number;
    row_index?: number;
    column_index?: number;
  }>;
};
type Proposal = {
  operation: "create_doc" | "update_doc" | "create_folder" | "move_file" | "rename_file" | "delete_file";
  title: string;
  content?: string;
  destination_folder_id: string | null;
  destination_folder_name?: string;
  template_file_id?: string | null;
  template_file_name?: string | null;
  template_file_mime_type?: string | null;
  template_layout?: TemplateLayout | null;
  output_format?: "document" | "presentation";
  slides?: Array<{ title: string; body: string }>;
  fields?: Array<{ label: string; value: string }>;
  target_file_id?: string | null;
  target_file_name?: string;
  rationale?: string;
  notes?: string[];
};
type EncodedAttachment = { name: string; mime_type: string; base64: string };
type ManusAttachment = EncodedAttachment | {name:string;mime_type:string;upload_token:string};
const MANUS_UPLOAD_MAX=MAX_ATTACHMENT_BYTES;

const GOOGLE_DOC = "application/vnd.google-apps.document";
const DEFAULT_POP_TEMPLATE_ID = "1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl";
const DEFAULT_POP_TEMPLATE: DriveItem = { id: DEFAULT_POP_TEMPLATE_ID, name: "Template POP SolMar Celeris (padrão)", mimeType: GOOGLE_DOC };
const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const taskCards: Array<{
  type: TaskType;
  title: string;
  description: string;
  icon: "file" | "refresh" | "folder" | "rename" | "move" | "trash";
}> = [
  { type: "create_document", title: "Criar documento", description: "Gerar POP, ata, relatório preliminar ou outro documento.", icon: "file" },
  { type: "update_document", title: "Atualizar documento", description: "Alterar somente os pontos que você indicar em um Google Docs.", icon: "refresh" },
  { type: "create_folder", title: "Criar pasta", description: "Criar uma pasta com o nome e no local definidos.", icon: "folder" },
  { type: "rename_file", title: "Renomear arquivo ou pasta", description: "Trocar o nome de um item selecionado.", icon: "rename" },
  { type: "move_file", title: "Mover arquivo ou pasta", description: "Mover um item escolhido para uma pasta de destino.", icon: "move" },
  { type: "trash_file", title: "Enviar para a lixeira", description: "Enviar o item selecionado para a lixeira do Drive.", icon: "trash" },
];

const taskLabels: Record<TaskType, string> = {
  create_document: "Criar documento",
  update_document: "Atualizar documento",
  create_folder: "Criar pasta",
  rename_file: "Renomear arquivo ou pasta",
  move_file: "Mover arquivo ou pasta",
  trash_file: "Enviar para a lixeira",
};

const documentTypes = [
  { value: "POP", label: "Procedimento Operacional Padrão (POP)" },
  { value: "Ata de reunião", label: "Ata de reunião" },
  { value: "Apresentação PowerPoint", label: "Apresentação PowerPoint" },
];

function isCompatibleTemplate(file: DriveItem, type: string) {
  return type === "Apresentação PowerPoint"
    ? file.mimeType === GOOGLE_SLIDES || file.mimeType === PPTX
    : file.mimeType === GOOGLE_DOC || file.mimeType === DOCX;
}

function fileFormatName(file: DriveItem) {
  if (file.mimeType === GOOGLE_DOC) return "Google Docs";
  if (file.mimeType === GOOGLE_SLIDES) return "Google Apresentações";
  if (file.mimeType === DOCX) return "Microsoft Word (.docx)";
  if (file.mimeType === PPTX) return "Microsoft PowerPoint (.pptx)";
  return file.mimeType.replace("application/vnd.google-apps.", "Google ");
}

const sectors = ["Gestão", "Financeiro", "Marketing", "Mecânica Naval", "Elétrica", "Telemetria"];

type NamingDetails = {
  procedureTitle: string;
  version: string;
  meetingName: string;
  meetingDate: string;
  documentTitle: string;
};

function localDateInputValue() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

function cleanNamePart(value: string) {
  return value.trim().replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").replace(/-+/g, "-").replace(/^[ ._-]+|[ ._-]+$/g, "");
}

function buildOutputName(documentType: string, sector: string, naming: NamingDetails) {
  const area = cleanNamePart(sector);
  const procedure = cleanNamePart(naming.procedureTitle);
  const meeting = cleanNamePart(naming.meetingName);
  const document = cleanNamePart(naming.documentTitle);
  const date = naming.meetingDate;
  const versionRaw = naming.version.trim().toLowerCase();
  const versionDigits = versionRaw.replace(/^v/, "");
  const version = /^\d{1,3}$/.test(versionDigits) ? "v" + versionDigits.padStart(2, "0") : "";

  if (documentType === "POP" && area && procedure && version) return ["POP", area, procedure, version].join(" - ");
  if (documentType === "Ata de reunião" && area && meeting && /^\d{4}-\d{2}-\d{2}$/.test(date)) return ["ATA", date, meeting, area].join(" - ");
  if (documentType === "Relatório técnico preliminar" && area && document && /^\d{4}-\d{2}-\d{2}$/.test(date)) return ["RELATÓRIO PRELIMINAR", area, document, date].join(" - ");
  if (documentType === "Apresentação PowerPoint" && area && meeting && /^\d{4}-\d{2}-\d{2}$/.test(date)) return ["APRESENTAÇÃO", meeting, area, date].join(" - ");
  if (documentType === "Documento livre" && area && document && /^\d{4}-\d{2}-\d{2}$/.test(date)) return ["DOCUMENTO", area, document, date].join(" - ");
  return "";
}

function defaultInstructions(taskType: TaskType, documentType: string) {
  if (taskType === "update_document") {
    return "Atualize somente as partes indicadas neste pedido. Preserve a estrutura, o conteúdo e a formatação das demais partes do documento. Use os anexos apenas como referência. Não faça melhorias paralelas nem invente informações; sinalize lacunas como [INFORMAR].";
  }
  if (taskType !== "create_document") return "";
  if (documentType === "POP") {
    return "Elabore um Procedimento Operacional Padrão (POP) com base no template selecionado. Descreva o procedimento informado, com etapas claras e sequência lógica. Use somente os dados fornecidos; não invente parâmetros, responsáveis, ferramentas, riscos ou critérios. Marque informações ausentes como [INFORMAR].";
  }
  if (documentType === "Ata de reunião") {
    return "Elabore a ata com base nos registros e anexos fornecidos. Organize pauta, participantes, assuntos tratados, decisões, encaminhamentos, responsáveis e prazos conforme o template. Registre somente o que estiver nas fontes; não invente presenças, deliberações ou datas. Marque lacunas como [INFORMAR].";
  }
  if (documentType === "Relatório técnico preliminar") {
    return "Organize as informações e evidências fornecidas em um relatório técnico preliminar, seguindo o template. Separe fatos observados, evidências, limitações e pendências quando houver dados para isso. Não conclua além do que as fontes permitem e não invente medições ou resultados.";
  }
  if (documentType === "Apresentação PowerPoint") {
    return "Prepare uma apresentação usando a estrutura e a identidade visual do template selecionado. Distribua o conteúdo em slides objetivos, com títulos claros e sequência lógica. Use somente as informações do pedido e dos anexos; não invente dados.";
  }
  return "Crie o documento solicitado seguindo a estrutura do template selecionado. Organize o conteúdo com clareza, use somente as informações fornecidas e não inclua seções ou informações fora do escopo do pedido. Marque lacunas como [INFORMAR].";
}

function taskGuidance(taskType: TaskType) {
  const guidance: Record<TaskType, string> = {
    create_document: "A SolMar.IA vai preparar o documento ou apresentação usando o template obrigatório, as instruções editáveis e os anexos selecionados.",
    update_document: "A SolMar.IA vai alterar somente o documento selecionado e os trechos descritos nas instruções. As demais partes devem ser preservadas.",
    create_folder: "A SolMar.IA vai criar somente a pasta com o nome informado, dentro da pasta de destino selecionada.",
    rename_file: "A SolMar.IA vai renomear somente o item selecionado, usando o novo nome informado.",
    move_file: "A SolMar.IA vai mover somente o item selecionado para a pasta de destino escolhida.",
    trash_file: "A SolMar.IA vai enviar somente o item selecionado para a lixeira do Drive, sem exclusão permanente.",
  };
  return guidance[taskType];
}

async function encodeAttachment(file: File): Promise<EncodedAttachment> {
  if (file.size > 5 * 1024 * 1024) throw new Error(file.name + " excede o limite de 5 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return {
    name: file.name,
    mime_type: file.type || "application/octet-stream",
    base64: btoa(binary),
  };
}

function BadgeConfidence({ value }: { value: string }) {
  const label = value === "alta" ? "Alta confiança" : value === "baixa" ? "Baixa confiança" : "Confiança média";
  return <span className={"solmaria-source-confidence " + value}>{label}</span>;
}

export default function SolmariaWorkspace({
  client, userId, isAdmin, onClose, initialResources = false, initialDashboard = false,
}: {
  client: SupabaseClient;
  userId: string;
  isAdmin: boolean;
  onClose?: () => void;
  initialResources?: boolean;
  initialDashboard?: boolean;
}) {
  const [connected, setConnected] = useState(false);
  const [checking, setChecking] = useState(true);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [taskOpen, setTaskOpen] = useState(false);
  const [taskType, setTaskType] = useState<TaskType>("create_document");
  const [step, setStep] = useState<Step>("form");
  const [documentType, setDocumentType] = useState("POP");
  const [sector, setSector] = useState("");
  const [author, setAuthor] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [documentNumber, setDocumentNumber] = useState("");
  const [referenceLink, setReferenceLink] = useState("");
  const [desiredName, setDesiredName] = useState("");
  const [procedureTitle, setProcedureTitle] = useState("");
  const [version, setVersion] = useState("v01");
  const [meetingName, setMeetingName] = useState("");
  const [meetingDate, setMeetingDate] = useState(localDateInputValue());
  const [documentTitle, setDocumentTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [instructionsCustomized, setInstructionsCustomized] = useState(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [sourceAnalysis, setSourceAnalysis] = useState<Record<string, unknown> | null>(null);
  const [sourceDetection, setSourceDetection] = useState<{
    document_type?: string; sector?: string; title?: string; procedure_title?: string;
    meeting_name?: string; meeting_date?: string; document_title?: string;
    subject?: string; summary?: string; objective?: string; author?: string;
    reviewer?: string; document_number?: string; reference_link?: string;
    confidence?: string; reason?: string;
  } | null>(null);
  const [analyzingSource, setAnalyzingSource] = useState(false);
  const [sourceAnalysisError, setSourceAnalysisError] = useState("");
  const sourceAnalysisRequest = useRef(0);
  const [destinationFolder, setDestinationFolder] = useState<{ id: string; name: string } | null>(null);
  const [templateFile, setTemplateFile] = useState<DriveItem | null>(null);
  const [targetFile, setTargetFile] = useState<DriveItem | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<PickerMode>("destination");
  const [browserStack, setBrowserStack] = useState<Array<{ id: string; name: string }>>([]);
  const [browserFolders, setBrowserFolders] = useState<BrowserFolder[]>([]);
  const [browserFiles, setBrowserFiles] = useState<DriveItem[]>([]);
  const [browserLoading, setBrowserLoading] = useState(false);
  const [browserSearch, setBrowserSearch] = useState("");
  const [browserError, setBrowserError] = useState("");

  const [preparing, setPreparing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [prepareMessage, setPrepareMessage] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [completion, setCompletion] = useState<{ message: string; url?: string; name?: string } | null>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const queuedChatAnalysis = useRef(false);
  const [chatCompletion, setChatCompletion] = useState<{message:string;name?:string;url?:string;id:string}|null>(null);

  async function driveAction(action: string, extra: Record<string, unknown> = {}) {
    const { data, error: invokeError } = await client.functions.invoke("google-drive", {
      body: { action, ...extra },
    });
    if (invokeError) {
      const context = (invokeError as Error & { context?: unknown }).context;
      if (context instanceof Response) {
        try {
          const payload = await context.clone().json();
          if (typeof payload?.error === "string") throw new Error(payload.error);
        } catch (cause) {
          if (cause instanceof Error && cause.message !== "Unexpected end of JSON input") throw cause;
        }
      }
      throw new Error(invokeError.message || "Falha ao acessar o Google Drive.");
    }
    if (data?.error) throw new Error(String(data.error));
    return data || {};
  }

  const [lastManusUsage,setLastManusUsage]=useState<{credits:number|null;status:string}|null>(null);
  const usageRun=useRef(0);
  const [accountUsage,setAccountUsage]=useState<{available_credits:number|null;recent_consumed_credits:number|null;recent_entry_count:number|null;has_more:boolean|null;checked_at:string}|null>(null);
  const [usageOpen,setUsageOpen]=useState(false);
  const [usageLoading,setUsageLoading]=useState(false);
  const [usageError,setUsageError]=useState("");
  async function refreshUsage(openPanel=false){
    if(usageLoading)return;
    if(openPanel)setUsageOpen(true);setUsageLoading(true);setUsageError("");
    try{const result=await request({action:"manus_usage"});setAccountUsage(result);}
    catch(cause){setUsageError(cause instanceof Error?cause.message:"Não foi possível consultar o saldo de Célis.");}
    finally{setUsageLoading(false);}
  }
  useEffect(()=>{void refreshUsage();},[isAdmin,userId]);
  useEffect(()=>{const refresh=()=>{if(document.visibilityState==="visible")void refreshUsage();};window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);return()=>{window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh);};},[isAdmin,userId,usageLoading]);
  async function request(payload: Record<string, unknown>) {
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente no Team Celeris.");
    const send = async (data: Record<string, unknown>) => {
      const action=String(data.action||"");
      const {data:{session:latest}}=await client.auth.getSession();
      if(!latest?.access_token)throw Object.assign(new Error("Sua sessão expirou. Entre novamente no Team Celeris."),{status:401});
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),action==="manus_poll"?120000:240000);
      let response:Response;
      try {
        response=await fetch("/api/solmaria/agent", {
          method:"POST",headers:{Authorization:"Bearer "+latest.access_token,apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,"x-supabase-url":import.meta.env.VITE_SUPABASE_URL,"Content-Type":"application/json"},
          body:JSON.stringify(data),signal:controller.signal
        });
        const result=await response.json().catch(()=>null);
        if(!response.ok)throw Object.assign(new Error(result?.error||"Servidor SolMar.IA retornou HTTP "+response.status+" ("+action+")."),{status:response.status});
        if(!result||typeof result!=="object")throw Object.assign(new Error("Resposta inválida do servidor SolMar.IA ("+action+")."),{status:502});
        return result;
      }catch(error){
        if(typeof (error as {status?:number})?.status==="number")throw error;
        throw Object.assign(new Error(action==="manus_poll"?"Conexão interrompida ao consultar a tarefa Manus.": "Falha de comunicação com a SolMar.IA ("+action+"). A solicitação pode ter chegado ao servidor; confira a tarefa na Manus antes de reenviar."),{status:503});
      }finally{clearTimeout(timer);}
    };
    let initial;
    try{initial=await send(payload);}catch(error){
      // Never replay a task creation, approval or mutation when the result is uncertain.
      if(!["workflow_settings","list_connectors","manus_usage","chat_files","status"].includes(String(payload.action))||![408,425,429,500,502,503,504,520,522,523,524].includes(Number((error as {status?:number})?.status)))throw error;
      await new Promise(resolve=>setTimeout(resolve,1800));initial=await send(payload);
    }
    if (!initial.pending) return initial;
    const run=++usageRun.current;
    setLastManusUsage({credits:null,status:"running"});
    const token = initial.job_token;
    if (typeof token !== "string") throw new Error("Tarefa Manus inválida.");
    // Detect short completions sooner; reduce polling load for long-running jobs.
    const started = Date.now();
    let backoff = 0,failures=0;
    while (Date.now() - started < 55 * 60 * 1000) {
      const elapsed = Date.now() - started;
      const interval = elapsed < 30000 ? 3000 : elapsed < 120000 ? 5000 : 8000;
      await new Promise(resolve => setTimeout(resolve, Math.max(interval, backoff) + Math.floor(Math.random() * 400)));
      let result;
      try {
        result = await send({ action: "manus_poll", job_token: token });
        backoff = 0;failures=0;
      } catch (cause) {
        const status=Number((cause as {status?:number})?.status);
        if(![408,425,429,500,502,503,504,520,522,523,524].includes(status))throw cause;
        // Poll the SAME signed job token. No repeated task creation or Instagram approval.
        failures++;if(failures>8)throw Error("Não foi possível restabelecer a consulta à tarefa Manus após várias tentativas. Ela pode continuar em execução. Confira a conta Manus antes de reenviar.");
        backoff = Math.min(60000, Math.max(5000, backoff * 2));
        continue;
      }
      if(run===usageRun.current&&Object.prototype.hasOwnProperty.call(result,"credits"))setLastManusUsage({credits:typeof result.credits==="number"&&Number.isSafeInteger(result.credits)?result.credits:null,status:typeof result.credit_status==="string"?result.credit_status:result.pending?"running":"stopped"});
      if(result.task_error)throw new Error(result.task_error);
      if (!result.pending) {
        void refreshUsage();
        if (initial.proposal) return { ...result, proposal: { ...initial.proposal, ...result.generated }, needs_input: false, message: "Revise o conteúdo elaborado pela Manus antes de salvar." };
        return result;
      }
    }
    if(run===usageRun.current)setLastManusUsage(old=>old?{...old,status:"timeout"}:old);
    throw new Error("A Manus ainda não concluiu a tarefa. Consulte a conta institucional antes de iniciar outra.");
  }

  const uploadCache=useRef(new WeakMap<File,{promise:Promise<ManusAttachment>;expires:number}>());
  async function encodeManusAttachment(file:File):Promise<ManusAttachment>{
    file=await prepareAudio(file);
    if(!file.size)throw Error(file.name+" está vazio.");
    if(file.size<=256*1024&&!isArchive(file)&&!/^video\//i.test(file.type))return encodeAttachment(file);
    if(file.size>MANUS_UPLOAD_MAX)throw new Error(file.name+" ultrapassa 512 MB, limite da Manus.");
    const cached=uploadCache.current.get(file);
    if(cached&&cached.expires>Date.now())return cached.promise;
    const promise=(async()=>{
      const mime=isArchive(file)?"application/zip":file.type||"application/octet-stream";
      if(file.size<=PROXY_UPLOAD_BYTES){
        const {data:{session}}=await client.auth.getSession();
        if(!session?.access_token)throw Error("Sessão expirada. Entre novamente no Team Celeris.");
        let response:Response;
        try{response=await fetch("/api/solmaria/agent",{method:"POST",headers:{Authorization:"Bearer "+session.access_token,apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,"x-supabase-url":import.meta.env.VITE_SUPABASE_URL,"Content-Type":"application/octet-stream","x-solmaria-upload":"1","x-file-name":encodeURIComponent(file.name),"x-file-size":String(file.size)},body:file});}
        catch{throw Error("Não foi possível enviar "+file.name+" ao servidor Team Celeris. Confira a conexão e tente novamente.");}
        const result=await response.json().catch(()=>({}));
        if(!response.ok||typeof result.upload_token!=="string")throw Error(result.error||"Falha no envio de "+file.name+" (HTTP "+response.status+").");
        return {name:file.name,mime_type:mime,upload_token:result.upload_token};
      }
      const result=await request({action:"manus_upload",filename:file.name,size:file.size});
      if(typeof result.upload_url!=="string"||typeof result.upload_token!=="string")throw Error("A Manus não autorizou o upload.");
      let response:Response;
      try{response=await fetch(result.upload_url,{method:"PUT",body:new Blob([file]),credentials:"omit",redirect:"manual"});}
      catch{throw Error("O envio direto de "+file.name+" falhou (rede, CORS ou URL expirada). Para usar a rota alternativa do servidor, divida os vídeos em arquivos de até 90 MiB.");}
      if(!response.ok)throw Error("Falha no upload direto de "+file.name+" (HTTP "+response.status+"). Tente novamente ou use arquivos de até 90 MiB.");
      return {name:file.name,mime_type:mime,upload_token:result.upload_token};
    })();
    uploadCache.current.set(file,{promise,expires:Date.now()+46*3600000});
    try{return await promise;}catch(e){uploadCache.current.delete(file);throw e;}
  }

  async function refreshDriveStatus() {
    setChecking(true);
    try {
      const data = await driveAction("status",{verify_connection:true});
      setConnected(Boolean(data.connected));
      if(data.reauthorization_required)setError("A autorização do Google Drive expirou. Reconecte a conta institucional em Conectores e habilidades.");
    } catch (cause) {
      setConnected(false);
      setError(cause instanceof Error ? cause.message : "Falha ao verificar a conexão com o Drive.");
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => { void refreshDriveStatus(); }, [client]);

  async function switchDriveAccount() {
    if (!isAdmin || switchingAccount) return;
    setSwitchingAccount(true);
    setError("");
    try {
      const data = await driveAction("start");
      if (!data.auth_url) throw new Error("URL de autorização ausente.");
      window.location.assign(String(data.auth_url));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao iniciar a troca da conta Google.");
      setSwitchingAccount(false);
    }
  }

  function resetTask(type: TaskType) {
    setTaskType(type);
    setStep("form");
    setDocumentType("POP");
    setSector("");
    setAuthor("");
    setReviewer("");
    setDocumentNumber("");
    setReferenceLink("");
    setDesiredName("");
    setProcedureTitle("");
    setVersion("v01");
    setMeetingName("");
    setMeetingDate(localDateInputValue());
    setDocumentTitle("");
    setInstructions(defaultInstructions(type, "POP"));
    setInstructionsCustomized(false);
    sourceAnalysisRequest.current++;
    sourceAnalysisRequest.current++;
    setAttachments([]);
    setSourceAnalysis(null);
    setSourceDetection(null);
    setAnalyzingSource(false);
    setSourceAnalysisError("");
    setDestinationFolder(null);
    setTemplateFile(type === "create_document" ? DEFAULT_POP_TEMPLATE : null);
    setTargetFile(null);
    setProposal(null);
    setPrepareMessage("");
    setQuestions([]);
    setCompletion(null);
    setError("");
    setNotice("");
    setTaskOpen(true);
  }


  function closeTask() {
    if (preparing || executing) return;
    setTaskOpen(false);
    setPickerOpen(false);
  }

  function needsTarget() {
    return ["update_document", "rename_file", "move_file", "trash_file"].includes(taskType);
  }
  function needsDestination() {
    return ["create_document", "create_folder", "move_file"].includes(taskType);
  }
  function needsInstructions() {
    return ["create_document", "update_document"].includes(taskType);
  }
  function needsTemplate() {
    return taskType === "create_document";
  }
  function needsName() {
    return ["create_folder", "rename_file"].includes(taskType);
  }

  const namingDetails: NamingDetails = { procedureTitle, version, meetingName, meetingDate, documentTitle };
  const outputName = taskType === "create_document" ? buildOutputName(documentType, sector, namingDetails) : "";

  function canPrepare() {
    if (!connected || preparing || executing) return false;
    if (needsName() && !desiredName.trim()) return false;
    if (taskType === "create_document" && !outputName) return false;
    if (taskType === "create_document" && attachments.length === 0) return false;
    if (taskType === "create_document" && (!sourceAnalysis || analyzingSource)) return false;
    if (needsDestination() && !destinationFolder) return false;
    if (needsTarget() && !targetFile) return false;
    if (needsInstructions() && !instructions.trim()) return false;
    if (needsTemplate() && (!templateFile || !isCompatibleTemplate(templateFile, documentType))) return false;
    if (taskType === "update_document" && targetFile?.mimeType !== GOOGLE_DOC) return false;
    return true;
  }

  async function openPicker(mode: PickerMode) {
    if (!connected) return;
    setPickerMode(mode);
    setPickerOpen(true);
    setBrowserError("");
    setBrowserSearch("");
    setBrowserStack([]);
    await loadBrowserItems("root");
  }

  async function loadBrowserItems(parentId: string, search = "") {
    setBrowserLoading(true);
    setBrowserError("");
    try {
      const [folderData, fileData] = await Promise.all([
        driveAction("list_folders", { parent_folder_id: parentId, search }),
        driveAction("list_files", { parent_folder_id: parentId, search }),
      ]);
      setBrowserFolders(Array.isArray(folderData.files) ? folderData.files : []);
      setBrowserFiles((Array.isArray(fileData.files) ? fileData.files : [])
        .filter((file: DriveItem) => file.mimeType !== "application/vnd.google-apps.folder"));
    } catch (cause) {
      setBrowserError(cause instanceof Error ? cause.message : "Não foi possível abrir esta pasta.");
    } finally {
      setBrowserLoading(false);
    }
  }

  async function enterFolder(folder: BrowserFolder) {
    const next = [...browserStack, { id: folder.id, name: folder.name }];
    setBrowserStack(next);
    await loadBrowserItems(folder.id);
  }

  async function goToCrumb(index: number) {
    const next = browserStack.slice(0, index + 1);
    setBrowserStack(next);
    await loadBrowserItems(next[next.length - 1]?.id || "root");
  }

  function chooseDestination() {
    const current = browserStack[browserStack.length - 1];
    if (!current) {
      setBrowserError("Entre em uma pasta para selecioná-la. A raiz do Drive não será escolhida automaticamente.");
      return;
    }
    setDestinationFolder(current);
    setPickerOpen(false);
    setNotice("Pasta de destino selecionada: " + browserStack.map(item => item.name).join(" / "));
  }

  function chooseTarget(item: DriveItem) {
    if (taskType === "update_document" && item.mimeType !== GOOGLE_DOC) {
      setBrowserError("Para atualizar conteúdo, selecione um arquivo Google Docs.");
      return;
    }
    setTargetFile(item);
    setPickerOpen(false);
    setNotice("Item selecionado: " + item.name);
  }

  function chooseTemplate(item: DriveItem) {
    if (!isCompatibleTemplate(item, documentType)) {
      setBrowserError(documentType === "Apresentação PowerPoint"
        ? "Para uma apresentação, selecione um arquivo PowerPoint (.pptx) ou Google Apresentações."
        : "Para este documento, selecione um arquivo Word (.docx) ou Google Docs.");
      return;
    }
    setTemplateFile(item);
    setPickerOpen(false);
    setNotice("Template selecionado: " + item.name);
  }

  function applySourceDetection(detection: NonNullable<typeof sourceDetection>) {
    if (!instructionsCustomized && detection.document_type && documentTypes.some(item => item.value === detection.document_type)) {
      setDocumentType(detection.document_type);
      if (detection.document_type === "POP") { if (!templateFile || templateFile.id === DEFAULT_POP_TEMPLATE_ID) setTemplateFile(DEFAULT_POP_TEMPLATE); }
      else if (templateFile?.id === DEFAULT_POP_TEMPLATE_ID) setTemplateFile(null);
      if (!instructionsCustomized) setInstructions(defaultInstructions(taskType, detection.document_type));
    }
    if (detection.sector && sectors.includes(detection.sector)) setSector(detection.sector);
    if (detection.procedure_title) setProcedureTitle(detection.procedure_title);
    if (detection.meeting_name) setMeetingName(detection.meeting_name);
    if (detection.meeting_date) setMeetingDate(detection.meeting_date);
    if (detection.document_title) setDocumentTitle(detection.document_title);
    if (detection.author) setAuthor(detection.author);
    if (detection.reviewer) setReviewer(detection.reviewer);
    if (detection.document_number) setDocumentNumber(detection.document_number);
    if (detection.reference_link) setReferenceLink(detection.reference_link);
  }

  async function analyzeUploadedFiles(files: File[]) {
    const requestId = ++sourceAnalysisRequest.current;
    setAnalyzingSource(true);
    setSourceAnalysisError("");
    setSourceAnalysis(null);
    setSourceDetection(null);
    try {
      const encoded = await mapAttachments(files,encodeManusAttachment);
      const result = await request({ action: "analyze_source", attachments: encoded });
      if (requestId !== sourceAnalysisRequest.current) return;
      if (!result.source_analysis || !result.detection) throw new Error("A análise não retornou os dados do arquivo.");
      setSourceAnalysis(result.source_analysis as Record<string, unknown>);
      const detection = result.detection as NonNullable<typeof sourceDetection>;
      setSourceDetection(detection);
      applySourceDetection(detection);
      setNotice("Leitura inicial concluída. Confira os dados detectados antes de continuar.");
    } catch (cause) {
      if (requestId !== sourceAnalysisRequest.current) return;
      setSourceAnalysisError(cause instanceof Error ? cause.message : "Não foi possível analisar o arquivo.");
    } finally {
      if (requestId === sourceAnalysisRequest.current) setAnalyzingSource(false);
    }
  }

  useEffect(() => {
    if (taskOpen && queuedChatAnalysis.current && attachments.length) {
      queuedChatAnalysis.current = false;
      void analyzeUploadedFiles(attachments);
    }
  }, [taskOpen, attachments]);

  function addAttachments(list: FileList | null) {
    if (!list) return;
    const incoming = Array.from(list);
    if(incoming.some(f=>f.size>MANUS_UPLOAD_MAX)){setError("O limite da Manus é de 512 MB por arquivo.");return;}
    if(attachments.length+incoming.length>MAX_ATTACHMENTS){setError("Envie até "+MAX_ATTACHMENTS+" anexos por tarefa ou reúna os arquivos em ZIP.");return;}
    const next = [...attachments,...incoming];
    if (next.length === attachments.length) return;
    setAttachments(next);
    if (attachmentInput.current) attachmentInput.current.value = "";
    if (taskType === "create_document" || taskType === "update_document") void analyzeUploadedFiles(next);
  }

  function removeAttachment(index: number) {
    const next = attachments.filter((_, currentIndex) => currentIndex !== index);
    setAttachments(next);
    setSourceAnalysis(null);
    setSourceDetection(null);
    if (next.length && (taskType === "create_document" || taskType === "update_document")) {
      void analyzeUploadedFiles(next);
    } else {
      sourceAnalysisRequest.current++;
      setAnalyzingSource(false);
      setSourceAnalysisError("");
    }
  }

  async function prepareTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPrepare()) return;
    setPreparing(true);
    setError("");
    setNotice("");
    setQuestions([]);
    setProposal(null);
    try {
      const encoded = await mapAttachments(attachments,encodeManusAttachment);
      const result = await request({
        action: "prepare_task",
        task_type: taskType,
        document_type: documentType,
        sector: sector || null,
        desired_name: taskType === "create_document" ? outputName : desiredName.trim(),
        document_metadata: taskType === "create_document" ? {
          author: author.trim(),
          reviewer: reviewer.trim(),
          document_number: documentNumber.trim(),
          reference_link: referenceLink.trim(),
        } : null,
        naming: {
          procedure_title: procedureTitle,
          version,
          meeting_name: meetingName,
          meeting_date: meetingDate,
          document_title: documentTitle,
        },
        instructions: instructions.trim(),
        destination_folder_id: destinationFolder?.id || null,
        target_file_id: targetFile?.id || null,
        template_file_id: templateFile?.id || null,
        source_analysis: sourceAnalysis,
        attachments: encoded,
      });
      if (result.needs_input) {
        setQuestions(Array.isArray(result.questions) ? result.questions.map(String) : []);
        setPrepareMessage(String(result.message || "A tarefa precisa de mais informações."));
        return;
      }
      if (!result.proposal) throw new Error("A SolMar.IA não retornou uma tarefa para revisão.");
      setProposal(result.proposal as Proposal);
      setPrepareMessage(String(result.message || "Revise os dados antes de executar."));
      setStep("review");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao preparar a tarefa.");
    } finally {
      setPreparing(false);
    }
  }

  async function executeTask() {
    if (!proposal || executing) return;
    const actionDescription = proposal.operation === "delete_file"
      ? "enviar o item selecionado para a lixeira"
      : proposal.operation === "move_file"
        ? "mover o item selecionado"
        : proposal.operation === "rename_file"
          ? "renomear o item selecionado"
          : proposal.operation === "update_doc"
            ? "atualizar o Google Docs selecionado"
            : proposal.operation === "create_folder"
              ? "criar a pasta solicitada"
              : "criar o documento solicitado";
    if (!window.confirm("Confirma " + actionDescription + " no Google Drive?")) return;
    setExecuting(true);
    setError("");
    try {
      const result = await request({ action: "execute", proposal });
      const file = result.file || {};
      const url = file.webViewLink
        || (file.id ? "https://drive.google.com/open?id=" + encodeURIComponent(file.id) : "");
      setCompletion({
        message: String(result.message || "Tarefa concluída no Google Drive."),
        name: String(file.name || proposal.title),
        url,
      });
      setChatCompletion({id:crypto.randomUUID(),message:String(result.message || "Tarefa concluída no Google Drive."),name:String(file.name || proposal.title),url});
      setStep("done");
      setNotice("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao executar a tarefa.");
    } finally {
      setExecuting(false);
    }
  }

  const isTargetFolderAllowed = taskType !== "update_document";

  return (
    <section className="solmaria-task-page solmaria-manus-layout" aria-label="SolMar.IA Drive">
      <SolmariaChat
        key={userId}
        initialResources={initialResources} initialDashboard={initialDashboard}
        client={client}
        userId={userId}
        connected={connected}
        isAdmin={isAdmin}
        locked={taskOpen}
        request={request}
        encodeAttachment={encodeAttachment}
        encodeManusAttachment={encodeManusAttachment}
        suggestions={documentTypes.map(item => ({title:item.label,documentType:item.value,prompt:defaultInstructions("create_document",item.value)}))}
        updatePrompt={defaultInstructions("update_document","")}
        onSwitchDrive={()=>void switchDriveAccount()}
        driveChecking={checking}
        driveSwitching={switchingAccount}
        completion={chatCompletion}
        manusUsage={lastManusUsage}
        headerActions={<>
          {<button type="button" className="solmaria-credit-button" onClick={()=>{setUsageOpen(!usageOpen);if(!usageOpen)void refreshUsage();}} aria-expanded={usageOpen} title="Consultar saldo real de Célis"><img className="solmaria-celis-icon" src="/assets/celis.png" width={20} height={20} alt="" aria-hidden="true"/>{accountUsage?.available_credits!=null?accountUsage.available_credits.toLocaleString("pt-BR")+(accountUsage.available_credits===1?" Céli":" Célis"):usageLoading?"Célis · consultando…":"Célis · indisponível"}</button>}
          {onClose && <button type="button" className="solmaria-task-close" onClick={onClose} title="Fechar SolMar.IA" aria-label="Fechar SolMar.IA"><X size={20} /></button>}
        </>}
        creditPanel={usageOpen&&<section className="solmaria-credit-panel" aria-label="Saldo de Célis">
        <div><strong>Célis disponíveis</strong><b>{accountUsage?.available_credits!=null?accountUsage.available_credits.toLocaleString("pt-BR"):"—"}</b></div>
        {isAdmin&&<div><strong>Célis consumidos nos últimos {accountUsage?.recent_entry_count??100} lançamentos</strong><b>{accountUsage?.recent_consumed_credits!=null?accountUsage.recent_consumed_credits.toLocaleString("pt-BR"):"—"}</b><small>Débitos brutos da conta vinculada, não apenas do Team Celeris. 1 Céli equivale a 1 crédito do provedor.{accountUsage?.has_more?" Existem lançamentos anteriores.":""}</small></div>}
        <div className="solmaria-credit-panel-actions"><button type="button" onClick={()=>void refreshUsage()} disabled={usageLoading}>{usageLoading?"Consultando…":"Atualizar"}</button><button type="button" onClick={()=>setUsageOpen(false)} aria-label="Fechar saldo de Célis"><X size={16}/></button></div>
        {accountUsage&&<small>Consulta: {new Date(accountUsage.checked_at).toLocaleString("pt-BR")} · Saldo consultado na API</small>}{usageError&&<small role="alert">{usageError}</small>}
      </section>}
      />
      {notice && !taskOpen && <p className="solmaria-task-notice" role="status">{notice}</p>}
      {error && !taskOpen && <p className="solmaria-task-error" role="alert">{error}</p>}
      
      {taskOpen && (
        <div className="solmaria-task-overlay" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget) closeTask();
        }}>
          <section className={"solmaria-task-dialog" + (step === "review" && taskType === "create_document" && proposal?.output_format !== "presentation" ? " is-document-review" : "")} role="dialog" aria-modal="true" aria-labelledby="solmaria-task-dialog-title">
            <header className="solmaria-task-dialog-header">
              <div>
                <p>ATIVIDADE AUTOMATIZADA</p>
                {lastManusUsage&&<small className="solmaria-credit-label" role="status">Última tarefa: {lastManusUsage.credits===null?"consumo não informado":lastManusUsage.credits.toLocaleString("pt-BR")+(lastManusUsage.credits===1?" Céli":" Célis")}{lastManusUsage.status==="running"?" · em processamento":""}</small>}
                <h2 id="solmaria-task-dialog-title">{step === "form" ? "Configurar tarefa" : step === "review" ? "Revisar e confirmar" : "Tarefa concluída"}</h2>
              </div>
              <button type="button" className="solmaria-task-close" onClick={closeTask} disabled={preparing || executing} aria-label="Fechar"><X size={19} /></button>
            </header>

            {step === "form" && (
              <form className="solmaria-task-form" onSubmit={event => void prepareTask(event)}>
                {["create_document", "update_document"].includes(taskType) && (
                  <section className="solmaria-source-first">
                    <div className="solmaria-source-first-heading">
                      <span className="solmaria-source-step">1</span>
                      <div>
                        <b>Comece pelo arquivo de origem</b>
                        <small>Envie o material primeiro. A SolMar.IA vai identificar o assunto, título, setor e tipo de documento antes de mostrar as demais opções.</small>
                      </div>
                    </div>
                    <input ref={attachmentInput} type="file" hidden multiple onChange={event => addAttachments(event.target.files)} accept={ATTACHMENT_ACCEPT} />
                    <button type="button" className="solmaria-source-upload" onClick={() => attachmentInput.current?.click()} disabled={analyzingSource || attachments.length >= MAX_ATTACHMENTS}>
                      <Paperclip size={19} />
                      <span>{attachments.length ? "Adicionar outro arquivo" : "Selecionar arquivo(s)"}</span>
                      <small>PDF, Word, Excel, PowerPoint, imagens, áudio, vídeo e ZIP · até 30 anexos, 512 MB por arquivo no envio direto</small>
                    </button>
                    {attachments.map((file, index) => (
                      <div className="solmaria-task-attachment" key={file.name + index}>
                        <FileText size={14} /><span>{file.name}</span><small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>
                        <button type="button" onClick={() => removeAttachment(index)} aria-label={"Remover " + file.name}><X size={14} /></button>
                      </div>
                    ))}
                    {analyzingSource && (
                      <div className="solmaria-source-analysis-state" role="status">
                        <LoaderCircle className="solmaria-task-spin" size={17} />
                        <span><b>Lendo e interpretando o material…</b><small>Identificando título, setor, assunto, objetivo e tipo documental.</small></span>
                      </div>
                    )}
                    {sourceAnalysisError && (
                      <div className="solmaria-source-analysis-error">
                        <p>{sourceAnalysisError}</p>
                        <button type="button" onClick={() => void analyzeUploadedFiles(attachments)} disabled={!attachments.length || analyzingSource}>Tentar analisar novamente</button>
                      </div>
                    )}
                    {sourceDetection && !analyzingSource && (
                      <div className="solmaria-source-detection">
                        <div className="solmaria-source-detection-title"><CheckCircle2 size={17} /><b>Identificação inicial realizada</b><BadgeConfidence value={sourceDetection.confidence || "media"} /></div>
                        <div className="solmaria-source-detection-grid">
                          <div><small>TIPO IDENTIFICADO</small><b>{sourceDetection.document_type || "Documento livre"}</b></div>
                          <div><small>SETOR SUGERIDO</small><b>{sourceDetection.sector || "Não identificado"}</b></div>
                          <div><small>TÍTULO DETECTADO</small><b>{sourceDetection.title || "Não identificado"}</b></div>
                          <div className="wide"><small>ASSUNTO DO ARQUIVO</small><p>{sourceDetection.subject || sourceDetection.summary || "A análise não identificou um assunto explícito."}</p></div>
                        </div>
                        {sourceDetection.objective && <p className="solmaria-source-objective"><b>Objetivo identificado:</b> {sourceDetection.objective}</p>}
                        <small className="solmaria-source-edit-hint">Essas informações foram usadas para preencher os campos seguintes. Você pode alterá-los.</small>
                      </div>
                    )}
                    {attachments.length === 0 && <small className="solmaria-source-required">O envio do arquivo é o primeiro passo da atividade.</small>}
                  </section>
                )}
                <label className="solmaria-task-field">
                  <span>Tipo de tarefa</span>
                  <select value={taskType} onChange={event => {
                    const next = event.target.value as TaskType;
                    setTaskType(next);
                    setDocumentType("POP");
                    setSector("");
                    setAuthor("");
                    setReviewer("");
                    setDocumentNumber("");
                    setReferenceLink("");
                    setDesiredName("");
                    setProcedureTitle("");
                    setVersion("v01");
                    setMeetingName("");
                    setMeetingDate(localDateInputValue());
                    setDocumentTitle("");
                    setInstructions(defaultInstructions(next, "POP"));
                    setInstructionsCustomized(false);
                    setDestinationFolder(null);
                    setTemplateFile(null);
                    setTargetFile(null);
                    setProposal(null);
                    setPrepareMessage("");
                    setQuestions([]);
                    setError("");
                  }}>
                    {taskCards.map(card => <option key={card.type} value={card.type}>{card.title}</option>)}
                  </select>
                </label>

                {taskType === "create_document" && (
                  <label className="solmaria-task-field">
                    <span>Tipo de documento</span>
                    <select value={documentType} onChange={event => {
                      const nextType = event.target.value;
                      setDocumentType(nextType);
                      if (!instructionsCustomized) setInstructions(defaultInstructions(taskType, nextType));
                      if (nextType === "POP") { if (!templateFile || templateFile.id === DEFAULT_POP_TEMPLATE_ID) setTemplateFile(DEFAULT_POP_TEMPLATE); }
                      else if (templateFile?.id === DEFAULT_POP_TEMPLATE_ID || (templateFile && !isCompatibleTemplate(templateFile, nextType))) setTemplateFile(null);
                    }}>
                      {documentTypes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </label>
                )}

                {["create_document", "update_document"].includes(taskType) && (
                  <label className="solmaria-task-field">
                    <span>{taskType === "create_document" ? "Setor (usado no nome de saída)" : "Setor responsável"}</span>
                    <select required={taskType === "create_document"} value={sector} onChange={event => setSector(event.target.value)}>
                      <option value="">{taskType === "create_document" ? "Selecione o setor" : "Não especificado"}</option>
                      {sectors.map(name => <option key={name} value={name}>{name}</option>)}
                    </select>
                  </label>
                )}

                {taskType === "create_document" && (
                  <section className="solmaria-task-naming">
                    <div className="solmaria-task-naming-heading">
                      <b>Identificação do documento</b>
                      <small>Essas respostas compõem automaticamente o nome do arquivo de saída.</small>
                    </div>
                    {documentType === "POP" && (
                      <>
                        <label className="solmaria-task-field">
                          <span>Título do procedimento</span>
                          <input required maxLength={120} value={procedureTitle} onChange={event => setProcedureTitle(event.target.value)} placeholder="Ex.: Inspeção do sistema de propulsão" />
                        </label>
                        <label className="solmaria-task-field">
                          <span>Versão</span>
                          <input required maxLength={8} value={version} onChange={event => setVersion(event.target.value)} placeholder="v01" />
                          <small>Use v01 para a primeira versão, v02 para a segunda e assim por diante.</small>
                        </label>
                      </>
                    )}
                    {documentType === "Ata de reunião" && (
                      <>
                        <label className="solmaria-task-field">
                          <span>Nome da reunião</span>
                          <input required maxLength={140} value={meetingName} onChange={event => setMeetingName(event.target.value)} placeholder="Ex.: Reunião de acompanhamento semanal" />
                        </label>
                        <label className="solmaria-task-field">
                          <span>Data da reunião</span>
                          <input required type="date" value={meetingDate} onChange={event => setMeetingDate(event.target.value)} />
                        </label>
                      </>
                    )}
                    {documentType === "Apresentação PowerPoint" && (
                      <>
                        <label className="solmaria-task-field">
                          <span>Nome da apresentação ou reunião</span>
                          <input required maxLength={140} value={meetingName} onChange={event => setMeetingName(event.target.value)} placeholder="Ex.: Apresentação de resultados do semestre" />
                        </label>
                        <label className="solmaria-task-field">
                          <span>Data da apresentação</span>
                          <input required type="date" value={meetingDate} onChange={event => setMeetingDate(event.target.value)} />
                        </label>
                      </>
                    )}
                    {(documentType === "Relatório técnico preliminar" || documentType === "Documento livre") && (
                      <>
                        <label className="solmaria-task-field">
                          <span>{documentType === "Relatório técnico preliminar" ? "Título do relatório" : "Título do documento"}</span>
                          <input required maxLength={140} value={documentTitle} onChange={event => setDocumentTitle(event.target.value)} placeholder={documentType === "Relatório técnico preliminar" ? "Ex.: Avaliação preliminar do sistema elétrico" : "Digite o assunto principal"} />
                        </label>
                        <label className="solmaria-task-field">
                          <span>Data de referência</span>
                          <input required type="date" value={meetingDate} onChange={event => setMeetingDate(event.target.value)} />
                        </label>
                      </>
                    )}
                    <div className="solmaria-task-output-name">
                      <small>NOME PADRONIZADO DA SAÍDA</small>
                      <strong>{outputName || "Preencha os campos acima e selecione o setor."}</strong>
                      <span>O padrão será aplicado ao arquivo criado. O template original não será renomeado.</span>
                    </div>
                  </section>
                )}

                {taskType === "create_document" && (
                  <section className="solmaria-task-naming">
                    <div className="solmaria-task-naming-heading">
                      <b>Responsáveis e referências</b>
                      <small>Essas informações serão distribuídas nos campos correspondentes do template, quando existirem.</small>
                    </div>
                    {documentType === "POP" && (
                      <label className="solmaria-task-field">
                        <span>Número do POP (opcional — não é a versão)</span>
                        <input maxLength={80} value={documentNumber} onChange={event => setDocumentNumber(event.target.value)} placeholder="Será identificado no arquivo anexado, se disponível" />
                      </label>
                    )}
                    <label className="solmaria-task-field">
                      <span>Autor / Elaborado por (opcional)</span>
                      <input maxLength={160} value={author} onChange={event => setAuthor(event.target.value)} placeholder="A IA tentará identificar no material anexado" />
                    </label>
                    <label className="solmaria-task-field">
                      <span>Revisor / Revisado por (opcional)</span>
                      <input maxLength={160} value={reviewer} onChange={event => setReviewer(event.target.value)} placeholder="A IA tentará identificar no material anexado" />
                    </label>
                    <label className="solmaria-task-field">
                      <span>Link de referência (opcional)</span>
                      <input maxLength={500} value={referenceLink} onChange={event => setReferenceLink(event.target.value)} placeholder="https://..." />
                    </label>
                  </section>
                )}

                {needsName() && (
                  <label className="solmaria-task-field">
                    <span>{taskType === "create_folder" ? "Nome da nova pasta" : "Novo nome"}</span>
                    <input required maxLength={180} value={desiredName} onChange={event => setDesiredName(event.target.value)} placeholder="Digite o nome exato" />
                  </label>
                )}

                {!needsInstructions() && (
                  <div className="solmaria-task-guidance">
                    <small>INSTRUÇÃO DA ATIVIDADE</small>
                    <p>{taskGuidance(taskType)}</p>
                  </div>
                )}

                {needsTarget() && (
                  <div className="solmaria-task-field">
                    <span>{taskType === "update_document" ? "Documento que será atualizado" : "Arquivo ou pasta que será alterado"}</span>
                    <div className="solmaria-task-picker-row">
                      <div className={"solmaria-task-selected " + (targetFile ? "has-selection" : "")}>
                        <FileText size={16} />
                        <span>{targetFile?.name || "Nenhum item selecionado"}</span>
                        {targetFile && <button type="button" onClick={() => setTargetFile(null)} aria-label="Remover item">×</button>}
                      </div>
                      <button type="button" className="solmaria-task-picker-button" onClick={() => void openPicker("target")}>Explorar Drive</button>
                    </div>
                    {taskType === "update_document" && <small>Somente Google Docs podem ser atualizados.</small>}
                  </div>
                )}

                {needsDestination() && (
                  <div className="solmaria-task-field">
                    <span>{taskType === "create_folder" ? "Criar dentro de" : taskType === "move_file" ? "Mover para" : "Salvar em"}</span>
                    <div className="solmaria-task-picker-row">
                      <div className={"solmaria-task-selected " + (destinationFolder ? "has-selection" : "")}>
                        <FolderOpen size={16} />
                        <span>{destinationFolder?.name || "Nenhuma pasta selecionada"}</span>
                        {destinationFolder && <button type="button" onClick={() => setDestinationFolder(null)} aria-label="Remover destino">×</button>}
                      </div>
                      <button type="button" className="solmaria-task-picker-button" onClick={() => void openPicker("destination")}>Escolher pasta</button>
                    </div>
                  </div>
                )}

                {needsTemplate() && (
                  <div className="solmaria-task-field">
                    <span>Template obrigatório <b aria-hidden="true">*</b></span>
                    <div className="solmaria-task-picker-row">
                      <div className={"solmaria-task-selected " + (templateFile ? "has-selection" : "")}>
                        <FileText size={16} />
                        <span>{templateFile?.name || "Selecione um modelo para continuar"}</span>
                        {templateFile && templateFile.id !== DEFAULT_POP_TEMPLATE_ID && <button type="button" onClick={() => setTemplateFile(documentType === "POP" ? DEFAULT_POP_TEMPLATE : null)} aria-label="Restaurar template padrão">×</button>}
                      </div>
                      <button type="button" className="solmaria-task-picker-button" onClick={() => void openPicker("template")}>{templateFile ? "Alterar template" : "Escolher template"}</button>
                    </div>
                    {documentType === "POP" && templateFile?.id === DEFAULT_POP_TEMPLATE_ID && <small className="solmaria-task-template-default">Modelo padrão pré-selecionado. Você pode substituí-lo por outro template do Drive.</small>}
                    <small>{documentType === "Apresentação PowerPoint"
                      ? "Obrigatório: arquivo .pptx ou Google Apresentações. Quando o modelo for PowerPoint, o resultado será salvo em .pptx."
                      : "Obrigatório: arquivo .docx ou Google Docs. Quando o modelo for Word, o resultado será salvo em .docx. O original será preservado."}</small>
                  </div>
                )}

                {needsInstructions() && (
                  <div className="solmaria-task-field">
                    <span>{taskType === "update_document" ? "Instruções da atualização" : "Instruções iniciais da tarefa"}</span>
                    <div className="solmaria-task-instruction-tools">
                      <small>Texto sugerido automaticamente. Você pode editar livremente antes de preparar.</small>
                      <button type="button" onClick={() => { setInstructions(defaultInstructions(taskType, documentType)); setInstructionsCustomized(false); }}>Restaurar padrão</button>
                    </div>
                    <textarea required rows={6} maxLength={50000} value={instructions} onChange={event => { setInstructions(event.target.value); setInstructionsCustomized(true); }} placeholder="Personalize o que a SolMar.IA deve fazer." />
                  </div>
                )}



                {taskType === "trash_file" && <p className="solmaria-task-warning">O item será enviado para a lixeira do Google Drive. Ele não será apagado permanentemente.</p>}

                {questions.length > 0 && (
                  <div className="solmaria-task-questions"><b>Precisamos esclarecer antes de continuar:</b>{questions.map((question, index) => <p key={index}>{index + 1}. {question}</p>)}</div>
                )}
                {prepareMessage && questions.length > 0 && <small className="solmaria-task-hint">{prepareMessage}</small>}
                {error && <p className="solmaria-task-error" role="alert">{error}</p>}
                <footer className="solmaria-task-form-footer">
                  <button type="button" className="solmaria-task-secondary" onClick={closeTask} disabled={preparing}>Cancelar</button>
                  <button type="submit" className="solmaria-task-primary" disabled={!canPrepare()}>
                    {preparing ? <><LoaderCircle className="solmaria-task-spin" size={16} /> Preparando…</> : <>Preparar tarefa <ChevronRight size={16} /></>}
                  </button>
                </footer>
              </form>
            )}

            {step === "review" && proposal && (
              <div className={"solmaria-task-review" + (taskType === "create_document" && proposal.output_format !== "presentation" ? " is-document-review-body" : "")}>
                <div className="solmaria-task-review-status"><ShieldCheck size={18} /> {prepareMessage}</div>
                <div className="solmaria-task-review-grid">
                  <div><small>TIPO DE TAREFA</small><b>{taskLabels[taskType]}</b></div>
                  {proposal.target_file_name && <div><small>ITEM SELECIONADO</small><b>{proposal.target_file_name}</b></div>}
                  {proposal.destination_folder_name && <div><small>DESTINO</small><b>{proposal.destination_folder_name}</b></div>}
                  {proposal.template_file_name && <div><small>TEMPLATE</small><b>{proposal.template_file_name}</b>{proposal.template_file_mime_type && <small>{proposal.template_file_mime_type === DOCX ? "Word (.docx)" : proposal.template_file_mime_type === PPTX ? "PowerPoint (.pptx)" : proposal.template_file_mime_type === GOOGLE_SLIDES ? "Google Apresentações" : "Google Docs"}</small>}</div>}
                </div>

                {(proposal.operation === "create_doc" || proposal.operation === "create_folder" || proposal.operation === "rename_file") && (
                  <label className="solmaria-task-field">
                    <span>{proposal.operation === "create_doc" ? "Nome do documento" : "Nome"}</span>
                    <input value={proposal.title} maxLength={180} readOnly={proposal.operation === "create_doc"} onChange={event => setProposal(current => current ? { ...current, title: event.target.value } : current)} />
                    {proposal.operation === "create_doc" && <small>Nome gerado automaticamente pelas respostas de identificação. Para alterá-lo, volte ao formulário e ajuste os campos.</small>}
                  </label>
                )}
                {proposal.operation === "move_file" && <p className="solmaria-task-summary">O item <b>{proposal.target_file_name}</b> será movido para <b>{proposal.destination_folder_name}</b>.</p>}
                {proposal.operation === "delete_file" && <p className="solmaria-task-warning">O item <b>{proposal.target_file_name}</b> será enviado para a lixeira do Drive.</p>}
                {proposal.slides && proposal.slides.length > 0 && (
                  <section className="solmaria-task-slides" aria-label="Prévia dos slides gerados">
                    <div><b>Apresentação preparada</b><small>{proposal.slides.length} slides · revise títulos e conteúdo antes de salvar</small></div>
                    {proposal.slides.map((slide, index) => (
                      <article key={index}>
                        <label className="solmaria-task-field">
                          <span>Slide {index + 1} · Título</span>
                          <input value={slide.title} onChange={event => setProposal(current => current ? {
                            ...current,
                            slides: current.slides?.map((item, slideIndex) => slideIndex === index ? { ...item, title: event.target.value } : item),
                          } : current)} />
                        </label>
                        <label className="solmaria-task-field">
                          <span>Conteúdo</span>
                          <textarea rows={5} value={slide.body} onChange={event => setProposal(current => current ? {
                            ...current,
                            slides: current.slides?.map((item, slideIndex) => slideIndex === index ? { ...item, body: event.target.value } : item),
                          } : current)} />
                        </label>
                      </article>
                    ))}
                  </section>
                )}
                {proposal.operation === "create_doc" && proposal.output_format !== "presentation" && proposal.fields && (
                  <SolmariaDocumentStudio
                    title={proposal.title}
                    templateName={proposal.template_file_name || templateFile?.name || "Template selecionado"}
                    templateLayout={proposal.template_layout}
                    fields={proposal.fields}
                    sourceFiles={attachments.map(file => ({ name: file.name, size: file.size }))}
                    sourceDetection={sourceDetection}
                    documentType={documentType}
                    sector={sector}
                    onFieldChange={(index, value) => setProposal(current => current ? {
                      ...current,
                      fields: current.fields?.map((field, fieldIndex) => fieldIndex === index ? { ...field, value } : field),
                    } : current)}
                  />
                )}
                {proposal.content !== undefined && (
                  <label className="solmaria-task-field">
                    <span>{proposal.operation === "update_doc" ? "Prévia do documento atualizado" : "Documento gerado · revise antes de salvar"}</span>
                    <textarea className="solmaria-task-content-preview" rows={16} value={proposal.content} onChange={event => setProposal(current => current ? { ...current, content: event.target.value } : current)} />
                  </label>
                )}
                {proposal.rationale && <p className="solmaria-task-summary">{proposal.rationale}</p>}
                {(proposal.notes || []).length > 0 && <div className="solmaria-task-questions"><b>Observações</b>{proposal.notes?.map((item, index) => <p key={index}>• {item}</p>)}</div>}
                {error && <p className="solmaria-task-error" role="alert">{error}</p>}
                <footer className="solmaria-task-form-footer">
                  <button type="button" className="solmaria-task-secondary" onClick={() => { setStep("form"); setError(""); }} disabled={executing}><ArrowLeft size={15} /> Voltar e ajustar</button>
                  <button type="button" className="solmaria-task-primary" onClick={() => void executeTask()} disabled={executing || !proposal.title.trim() || (proposal.operation === "create_doc" && proposal.output_format === "presentation" ? !proposal.slides?.length || proposal.slides.some(slide => !slide.title.trim() && !slide.body.trim()) : proposal.operation === "create_doc" ? !proposal.fields?.length || proposal.fields.some(field => !field.label.trim() || !field.value.trim()) : proposal.operation === "update_doc" && !proposal.content?.trim())}>
                    {executing ? <><LoaderCircle className="solmaria-task-spin" size={16} /> Executando…</> : <><Check size={16} /> Confirmar e executar</>}
                  </button>
                </footer>
                <small className="solmaria-task-footnote"><ShieldCheck size={14} /> Nada será alterado até você confirmar a execução.</small>
              </div>
            )}

            {step === "done" && completion && (
              <div className="solmaria-task-done">
                <span><CheckCircle2 size={32} /></span>
                <h3>Atividade concluída</h3>
                <p>{completion.message}</p>
                {completion.name && <b>{completion.name}</b>}
                {completion.url && <a href={completion.url} target="_blank" rel="noreferrer">Abrir no Google Drive <ExternalLink size={15} /></a>}
                <footer className="solmaria-task-form-footer">
                  <button type="button" className="solmaria-task-secondary" onClick={closeTask}>Fechar</button>
                  <button type="button" className="solmaria-task-primary" onClick={() => resetTask("create_document")}><Plus size={16} /> Nova atividade</button>
                </footer>
              </div>
            )}
          </section>
        </div>
      )}

      {pickerOpen && (
        <div className="solmaria-picker-overlay" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget) setPickerOpen(false);
        }}>
          <section className="solmaria-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="solmaria-picker-title">
            <header className="solmaria-picker-header">
              <div><FolderOpen size={20} /><div><h3 id="solmaria-picker-title">{pickerMode === "destination" ? "Escolher pasta de destino" : pickerMode === "template" ? "Escolher template" : "Selecionar arquivo ou pasta"}</h3><small>Navegue pelo Drive institucional.</small></div></div>
              <button type="button" className="solmaria-task-close" onClick={() => setPickerOpen(false)} aria-label="Fechar"><X size={19} /></button>
            </header>
            <nav className="solmaria-picker-crumbs" aria-label="Localização atual">
              <button type="button" className={browserStack.length === 0 ? "is-current" : ""} onClick={() => { setBrowserStack([]); void loadBrowserItems("root"); }}>Meu Drive</button>
              {browserStack.map((item, index) => <span key={item.id}><ChevronRight size={13} /><button type="button" className={index === browserStack.length - 1 ? "is-current" : ""} onClick={() => void goToCrumb(index)}>{item.name}</button></span>)}
            </nav>
            <div className="solmaria-picker-search">
              <input value={browserSearch} onChange={event => setBrowserSearch(event.target.value)} placeholder="Filtrar itens desta pasta…" onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void loadBrowserItems(browserStack[browserStack.length - 1]?.id || "root", browserSearch); } }} />
              <button type="button" onClick={() => void loadBrowserItems(browserStack[browserStack.length - 1]?.id || "root", browserSearch)} disabled={browserLoading}>Buscar</button>
            </div>
            <div className="solmaria-picker-list">
              {browserLoading ? <div className="solmaria-picker-empty"><LoaderCircle className="solmaria-task-spin" size={18} /> Carregando itens…</div> : <>
                {browserFolders.map(folder => (
                  <div className="solmaria-picker-item" key={folder.id}>
                    <Folder size={17} /><span><b>{folder.name}</b><small>Pasta</small></span>
                    {pickerMode === "target" && isTargetFolderAllowed && <button type="button" className="solmaria-picker-use" onClick={() => chooseTarget({ ...folder })}>Selecionar</button>}
                    <button type="button" className="solmaria-picker-open" onClick={() => void enterFolder(folder)} aria-label={"Abrir " + folder.name}><ChevronRight size={17} /></button>
                  </div>
                ))}
                {browserFiles.map(file => (
                  <div className="solmaria-picker-item" key={file.id}>
                    <FileText size={17} /><span><b>{file.name}</b><small>{fileFormatName(file)}</small></span>
                    {pickerMode === "template" && <button type="button" className="solmaria-picker-use" onClick={() => chooseTemplate(file)} disabled={!isCompatibleTemplate(file, documentType)}>Usar template</button>}
                    {pickerMode === "target" && <button type="button" className="solmaria-picker-use" onClick={() => chooseTarget(file)} disabled={taskType === "update_document" && file.mimeType !== GOOGLE_DOC}>Selecionar</button>}
                  </div>
                ))}
                {!browserFolders.length && !browserFiles.length && <div className="solmaria-picker-empty">Nenhum item encontrado nesta pasta.</div>}
              </>}
            </div>
            {browserError && <p className="solmaria-task-error">{browserError}</p>}
            <footer className="solmaria-picker-footer">
              <span>{browserFolders.length} pastas · {browserFiles.length} arquivos</span>
              {pickerMode === "destination" && <button type="button" className="solmaria-task-primary" onClick={chooseDestination} disabled={!browserStack.length || browserLoading}><Check size={15} /> Usar esta pasta</button>}
            </footer>
          </section>
        </div>
      )}
    </section>
  );
}
