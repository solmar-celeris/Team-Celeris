import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, FilePlus2, FileText, FolderOpen, LoaderCircle, LogOut, RefreshCw, Save, Search, X, ArrowLeftRight, ScanSearch, Database } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import "./drive-agent.css";

type DriveFile = { id: string; name: string; mimeType: string; modifiedTime?: string; webViewLink?: string };
type DriveFolder = { id: string; name: string; mimeType: string; modifiedTime?: string };
type DriveScan = { id: string; root_folder_name: string; status: string; total_files: number; total_folders: number; processed_folders: number; error_message?: string | null; analysis_markdown?: string | null };
type IndexedFile = { file_id: string; name: string; mime_type: string; folder_path: string[]; size_bytes?: number | null; processing_status?: string; processing_error?: string | null };
type DriveAction = { id: string; action_type: string; title: string; description: string; payload: Record<string, unknown>; status: string; result?: Record<string, unknown> | null; error_message?: string | null };

export default function DriveAgentPanel({ client, isAdmin, embedded = false, onClose }: { client: SupabaseClient; isAdmin: boolean; embedded?: boolean; onClose?: () => void }) {
  const [connected, setConnected] = useState(false);
  const [googleEmail, setGoogleEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [selected, setSelected] = useState<DriveFile | null>(null);
  const [content, setContent] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [driveError, setDriveError] = useState("");
  const [folderSearch, setFolderSearch] = useState("");
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<DriveFolder | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scan, setScan] = useState<DriveScan | null>(null);
  const [indexedFiles, setIndexedFiles] = useState<IndexedFile[]>([]);
  const [indexedTotal, setIndexedTotal] = useState(0);
  const [contentBusy, setContentBusy] = useState(false);
  const [contentOffset, setContentOffset] = useState(0);
  const [contentSummary, setContentSummary] = useState("");
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisMarkdown, setAnalysisMarkdown] = useState("");
  const [actions, setActions] = useState<DriveAction[]>([]);
  const [planBusy, setPlanBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState("");

  const call = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    const { data, error: invokeError } = await client.functions.invoke("google-drive", { body: { action, ...extra } });
    if (invokeError) {
      let message = invokeError.message || "Falha ao comunicar com o Google Drive.";
      const context = (invokeError as Error & { context?: unknown }).context;
      if (context instanceof Response) {
        try {
          const payload = await context.clone().json() as { error?: unknown; message?: unknown };
          if (typeof payload.error === "string") message = payload.error;
          else if (typeof payload.message === "string") message = payload.message;
        } catch { /* mantém a mensagem original do Supabase */ }
      }
      throw new Error(message);
    }
    if (data?.error) throw new Error(String(data.error));
    return data as Record<string, any>;
  }, [client]);

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      const result = await call("status");
      setConnected(Boolean(result.connected));
      setGoogleEmail(String(result.connection?.google_email || ""));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao verificar conexão."); }
    finally { setLoading(false); }
  }, [call]);

  const loadFiles = useCallback(async () => {
    setBusy(true);
    try {
      const result = await call("list_files", { search });
      setFiles(Array.isArray(result.files) ? result.files : []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao pesquisar arquivos."); }
    finally { setBusy(false); }
  }, [call, search]);

  async function loadFolders() {
    setFolderBusy(true); setError("");
    try {
      const result = await call("list_folders", { search: folderSearch });
      setFolders(Array.isArray(result.files) ? result.files : []);
      if (!result.files?.length) setNotice("Nenhuma pasta encontrada com esse nome.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao listar pastas do Drive."); }
    finally { setFolderBusy(false); }
  }

  async function loadIndexedFiles(scanId: string) {
    const result = await call("scan_files", { scan_id: scanId, offset: 0 });
    setIndexedFiles(Array.isArray(result.files) ? result.files : []);
    setIndexedTotal(Number(result.total || 0));
  }

  async function advanceScan(scanId: string) {
    setScanBusy(true); setError("");
    try {
      let latest: DriveScan | null = scan;
      let done = false;
      // Processa blocos pequenos para manter a interface responsiva e permitir retomada.
      for (let step = 0; step < 6; step++) {
        const result = await call("scan_step", { scan_id: scanId });
        latest = result.scan as DriveScan;
        setScan(latest);
        done = Boolean(result.done);
        if (done || result.waiting) break;
      }
      if (latest) {
        await loadIndexedFiles(scanId);
        if (done) setNotice("Varredura concluída. Os arquivos e subpastas foram indexados; os originais continuam no Google Drive.");
        else setNotice("Etapa concluída. Você pode continuar a varredura sem perder o progresso.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha durante a varredura. O progresso já registrado foi preservado.");
      try {
        const state = await call("scan_status", { scan_id: scanId });
        setScan(state.scan as DriveScan);
      } catch { /* mantém o último estado conhecido */ }
    } finally { setScanBusy(false); }
  }


  async function processContent(scanId: string) {
    setContentBusy(true); setError(""); setContentSummary("");
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente.");
      let offset = contentOffset, processed = 0, failed = 0, done = false;
      for (let batch = 0; batch < 5; batch++) {
        const response = await fetch("/api/solmaria/drive-process", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, "x-supabase-url": import.meta.env.VITE_SUPABASE_URL, "Content-Type": "application/json" }, body: JSON.stringify({ action: "process_batch", scan_id: scanId, offset }) });
        const result = await response.json() as { processed?: number; failed?: number; next_offset?: number; done?: boolean; error?: string };
        if (!response.ok) throw new Error(result.error || "Falha ao extrair conteúdo dos arquivos.");
        processed += Number(result.processed || 0); failed += Number(result.failed || 0);
        offset = Number(result.next_offset ?? offset); done = Boolean(result.done); setContentOffset(offset);
        if (done) break;
      }
      setContentSummary(processed + " arquivos processados nesta etapa; " + failed + " falhas. " + (done ? "Extração concluída." : "Há mais arquivos; continue para processar o próximo lote."));
      await loadIndexedFiles(scanId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha no processamento dos arquivos."); }
    finally { setContentBusy(false); }
  }

  async function analyzeFolder(scanId: string) {
    setAnalysisBusy(true); setError("");
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente.");
      const response = await fetch("/api/solmaria/drive-process", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, "x-supabase-url": import.meta.env.VITE_SUPABASE_URL, "Content-Type": "application/json" }, body: JSON.stringify({ action: "analyze", scan_id: scanId }) });
      const result = await response.json() as { analysis?: string; error?: string; files_analyzed?: number; partial?: boolean };
      if (!response.ok) throw new Error(result.error || "Falha ao analisar o conteúdo da pasta.");
      setAnalysisMarkdown(result.analysis || "");
      setNotice("Análise concluída com Workers AI: " + String(result.files_analyzed || 0) + " arquivos incluídos no contexto." + (result.partial ? " A amostra foi parcial." : ""));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao analisar a pasta."); }
    finally { setAnalysisBusy(false); }
  }

  async function loadActions(scanId: string) {
    const result = await call("list_actions", { scan_id: scanId });
    setActions(Array.isArray(result.actions) ? result.actions as DriveAction[] : []);
  }

  async function generateActionPlan(scanId: string) {
    setPlanBusy(true); setError("");
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente.");
      const response = await fetch("/api/solmaria/drive-process", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, "x-supabase-url": import.meta.env.VITE_SUPABASE_URL, "Content-Type": "application/json" }, body: JSON.stringify({ action: "plan", scan_id: scanId }) });
      const result = await response.json() as { actions?: DriveAction[]; error?: string };
      if (!response.ok) throw new Error(result.error || "Falha ao gerar o plano.");
      await loadActions(scanId);
      setNotice((result.actions?.length || 0) + " ações propostas. Revise antes de aprovar.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao gerar plano."); }
    finally { setPlanBusy(false); }
  }

  async function decideAction(scanId: string, actionId: string, approve: boolean) {
    setActionBusy(actionId); setError("");
    try {
      if (approve && !window.confirm("Confirma executar esta ação no Google Drive? Ela ficará registrada no histórico.")) return;
      await call(approve ? "execute_action" : "reject_action", { scan_id: scanId, action_id: actionId, ...(approve ? { confirmed: true } : {}) });
      await loadActions(scanId);
      setNotice(approve ? "Ação executada e registrada." : "Sugestão descartada.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao decidir a ação."); }
    finally { setActionBusy(""); }
  }

  async function startScan() {
    if (!selectedFolder) return;
    setScanBusy(true); setError(""); setIndexedFiles([]); setIndexedTotal(0);
    try {
      const result = await call("start_scan", { folder_id: selectedFolder.id });
      const created = result.scan as DriveScan;
      setScan(created);
      await advanceScan(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível iniciar a varredura.");
      setScanBusy(false);
    }
  }

  useEffect(() => {
    void refreshStatus();
    const params = new URLSearchParams(window.location.search);
    if (params.get("drive") === "connected") setNotice("Google Drive conectado com sucesso.");
    if (params.get("drive") === "error") {
      const reason = params.get("drive_reason") || "unknown";
      const messages: Record<string, string> = {
        google_access_denied: "A autorização foi recusada ou cancelada na conta Google.",
        google_invalid_request: "O Google recusou os parâmetros da autorização. Confira o Client ID e o URI de redirecionamento.",
        google_unauthorized_client: "Este cliente OAuth não está autorizado para este tipo de acesso.",
        google_redirect_uri_mismatch: "O URI de redirecionamento cadastrado no Google Cloud não corresponde ao URI usado pelo Team Celeris.",
        oauth_state_missing_or_expired: "A solicitação de autorização expirou ou perdeu a sessão. Inicie a conexão novamente.",
        admin_session_invalid: "A sessão administrativa expirou ou o usuário não tem permissão para conectar o Drive.",
        callback_missing_parameters: "O Google retornou sem o código de autorização necessário.",
        google_token_exchange_invalid_client: "O Client ID ou Client Secret configurado no Supabase não corresponde ao cliente OAuth do Google.",
        google_token_exchange_redirect_uri_mismatch: "O URI de redirecionamento usado na troca do código não corresponde ao cadastrado no Google Cloud.",
        google_token_exchange_invalid_grant: "O código expirou ou já foi utilizado. Inicie a conexão novamente.",
        google_userinfo_failed: "O Google autorizou, mas não foi possível identificar a conta conectada.",
        google_connection_save_failed: "A conta foi autorizada, mas não foi possível salvar a conexão no Supabase.",
        supabase_server_not_configured: "A função do Supabase está sem configuração obrigatória.",
      };
      setDriveError(messages[reason] || ("Falha na etapa de autorização: " + reason));
    }
    if (params.has("drive")) {
      params.delete("drive");
      params.delete("drive_reason");
      const next = window.location.pathname + (params.toString() ? "?" + params.toString() : "") + window.location.hash;
      window.history.replaceState(window.history.state, "", next);
    }
  }, [refreshStatus]);

  useEffect(() => { if (connected) void loadFiles(); }, [connected, loadFiles]);

  async function connect() {
    setBusy(true); setError("");
    try {
      const result = await call("start");
      if (!result.auth_url) throw new Error("URL de autorização ausente.");
      window.location.assign(String(result.auth_url));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao iniciar OAuth."); setBusy(false); }
  }
  async function disconnect() {
    if (!window.confirm("Desconectar a conta Google? Os arquivos não serão apagados.")) return;
    setBusy(true);
    try { await call("disconnect"); setConnected(false); setGoogleEmail(""); setFiles([]); setSelected(null); setContent(""); setScan(null); setIndexedFiles([]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao desconectar."); }
    finally { setBusy(false); }
  }
  async function openFile(file: DriveFile) {
    setError(""); setNotice("");
    const inlineTypes = [
      "application/vnd.google-apps.document",
      "application/vnd.google-apps.spreadsheet",
      "text/plain",
      "text/csv",
      "text/markdown",
    ];
    if (!inlineTypes.includes(file.mimeType)) {
      const driveUrl = file.webViewLink || "https://drive.google.com/open?id=" + encodeURIComponent(file.id);
      window.open(driveUrl, "_blank", "noopener,noreferrer");
      setNotice("Este formato será aberto em uma nova aba do Google Drive.");
      return;
    }
    const fallbackTab = window.open("about:blank", "_blank");
    setBusy(true);
    try {
      const result = await call("read_file", { file_id: file.id });
      if (fallbackTab) fallbackTab.close();
      setSelected(file);
      if (result.preview_supported === false) {
        setContent(String(result.preview_message || "A pré-visualização textual não está disponível para este formato. Abra o arquivo no Google Drive."));
        setNotice("Este formato foi reconhecido e deve ser aberto no Google Drive; ele não será exibido como texto nesta janela.");
      } else setContent(String(result.content || ""));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Falha ao ler arquivo.";
      const unsupported = /file_type_not_supported_for_text_preview|415|unsupported/i.test(message);
      if (unsupported) {
        if (fallbackTab) fallbackTab.close();
        setSelected(file);
        setContent("A pré-visualização deste formato não está disponível dentro do Team Celeris. Use o link “Abrir no Drive” para visualizar o arquivo no Google Drive.");
        setNotice("Este formato não possui pré-visualização de texto. O arquivo está disponível para abertura no Google Drive.");
      } else {
        if (fallbackTab) fallbackTab.close();
        setError(message);
      }
    } finally { setBusy(false); }
  }
  async function createDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!newTitle.trim() || !newContent.trim()) return;
    setBusy(true); setError("");
    try {
      const result = await call("create_doc", { name: newTitle.trim(), content: newContent });
      setNotice("Documento criado: " + String(result.file?.name || newTitle));
      setNewTitle(""); setNewContent(""); await loadFiles();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao criar documento."); }
    finally { setBusy(false); }
  }
  async function saveDocument() {
    if (!selected || !content.trim()) return;
    setBusy(true); setError("");
    try { await call("update_doc", { file_id: selected.id, content }); setNotice("Documento atualizado no Google Drive."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao atualizar documento."); }
    finally { setBusy(false); }
  }

  const scanPercent = scan ? Math.min(100, Math.round((scan.processed_folders / Math.max(1, scan.total_folders)) * 100)) : 0;
  return <section className={embedded ? "drive-agent-embedded" : "drive-agent-overlay"} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : "true"} aria-labelledby="drive-agent-title">
    <div className="drive-agent-window">
      <header className="drive-agent-header"><div className="drive-agent-brand"><span><FolderOpen size={20}/></span><div><p>TEAM CELERIS</p><h2 id="drive-agent-title">SolMarIA Drive</h2></div></div>{!embedded && <button className="drive-agent-close" type="button" onClick={onClose} aria-label="Fechar"><X size={20}/></button>}</header>
      <div className="drive-agent-body">
        {loading ? <div className="drive-agent-loading"><LoaderCircle className="is-spinning"/> Verificando conexão…</div> : connected ? <>
          <div className="drive-agent-connection"><div><span className="drive-agent-status"><i/> DRIVE INSTITUCIONAL CONECTADO</span><strong>{googleEmail || "Conta Google institucional"}</strong></div>{isAdmin && <div className="drive-agent-connection-actions"><button type="button" className="drive-agent-secondary" onClick={() => void connect()} disabled={busy}><ArrowLeftRight size={15}/>{busy ? " Trocando…" : " Trocar conta"}</button><button type="button" className="drive-agent-secondary" onClick={() => void disconnect()} disabled={busy}><LogOut size={15}/> Desconectar</button></div>}</div>

          <section className="drive-agent-editor" style={{ marginBottom: 18 }}>
            <div className="drive-agent-section-heading"><div><p>MOTOR DE VARREDURA</p><h3>Trabalhar sobre uma pasta inteira</h3></div><ScanSearch size={20}/></div>
            <p style={{ margin: "0 0 12px", color: "var(--muted)", fontSize: 11, lineHeight: 1.55 }}>Selecione uma pasta institucional. A SolMarIA percorrerá todas as subpastas e criará um índice dos arquivos encontrados, sem mover, renomear ou apagar os originais.</p>
            <form className="drive-agent-search" onSubmit={(event) => { event.preventDefault(); void loadFolders(); }}>
              <Search size={16}/><input value={folderSearch} onChange={(event) => setFolderSearch(event.target.value)} placeholder="Pesquisar pasta pelo nome…"/>
              <button type="submit" disabled={folderBusy}>{folderBusy ? "Buscando…" : "Listar pastas"}</button>
            </form>
            {folders.length > 0 && <div className="drive-agent-file-list" style={{ maxHeight: 190 }}>
              {folders.map(folder => <button type="button" key={folder.id} className={selectedFolder?.id === folder.id ? "is-selected" : ""} onClick={() => setSelectedFolder(folder)}>
                <FolderOpen size={17}/><span><strong>{folder.name}</strong><small>Pasta do Google Drive</small></span>{selectedFolder?.id === folder.id && <Check size={16}/>}
              </button>)}
            </div>}
            {selectedFolder && <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginTop: 12, padding: 11, borderRadius: 9, background: "var(--surface)" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}><FolderOpen size={16}/><b>{selectedFolder.name}</b></span>
              <button type="button" className="drive-agent-primary" onClick={() => void startScan()} disabled={scanBusy}><ScanSearch size={15}/>{scanBusy ? "Iniciando…" : "Iniciar varredura completa"}</button>
            </div>}
            {scan && <div style={{ marginTop: 15, padding: 13, border: "1px solid var(--line)", borderRadius: 11 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <b style={{ fontSize: 12 }}>Varredura: {scan.root_folder_name}</b>
                <small style={{ color: scan.status === "completed" ? "#16865a" : "var(--muted)", fontWeight: 800 }}>{scan.status === "completed" ? "CONCLUÍDA" : scan.status === "failed" ? "PAUSADA COM ERRO" : "EM ANDAMENTO"}</small>
              </div>
              <div style={{ height: 7, overflow: "hidden", margin: "11px 0", borderRadius: 99, background: "var(--line)" }}><div style={{ width: scanPercent + "%", height: "100%", borderRadius: 99, background: "#16865a", transition: "width .2s" }}/></div>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", color: "var(--muted)", fontSize: 10 }}>
                <span><b>{scan.processed_folders}</b> / {scan.total_folders} pastas percorridas</span><span><b>{scan.total_files}</b> arquivos indexados</span><span>{scanPercent}%</span>
              </div>
              {scan.error_message && <p style={{ color: "#b33b36", fontSize: 10 }}>{scan.error_message}</p>}
              {scan.status !== "completed" && <button type="button" className="drive-agent-secondary" style={{ marginTop: 11 }} onClick={() => void advanceScan(scan.id)} disabled={scanBusy}>{scanBusy ? <LoaderCircle size={14} className="is-spinning"/> : <RefreshCw size={14}/>} {scanBusy ? "Percorrendo pastas…" : "Continuar varredura"}</button>}
              {indexedFiles.length > 0 && <div style={{ marginTop: 13 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 7, fontSize: 11 }}><Database size={14}/><b>Índice de arquivos ({indexedTotal})</b></div>
                <div className="drive-agent-file-list" style={{ maxHeight: 190 }}>
                  {indexedFiles.slice(0, 30).map(file => <div key={file.file_id} style={{ display: "flex", alignItems: "flex-start", gap: 9, padding: "8px 4px", borderBottom: "1px solid var(--line)" }}><FileText size={15}/><span style={{ display: "grid", gap: 3, minWidth: 0 }}><strong style={{ fontSize: 10, overflowWrap: "anywhere" }}>{file.name}</strong><small>{[...file.folder_path, file.mime_type].join(" / ")} · {file.processing_status === "completed" ? "Conteúdo extraído" : file.processing_status === "failed" ? "Falha na extração" : "Aguardando leitura"}</small></span></div>)}
                </div>
                {indexedTotal > indexedFiles.length && <small className="drive-agent-help">Exibindo os primeiros {indexedFiles.length} itens. O índice completo permanece salvo para as próximas etapas de análise.</small>}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                  <button type="button" className="drive-agent-secondary" onClick={() => void processContent(scan.id)} disabled={contentBusy || scan.status !== "completed" || contentOffset >= indexedTotal}><ScanSearch size={14}/>{contentBusy ? "Lendo arquivos…" : "Extrair conteúdo dos arquivos"}</button>
                  <button type="button" className="drive-agent-primary" onClick={() => void analyzeFolder(scan.id)} disabled={analysisBusy || contentBusy}><Database size={14}/>{analysisBusy ? "Analisando…" : "Analisar pasta com IA"}</button>
                </div>
                {contentSummary && <p className="drive-agent-help">{contentSummary}</p>}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                  <button type="button" className="drive-agent-primary" onClick={() => void generateActionPlan(scan.id)} disabled={planBusy || analysisBusy || contentBusy || scan.status !== "completed"}><Database size={14}/>{planBusy ? "Preparando plano…" : "Gerar plano de organização"}</button>
                </div>
                {actions.length > 0 && <div style={{ display: "grid", gap: 9, marginTop: 13 }}>
                  <b style={{ fontSize: 12 }}>Ações sugeridas · aprovação manual obrigatória</b>
                  {actions.map(action => <div key={action.id} style={{ border: "1px solid var(--line)", borderRadius: 9, padding: 11, display: "grid", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}><b style={{ fontSize: 11 }}>{action.title}</b><small style={{ fontWeight: 800, color: action.status === "executed" ? "#16865a" : action.status === "failed" ? "#b33b36" : "var(--muted)" }}>{({ pending: "AGUARDANDO", executing: "EXECUTANDO", executed: "EXECUTADA", rejected: "DESCARTADA", failed: "FALHOU" } as Record<string,string>)[action.status] || action.status}</small></div>
                    <small style={{ color: "var(--muted)", lineHeight: 1.5 }}>{action.description}</small>
                    {action.error_message && <small style={{ color: "#b33b36" }}>{action.error_message}</small>}
                    {action.status === "pending" && <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                      <button type="button" className="drive-agent-primary" onClick={() => void decideAction(scan.id, action.id, true)} disabled={Boolean(actionBusy)}>{actionBusy === action.id ? "Processando…" : "Aprovar e executar"}</button>
                      <button type="button" className="drive-agent-secondary" onClick={() => void decideAction(scan.id, action.id, false)} disabled={Boolean(actionBusy)}>Descartar</button>
                    </div>}
                    {action.result && <small className="drive-agent-help">Concluída no Drive: {String(action.result.name || action.result.id || "registro salvo")}</small>}
                  </div>)}
                </div>}
                {analysisMarkdown && <article style={{ marginTop: 13, padding: 13, border: "1px solid var(--line)", borderRadius: 10, background: "var(--bg)" }}><b style={{ fontSize: 12 }}>Análise da SolMarIA</b><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", font: "11px/1.6 inherit", color: "var(--ink)" }}>{analysisMarkdown}</pre></article>}
              </div>}
            </div>}
          </section>

          <div className="drive-agent-columns">
            <section className="drive-agent-files"><div className="drive-agent-section-heading"><div><p>ARQUIVOS</p><h3>Pesquisar no Drive</h3></div><button type="button" onClick={() => void loadFiles()} disabled={busy} aria-label="Atualizar"><RefreshCw size={16}/></button></div>
              <form className="drive-agent-search" onSubmit={(event) => { event.preventDefault(); void loadFiles(); }}><Search size={16}/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nome do documento…"/><button type="submit" disabled={busy}>Buscar</button></form>
              <div className="drive-agent-file-list">{files.map((file) => <button type="button" key={file.id} className={selected?.id === file.id ? "is-selected" : ""} onClick={() => void openFile(file)} disabled={busy}><FileText size={17}/><span><strong>{file.name}</strong><small>{file.mimeType === "application/vnd.google-apps.document" ? "Google Docs" : file.mimeType === "application/vnd.google-apps.spreadsheet" ? "Planilha Google" : file.mimeType}</small></span></button>)}{!files.length && <p className="drive-agent-empty">Nenhum arquivo encontrado.</p>}</div>
            </section>
            <section className="drive-agent-editor">{selected ? <>
              <div className="drive-agent-section-heading"><div><p>{selected.mimeType === "application/vnd.google-apps.document" ? "EDIÇÃO" : "VISUALIZAÇÃO"}</p><h3>{selected.name}</h3></div>{selected.webViewLink && <a href={selected.webViewLink} target="_blank" rel="noreferrer">Abrir no Drive</a>}</div>
              <textarea value={content} onChange={(event) => setContent(event.target.value)} readOnly={selected.mimeType !== "application/vnd.google-apps.document"} aria-label="Conteúdo do documento"/>
              {selected.mimeType === "application/vnd.google-apps.document" && <button type="button" className="drive-agent-primary" onClick={() => void saveDocument()} disabled={busy}><Save size={16}/> Salvar alterações</button>}
              <small className="drive-agent-help">{selected.mimeType === "application/vnd.google-apps.document" ? "Documento editável diretamente pela SolMarIA." : "Pré-visualização somente para leitura. Abra no Google Drive para editar ou trabalhar com recursos específicos do formato."}</small>
            </> : <>
              <div className="drive-agent-section-heading"><div><p>CRIAÇÃO</p><h3>Novo documento</h3></div><FilePlus2 size={19}/></div>
              <form className="drive-agent-create-form" onSubmit={(event) => void createDocument(event)}>
                <label>Nome do documento<input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} maxLength={180} placeholder="Ex.: Relatório mensal do Financeiro" required/></label>
                <label>Conteúdo<textarea value={newContent} onChange={(event) => setNewContent(event.target.value)} rows={12} placeholder="Digite o conteúdo do novo Google Docs…" required/></label>
                <button type="submit" className="drive-agent-primary" disabled={busy || !newTitle.trim() || !newContent.trim()}><FilePlus2 size={16}/> Criar no Google Drive</button>
              </form>
            </>}</section>
          </div>
        </> : <div className="drive-agent-connect"><span className="drive-agent-connect-icon"><FolderOpen size={30}/></span><p className="drive-agent-kicker">CONEXÃO INSTITUCIONAL</p><h3>{isAdmin ? "Conecte o Drive institucional" : "Drive institucional ainda não conectado"}</h3><p>{isAdmin ? "Selecione a conta Google oficial do Team Celeris. Essa única conta será utilizada pelo agente para atender todos os setores e membros autorizados." : "A conta Google institucional ainda não foi conectada. Solicite a um administrador que realize essa configuração; você não precisa conectar uma conta pessoal."}</p>{isAdmin && <><button type="button" className="drive-agent-primary" onClick={() => void connect()} disabled={busy}><FolderOpen size={17}/>{busy ? " Conectando…" : " Conectar conta institucional"}</button><small>Somente administradores podem conectar, substituir ou desconectar a conta institucional.</small></>}</div>}
        {notice && <p className="drive-agent-notice" role="status"><Check size={15}/>{notice}</p>}
        {driveError && <p className="drive-agent-error" role="alert">{driveError}</p>}
        {error && <p className="drive-agent-error" role="alert">{error}</p>}
      </div>
    </div>
  </section>;
}
