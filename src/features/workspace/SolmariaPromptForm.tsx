import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ArrowLeft, ChevronRight, FileText, Folder, LoaderCircle, Paperclip, X } from "lucide-react";

type Props={title:string;prompt:string;files:File[];client:SupabaseClient;connected:boolean;onCancel:()=>void;onGenerate:(prompt:string,files:File[])=>void};
type Field={label:string;value:string};
type DriveItem={id:string;name:string;mimeType:string;webViewLink?:string};
const sectors=["Gestão","Financeiro","Marketing","Mecânica Naval","Elétrica","Telemetria"];
const folderMime="application/vnd.google-apps.folder";
const googleDoc="application/vnd.google-apps.document";
const googleSlides="application/vnd.google-apps.presentation";
const docx="application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pptx="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const auto="[identificar pelo material ou informar]";
const isLong=(label:string)=>["Informações adicionais","Alterações solicitadas","Tema ou cena","Estilo visual","Áudio ou narração","Material de referência","Legenda e hashtags"].includes(label);
const isDrive=(label:string)=>["Template (link)","Pasta de destino (link)","Documento a atualizar (link)"].includes(label);
function parsePrompt(prompt:string){
 const split=prompt.indexOf("\n\n");
 const instructions=split<0?prompt:prompt.slice(0,split);
 const fields=(split<0?"":prompt.slice(split+2)).split("\n").filter(l=>l.includes(":")).map(line=>{
  const colon=line.indexOf(":");
  const label=line.slice(0,colon);
  return {label,value:line.slice(colon+1).trim()};
 });
 return {instructions,fields};
}
function validLink(value:string){
 if(/^[A-Za-z0-9_-]{5,200}$/.test(value))return true;
 try{const u=new URL(value);return u.protocol==="https:"&&["drive.google.com","docs.google.com"].includes(u.hostname)&&(/\/(?:folders|d)\/[A-Za-z0-9_-]+/.test(u.pathname)||!!u.searchParams.get("id"));}catch{return false;}
}
export default function SolmariaPromptForm({title,prompt,files,client,connected,onCancel,onGenerate}:Props){
 const initial=useRef(parsePrompt(prompt));
 const [instructions,setInstructions]=useState(initial.current.instructions);
 const [fields,setFields]=useState<Field[]>(initial.current.fields);
 const [attachments,setAttachments]=useState<File[]>(files);
 const [error,setError]=useState("");
 const [picker,setPicker]=useState<number|null>(null);
 const [folders,setFolders]=useState<DriveItem[]>([]);
 const [items,setItems]=useState<DriveItem[]>([]);
 const [crumbs,setCrumbs]=useState<{id:string;name:string}[]>([]);
 const [loading,setLoading]=useState(false);
 const [pickerError,setPickerError]=useState("");
 const [search,setSearch]=useState("");
 const version=useRef(0);
 const fileInput=useRef<HTMLInputElement>(null);
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const node=dialog.current;
  node?.showModal();
  return ()=>{version.current++;if(node?.open)node.close();};
 },[]);
 function update(index:number,value:string){setFields(old=>old.map((f,i)=>i===index?{...f,value}:f));}
 function addFiles(list:FileList|null){
  if(!list)return;
  const next=Array.from(list);
  if(next.some(f=>f.size>5*1024*1024)){setError("Cada arquivo deve ter até 5 MB.");return;}
  if(attachments.length+next.length>4){setError("Anexe no máximo quatro arquivos.");return;}
  setAttachments(old=>[...old,...next]);setError("");
  if(fileInput.current)fileInput.current.value="";
 }
 async function load(path:{id:string;name:string}[],query=""){
  const requestId=++version.current;
  setCrumbs(path);setLoading(true);setPickerError("");setFolders([]);setItems([]);
  try{
   const parent=path[path.length-1]?.id||"root";
   const [a,b]=await Promise.all(["list_folders","list_files"].map(action=>client.functions.invoke("google-drive",{body:{action,parent_folder_id:parent,search:query}})));
   if(requestId!==version.current)return;
   if(a.error||b.error||a.data?.error||b.data?.error)throw Error(a.data?.error||b.data?.error||"Não foi possível consultar o Drive.");
   setFolders(Array.isArray(a.data?.files)?a.data.files:[]);
   setItems(Array.isArray(b.data?.files)?b.data.files.filter((f:DriveItem)=>f.mimeType!==folderMime):[]);
  }catch(cause){if(requestId===version.current)setPickerError(cause instanceof Error?cause.message:"Falha ao abrir pasta.");}
  finally{if(requestId===version.current)setLoading(false);}
 }
 function openPicker(index:number){setPicker(index);setSearch("");void load([]);}
 function closePicker(){version.current++;setLoading(false);setPicker(null);}
 function selectItem(item:DriveItem){
  if(picker===null)return;
  const label=fields[picker]?.label;
  const value=label==="Pasta de destino (link)"?"https://drive.google.com/drive/folders/"+item.id:item.webViewLink||"https://drive.google.com/open?id="+item.id;
  update(picker,value);closePicker();
 }
 function submit(e:FormEvent){
  e.preventDefault();
  if(picker!==null)return;
  if(!instructions.trim()){setError("Informe as instruções da tarefa.");return;}
  const invalid=fields.find(f=>isDrive(f.label)&&f.value.trim()&&!validLink(f.value.trim()));
  if(invalid){setError("Confira o link do Google Drive em "+invalid.label+".");return;}
  const text=instructions.trim()+"\n\n"+fields.map(f=>f.label+": "+f.value.trim()).join("\n");
  if(text.length>10000){setError("O prompt excede 10.000 caracteres.");return;}
  onGenerate(text,attachments);
 }
 const currentField=picker===null?null:fields[picker];
 const folderOnly=currentField?.label==="Pasta de destino (link)";
 const presentation=fields.some(f=>f.label==="Tipo de documento"&&f.value==="Apresentação PowerPoint");
 const compatible=(f:DriveItem)=>currentField?.label==="Documento a atualizar (link)"?f.mimeType===googleDoc:presentation?[googleSlides,pptx].includes(f.mimeType):[googleDoc,docx].includes(f.mimeType);
 return <dialog ref={dialog} className="solmaria-prompt-dialog" aria-labelledby="solmaria-prompt-title" onCancel={e=>{e.preventDefault();if(picker!==null)closePicker();else onCancel();}}>
  <header className="solmaria-task-dialog-header"><div><p>FUNÇÃO PREDEFINIDA</p><h2 id="solmaria-prompt-title">{picker===null?title:currentField?.label}</h2></div><button type="button" className="solmaria-task-close" aria-label="Fechar" onClick={picker===null?onCancel:closePicker}><X size={19}/></button></header>
  {picker===null?<form className="solmaria-prompt-form" onSubmit={submit}>
   <p className="solmaria-prompt-explanation">Preencha os dados da tarefa. O formulário será convertido em um prompt editável na conversa. Nenhuma solicitação será enviada à Manus nesta etapa.</p>
   <section className="solmaria-prompt-attachments">
    <strong>Material de origem / referências</strong>
    <small>Anexe arquivos de referência, até 4 arquivos de 5 MB cada. A análise ocorrerá somente após confirmar o envio no chat.</small>
    <input ref={fileInput} type="file" hidden multiple accept=".pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,.ppt,.pptx,image/*,audio/*,video/*" onChange={e=>addFiles(e.target.files)}/>
    <button type="button" className="solmaria-task-secondary" disabled={attachments.length>=4} onClick={()=>fileInput.current?.click()}><Paperclip size={16}/> Adicionar arquivos</button>
    {attachments.map((f,i)=><div className="solmaria-task-attachment" key={f.name+i}><FileText size={15}/><span>{f.name}</span><small>{(f.size/1024/1024).toFixed(2)} MB</small><button type="button" aria-label={"Remover "+f.name} onClick={()=>setAttachments(old=>old.filter((_,j)=>i!==j))}><X size={15}/></button></div>)}
   </section>
   <div className="solmaria-prompt-fields">
    {fields.map((f,i)=><div key={i} className={"solmaria-task-field"+(isLong(f.label)||isDrive(f.label)?" solmaria-prompt-full":"")}>
     <label htmlFor={"solmaria-prompt-field-"+i}>{f.label}</label>
     {f.label==="Setor"?<select id={"solmaria-prompt-field-"+i} value={f.value===auto?"":f.value} onChange={e=>update(i,e.target.value||auto)}><option value="">Identificar automaticamente</option>{sectors.map(s=><option key={s}>{s}</option>)}</select>:f.label==="Tipo de documento"?<input id={"solmaria-prompt-field-"+i} value={f.value} readOnly/>:isLong(f.label)?<textarea id={"solmaria-prompt-field-"+i} rows={3} value={f.value} onChange={e=>update(i,e.target.value)}/>:<div className={isDrive(f.label)?"solmaria-prompt-link-row":""}><input id={"solmaria-prompt-field-"+i} value={f.value===auto?"":f.value} placeholder={f.value===auto?"Identificar automaticamente":isDrive(f.label)?"Cole o link ou escolha no Drive":""} onChange={e=>update(i,e.target.value)} />{isDrive(f.label)&&<button type="button" className="solmaria-task-secondary" disabled={!connected} onClick={()=>openPicker(i)}><Folder size={15}/> Escolher no Drive</button>}</div>}
     {f.label==="Template (link)"&&f.value.includes("1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl")&&<small>Modelo institucional de POP predefinido.</small>}
    </div>)}
   </div>
   <label className="solmaria-task-field"><span>Instruções do prompt</span><textarea rows={5} value={instructions} onChange={e=>setInstructions(e.target.value)}/></label>
   {error&&<p className="solmaria-task-error" role="alert">{error}</p>}
   <footer className="solmaria-task-form-footer"><button type="button" className="solmaria-task-secondary" onClick={onCancel}>Cancelar</button><button type="submit" className="solmaria-task-primary">Gerar prompt para conferência <ChevronRight size={16}/></button></footer>
  </form>:<div className="solmaria-prompt-form">
   <button type="button" className="solmaria-task-secondary" onClick={closePicker}><ArrowLeft size={15}/> Voltar ao formulário</button>
   <nav className="solmaria-picker-crumbs" aria-label="Pasta atual"><button type="button" onClick={()=>{setSearch("");void load([]);}}>Meu Drive</button>{crumbs.map((c,i)=><span key={c.id}><ChevronRight size={13}/><button type="button" onClick={()=>{setSearch("");void load(crumbs.slice(0,i+1));}}>{c.name}</button></span>)}</nav>
   <div className="solmaria-prompt-link-row"><input aria-label="Buscar nesta pasta" placeholder="Buscar nesta pasta" value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")void load(crumbs,search);}}/><button type="button" className="solmaria-task-secondary" onClick={()=>void load(crumbs,search)}>Buscar</button></div>
   {loading?<p className="solmaria-picker-empty"><LoaderCircle className="solmaria-task-spin" size={18}/> Carregando…</p>:<div className="solmaria-picker-list">
    {folders.map(f=><button type="button" className="solmaria-prompt-drive-item" key={f.id} onClick={()=>{setSearch("");void load([...crumbs,f]);}}><Folder size={17}/><span>{f.name}</span><ChevronRight size={16}/></button>)}
    {!folderOnly&&items.filter(compatible).map(f=><button type="button" className="solmaria-prompt-drive-item" key={f.id} onClick={()=>selectItem(f)}><FileText size={17}/><span>{f.name}</span>Selecionar</button>)}
    {!folders.length&&(folderOnly||!items.some(compatible))&&<p className="solmaria-picker-empty">Nenhum item compatível encontrado.</p>}
   </div>}
   {pickerError&&<p className="solmaria-task-error" role="alert">{pickerError}</p>}
   {folderOnly&&<button type="button" className="solmaria-task-primary" disabled={loading||!crumbs.length} onClick={()=>selectItem({...crumbs[crumbs.length-1],mimeType:folderMime})}>Usar esta pasta</button>}
  </div>}
 </dialog>;
}
