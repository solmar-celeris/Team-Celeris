import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, FilePlus2, FileText, FolderOpen, LoaderCircle, LogOut, RefreshCw, Save, Search, X, ArrowLeftRight } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import "./drive-agent.css";

type DriveFile = { id: string; name: string; mimeType: string; modifiedTime?: string; webViewLink?: string };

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

  const call = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    const { data, error: invokeError } = await client.functions.invoke("google-drive", { body: { action, ...extra } });
    if (invokeError) throw invokeError;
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
    try {
      await call("disconnect"); setConnected(false); setGoogleEmail(""); setFiles([]); setSelected(null); setContent("");
      setNotice("Conta Google desconectada. Os arquivos permanecem no Drive.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao desconectar."); }
    finally { setBusy(false); }
  }
  async function openFile(file: DriveFile) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await call("read_file", { file_id: file.id });
      setSelected(file); setContent(String(result.content || ""));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao ler arquivo."); }
    finally { setBusy(false); }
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

  return <section className={embedded ? "drive-agent-embedded" : "drive-agent-overlay"} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : "true"} aria-labelledby="drive-agent-title">
    <div className="drive-agent-window">
      <header className="drive-agent-header"><div className="drive-agent-brand"><span><FolderOpen size={20}/></span><div><p>TEAM CELERIS</p><h2 id="drive-agent-title">SolMarIA Drive</h2></div></div>{!embedded && <button className="drive-agent-close" type="button" onClick={onClose} aria-label="Fechar"><X size={20}/></button>}</header>
      <div className="drive-agent-body">
        {loading ? <div className="drive-agent-loading"><LoaderCircle className="is-spinning"/> Verificando conexão…</div> : connected ? <>
          <div className="drive-agent-connection"><div><span className="drive-agent-status"><i/> DRIVE INSTITUCIONAL CONECTADO</span><strong>{googleEmail || "Conta Google institucional"}</strong></div>{isAdmin && <div className="drive-agent-connection-actions"><button type="button" className="drive-agent-secondary" onClick={() => void connect()} disabled={busy}><ArrowLeftRight size={15}/>{busy ? " Trocando…" : " Trocar conta"}</button><button type="button" className="drive-agent-secondary" onClick={() => void disconnect()} disabled={busy}><LogOut size={15}/> Desconectar</button></div>}</div>
          <div className="drive-agent-columns">
            <section className="drive-agent-files"><div className="drive-agent-section-heading"><div><p>ARQUIVOS</p><h3>Pesquisar no Drive</h3></div><button type="button" onClick={() => void loadFiles()} disabled={busy} aria-label="Atualizar"><RefreshCw size={16}/></button></div>
              <form className="drive-agent-search" onSubmit={(event) => { event.preventDefault(); void loadFiles(); }}><Search size={16}/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nome do documento…"/><button type="submit" disabled={busy}>Buscar</button></form>
              <div className="drive-agent-file-list">{files.map((file) => <button type="button" key={file.id} className={selected?.id === file.id ? "is-selected" : ""} onClick={() => void openFile(file)} disabled={busy}><FileText size={17}/><span><strong>{file.name}</strong><small>{file.mimeType === "application/vnd.google-apps.document" ? "Google Docs" : file.mimeType === "application/vnd.google-apps.spreadsheet" ? "Planilha Google" : file.mimeType}</small></span></button>)}{!files.length && <p className="drive-agent-empty">Nenhum arquivo encontrado.</p>}</div>
            </section>
            <section className="drive-agent-editor">{selected ? <>
              <div className="drive-agent-section-heading"><div><p>EDIÇÃO</p><h3>{selected.name}</h3></div>{selected.webViewLink && <a href={selected.webViewLink} target="_blank" rel="noreferrer">Abrir no Drive</a>}</div>
              <textarea value={content} onChange={(event) => setContent(event.target.value)} aria-label="Conteúdo do documento"/>
              <button type="button" className="drive-agent-primary" onClick={() => void saveDocument()} disabled={busy}><Save size={16}/> Salvar alterações</button>
              <small className="drive-agent-help">A edição direta é compatível com Google Docs. Planilhas são exportadas como CSV para consulta.</small>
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
