import {useEffect,useRef,useState} from "react";
import {Package,Folder,Paperclip,RefreshCw,X,Plus,ExternalLink,Sparkles,Save,Presentation,Download} from "lucide-react";
import {ATTACHMENT_ACCEPT,MAX_ATTACHMENTS,mapAttachments} from "./solmariaAttachments";
import {LocalAttachmentPreview} from "./SolmariaChatArtifacts";
import "./solmaria-inventory.css";
import {bscIndicators,createBscPptx,todayBsc,indicatorStatus,formatMetric,type Indicator} from "./solmariaBscReport";
type Item={id:string;name:string;mimeType:string;webViewLink?:string};
type Cell=string|number|boolean;
type Change={cell:string;old:Cell;value:Cell};
type Snapshot={sheet_id:string;tab_id:number;tab_title:string;values:Cell[][];computed:Cell[][];revision:string;partial:boolean;rows:number;cols:number;tabs:{id:number;title:string}[]};
type Props={request:(p:Record<string,unknown>)=>Promise<any>;encodeAttachment:(f:File)=>Promise<any>;isAdmin:boolean;connected:boolean;onClose:()=>void;onCreate:()=>void};
const native="application/vnd.google-apps.spreadsheet";
const col=(i:number)=>{let n=i+1,s="";while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s;};
const addr=(cell:string)=>{const m=cell.match(/^([A-Z]{1,2})([1-9]\d{0,3})$/);return m?{c:[...m[1]].reduce((n,x)=>26*n+x.charCodeAt(0)-64,0)-1,r:Number(m[2])-1}:null;};
const formula=(v:Cell|undefined)=>typeof v==="string"&&v.startsWith("=");
const key=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const isOverview=(s:Snapshot)=>key(s.tab_title)==="visao geral";
const isStock=(s:Snapshot)=>key(s.tab_title)==="estoque";
const isMovement=(s:Snapshot)=>key(s.tab_title)==="movimentacoes";
const isBsc=(s:Snapshot)=>key(s.tab_title)==="dados bsc";
const isDate=(h:string)=>/^data(?:$| de aquisi)/i.test(h);
const numeric=(h:string)=>/^(quantidade|estoque minimo|valor |horas de capacitacao|meta$|resultado$)/.test(key(h));
const raw=(s:Snapshot,r:number,c:number)=>s.values[r]?.[c]??"";
const protectedCell=(s:Snapshot,r:number,c:number)=>isOverview(s)||r<1||r>=s.rows||r>Math.max(1,s.values.length)||c>=s.cols||!String(s.values[0]?.[c]??"").trim()||formula(raw(s,r,c))||(isStock(s)&&[6,9,11].includes(c))||(isBsc(s)&&c===8);
function firstFree(s:Snapshot){for(let r=1;r<Math.min(s.rows,s.values.length+1);r++){if(!(s.values[r]||[]).some(v=>v!==""&&v!=null&&!formula(v)))return r;}return Math.min(s.rows-1,Math.max(1,s.values.length));}
function parseInput(h:string,v:string,old:Cell):Cell{
 if(!v.trim())return "";
 if(isDate(h)&&/^\d{4}-\d{2}-\d{2}$/.test(v)){const t=Date.parse(v+"T00:00:00Z");return Number.isFinite(t)?(t-Date.UTC(1899,11,30))/86400000:v;}
 if(numeric(h)||typeof old==="number"){const n=Number(v.replace(",",".").trim());return Number.isFinite(n)?n:v;}
 if(typeof old==="boolean"&&/^(true|false)$/.test(v))return v==="true";
 return v;
}
const show=(v:Cell|undefined,h="")=>isDate(h)&&typeof v==="number"&&v>0&&v<100000?new Date(Date.UTC(1899,11,30)+v*86400000).toLocaleDateString("pt-BR",{timeZone:"UTC"}):String(v??"");
const inputValue=(v:Cell,h:string)=>isDate(h)&&typeof v==="number"&&v>0&&v<100000?new Date(Date.UTC(1899,11,30)+v*86400000).toISOString().slice(0,10):String(v);
const errorText=(e:unknown)=>{const m=e instanceof Error?e.message:String(e);return /google_api_403/.test(m)?"Google Sheets recusou o acesso (403). Confira a ativação da API e as permissões da conta institucional.":m;};
const currency=(n:number)=>n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
function validChange(s:Snapshot,c:Change){const a=addr(c.cell);if(!a||protectedCell(s,a.r,a.c)||c.value===""||typeof c.value==="string"&&(!c.value.trim()||c.value.length>2000||/^\s*=/.test(c.value))||typeof c.value==="number"&&!Number.isFinite(c.value))return false;const h=String(s.values[0]?.[a.c]||"");return !(numeric(h)||isDate(h))||typeof c.value==="number";}
export default function SolmariaInventory({request,encodeAttachment,isAdmin,connected,onClose,onCreate}:Props){
 const dlg=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null),req=useRef(request);req.current=request;
 const [files,setFiles]=useState<Item[]>([]),[folder,setFolder]=useState(""),[folderDraft,setFolderDraft]=useState(""),[sheet,setSheet]=useState(""),[tabs,setTabs]=useState<{id:number;title:string}[]>([]),[tab,setTab]=useState(""),[snap,setSnap]=useState<Snapshot|null>(null),[stock,setStock]=useState<Snapshot|null>(null),[row,setRow]=useState(1),[attachments,setAttachments]=useState<File[]>([]),[changes,setChanges]=useState<Change[]>([]),[command,setCommand]=useState(""),[reply,setReply]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[partial,setPartial]=useState(false),[settings,setSettings]=useState(false),[auto,setAuto]=useState(true),[search,setSearch]=useState("");
 const [bscOpen,setBscOpen]=useState(false),[indicators,setIndicators]=useState<Indicator[]>([]),[period,setPeriod]=useState(""),[reportLink,setReportLink]=useState(""),[reportNotice,setReportNotice]=useState(""),[syncInfo,setSyncInfo]=useState<{last_checked_at?:string;last_synced_at?:string;last_error?:string;link?:string}|null>(null);
 const manual=useRef(new Set<string>());
 function clear(){setChanges([]);manual.current.clear();setReply("");}
 function discardOK(){return !changes.length||window.confirm("Descartar as alterações ainda não salvas?");}
 async function readTab(id:string,tabId:string,available:{id:number;title:string}[]){
  const d=await req.current({action:"inventory_snapshot",sheet_id:id,tab_id:Number(tabId)}) as Snapshot;
  if(!d.revision)throw Error("Não foi possível ler a guia.");
  setSnap(d);setRow(firstFree(d));setSearch("");
  setStock(null);
  if(isMovement(d)){const st=available.find(t=>key(t.title)==="estoque");if(st)try{const current=await req.current({action:"inventory_snapshot",sheet_id:id,tab_id:st.id}) as Snapshot;if(current.revision&&!current.partial)setStock(current);}catch{/* The movement preview remains available without a stock projection. */}}
 }
 async function openSheet(id:string){setBscOpen(false);setIndicators([]);setReportLink("");setReportNotice("");setSheet(id);setTabs([]);setTab("");setSnap(null);setStock(null);clear();if(!id)return;const d=await req.current({action:"inventory_snapshot",sheet_id:id});const t=d.tabs||[];setTabs(t);const first=t.find((x:{title:string})=>key(x.title)==="estoque")||t[0];if(first){setTab(String(first.id));await readTab(id,String(first.id),t);}}
 async function load(){setBusy(true);setError("");try{const d=await req.current({action:"inventory_list"});const list:Item[]=d.files||[];setFiles(list);setFolder(d.folder_id);setFolderDraft("https://drive.google.com/drive/folders/"+d.folder_id);setPartial(d.partial===true);const first=list.find(f=>f.id===sheet&&f.mimeType===native)||list.find(f=>f.mimeType===native);if(first&&!d.partial)await openSheet(first.id);}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 useEffect(()=>{dlg.current?.showModal();if(connected)void load();},[]);
 async function selectSheet(id:string){if(!discardOK())return;setBusy(true);setError("");try{await openSheet(id);}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 async function selectTab(id:string){if(!discardOK())return;setBscOpen(false);setTab(id);setSnap(null);setStock(null);clear();setError("");setBusy(true);try{await readTab(sheet,id,tabs);}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 async function saveFolder(){const id=folderDraft.trim().match(/\/folders\/([A-Za-z0-9_-]{5,200})/)?.[1]||folderDraft.trim();if(!/^[A-Za-z0-9_-]{5,200}$/.test(id)){setError("Informe o link da pasta.");return;}if(!discardOK()||!window.confirm("Alterar a pasta institucional? Nenhum arquivo será movido."))return;setBusy(true);setError("");try{const s=await req.current({action:"workflow_settings"});await req.current({action:"save_workflow_settings",config:{...s.config,inventory_folder:id},confirm:true});await load();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 function setCell(r:number,c:number,value:Cell){if(!snap||protectedCell(snap,r,c))return;const cell=col(c)+(r+1),old=raw(snap,r,c);manual.current.add(cell);setChanges(list=>{const rest=list.filter(x=>x.cell!==cell);return value===old?rest:[...rest,{cell,old,value}];});}
 const pending=new Map(changes.map(c=>[c.cell,c.value]));
 const valueAt=(r:number,c:number)=>pending.get(col(c)+(r+1))??(snap?raw(snap,r,c):"");
 async function analyze(list=attachments){if(!snap||snap.partial||partial||!isAdmin||busy||isOverview(snap)||(!list.length&&!command.trim()))return;
 if(!window.confirm("Autoriza a leitura desta guia e o envio dos anexos à IA para preencher os campos? Nada será gravado sem sua revisão."))return;
 setBusy(true);setError("");setReply("Analisando os materiais e preenchendo os campos…");
 try{const encoded=await mapAttachments(list,encodeAttachment);const result=await req.current({action:"inventory_command",sheet_id:sheet,tab_id:Number(tab),revision:snap.revision,confirm_inventory_access:true,message:"Organize os dados anexados nos campos da guia. Não invente informações. Para movimentação, registre somente em Movimentações. "+command,attachments:encoded});
 const proposed=result.resource_plan;setReply(result.reply||"Análise concluída. Revise os campos sugeridos.");
 if(proposed?.operation==="sheet_patch"){const next:Change[]=[];for(const f of proposed.fields||[]){const cell=String(f.label).toUpperCase().trim(),a=addr(cell);if(!a||protectedCell(snap,a.r,a.c))continue;let v:Cell;try{v=JSON.parse(f.value);}catch{v=f.value;}if(!["string","number","boolean"].includes(typeof v))continue;const change={cell,old:raw(snap,a.r,a.c),value:v};if(validChange(snap,change)&&!manual.current.has(cell)&&v!==change.old)next.push(change);}
 setChanges(old=>{const merged=new Map(old.filter(c=>manual.current.has(c.cell)).map(c=>[c.cell,c]));for(const c of next)merged.set(c.cell,c);return [...merged.values()];});const first=next[0]&&addr(next[0].cell);if(first)setRow(first.r);}
 }catch(e){setError(errorText(e));setReply("");}finally{setBusy(false);}}
 function addFiles(list:File[]){if(list.some(f=>!f.size||f.size>512*1024*1024)||attachments.length+list.length>MAX_ATTACHMENTS){setError("Limite de 30 arquivos de até 512 MB.");return;}const next=[...attachments,...list];setAttachments(next);if(auto)void analyze(next);}
 const invalid=snap?changes.filter(c=>!validChange(snap,c)):[];
 async function apply(){if(!snap||!changes.length||!isAdmin||busy||partial||snap.partial||invalid.length||changes.length>35||!window.confirm("Salvar "+changes.length+" alterações na planilha original?"))return;setBusy(true);setError("");try{const result=await req.current({action:"inventory_patch",sheet_id:sheet,tab_id:Number(tab),revision:snap.revision,changes,confirm:true});if(result.updated!==changes.length)throw Error("A quantidade gravada não corresponde à prévia. Confira a planilha antes de repetir.");clear();setAttachments([]);setCommand("");try{await readTab(sheet,tab,tabs);setReply("Alterações salvas. Valores recalculados pelo Google Sheets. "+(result.bsc_sync==="failed"?"A sincronização do BSC falhou; será tentada novamente na próxima verificação.":result.bsc_sync==="updated"||result.bsc_sync==="unchanged"?"BSC permanente sincronizado.":""));}catch(e){setSnap(null);setReply("Alterações salvas, mas a releitura falhou. Atualize a guia antes de editar novamente.");setError(errorText(e));}}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 async function readBsc(){
 const t=tabs.find(t=>key(t.title)==="dados bsc");if(!t)throw Error("Não encontrei a guia Dados BSC.");
 const data=await req.current({action:"inventory_snapshot",sheet_id:sheet,tab_id:t.id}) as Snapshot;
 return bscIndicators(data);
 }
 async function openBsc(){
 if(busy||!sheet||partial||changes.length)return;
 setBusy(true);setError("");setReportNotice("");setReportLink("");
 try{const data=await readBsc(),periods=[...new Set(data.map(x=>x.period))].sort().reverse();if(!periods.length)throw Error("Nenhum período encontrado na guia Dados BSC.");setIndicators(data);setPeriod(old=>periods.includes(old)?old:periods[0]);setBscOpen(true);try{setSyncInfo(await req.current({action:"bsc_sync_status"}));}catch{/* Preview remains usable. */}}
 catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 async function syncBscPermanent(){
 if(busy||!isAdmin||changes.length)return;
 setBusy(true);setError("");setReportNotice("");
 try{const result=await req.current({action:"bsc_sync_now",confirm:true});setSyncInfo(await req.current({action:"bsc_sync_status"}));setReportLink(result.link||"");setReportNotice(result.status==="busy"?"Sincronização em andamento; consulte novamente.":result.status==="unchanged"?"BSC permanente já atualizado.":"BSC permanente atualizado no Drive.");}
 catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 async function saveBsc(toDrive:boolean){
 if(busy||!period||changes.length||partial||!sheet||(toDrive&&(!isAdmin||!folder)))return;
 if(toDrive){await syncBscPermanent();return;}
 setBusy(true);setError("");setReportNotice("");setReportLink("");
 try{const data=await readBsc();setIndicators(data);const blob=await createBscPptx(data,period),name=todayBsc().replaceAll("/","-")+" - BSC Sustentável - "+period.replace(/[^0-9A-Za-z_-]/g,"-").slice(0,40)+".pptx";
 const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);setReportNotice("PowerPoint preparado para download.");
 }catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 const sheets=files.filter(f=>f.mimeType===native),html=files.filter(f=>/\.html?$/i.test(f.name)||f.mimeType==="text/html");
 const headers=snap?.values[0]||[],editable=!!snap&&isAdmin&&!partial&&!snap.partial&&!isOverview(snap),nextRow=snap?firstFree(snap):1;
 const changedRows=[...new Set(changes.map(c=>addr(c.cell)?.r).filter((r):r is number=>r!==undefined))];
 const filledRows=snap?Array.from({length:Math.min(snap.rows,Math.max(snap.values.length+1,row+1))},(_,i)=>i).filter(r=>r>0&&(r===row||changedRows.includes(r)||(snap.values[r]||[]).some(v=>v!==""&&v!=null&&!formula(v)))):[];
 const visible=filledRows.filter(r=>r===row||changedRows.includes(r)||!search.trim()||headers.some((_,c)=>show(valueAt(r,c),String(headers[c])).toLowerCase().includes(search.toLowerCase()))).slice(0,120);
 const rowsToShow=[...new Set([...visible,...changedRows,row])].filter(r=>r>0).sort((a,b)=>a-b);
 const cellDisplay=(r:number,c:number):Cell=>{
  if(!snap)return "";
  if(pending.has(col(c)+(r+1)))return valueAt(r,c);
  if(isStock(snap)&&String(valueAt(r,2)).trim()&&[9,11].includes(c)){
   const qty=snap.computed[r]?.[6],price=valueAt(r,8),minimum=valueAt(r,7);
   if(typeof qty==="number"){if(c===9&&typeof price==="number")return qty*price;if(c===11&&typeof minimum==="number")return qty<minimum?"Abaixo do mínimo":"Adequado";}
  }
  if(formula(raw(snap,r,c))&&changes.length)return "Recalcula ao salvar";
  return snap.computed[r]?.[c]??(formula(raw(snap,r,c))?"":raw(snap,r,c));
 };
 const projection=(()=>{if(!snap||!stock||!isMovement(snap)||!changes.length)return [];
 const codes=new Map<string,number>();
 const delta=(code:Cell,type:Cell,qty:Cell,sign:number)=>{if(typeof code!=="string"||!code||typeof qty!=="number")return;const t=key(String(type));const d=t==="saida"?-qty:["entrada","devolucao","ajuste"].includes(t)?qty:0;codes.set(code,(codes.get(code)||0)+sign*d);};
 for(const r of changedRows){delta(raw(snap,r,2),raw(snap,r,3),raw(snap,r,4),-1);delta(valueAt(r,2),valueAt(r,3),valueAt(r,4),1);}
 return [...codes].flatMap(([code,d])=>{const index=stock.values.findIndex((v,i)=>i>0&&v[1]===code);const qty=stock.computed[index]?.[6],price=stock.computed[index]?.[8],unit=stock.values[index]?.[5];return typeof qty==="number"?[{code,qty,next:qty+d,unit,total:typeof price==="number"?(qty+d)*price:null}]:[];});
 })();
 return <dialog ref={dlg} className="solmaria-marketing-fullscreen celeris-inventory" aria-label="Inventário e BSC Sustentável" onCancel={e=>{e.preventDefault();if(!busy&&discardOK())onClose();}}>
 <header className="solmaria-marketing-top"><div><Package size={23}/><span><strong>SolMar.IA · Inventário e BSC Sustentável</strong><small>Editor da planilha institucional</small></span></div><div className="celeris-inventory-actions"><button type="button" className="solmaria-task-secondary" disabled={busy||!connected} onClick={()=>setSettings(v=>!v)}><Folder size={16}/> Pasta</button><button type="button" className="solmaria-task-secondary" disabled={busy||!connected} onClick={()=>{if(discardOK())void load();}}><RefreshCw size={16}/> Atualizar</button><button type="button" className="solmaria-task-secondary" disabled={busy||!sheet||!connected||partial||!!changes.length} onClick={()=>bscOpen?setBscOpen(false):void openBsc()}><Presentation size={16}/> BSC em PPTX</button><button type="button" className="solmaria-task-primary" disabled={!editable||busy||!changes.length||invalid.length>0||changes.length>35} onClick={()=>void apply()}><Save size={16}/> Salvar no Drive{changes.length?" ("+changes.length+")":""}</button><button type="button" className="solmaria-task-secondary" disabled={busy} onClick={()=>{if(discardOK())onClose();}}><X size={18}/> Fechar</button></div></header>
 <div className="celeris-inventory-toolbar"><label>Planilha<select value={sheet} disabled={busy||!connected} onChange={e=>void selectSheet(e.target.value)}><option value="">Selecione</option>{sheets.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label><label>Guia<select value={tab} disabled={busy||!tabs.length} onChange={e=>void selectTab(e.target.value)}><option value="">Selecione</option>{tabs.map(t=><option key={t.id} value={String(t.id)}>{t.title}</option>)}</select></label>{sheet&&<a href={"https://docs.google.com/spreadsheets/d/"+sheet+"/edit"+(tab?"#gid="+tab:"")} target="_blank" rel="noreferrer"><ExternalLink size={15}/> Abrir planilha</a>}<a href="https://drive.google.com/open?id=1izYY8rDsS8tGEV6NodEJyjpjxahPiWFK" target="_blank" rel="noreferrer">Abrir BSC permanente</a></div>
 {settings&&<section className="celeris-inventory-settings">{folder&&<a href={"https://drive.google.com/drive/folders/"+folder} target="_blank" rel="noreferrer">Abrir pasta institucional</a>}{isAdmin&&<><input aria-label="Pasta institucional" value={folderDraft} onChange={e=>setFolderDraft(e.target.value)} disabled={busy}/><button type="button" disabled={busy||!connected} onClick={()=>void saveFolder()}>Salvar pasta</button></>}{isAdmin&&!sheets.length&&!html.length&&!busy&&!partial&&<button type="button" disabled={!connected} onClick={onCreate}>Criar planilha e BSC</button>}</section>}
 <div className="celeris-inventory-status" role="status">{busy?"Processando… ":null}{!connected?"Conecte o Drive institucional. ":null}{partial||snap?.partial?"Leitura parcial: edição bloqueada. ":null}{error&&<span role="alert">{error}</span>}{invalid.length>0&&<span>Confira os valores numéricos, datas e campos vazios destacados. </span>}{changes.length>35&&<span>Limite de 35 células por salvamento. </span>}</div>
 {bscOpen?<section className="celeris-bsc-report">
 <div className="celeris-inventory-actions"><h3>BSC Sustentável · PowerPoint</h3><label>Período <select value={period} disabled={busy} onChange={e=>{setPeriod(e.target.value);setReportLink("");setReportNotice("");}}>{[...new Set(indicators.map(x=>x.period))].sort().reverse().map(p=><option key={p}>{p}</option>)}</select></label><button type="button" className="solmaria-task-secondary" disabled={busy||!period} onClick={()=>void saveBsc(false)}><Download size={16}/> Baixar PPTX</button>{isAdmin&&<button type="button" className="solmaria-task-primary" disabled={busy||!period||!folder} onClick={()=>void saveBsc(true)}><Save size={16}/> Sincronizar BSC permanente</button>}<button type="button" className="solmaria-task-secondary" disabled={busy} onClick={()=>setBscOpen(false)}><X size={16}/> Voltar ao inventário</button></div>
 <p>Relatório institucional em 16:9, com capa, resumo e indicadores agrupados por perspectiva. O arquivo permanente é sincronizado com todos os períodos da guia Dados BSC após lançamentos e em verificações periódicas de cinco minutos. O download avulso usa o período escolhido. Uma cópia baixada não é atualizada automaticamente.</p>
 {syncInfo&&<p role="status">Última atualização: {syncInfo.last_synced_at?new Date(syncInfo.last_synced_at).toLocaleString("pt-BR"):"Ainda não confirmada"}. {syncInfo.last_error?"Erro na sincronização: "+syncInfo.last_error:""} <a href={syncInfo.link||"https://drive.google.com/open?id=1izYY8rDsS8tGEV6NodEJyjpjxahPiWFK"} target="_blank" rel="noreferrer">Abrir BSC permanente</a></p>}
 {reportNotice&&<p role="status">{reportNotice} {reportLink&&<a href={reportLink} target="_blank" rel="noreferrer">Abrir PPTX salvo</a>}</p>}
 <div className="celeris-bsc-cards">{indicators.filter(i=>i.period===period).map((v,i)=><article key={i}><small>{v.perspective} · {v.dimension}</small><strong>{v.name}</strong><h3>{formatMetric(v.actual,v.unit)}</h3><span>Meta: {formatMetric(v.target,v.unit)}</span><span>{indicatorStatus(v)}</span>{v.test&&<small>DADO DE TESTE</small>}</article>)}</div>
 </section>:<div className="celeris-inventory-grid">
 <aside className="celeris-inventory-fields"><h3>Preenchimento</h3>{editable&&snap?<><section className="solmaria-marketing-section"><strong><Sparkles size={16}/> Preenchimento automático</strong><label className="celeris-inventory-check"><input type="checkbox" checked={auto} disabled={busy} onChange={e=>setAuto(e.target.checked)}/> Analisar ao anexar</label><input ref={input} type="file" accept={ATTACHMENT_ACCEPT} multiple hidden onChange={e=>{addFiles(Array.from(e.target.files||[]));e.target.value="";}}/><button type="button" className="solmaria-task-secondary" disabled={busy} onClick={()=>input.current?.click()}><Paperclip size={16}/> Anexar documento, áudio ou foto</button>{attachments.map((f,i)=><div key={i} className="solmaria-task-attachment"><LocalAttachmentPreview file={f}/><button type="button" aria-label="Remover anexo" disabled={busy} onClick={()=>setAttachments(old=>old.filter((_,j)=>j!==i))}><X size={16}/></button></div>)}<label>Informações adicionais<textarea rows={3} value={command} disabled={busy} onChange={e=>setCommand(e.target.value)} placeholder="Descreva o registro, se necessário."/></label><button type="button" className="solmaria-task-secondary" disabled={busy||(!attachments.length&&!command.trim())} onClick={()=>void analyze()}><Sparkles size={16}/> Analisar informações</button>{reply&&<p style={{whiteSpace:"pre-wrap"}}>{reply}</p>}</section>
 <section className="solmaria-marketing-section"><div className="celeris-inventory-actions"><strong>Registro · linha {row+1}</strong><button type="button" className="solmaria-task-secondary" disabled={busy||!(nextRow<snap.rows)} onClick={()=>setRow(nextRow)}><Plus size={16}/> Novo registro</button></div><small>Escolha uma linha na prévia para revisar. {isStock(snap)?"O saldo é calculado a partir de Movimentações; não o edite diretamente.":""}</small>
 {headers.map((h,c)=>{if(!String(h??"").trim())return null;const blocked=protectedCell(snap,row,c),v=valueAt(row,c),cell=col(c)+(row+1),draft=changes.find(x=>x.cell===cell);return <label key={c}>{String(h)}{blocked&&<small> · calculado/protegido</small>}{blocked?<output>{show(cellDisplay(row,c),String(h))||"—"}</output>:<input aria-label={String(h)} aria-invalid={!!draft&&!validChange(snap,draft)} value={inputValue(v,String(h))} disabled={busy} type={isDate(String(h))?"date":"text"} inputMode={numeric(String(h))?"decimal":undefined} onChange={e=>setCell(row,c,parseInput(String(h),e.target.value,raw(snap,row,c)))}/>}</label>;})}</section>{changes.length>0&&<section className="solmaria-marketing-section"><strong>{changes.length} células pendentes</strong>{changedRows.map(r=><button type="button" key={r} disabled={busy} onClick={()=>setRow(r)}>Revisar linha {r+1}</button>)}<button type="button" className="solmaria-task-secondary" disabled={busy} onClick={clear}>Descartar alterações</button></section>}</>:<p>{snap?"Guia de consulta: dados calculados ou edição indisponível.":"Selecione a planilha e uma guia para começar."}</p>}</aside>
 <main className="celeris-inventory-preview"><div className="celeris-inventory-preview-head"><div><small>PRÉVIA DA PLANILHA</small><h3>{snap?.tab_title||"Inventário"}</h3></div><input aria-label="Buscar registro" placeholder="Buscar registro…" value={search} onChange={e=>setSearch(e.target.value)}/></div>
 {projection.length>0&&<div className="celeris-inventory-projection">{projection.map(p=><div key={p.code}><strong>{p.code}</strong><span>Saldo projetado: {p.qty} → {p.next} {p.unit}</span>{p.total!==null&&<span>Valor projetado: {currency(p.total)}</span>}{p.next<0&&<small>Atenção: saldo negativo projetado.</small>}</div>)}</div>}
 {snap&&<><p className="celeris-inventory-note">Amarelo: dados ainda não salvos. Os saldos e indicadores dependentes são recalculados pelo Google Sheets após salvar. A prévia não executa todas as fórmulas entre guias. Dados identificados como teste continuam marcados na planilha.</p><div className="celeris-inventory-table"><table><thead><tr><th>#</th>{headers.map((h,c)=><th key={c}>{String(h||col(c))}</th>)}</tr></thead><tbody>{rowsToShow.map(r=><tr key={r} className={row===r?"selected":""}><th><button type="button" disabled={busy} onClick={()=>setRow(r)}>{r+1}</button></th>{headers.map((h,c)=><td key={c} className={pending.has(col(c)+(r+1))?"pending":""} onClick={()=>!busy&&setRow(r)}>{show(cellDisplay(r,c),String(h))}</td>)}</tr>)}</tbody></table></div><small>Até 120 registros na prévia, além das linhas em edição. {changes.length?"Nenhuma alteração gravada ainda.":"Dados atuais da planilha."}</small></>}
 </main></div>}</dialog>;
}
