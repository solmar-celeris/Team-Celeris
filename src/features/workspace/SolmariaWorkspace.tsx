import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ArrowLeft, ArrowUpRight, Bot, Check, CheckCircle2, ChevronDown, ChevronRight,
  Clock3, FileText, Folder, FolderOpen, LoaderCircle, Menu, MessageSquarePlus,
  Paperclip, RefreshCw, Search, Send, Sparkles, Trash2, X,
} from "lucide-react";
import "./solmaria-workspace.css";

type Msg = { role: "user" | "assistant"; content: string };
type FolderItem = { id: string; name: string; path: string };
type DriveItem = { id: string; name: string; mimeType: string; webViewLink?: string; modifiedTime?: string };
type BrowserFolder = { id: string; name: string; mimeType: string };
type Proposal = {
  operation: "create_doc" | "update_doc" | "create_folder" | "move_file" | "rename_file" | "delete_file" | "append_diary";
  title: string;
  content?: string;
  destination_folder_id: string | null;
  destination_folder_name?: string;
  template_file_id?: string | null;
  template_file_name?: string | null;
  target_file_id?: string | null;
  target_file_name?: string;
  rationale?: string;
  notes?: string[];
};
type Conversation = {
  id: string;
  title: string;
  messages: Msg[];
  proposal: Proposal | null;
  sector: string | null;
  workflow_type: string;
  drive_folder_id: string | null;
  drive_folder_name: string | null;
  template_file_id: string | null;
  template_file_name: string | null;
  created_at: string;
  updated_at: string;
};

const hello = "Olá! Eu sou a SolMarIA. 🤖\n\nPode me mandar uma ideia ainda desorganizada, um texto ou arquivo. Vou entender o objetivo, explorar a pasta e os modelos do Drive que você selecionar e sugerir melhorias, tipo documental e local de salvamento. Antes de criar ou alterar qualquer arquivo, mostro a proposta para você revisar e aprovar.";
const presets = [
  { title: "Gerar POP", description: "Criar um procedimento operacional usando o modelo da pasta.", icon: "document", workflow: "documento", prompt: "Quero gerar um Procedimento Operacional Padrão (POP). Explore a pasta selecionada no Drive, encontre o template mais adequado, leia-o e use sua estrutura. Elabore o POP completo a partir das informações que eu fornecer, indique claramente os campos que precisam ser confirmados com [INFORMAR] e sugira melhorias. Se faltarem dados essenciais, faça perguntas objetivas. Apresente o texto integral e a proposta de salvamento antes de executar." },
  { title: "Atualizar documento", description: "Localizar um documento na pasta e preparar uma nova versão.", icon: "refresh", workflow: "documento", prompt: "Quero atualizar um documento que está na pasta selecionada do Drive. Explore os arquivos, identifique o documento correto e leia seu conteúdo. Pergunte o que precisa ser alterado caso eu ainda não tenha especificado. Preserve o restante do documento, proponha as alterações e apresente uma versão revisada para aprovação antes de atualizar o original." },
  { title: "Organizar pastas", description: "Analisar a estrutura e propor uma organização mais clara.", icon: "folder", workflow: "organizacao_drive", prompt: "Analise a estrutura da pasta selecionada e suas subpastas no Google Drive. Identifique duplicidades aparentes, nomes inconsistentes, arquivos fora de lugar e oportunidades de organização. Primeiro apresente um diagnóstico e um plano ordenado de criação, renomeação ou movimentação, sempre usando itens reais encontrados. Não execute nenhuma alteração até eu aprovar cada ação." },
  { title: "Gerar ata", description: "Organizar pauta, decisões, responsáveis e encaminhamentos.", icon: "meeting", workflow: "documento", prompt: "Preciso elaborar uma ata de reunião. Explore a pasta selecionada para encontrar um modelo de ata e use sua estrutura. Organize pauta, participantes, assuntos discutidos, decisões, responsáveis e prazos. Não invente informações: use [INFORMAR] onde faltarem dados e faça perguntas pontuais. Gere o texto completo e sugira o nome e a pasta de destino antes de salvar." },
  { title: "Relatório preliminar", description: "Transformar anotações e evidências em um rascunho técnico.", icon: "report", workflow: "documento", prompt: "Transforme minhas anotações e evidências em um relatório técnico preliminar. Procure na pasta selecionada um template compatível, leia o modelo e sugira melhorias na organização do conteúdo. Separe fatos observados, informações fornecidas, pendências e recomendações. Não invente dados e não apresente laudo ou parecer final, ART ou assinatura. Mostre o rascunho para revisão antes de salvar." },
  { title: "Criar estrutura de pastas", description: "Propor uma estrutura para um novo projeto ou rotina.", icon: "newfolder", workflow: "organizacao_drive", prompt: "Proponha uma estrutura de pastas para organizar um novo projeto ou rotina dentro da pasta selecionada. Antes de criar, apresente a árvore sugerida, explique a finalidade de cada pasta e ajuste os nomes aos padrões institucionais. Aguarde minha aprovação antes de criar qualquer pasta." },
] as const;

async function encode(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error(file.name + " excede 5 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { name: file.name, mime_type: file.type || "application/octet-stream", base64: btoa(binary) };
}
function cleanMessages(value: unknown): Msg[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item: any) => item && ["user", "assistant"].includes(item.role) && typeof item.content === "string")
    .map((item: any) => ({ role: item.role, content: item.content }));
}
function titleFromMessages(messages: Msg[]) {
  const first = messages.find(message => message.role === "user")?.content || "Nova conversa";
  const clean = first.replace(/\s+/g, " ").trim();
  return clean.length > 58 ? clean.slice(0, 55) + "…" : clean;
}
function displayDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}
function operationLabel(operation: Proposal["operation"]) {
  return ({
    create_doc: "Criar documento", update_doc: "Atualizar documento", create_folder: "Criar pasta",
    move_file: "Mover arquivo", rename_file: "Renomear arquivo", delete_file: "Enviar para lixeira",
    append_diary: "Acrescentar ao diário",
  })[operation];
}

export default function SolmariaWorkspace({
  client, userId, isAdmin, onClose,
}: {
  client: SupabaseClient;
  userId: string;
  isAdmin: boolean;
  onClose?: () => void;
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [sector, setSector] = useState("");
  const [workflowType, setWorkflowType] = useState("documento");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [selectedTemplateName, setSelectedTemplateName] = useState("");
  const [driveFolderId, setDriveFolderId] = useState("");
  const [driveFolderName, setDriveFolderName] = useState("");
  const [connected, setConnected] = useState(false);
  const [email, setEmail] = useState("");
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState("");
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserStack, setBrowserStack] = useState<Array<{ id: string; name: string }>>([]);
  const [browserFolders, setBrowserFolders] = useState<BrowserFolder[]>([]);
  const [browserFiles, setBrowserFiles] = useState<DriveItem[]>([]);
  const [browserLoading, setBrowserLoading] = useState(false);
  const [browserSearch, setBrowserSearch] = useState("");
  const [browserError, setBrowserError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingConversationId, setDeletingConversationId] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const currentConversation = useRef("");

  async function request(payload: Record<string, unknown>) {
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error("Sessão expirada. Entre novamente.");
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
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Falha na SolMarIA.");
    return result;
  }

  async function driveAction(action: string, extra: Record<string, unknown> = {}) {
    const { data, error: invokeError } = await client.functions.invoke("google-drive", { body: { action, ...extra } });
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

  async function refreshDriveStatus() {
    setChecking(true);
    try {
      const data = await driveAction("status");
      setConnected(Boolean(data.connected));
      setEmail(String(data.connection?.google_email || ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao verificar o Drive.");
    } finally { setChecking(false); }
  }

  async function saveConversation(
    id: string,
    nextMessages: Msg[],
    nextProposal: Proposal | null,
    overrides: Partial<Conversation> = {},
  ) {
    if (!id) return;
    setSaving(true);
    const title = overrides.title || titleFromMessages(nextMessages);
    const payload = {
      title,
      messages: nextMessages,
      proposal: nextProposal,
      sector: overrides.sector !== undefined ? overrides.sector : (sector || null),
      workflow_type: overrides.workflow_type || workflowType,
      drive_folder_id: overrides.drive_folder_id !== undefined ? overrides.drive_folder_id : (driveFolderId || null),
      drive_folder_name: overrides.drive_folder_name !== undefined ? overrides.drive_folder_name : (driveFolderName || null),
      template_file_id: overrides.template_file_id !== undefined ? overrides.template_file_id : (selectedTemplateId || null),
      template_file_name: overrides.template_file_name !== undefined ? overrides.template_file_name : (selectedTemplateName || null),
      updated_at: new Date().toISOString(),
    };
    try {
      const { error: saveError } = await client.from("solmaria_conversations")
        .update(payload).eq("id", id).eq("user_id", userId);
      if (saveError) throw saveError;
      setHistory(current => current.map(item => item.id === id ? {
        ...item, ...payload, messages: nextMessages, proposal: nextProposal,
      } as Conversation : item).sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
    } catch (cause) {
      setError(cause instanceof Error ? "Não consegui salvar esta conversa: " + cause.message : "Não consegui salvar esta conversa.");
    } finally { setSaving(false); }
  }

  async function createConversation() {
    currentConversation.current = "";
    setActiveConversationId("");
    setHistoryLoading(true);
    setError("");
    setProposal(null);
    setSector("");
    setWorkflowType("documento");
    setDriveFolderId("");
    setDriveFolderName("");
    setSelectedTemplateId("");
    setSelectedTemplateName("");
    setFolders([]);
    setFiles([]);
    setDraft("");
    setMessages([{ role: "assistant", content: hello }]);
    const initialMessages = [{ role: "assistant" as const, content: hello }];
    const { data, error: insertError } = await client.from("solmaria_conversations").insert({
      user_id: userId,
      title: "Nova conversa",
      messages: initialMessages,
      proposal: null,
      workflow_type: "documento",
    }).select("*").single();
    if (insertError || !data) {
      setError(insertError?.message || "Não foi possível iniciar uma nova conversa.");
      setHistoryLoading(false);
      return;
    }
    const row: Conversation = { ...data, messages: cleanMessages(data.messages), proposal: data.proposal as Proposal | null } as Conversation;
    currentConversation.current = row.id;
    setActiveConversationId(row.id);
    setHistory(current => [row, ...current]);
    setNotice("");
    setHistoryLoading(false);
  }

  async function loadHistory() {
    setHistoryLoading(true);
    try {
      const { data, error: readError } = await client.from("solmaria_conversations")
        .select("*").eq("user_id", userId).order("updated_at", { ascending: false }).limit(60);
      if (readError) throw readError;
      const rows = (data || []).map((raw: any) => ({
        ...raw,
        messages: cleanMessages(raw.messages),
        proposal: raw.proposal as Proposal | null,
      })) as Conversation[];
      setHistory(rows);
      const active = rows[0];
      if (active) {
        currentConversation.current = active.id;
        setActiveConversationId(active.id);
        setMessages(active.messages.length ? active.messages : [{ role: "assistant", content: hello }]);
        setProposal(active.proposal || null);
        setSector(active.sector || "");
        setWorkflowType(active.workflow_type || "documento");
        setDriveFolderId(active.drive_folder_id || "");
        setDriveFolderName(active.drive_folder_name || "");
        setSelectedTemplateId(active.template_file_id || "");
        setSelectedTemplateName(active.template_file_name || "");
      } else {
        await createConversation();
      }
    } catch (cause) {
      setError(cause instanceof Error ? "Falha ao carregar o histórico: " + cause.message : "Falha ao carregar o histórico.");
      if (!messages.length) setMessages([{ role: "assistant", content: hello }]);
    } finally { setHistoryLoading(false); }
  }

  useEffect(() => {
    void refreshDriveStatus();
    void loadHistory();
  }, [client, userId]);

  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages, busy, proposal]);

  async function deleteConversation(item: Conversation) {
    if (busy || executing || saving || deletingConversationId) return;
    const label = item.title || "Nova conversa";
    const confirmed = window.confirm(
      `Excluir a conversa "${label}"?\n\nIsso remove apenas o histórico da SolMarIA. Nenhum arquivo do Google Drive será alterado.`
    );
    if (!confirmed) return;

    setDeletingConversationId(item.id);
    setError("");
    try {
      const { data, error: deleteError } = await client
        .from("solmaria_conversations")
        .delete()
        .eq("id", item.id)
        .eq("user_id", userId)
        .select("id");
      if (deleteError) throw deleteError;
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error("A conversa não foi encontrada ou não pôde ser excluída.");
      }

      const remaining = history.filter(conversation => conversation.id !== item.id);
      setHistory(remaining);
      const wasActive = currentConversation.current === item.id || activeConversationId === item.id;
      if (wasActive) {
        if (remaining.length) await selectConversation(remaining[0]);
        else await createConversation();
      }
      setNotice("Conversa excluída. Os arquivos do Google Drive não foram alterados.");
    } catch (cause) {
      setError(cause instanceof Error ? "Não consegui excluir a conversa: " + cause.message : "Não consegui excluir a conversa.");
    } finally {
      setDeletingConversationId("");
    }
  }

  async function selectConversation(item: Conversation) {
    currentConversation.current = item.id;
    setActiveConversationId(item.id);
    setMessages(item.messages.length ? item.messages : [{ role: "assistant", content: hello }]);
    setProposal(item.proposal || null);
    setSector(item.sector || "");
    setWorkflowType(item.workflow_type || "documento");
    setDriveFolderId(item.drive_folder_id || "");
    setDriveFolderName(item.drive_folder_name || "");
    setSelectedTemplateId(item.template_file_id || "");
    setSelectedTemplateName(item.template_file_name || "");
    setFolders([]);
    setDraft("");
    setFiles([]);
    setNotice("");
    setError("");
    if (window.matchMedia("(max-width: 760px)").matches) setHistoryOpen(false);
    else setHistoryOpen(true);
  }

  async function openFolderBrowser() {
    setBrowserOpen(true);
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
      setBrowserFiles(Array.isArray(fileData.files) ? fileData.files : []);
    } catch (cause) {
      setBrowserError(cause instanceof Error ? cause.message : "Falha ao explorar a pasta.");
    } finally { setBrowserLoading(false); }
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

  function useCurrentFolder() {
    const selected = browserStack[browserStack.length - 1];
    if (!selected) {
      setBrowserError("Entre em uma pasta para selecioná-la. A raiz geral não será usada como destino automaticamente.");
      return;
    }
    setDriveFolderId(selected.id);
    setDriveFolderName(browserStack.map(item => item.name).join(" / "));
    setSelectedTemplateId("");
    setSelectedTemplateName("");
    setBrowserOpen(false);
    setNotice("A pasta " + browserStack.map(item => item.name).join(" / ") + " será usada como contexto da conversa.");
  }

  function useFileAsTemplate(file: DriveItem) {
    if (file.mimeType !== "application/vnd.google-apps.document") {
      setBrowserError("Para usar como template editável, selecione um Google Docs. Outros formatos podem ser analisados pela IA, mas não servem como modelo editável nesta versão.");
      return;
    }
    const folder = browserStack[browserStack.length - 1];
    if (folder) {
      setDriveFolderId(folder.id);
      setDriveFolderName(browserStack.map(item => item.name).join(" / "));
    }
    setSelectedTemplateId(file.id);
    setSelectedTemplateName(file.name);
    setBrowserOpen(false);
    setNotice("Template selecionado: " + file.name);
  }

  async function connect() {
    try {
      const data = await driveAction("start");
      if (!data.auth_url) throw new Error("URL de autorização ausente.");
      window.location.assign(String(data.auth_url));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao iniciar conexão."); }
  }

  async function send(event?: FormEvent, forcedText?: string, forcedWorkflow?: string) {
    event?.preventDefault();
    const messageText = (forcedText ?? draft).trim();
    if ((!messageText && !files.length) || busy || !connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    const userMessage: Msg = { role: "user", content: messageText || "Analise os anexos e me ajude a organizá-los." };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setDraft("");
    const id = currentConversation.current || activeConversationId;
    const currentWorkflow = forcedWorkflow || workflowType;
    const currentTitle = titleFromMessages(nextMessages);
    if (id) {
      await saveConversation(id, nextMessages, proposal, {
        title: currentTitle,
        workflow_type: currentWorkflow,
        sector: sector || null,
        drive_folder_id: driveFolderId || null,
        drive_folder_name: driveFolderName || null,
        template_file_id: selectedTemplateId || null,
        template_file_name: selectedTemplateName || null,
      });
    }
    try {
      const attachments = await Promise.all(files.map(encode));
      const result = await request({
        action: "chat",
        messages: nextMessages.slice(-12),
        attachments,
        previous_proposal: proposal,
        sector,
        workflow_type: currentWorkflow,
        template_file_id: selectedTemplateId || null,
        template_file_name: selectedTemplateName || null,
        drive_folder_id: driveFolderId || null,
        drive_folder_name: driveFolderName || null,
      });
      const assistantMessage: Msg = { role: "assistant", content: String(result.reply || "Analisei seu pedido.") };
      const completeMessages = [...nextMessages, assistantMessage];
      const nextProposal = (result.proposal || null) as Proposal | null;
      setMessages(completeMessages);
      setProposal(nextProposal);
      setFolders(Array.isArray(result.folders) ? result.folders : []);
        if (selectedTemplateId && !(result.templates || []).some((template: { id: string }) => template.id === selectedTemplateId)) {
        setSelectedTemplateId("");
        setSelectedTemplateName("");
      }
      setFiles([]);
      if (input.current) input.current.value = "";
      if (id) await saveConversation(id, completeMessages, nextProposal, { title: currentTitle, workflow_type: currentWorkflow });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "Tente novamente.";
      setError(reason);
      const failedMessages = [...nextMessages, { role: "assistant" as const, content: "Não consegui concluir a análise. " + reason }];
      setMessages(failedMessages);
      if (id) await saveConversation(id, failedMessages, proposal, { title: currentTitle, workflow_type: currentWorkflow });
    } finally { setBusy(false); }
  }

  async function approve() {
    if (!proposal) return;
    if (["create_doc", "create_folder", "move_file"].includes(proposal.operation) && !proposal.destination_folder_id) {
      setError("Escolha uma pasta de destino.");
      return;
    }
    const verb = proposal.operation === "delete_file" ? "enviar este item para a lixeira"
      : proposal.operation === "move_file" ? "mover este item"
      : proposal.operation === "append_diary" ? "acrescentar este registro ao diário"
      : proposal.operation === "update_doc" ? "atualizar este documento"
      : proposal.operation === "create_folder" ? "criar esta pasta"
      : proposal.operation === "rename_file" ? "renomear este item" : "criar este documento";
    if (!window.confirm("Confirma " + verb + " no Google Drive?")) return;
    setExecuting(true);
    setError("");
    try {
      const result = await request({ action: "execute", proposal });
      const link = result.file?.webViewLink || (result.file?.id ? "https://drive.google.com/open?id=" + encodeURIComponent(result.file.id) : "");
      const message = (result.message || "Concluído.") + "\n\n" + (result.file?.name || proposal.title) + (link ? "\n" + link : "");
      const complete = [...messages, { role: "assistant" as const, content: message }];
      setMessages(complete);
      setProposal(null);
      setNotice("Alteração concluída no Google Drive.");
      if (activeConversationId) await saveConversation(activeConversationId, complete, null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao executar.");
    } finally { setExecuting(false); }
  }

  function choosePreset(preset: typeof presets[number]) {
    setWorkflowType(preset.workflow);
    setDraft("");
    void send(undefined, preset.prompt, preset.workflow);
  }

  const hasUserMessages = messages.some(message => message.role === "user");
  const activeFolderLabel = driveFolderName || (driveFolderId ? "Pasta selecionada" : "");
  const browserCurrent = browserStack[browserStack.length - 1];

  return (
    <section className="solmaria-overlay" role="dialog" aria-modal="true" aria-labelledby="solmaria-window-title">
      <div className={"solmaria-window " + (!historyOpen ? "is-history-hidden" : "")}>
        <aside className={"solmaria-history " + (historyOpen ? "is-open" : "is-closed")}>
          <div className="solmaria-history-top">
            <div className="solmaria-history-brand"><span><Bot size={20}/></span><div><b>SolMarIA</b><small>TEAM CELERIS</small></div></div>
            <button type="button" className="solmaria-icon-button solmaria-history-collapse" onClick={() => setHistoryOpen(false)} title="Recolher histórico"><ArrowLeft size={17}/></button>
          </div>
          <button type="button" className="solmaria-new-conversation" onClick={() => void createConversation()} disabled={historyLoading || busy || executing || Boolean(deletingConversationId)}>
            <MessageSquarePlus size={17}/> Nova conversa
          </button>
          <div className="solmaria-history-label"><Clock3 size={13}/> HISTÓRICO DE CONVERSAS</div>
          <div className="solmaria-history-list">
            {historyLoading ? <div className="solmaria-history-empty"><LoaderCircle className="spin" size={17}/> Carregando histórico…</div>
              : history.map(item => (
                <div key={item.id} className={"solmaria-history-item " + (item.id === activeConversationId ? "is-active" : "")}>
                  <button
                    type="button"
                    className="solmaria-history-select"
                    onClick={() => void selectConversation(item)}
                    disabled={busy || executing || Boolean(deletingConversationId)}
                    aria-pressed={item.id === activeConversationId}
                  >
                    <span>{item.title || "Nova conversa"}</span>
                    <small>{displayDate(item.updated_at)}</small>
                  </button>
                  <button
                    type="button"
                    className="solmaria-history-delete"
                    onClick={() => void deleteConversation(item)}
                    disabled={busy || executing || saving || Boolean(deletingConversationId)}
                    aria-label={`Excluir conversa: ${item.title || "Nova conversa"}`}
                    title="Excluir conversa"
                  >
                    {deletingConversationId === item.id ? <LoaderCircle className="spin" size={14}/> : <Trash2 size={14}/>}
                  </button>
                </div>
              ))}
            {!historyLoading && !history.length && <div className="solmaria-history-empty">Suas conversas aparecerão aqui.</div>}
          </div>
          <div className="solmaria-history-bottom">
            <span className={connected ? "is-online" : "is-offline"}><i/>{checking ? "Verificando Drive" : connected ? "Drive conectado" : "Drive desconectado"}</span>
            <small>{saving ? "Salvando conversa…" : "Histórico sincronizado"}</small>
          </div>
        </aside>

        <main className="solmaria-main">
          <header className="solmaria-header">
            <div className="solmaria-header-title">
              <button type="button" className="solmaria-icon-button solmaria-mobile-history" onClick={() => setHistoryOpen(value => !value)} title="Histórico"><Menu size={19}/></button>
              {!historyOpen && <button type="button" className="solmaria-icon-button solmaria-desktop-history" onClick={() => setHistoryOpen(true)} title="Abrir histórico"><Menu size={19}/></button>}
              <span className="solmaria-header-avatar"><Bot size={21}/></span>
              <div><h2 id="solmaria-window-title">SolMarIA Drive</h2><small>Agente inteligente conectado ao Drive institucional</small></div>
            </div>
            <div className="solmaria-header-actions">
              <span className={"solmaria-connection-pill " + (connected ? "is-connected" : "is-offline")}><i/>{checking ? "Verificando…" : connected ? (email || "Drive conectado") : "Drive desconectado"}</span>
              {connected && <button type="button" className={"solmaria-folder-context " + (driveFolderId ? "has-folder" : "")} onClick={() => void openFolderBrowser()}>
                <FolderOpen size={15}/><span>{activeFolderLabel || "Selecionar pasta do Drive"}</span><ChevronDown size={13}/>
              </button>}
              {!connected && !checking && isAdmin && <button type="button" className="solmaria-connect-button" onClick={() => void connect()}>Conectar Drive</button>}
              <button type="button" className="solmaria-icon-button solmaria-close" onClick={onClose} aria-label="Fechar SolMarIA" title="Fechar"><X size={20}/></button>
            </div>
          </header>

          <div className="solmaria-context-bar">
            <label>Setor
              <select value={sector} onChange={event => setSector(event.target.value)}>
                <option value="">Identificar automaticamente</option><option>Gestão</option><option>Financeiro</option><option>Marketing</option><option>Mecânica Naval</option><option>Elétrica</option><option>Telemetria</option>
              </select>
            </label>
            <label>Fluxo
              <select value={workflowType} onChange={event => setWorkflowType(event.target.value)}>
                <option value="documento">Documento</option><option value="diario_continuo">Diário contínuo</option><option value="organizacao_drive">Organização do Drive</option>
              </select>
            </label>
            <div className="solmaria-context-template"><span>Template</span><b>{selectedTemplateName || "A SolMarIA pode localizar um modelo"}</b></div>
            <button type="button" className="solmaria-context-browse" onClick={() => void openFolderBrowser()} disabled={!connected}><FolderOpen size={15}/> Explorar Drive</button>
          </div>

          <div className="solmaria-conversation">
            <div className="solmaria-chat-scroll">
              {!hasUserMessages && (
                <section className="solmaria-welcome">
                  <span className="solmaria-welcome-icon"><Sparkles size={23}/></span>
                  <h3>Como posso ajudar hoje?</h3>
                  <p>Escolha uma tarefa pronta ou descreva o que precisa. Eu consulto a pasta e os modelos que você selecionar, faço perguntas quando necessário e preparo tudo para sua aprovação.</p>
                  {!driveFolderId && connected && <button type="button" className="solmaria-pick-folder" onClick={() => void openFolderBrowser()}><FolderOpen size={15}/> Escolher uma pasta do Drive</button>}
                  <div className="solmaria-preset-grid">
                    {presets.map(preset => (
                      <button type="button" key={preset.title} className="solmaria-preset-card" onClick={() => choosePreset(preset)} disabled={!connected || busy}>
                        <span className="solmaria-preset-icon">{preset.icon === "folder" || preset.icon === "newfolder" ? <FolderOpen size={18}/> : preset.icon === "refresh" ? <RefreshCw size={18}/> : preset.icon === "meeting" ? <MessageSquarePlus size={18}/> : <FileText size={18}/>}</span>
                        <b>{preset.title}</b><small>{preset.description}</small>
                        <span className="solmaria-preset-go">Iniciar <ChevronRight size={13}/></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {messages.map((message, index) => {
                const docsLink = message.content.match(/https:\/\/(?:docs\.google\.com|drive\.google\.com)\/[^\s]+/)?.[0];
                return (
                  <div className={"solmaria-message-row " + (message.role === "user" ? "from-user" : "from-agent")} key={index}>
                    {message.role === "assistant" && <span className="solmaria-message-avatar"><Bot size={16}/></span>}
                    <div className="solmaria-message-bubble"><p>{message.content}</p>{docsLink && <a href={docsLink} target="_blank" rel="noreferrer">Abrir no Drive <ArrowUpRight size={13}/></a>}</div>
                  </div>
                );
              })}

              {busy && <div className="solmaria-message-row from-agent"><span className="solmaria-message-avatar"><Bot size={16}/></span><div className="solmaria-message-bubble is-thinking"><LoaderCircle className="spin" size={16}/> Explorando o Drive e preparando a resposta…</div></div>}

              {proposal && (
                <section className="solmaria-proposal">
                  <div className="solmaria-proposal-heading"><span><FileText size={18}/></span><div><small>PROPOSTA ANTES DE EXECUTAR</small><h3>{operationLabel(proposal.operation)}</h3></div></div>
                  <label>Título ou nome<input value={proposal.title} onChange={event => setProposal({ ...proposal, title: event.target.value })}/></label>
                  {["create_doc", "create_folder", "move_file"].includes(proposal.operation)
                    ? <label>{proposal.operation === "move_file" ? "Mover para a pasta" : "Pasta de destino"}
                      <select value={proposal.destination_folder_id || ""} onChange={event => {
                        const folder = folders.find(item => item.id === event.target.value);
                        setProposal({ ...proposal, destination_folder_id: event.target.value || null, destination_folder_name: folder?.path || folder?.name });
                      }}>
                        <option value="">Escolha uma pasta</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folder.path || folder.name}</option>)}
                      </select>
                    </label>
                    : <div className="solmaria-proposal-info">Documento identificado: <b>{proposal.target_file_name || "não identificado"}</b></div>}
                  {["create_doc", "update_doc", "append_diary"].includes(proposal.operation) && <div className="solmaria-proposal-info"><b>Template:</b> {proposal.template_file_name || "Nenhum modelo adequado encontrado"}</div>}
                  {proposal.rationale && <p className="solmaria-proposal-rationale">{proposal.rationale}</p>}
                  {proposal.content !== undefined && <label>Texto para revisar e editar<textarea rows={12} value={proposal.content || ""} onChange={event => setProposal({ ...proposal, content: event.target.value })}/></label>}
                  {(proposal.notes || []).length > 0 && <div className="solmaria-proposal-notes"><b>Conferir antes de usar</b>{proposal.notes?.map((note, index) => <span key={index}>• {note}</span>)}</div>}
                  <div className="solmaria-proposal-actions"><button type="button" className="solmaria-approve" onClick={() => void approve()} disabled={executing || !proposal.title.trim() || (["create_doc", "update_doc", "append_diary"].includes(proposal.operation) && !proposal.content?.trim()) || (["create_doc", "create_folder", "move_file"].includes(proposal.operation) && !proposal.destination_folder_id)}>{executing ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} Aprovar e executar</button><button type="button" className="solmaria-adjust" onClick={() => { setProposal(null); setDraft("Quero ajustar a proposta anterior: "); }}>Ajustar proposta</button></div>
                  <small className="solmaria-proposal-safety"><CheckCircle2 size={13}/> O original e o template permanecem preservados. Nada muda sem aprovação.</small>
                </section>
              )}
              <div ref={end}/>
            </div>

            <div className="solmaria-composer-area">
              {activeFolderLabel && <div className="solmaria-active-folder"><FolderOpen size={14}/><span>Contexto do Drive: <b>{activeFolderLabel}</b></span><button type="button" onClick={() => void openFolderBrowser()}>Alterar</button></div>}
              {selectedTemplateName && <div className="solmaria-active-template"><FileText size={13}/> Template selecionado: <b>{selectedTemplateName}</b><button type="button" onClick={() => { setSelectedTemplateId(""); setSelectedTemplateName(""); }}>Remover</button></div>}
              <form className="solmaria-composer" onSubmit={event => void send(event)}>
                {files.length > 0 && <div className="solmaria-attachments">{files.map((file, index) => <span key={file.name + index}>{file.name}<button type="button" onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))}><X size={12}/></button></span>)}</div>}
                <textarea rows={3} value={draft} onChange={event => setDraft(event.target.value)} placeholder="Escreva sua mensagem… (Enter para enviar, Shift + Enter para quebrar linha)" onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}/>
                <div className="solmaria-composer-actions">
                  <div><input ref={input} type="file" hidden multiple accept=".pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,image/*,audio/*" onChange={event => setFiles(current => [...current, ...Array.from(event.target.files || []).slice(0, 4 - current.length)])}/><button type="button" className="solmaria-attach" onClick={() => input.current?.click()} disabled={files.length >= 4}><Paperclip size={15}/> Anexar</button><small>Até 4 arquivos · 5 MB cada</small></div>
                  <button type="submit" className="solmaria-send" disabled={busy || (!draft.trim() && !files.length) || !connected}>{busy ? <LoaderCircle size={16} className="spin"/> : <Send size={16}/>} Enviar</button>
                </div>
              </form>
              <div className="solmaria-chat-footnote"><CheckCircle2 size={13}/> A SolMarIA só cria, move ou edita arquivos depois da sua aprovação.</div>
            </div>
          </div>

          {notice && <div className="solmaria-inline-notice">{notice}</div>}
          {error && <div className="solmaria-inline-error" role="alert">{error}</div>}
        </main>
      </div>

      {browserOpen && (
        <div className="solmaria-browser-backdrop" role="presentation">
          <section className="solmaria-browser-modal" role="dialog" aria-modal="true" aria-labelledby="solmaria-browser-title">
            <header><div><span><FolderOpen size={18}/></span><div><h3 id="solmaria-browser-title">Explorar Google Drive</h3><small>Escolha uma pasta e consulte os modelos que existem nela.</small></div></div><button type="button" className="solmaria-icon-button" onClick={() => setBrowserOpen(false)} aria-label="Fechar explorador"><X size={19}/></button></header>
            <div className="solmaria-browser-crumbs">
              <button type="button" className={!browserStack.length ? "is-current" : ""} onClick={() => { setBrowserStack([]); void loadBrowserItems("root", browserSearch); }}>Meu Drive</button>
              {browserStack.map((folder, index) => <span key={folder.id}><ChevronRight size={13}/><button type="button" className={index === browserStack.length - 1 ? "is-current" : ""} onClick={() => void goToCrumb(index)}>{folder.name}</button></span>)}
            </div>
            <form className="solmaria-browser-search" onSubmit={event => { event.preventDefault(); void loadBrowserItems(browserCurrent?.id || "root", browserSearch); }}><Search size={15}/><input value={browserSearch} onChange={event => setBrowserSearch(event.target.value)} placeholder="Filtrar itens desta pasta…"/><button type="submit" disabled={browserLoading}>Buscar</button></form>
            <div className="solmaria-browser-content">
              {browserLoading ? <div className="solmaria-browser-empty"><LoaderCircle className="spin"/> Lendo conteúdo da pasta…</div> : <>
                {browserFolders.map(folder => <button type="button" className="solmaria-browser-item" key={folder.id} onClick={() => void enterFolder(folder)}><Folder size={17}/><span><b>{folder.name}</b><small>Pasta</small></span><ChevronRight size={15}/></button>)}
                {browserFiles.map(file => <div className="solmaria-browser-item" key={file.id}><FileText size={17}/><span><b>{file.name}</b><small>{file.mimeType.replace("application/vnd.google-apps.", "Google ")}</small></span>{file.mimeType === "application/vnd.google-apps.document" ? <button type="button" className="solmaria-use-template" onClick={() => useFileAsTemplate(file)}>Usar como template</button> : file.webViewLink ? <a href={file.webViewLink} target="_blank" rel="noreferrer" title="Abrir no Drive"><ArrowUpRight size={15}/></a> : null}</div>)}
                {!browserFolders.length && !browserFiles.length && <div className="solmaria-browser-empty">Esta pasta não contém itens visíveis.</div>}
              </>}
            </div>
            {browserError && <p className="solmaria-inline-error">{browserError}</p>}
            <footer><div><span>{browserFolders.length} pastas</span><span>{browserFiles.length} arquivos</span></div><button type="button" className="solmaria-use-folder" onClick={useCurrentFolder} disabled={!browserCurrent || browserLoading}><Check size={15}/> Usar esta pasta como contexto</button></footer>
          </section>
        </div>
      )}
    </section>
  );
}
