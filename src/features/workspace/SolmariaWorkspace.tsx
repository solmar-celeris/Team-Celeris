import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ArrowLeft, ArrowRight, Bot, Check, CheckCircle2, ChevronRight, ExternalLink,
  FileText, Folder, FolderOpen, LoaderCircle, Paperclip, Pencil, Plus, RefreshCw,
  ShieldCheck, Trash2, X,
} from "lucide-react";
import "./solmaria-workspace.css";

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
type Proposal = {
  operation: "create_doc" | "update_doc" | "create_folder" | "move_file" | "rename_file" | "delete_file";
  title: string;
  content?: string;
  destination_folder_id: string | null;
  destination_folder_name?: string;
  template_file_id?: string | null;
  template_file_name?: string | null;
  template_file_mime_type?: string | null;
  output_format?: "document" | "presentation";
  slides?: Array<{ title: string; body: string }>;
  target_file_id?: string | null;
  target_file_name?: string;
  rationale?: string;
  notes?: string[];
};
type EncodedAttachment = { name: string; mime_type: string; base64: string };

const GOOGLE_DOC = "application/vnd.google-apps.document";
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
  { value: "Relatório técnico preliminar", label: "Relatório técnico preliminar" },
  { value: "Apresentação PowerPoint", label: "Apresentação PowerPoint" },
  { value: "Documento livre", label: "Documento livre" },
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

function taskIcon(icon: (typeof taskCards)[number]["icon"]) {
  if (icon === "refresh") return <RefreshCw size={19} />;
  if (icon === "folder") return <Folder size={19} />;
  if (icon === "rename") return <Pencil size={19} />;
  if (icon === "move") return <ArrowRight size={19} />;
  if (icon === "trash") return <Trash2 size={19} />;
  return <FileText size={19} />;
}

export default function SolmariaWorkspace({
  client, isAdmin, onClose,
}: {
  client: SupabaseClient;
  userId: string;
  isAdmin: boolean;
  onClose?: () => void;
}) {
  const [connected, setConnected] = useState(false);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [taskOpen, setTaskOpen] = useState(false);
  const [taskType, setTaskType] = useState<TaskType>("create_document");
  const [step, setStep] = useState<Step>("form");
  const [documentType, setDocumentType] = useState("POP");
  const [sector, setSector] = useState("");
  const [desiredName, setDesiredName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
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

  async function request(payload: Record<string, unknown>) {
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente no Team Celeris.");
    const response = await fetch("/api/solmaria/agent", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + session.access_token,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        "x-supabase-url": import.meta.env.VITE_SUPABASE_URL,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "A SolMarIA não conseguiu preparar a tarefa.");
    return result;
  }

  async function refreshDriveStatus() {
    setChecking(true);
    try {
      const data = await driveAction("status");
      setConnected(Boolean(data.connected));
      setEmail(String(data.connection?.google_email || ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao verificar a conexão com o Drive.");
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => { void refreshDriveStatus(); }, [client]);

  function resetTask(type: TaskType) {
    setTaskType(type);
    setStep("form");
    setDocumentType("POP");
    setSector("");
    setDesiredName("");
    setInstructions("");
    setAttachments([]);
    setDestinationFolder(null);
    setTemplateFile(null);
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
  function needsAttachments() {
    return ["create_document", "update_document"].includes(taskType);
  }
  function needsTemplate() {
    return taskType === "create_document";
  }
  function needsName() {
    return ["create_document", "create_folder", "rename_file"].includes(taskType);
  }

  function canPrepare() {
    if (!connected || preparing || executing) return false;
    if (needsName() && !desiredName.trim()) return false;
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

  function addAttachments(list: FileList | null) {
    if (!list) return;
    const incoming = Array.from(list);
    const remaining = Math.max(0, 4 - attachments.length);
    if (incoming.length > remaining) setError("O limite é de quatro anexos por tarefa.");
    setAttachments(current => [...current, ...incoming.slice(0, remaining)]);
    if (attachmentInput.current) attachmentInput.current.value = "";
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
      const encoded = await Promise.all(attachments.map(encodeAttachment));
      const result = await request({
        action: "prepare_task",
        task_type: taskType,
        document_type: documentType,
        sector: sector || null,
        desired_name: desiredName.trim(),
        instructions: instructions.trim(),
        destination_folder_id: destinationFolder?.id || null,
        target_file_id: targetFile?.id || null,
        template_file_id: templateFile?.id || null,
        attachments: encoded,
      });
      if (result.needs_input) {
        setQuestions(Array.isArray(result.questions) ? result.questions.map(String) : []);
        setPrepareMessage(String(result.message || "A tarefa precisa de mais informações."));
        return;
      }
      if (!result.proposal) throw new Error("A SolMarIA não retornou uma tarefa para revisão.");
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
    <section className="solmaria-task-page" aria-label="SolMarIA Drive">
      <header className="solmaria-task-header">
        <div className="solmaria-task-brand">
          <span><Bot size={23} /></span>
          <div><h1>SolMarIA</h1><small>AGENTE DE AUTOMAÇÃO DO DRIVE</small></div>
        </div>
        <div className="solmaria-task-header-actions">
          <span className={"solmaria-task-status " + (connected ? "is-connected" : "is-offline")}>
            <i />{checking ? "Verificando Drive…" : connected ? (email || "Drive conectado") : "Drive desconectado"}
          </span>
          {!connected && !checking && isAdmin && (
            <button type="button" className="solmaria-task-connect" onClick={() => void driveAction("start").then(data => {
              if (!data.auth_url) throw new Error("URL de autorização ausente.");
              window.location.assign(String(data.auth_url));
            }).catch(cause => setError(cause instanceof Error ? cause.message : "Falha ao conectar."))}>
              Conectar Drive
            </button>
          )}
          {onClose && <button type="button" className="solmaria-task-close" onClick={onClose} title="Fechar SolMarIA" aria-label="Fechar SolMarIA"><X size={20} /></button>}
        </div>
      </header>

      <main className="solmaria-task-main">
        <section className="solmaria-task-intro">
          <span className="solmaria-task-intro-icon"><Bot size={30} /></span>
          <p className="solmaria-task-eyebrow">AUTOMAÇÃO DE TAREFAS</p>
          <h2>O que você precisa que seja feito?</h2>
          <p>Escolha uma tarefa, indique exatamente o que deve ser alterado e selecione os arquivos e pastas envolvidos. A SolMarIA não executa ações fora do escopo definido.</p>
          <button type="button" className="solmaria-task-new" onClick={() => resetTask("create_document")} disabled={!connected}>
            <Plus size={18} /> Nova atividade automatizada
          </button>
          {!connected && !checking && <small className="solmaria-task-disconnected">Conecte o Google Drive institucional para iniciar uma tarefa.</small>}
        </section>

        <section className="solmaria-task-options" aria-label="Tipos de tarefas disponíveis">
          {taskCards.map(card => (
            <button type="button" className="solmaria-task-card" key={card.type} onClick={() => resetTask(card.type)} disabled={!connected}>
              <span className="solmaria-task-card-icon">{taskIcon(card.icon)}</span>
              <span className="solmaria-task-card-copy"><b>{card.title}</b><small>{card.description}</small></span>
              <ChevronRight className="solmaria-task-card-chevron" size={17} />
            </button>
          ))}
        </section>

        <div className="solmaria-task-assurance"><ShieldCheck size={16} /> Toda alteração no Drive exige sua revisão e confirmação.</div>
        {notice && <p className="solmaria-task-notice" role="status">{notice}</p>}
        {error && !taskOpen && <p className="solmaria-task-error" role="alert">{error}</p>}
      </main>

      {taskOpen && (
        <div className="solmaria-task-overlay" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget) closeTask();
        }}>
          <section className="solmaria-task-dialog" role="dialog" aria-modal="true" aria-labelledby="solmaria-task-dialog-title">
            <header className="solmaria-task-dialog-header">
              <div>
                <p>ATIVIDADE AUTOMATIZADA</p>
                <h2 id="solmaria-task-dialog-title">{step === "form" ? "Configurar tarefa" : step === "review" ? "Revisar e confirmar" : "Tarefa concluída"}</h2>
              </div>
              <button type="button" className="solmaria-task-close" onClick={closeTask} disabled={preparing || executing} aria-label="Fechar"><X size={19} /></button>
            </header>

            {step === "form" && (
              <form className="solmaria-task-form" onSubmit={event => void prepareTask(event)}>
                <label className="solmaria-task-field">
                  <span>Tipo de tarefa</span>
                  <select value={taskType} onChange={event => {
                    const next = event.target.value as TaskType;
                    setTaskType(next);
                    setDocumentType("POP");
                    setSector("");
                    setDesiredName("");
                    setInstructions("");
                    setAttachments([]);
                    setDestinationFolder(null);
                    setTemplateFile(null);
                    setTargetFile(null);
                    setProposal(null);
                    setPrepareMessage("");
                    setQuestions([]);
                    setError("");
                    if (attachmentInput.current) attachmentInput.current.value = "";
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
                      if (templateFile && !isCompatibleTemplate(templateFile, nextType)) setTemplateFile(null);
                    }}>
                      {documentTypes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </label>
                )}

                {["create_document", "update_document"].includes(taskType) && (
                  <label className="solmaria-task-field">
                    <span>Setor responsável</span>
                    <select value={sector} onChange={event => setSector(event.target.value)}>
                      <option value="">Não especificado</option>
                      {sectors.map(name => <option key={name} value={name}>{name}</option>)}
                    </select>
                  </label>
                )}

                {needsName() && (
                  <label className="solmaria-task-field">
                    <span>{taskType === "create_document" ? "Nome do documento" : taskType === "create_folder" ? "Nome da nova pasta" : "Novo nome"}</span>
                    <input required maxLength={180} value={desiredName} onChange={event => setDesiredName(event.target.value)} placeholder={taskType === "create_document" ? "Ex.: POP - Mecânica Naval - Inspeção - v01" : "Digite o nome exato"} />
                  </label>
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
                        {templateFile && <button type="button" onClick={() => setTemplateFile(null)} aria-label="Remover template">×</button>}
                      </div>
                      <button type="button" className="solmaria-task-picker-button" onClick={() => void openPicker("template")}>Escolher template</button>
                    </div>
                    <small>{documentType === "Apresentação PowerPoint"
                      ? "Obrigatório: arquivo .pptx ou Google Apresentações. Quando o modelo for PowerPoint, o resultado será salvo em .pptx."
                      : "Obrigatório: arquivo .docx ou Google Docs. Quando o modelo for Word, o resultado será salvo em .docx. O original será preservado."}</small>
                  </div>
                )}

                {needsInstructions() && (
                  <label className="solmaria-task-field">
                    <span>{taskType === "update_document" ? "O que exatamente deve ser alterado?" : "Instruções para a criação"}</span>
                    <textarea required rows={5} maxLength={12000} value={instructions} onChange={event => setInstructions(event.target.value)} placeholder={taskType === "update_document" ? "Indique as seções ou informações a alterar. O restante será preservado." : "Descreva o conteúdo, finalidade e requisitos do documento. A SolMarIA não incluirá tarefas ou seções não solicitadas."} />
                  </label>
                )}

                {needsAttachments() && (
                  <div className="solmaria-task-field">
                    <span>Anexar arquivos de referência (opcional)</span>
                    <div className="solmaria-task-attachments">
                      <input ref={attachmentInput} type="file" hidden multiple onChange={event => addAttachments(event.target.files)} accept=".pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,.ppt,.pptx,image/*,audio/*" />
                      <button type="button" className="solmaria-task-picker-button" onClick={() => attachmentInput.current?.click()} disabled={attachments.length >= 4}>
                        <Paperclip size={15} /> Anexar arquivos
                      </button>
                      <small>Até 4 arquivos · 5 MB por arquivo</small>
                    </div>
                    {attachments.map((file, index) => (
                      <div className="solmaria-task-attachment" key={file.name + index}>
                        <FileText size={14} /><span>{file.name}</span><small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>
                        <button type="button" onClick={() => setAttachments(current => current.filter((_, i) => i !== index))} aria-label={"Remover " + file.name}><X size={14} /></button>
                      </div>
                    ))}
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
              <div className="solmaria-task-review">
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
                    <input value={proposal.title} maxLength={180} onChange={event => setProposal(current => current ? { ...current, title: event.target.value } : current)} />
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
                  <button type="button" className="solmaria-task-primary" onClick={() => void executeTask()} disabled={executing || !proposal.title.trim() || (proposal.operation === "create_doc" && proposal.output_format === "presentation" ? !proposal.slides?.length || proposal.slides.some(slide => !slide.title.trim() && !slide.body.trim()) : ((proposal.operation === "create_doc" || proposal.operation === "update_doc") && !proposal.content?.trim()))}>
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
