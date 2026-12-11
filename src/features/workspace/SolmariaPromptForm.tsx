import { MAX_ATTACHMENTS, ATTACHMENT_ACCEPT, mapAttachments, isArchive } from "./solmariaAttachments";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ArrowLeft, ChevronRight, FileText, Folder, LoaderCircle, Paperclip, X } from "lucide-react";
import { LocalAttachmentPreview } from "./SolmariaChatArtifacts";
import SolmariaWordPreview from "./SolmariaWordPreview";

type Props={title:string;prompt:string;files:File[];client:SupabaseClient;connected:boolean;request:(payload:Record<string,unknown>)=>Promise<any>;encodeAttachment:(file:File)=>Promise<{name:string;mime_type:string;base64?:string;upload_token?:string}>;onCancel:()=>void;canReconnect?:boolean;reconnecting?:boolean;onReconnect?:()=>void;onGenerate:(prompt:string,files:File[])=>void};
type Field={label:string;value:string};
type Material={name:string;quantity:string};
function listValue<T>(value:string):T[]{try{const a=JSON.parse(value);return Array.isArray(a)?a:[];}catch{return [];}}

type DriveItem={id:string;name:string;mimeType:string;webViewLink?:string};
const sectors=["Gestão","Financeiro","Marketing","Mecânica Naval","Elétrica","Telemetria"];
const ATA_REFERENCE_LABELS=["Data","Horário","Local","Participantes presenciais","Participantes on-line","Assunto tratado","Pauta","Observações","Encaminhamentos e pontos pendentes"];
const templateCache=new Map<string,{preview:string;labels:string[]}>();
const folderMime="application/vnd.google-apps.folder";
const googleDoc="application/vnd.google-apps.document";
const googleSlides="application/vnd.google-apps.presentation";
const docx="application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pptx="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const auto="[identificar pelo material ou informar]";
const instagramFormats=["Post","Carrossel","Story","Reel"];
const hasVideo=(files:File[])=>files.some(f=>/^video\//i.test(f.type)||/\.(mp4|mov|webm|m4v|avi|mkv|mpeg|mpg|3gp)$/i.test(f.name));
const FORMAT_LABEL="Formato (post, carrossel, story ou Reel)";
const isLong=(label:string)=>label.startsWith("Campo do modelo — ")||["Ações corretivas","OBJETIVO","PROCEDIMENTOS","Destaques","Motivação","Informações adicionais","Alterações solicitadas","Tema ou cena","Estilo visual","Áudio ou narração","Material de referência","Legenda e hashtags","Mensagem principal","Orientações para a arte","Objetivo da edição","Cortes e ordem dos trechos","Legendas e textos","Transições e efeitos"].includes(label);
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
export default function SolmariaPromptForm({title,prompt,files,client,connected,request,encodeAttachment,onCancel,onGenerate,canReconnect,reconnecting,onReconnect}:Props){
 const initial=useRef(parsePrompt(prompt));
 const [instructions,setInstructions]=useState(initial.current.instructions);
 const [fields,setFields]=useState<Field[]>(()=>initial.current.fields.map(f=>f.label===FORMAT_LABEL&&hasVideo(files)?{...f,value:"Reel"}:f));
 const [attachments,setAttachments]=useState<File[]>(files);
 const [error,setError]=useState("");
 const documentType=initial.current.fields.find(f=>f.label==="Tipo de documento")?.value;
 const pop=documentType==="POP";
 const ata=documentType==="Ata de reunião";
 const [ataLabels,setAtaLabels]=useState<string[]>([]);
 const [ataReady,setAtaReady]=useState(false);
 const ataLabelsRef=useRef<string[]>([]);
 const ataFieldsRef=useRef<Field[]>([]);
 const photoInput=useRef<HTMLInputElement>(null);
 const createDocument=Boolean(documentType);
 const documentForm=createDocument||initial.current.fields.some(f=>f.label==="Documento a atualizar (link)");
 const videoEdit=title==="Editar vídeo";
 const instagram=initial.current.fields.some(f=>f.label==="Manual de Identidade Visual (link)");
 const analyzesAttachments=documentForm||instagram;
 const [analysisState,setAnalysisState]=useState<"idle"|"running"|"done"|"error">("idle");
 const [analysisMessage,setAnalysisMessage]=useState("");
 const [autoLabels,setAutoLabels]=useState<string[]>([]);
 const [templateStatus,setTemplateStatus]=useState("");
 const [templateVerified,setTemplateVerified]=useState(false);
 const [templateRetry,setTemplateRetry]=useState(0);
 const [templateLoading,setTemplateLoading]=useState(false);
 const [previewDocx,setPreviewDocx]=useState("");
 const [saveBusy,setSaveBusy]=useState(false);
 const [savedUrl,setSavedUrl]=useState("");
 const [photoFiles,setPhotoFiles]=useState<File[]>([]);
 const manualFields=useRef(new Set<string>(hasVideo(files)&&instagram?[FORMAT_LABEL]:[]));
 const analyzedFields=useRef(new Set<string>());
 const analysisVersion=useRef(0);
 const activeFiles=useRef<File[]>(files);
 const requestRef=useRef(request);
 requestRef.current=request;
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
  return ()=>{version.current++;analysisVersion.current++;if(node?.open)node.close();};
 },[]);
 useEffect(()=>{
  if(!pop&&!ata)return;
  let live=true;
  const key=pop?"pop":"ata",cached=templateCache.get(key);
  setTemplateVerified(false);setTemplateLoading(false);setPreviewDocx(cached?.preview||"");
  function installAta(labels:string[]){
   ataLabelsRef.current=labels;setAtaLabels(labels);
   const added=labels.map(label=>({label:"Campo do modelo — "+label,value:""}));
   ataFieldsRef.current=added;
   setFields(old=>[...old.filter(f=>!f.label.startsWith("Campo do modelo — ")),...added.map(f=>old.find(x=>x.label===f.label)||f)]);
   setAtaReady(true);
  }
  function fallback(message:string){
   if(!live)return;
   if(ata)installAta(cached?.labels.length?cached.labels:ATA_REFERENCE_LABELS);
   setTemplateStatus(message+(cached?" Prévia da última cópia consultada.":" Prévia estrutural de referência, sem o arquivo original."));
  }
  if(!connected){fallback("O Google Drive precisa ser conectado ou reautorizado. Você pode editar os campos, mas não salvar ainda.");return()=>{live=false;};}
  setTemplateLoading(true);setTemplateStatus("Consultando o template institucional…");
  void requestRef.current({action:pop?"inspect_pop":"inspect_ata",include_preview:true}).then(result=>{
   if(!live)return;
   const labels=(Array.isArray(result.labels)?result.labels:[]).filter((x:unknown):x is string=>typeof x==="string"&&x.length>0);
   const preview=typeof result.preview_docx==="string"?result.preview_docx:"";
   if(!preview||(ata&&!labels.length))throw Error("O Drive não retornou o template completo.");
   templateCache.set(key,{preview,labels});
   setPreviewDocx(preview);setTemplateVerified(true);
   if(ata)installAta(labels);
   if(pop&&result.fixed_revision&&!manualFields.current.has("Rev."))setFields(old=>old.map(f=>f.label==="Rev."?{...f,value:String(result.fixed_revision)}:f));
   setTemplateStatus("Modelo original confirmado no Drive: "+String(result.template_name||"template institucional")+".");
  }).catch(cause=>fallback(cause instanceof Error&&/google_reauthorization_required|google_drive_not_connected|desconectado/i.test(cause.message)?"Autorização do Google Drive expirada. Reconecte a conta institucional para salvar.":"Não foi possível consultar o modelo original. Tente novamente.")).finally(()=>{if(live)setTemplateLoading(false);});
  return()=>{live=false;};
 },[pop,ata,connected,templateRetry]);
 function update(index:number,value:string){
  const label=fields[index]?.label;
  setSavedUrl("");setError("");
  if(label){manualFields.current.add(label);analyzedFields.current.delete(label);setAutoLabels(old=>old.filter(l=>l!==label));}
  setFields(old=>old.map((f,i)=>i===index?{...f,value}:f));
 }
 function clearAnalyzed(){
  const oldLabels=new Set(analyzedFields.current);
  analyzedFields.current.clear();setAutoLabels([]);
  setFields(old=>old.map(f=>oldLabels.has(f.label)&&!manualFields.current.has(f.label)?{...f,value:initial.current.fields.find(x=>x.label===f.label)?.value||""}:f));
 }
 async function analyze(list:File[]){
  const run=++analysisVersion.current;
  clearAnalyzed();
  if(!analyzesAttachments||!list.length){setAnalysisState("idle");setAnalysisMessage("");return;}
  if(!connected&&!pop&&!ata){setAnalysisState("error");setAnalysisMessage("Conecte o Drive institucional para analisar os anexos.");return;}
  setAnalysisState("running");setAnalysisMessage("A IA está lendo documentos, transcrevendo áudios e interpretando fotos manuscritas para preencher o modelo…");
  try{
   const encoded=await mapAttachments(list,encodeAttachment);
   if(run!==analysisVersion.current)return;
   const result=await requestRef.current({action:instagram?"analyze_instagram":"analyze_source",document_type:documentType,attachments:encoded});
   if(run!==analysisVersion.current)return;
   const d=result.detection||{},source=result.source_analysis||{},p=result.pop_fields||{};
   const suggestions:Record<string,unknown>={
    "Local":p.location,"Responsável":p.responsible,"Elaboração":d.author,"Periodicidade da revisão":p.review_period,"Ações corretivas":p.corrective_actions,"Materiais":Array.isArray(p.materials)&&p.materials.length?JSON.stringify(p.materials):undefined,
    "TÍTULO":d.procedure_title||d.title,"Título":d.meeting_name||d.document_title||d.title,
    "NÚMERO":d.document_number,"OBJETIVO":source.objective||d.objective,"Setor":sectors.find(s=>s.toLocaleLowerCase("pt-BR")===String(d.sector||"").toLocaleLowerCase("pt-BR")),
    "Data":pop?undefined:d.meeting_date,"Data da reunião":d.meeting_date,
    "Destaques":p.highlights,"Motivação":p.motivation,"Autor(a)":d.author,"Revisor(a)":d.reviewer,
    "Documento":p.related_document,"Link de acesso":p.reference_link||d.reference_link,"Link de referência":d.reference_link,
    "PROCEDIMENTOS":pop?(Array.isArray(source.procedure_steps)&&source.procedure_steps.length?JSON.stringify(source.procedure_steps.map((x:string)=>x.replace(/^\s*\d+[.)-]\s*/,""))):undefined):Array.isArray(source.procedure_steps)?source.procedure_steps.filter((x:unknown)=>typeof x==="string"&&x.trim()).map((x:string,i:number)=>/^\s*\d+[.)-]\s/.test(x)?x:(i+1)+". "+x).join("\n"):""
   };
   if(instagram&&Array.isArray(result.generated?.fields))for(const f of result.generated.fields){if(typeof f?.label==="string"&&f.value!=="[INFORMAR]"&&f.label!=="Manual de Identidade Visual (link)")suggestions[f.label]=f.label==="Formato (post, carrossel, story ou Reel)"?instagramFormats.find(x=>x.toLowerCase()===String(f.value).toLowerCase()):f.value;}
   const valid=(v:unknown)=>typeof v==="string"&&!!v.trim()&&!/^(?:\[.*\]|não informado|não identificad[oa]|n\/a|a informar|indefinido)$/i.test(v.trim());
   if(ata&&Array.isArray(result.meeting_fields))for(const f of result.meeting_fields){if(typeof f?.label==="string"&&ataLabelsRef.current.includes(f.label))suggestions["Campo do modelo — "+f.label]=f.value;}
   if(ata&&typeof d.meeting_date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d.meeting_date))suggestions["Data da reunião"]=d.meeting_date.split("-").reverse().join("/");
   const labels=[...initial.current.fields,...ataFieldsRef.current].filter(f=>!manualFields.current.has(f.label)&&valid(suggestions[f.label])).map(f=>f.label);
   for(const label of labels)analyzedFields.current.add(label);
   setAutoLabels(labels);
   setFields(old=>old.map(f=>labels.includes(f.label)&&!manualFields.current.has(f.label)?{...f,value:String(suggestions[f.label]).trim()}:f));
   setAnalysisState("done");setAnalysisMessage(labels.length?"Sugestões preenchidas pela IA. Confira os valores antes de gerar o prompt.":"A análise terminou sem dados suficientes para preencher novos campos.");
  }catch(cause){if(run===analysisVersion.current){setAnalysisState("error");setAnalysisMessage(cause instanceof Error?cause.message:"Falha ao analisar o arquivo.");}}
 }
 useEffect(()=>{
  if(analyzesAttachments&&!ata&&files.length)void analyze(files);
  // Analyze existing files on opening, exactly once per actual mount; subsequent changes use add/remove.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[]);
 useEffect(()=>{if(ata&&ataReady&&activeFiles.current.length)void analyze(activeFiles.current);},[ata,ataReady]);
 function changeAttachments(next:File[]){
  activeFiles.current=next;setAttachments(next);setPhotoFiles(old=>old.filter(f=>next.includes(f)));setSavedUrl("");setError("");
  if(instagram&&hasVideo(next)&&(!manualFields.current.has(FORMAT_LABEL)||!hasVideo(attachments))){manualFields.current.add(FORMAT_LABEL);setFields(old=>old.map(f=>f.label===FORMAT_LABEL?{...f,value:"Reel"}:f));}
  if(analyzesAttachments&&(!ata||ataReady))void analyze(next);
 }
 function addFiles(list:FileList|null,asPhotos=false){
  if(!list)return;
  const next=Array.from(list);
  if(next.some(f=>f.size>512*1024*1024)){setError("A Manus aceita até 512 MB por arquivo.");return;}
  if(ata&&asPhotos&&photoFiles.length+next.length>4){setError("O modelo Word da ata permite incorporar quatro fotos. Para análise de outras imagens, envie um ZIP.");return;}
  if(ata&&asPhotos&&next.some(f=>f.size>5*1024*1024)){setError("Fotos incorporadas à ata Word devem ter até 5 MB. Outros anexos aceitam até 512 MB.");return;}
  if(activeFiles.current.length+next.length>MAX_ATTACHMENTS){setError("Anexe até "+MAX_ATTACHMENTS+" arquivos ou use um ZIP.");return;}
  changeAttachments([...activeFiles.current,...next]);
  if(ata&&asPhotos)setPhotoFiles(old=>[...old,...next]);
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
 const fieldValue=(label:string)=>fields.find(f=>f.label.toLocaleLowerCase("pt-BR")===label.toLocaleLowerCase("pt-BR"))?.value.trim()||"";
 const selectedSector=fieldValue("Setor");
 const documentTitle=fieldValue("Título");
 const validTitle=!!documentTitle&&!/^(?:\[.*\]|não informado|não identificad[oa]|a informar|indefinido|n\/a)$/i.test(documentTitle);
 const cleanName=(v:string)=>v.trim().replace(/[\\/:*?"<>|]/g," ").replace(/\s+/g," ").replace(/-+/g,"-").replace(/^[ ._-]+|[ ._-]+$/g,"").slice(0,140);
 const versionDigits=fieldValue("Versão do arquivo").toLowerCase().replace(/^v/,"");
 const meetingDate=fieldValue("Data da reunião");
 const isoMeetingDate=/^\d{2}\/\d{2}\/\d{4}$/.test(meetingDate)?meetingDate.split("/").reverse().join("-"):"";
 const outputName=pop&&sectors.includes(selectedSector)&&validTitle&&cleanName(documentTitle)&&/^\d{1,3}$/.test(versionDigits)?["POP",selectedSector,cleanName(documentTitle),"v"+versionDigits.padStart(2,"0")].join(" - ")+".docx":ata&&sectors.includes(selectedSector)&&validTitle&&isoMeetingDate?["ATA",isoMeetingDate,cleanName(documentTitle),selectedSector].join(" - ")+".docx":"";
 async function saveReviewed(){
  if(saveBusy||!connected||!templateVerified||!previewDocx||analysisState==="running")return;
  if(!outputName){setError("Confira o setor, o título e a data ou versão do documento.");return;}
  const date=fieldValue(pop?"Data":"Data da reunião"),iso=date.split("/").reverse().join("-"),parsed=new Date(iso+"T00:00:00Z");
  if(!/^\d{2}\/\d{2}\/\d{4}$/.test(date)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==iso){setError("Informe uma data válida.");return;}
  if(!fieldValue("Pasta de destino (link)")||!validLink(fieldValue("Pasta de destino (link)"))){setError("Escolha uma pasta de destino no Drive.");return;}
  if(pop&&!listValue<string>(fieldValue("PROCEDIMENTOS")).some(x=>x.trim())){setError("Preencha os procedimentos antes de salvar.");return;}
  const popLabels=["TÍTULO","NÚMERO","Data","Local","Setor","Responsável","Versão do arquivo","Materiais","PROCEDIMENTOS","Ações corretivas","Elaboração","Periodicidade da revisão"];
  const confirmed=pop?popLabels.map(label=>({label,value:label==="Materiais"?JSON.stringify(listValue<Material>(fieldValue(label)).filter(x=>x.name.trim())):label==="PROCEDIMENTOS"?JSON.stringify(listValue<string>(fieldValue(label)).filter(x=>x.trim())):fieldValue(label)})):fields.filter(f=>f.label.startsWith("Campo do modelo — ")).map(f=>({label:f.label.slice("Campo do modelo — ".length),value:/^Data(?: da reunião)?$/i.test(f.label.slice("Campo do modelo — ".length))?date:f.value.trim()}));
  if(confirmed.some(f=>f.value.length>12000)){setError("Cada campo pode conter até 12.000 caracteres.");return;}
  if(!window.confirm("Salvar "+outputName+" no Google Drive? Campos sem informação serão marcados como [INFORMAR]."))return;
  setSaveBusy(true);setError("");setSavedUrl("");
  try{
   const prepared=await requestRef.current({action:"prepare_task",task_type:"create_document",document_type:documentType,sector:selectedSector,instructions:"Salvar os campos revisados no editor institucional, sem reescrever.",template_file_ref:fieldValue("Template (link)"),destination_folder_ref:fieldValue("Pasta de destino (link)"),naming:{procedure_title:documentTitle,meeting_name:documentTitle,document_title:documentTitle,version:fieldValue("Versão do arquivo"),meeting_date:iso},confirmed_fields:confirmed,reviewed_fields_only:true});
   if(!prepared.proposal)throw Error("Não foi possível preparar o documento.");
   const images=ata?await Promise.all(photoFiles.map(async f=>{const data=new Uint8Array(await f.arrayBuffer());let raw="";for(let i=0;i<data.length;i+=8192)raw+=String.fromCharCode(...data.subarray(i,i+8192));return {name:f.name,mime_type:f.type,base64:btoa(raw)};})):[];
   const result=await requestRef.current({action:"execute",proposal:prepared.proposal,images});
   if(!result.success||!result.file?.id)throw Error("O Drive não confirmou o salvamento.");
   setSavedUrl(result.file.webViewLink||"https://drive.google.com/open?id="+result.file.id);
  }catch(e){setError(e instanceof Error?e.message:"Não foi possível salvar.");}finally{setSaveBusy(false);}
 }
 function submit(e:FormEvent){
  e.preventDefault();
  if(picker!==null||saveBusy)return;
  if(pop||ata){void saveReviewed();return;}
  if(analysisState==="running"){setError("Aguarde a análise ou interrompa o preenchimento automático antes de gerar o prompt.");return;}
  if(createDocument&&!sectors.includes(selectedSector)){setError("Selecione o setor responsável. Ele será incluído no nome do arquivo.");return;}
  if(createDocument&&(!validTitle||!cleanName(documentTitle))){setError("Confira ou preencha o título do documento.");return;}
  if(ata&&!ataReady){setError("O template da ata precisa ser carregado antes de gerar o prompt.");return;}
  if(pop||ata){
   const match=fieldValue(pop?"Data":"Data da reunião").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
   const iso=match?match[3]+"-"+match[2]+"-"+match[1]:"";
   const date=new Date(iso+"T00:00:00Z");
   if(!match||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso){setError("Informe uma data válida no formato DD/MM/AAAA.");return;}
   if(pop&&!/^\d{1,3}$/.test(versionDigits)){setError("Informe uma versão válida, por exemplo v01.");return;}
  }
  if(instagram){if(!connected){setError("Conecte o Drive para consultar o manual institucional.");return;}if(!instagramFormats.includes(fieldValue("Formato (post, carrossel, story ou Reel)"))||!fieldValue("Tema")){setError("Selecione o formato e informe o tema da publicação.");return;}}
  if(videoEdit&&!hasVideo(attachments)&&!attachments.some(isArchive)){setError("Anexe um vídeo original ou um ZIP contendo vídeos para editar.");return;}
  if(videoEdit&&!fieldValue("Objetivo da edição")){setError("Informe o objetivo da edição.");return;}
  if(!instructions.trim()){setError("Informe as instruções da tarefa.");return;}
  const invalid=fields.find(f=>isDrive(f.label)&&f.value.trim()&&!validLink(f.value.trim()));
  if(invalid){setError("Confira o link do Google Drive em "+invalid.label+".");return;}
  const text=instructions.trim()+"\n\n"+fields.map(f=>f.label+(f.label.startsWith("Campo do modelo — ")?" | valor: ":": ")+f.value.trim()).join("\n");
  if(text.length>50000){setError("O prompt excede 50.000 caracteres. Reduza o texto ou anexe o material adicional.");return;}
  onGenerate(text,attachments);
 }
 const currentField=picker===null?null:fields[picker];
 const folderOnly=currentField?.label==="Pasta de destino (link)";
 const presentation=fields.some(f=>f.label==="Tipo de documento"&&f.value==="Apresentação PowerPoint");
 const compatible=(f:DriveItem)=>currentField?.label==="Documento a atualizar (link)"?f.mimeType===googleDoc:presentation?[googleSlides,pptx].includes(f.mimeType):[googleDoc,docx].includes(f.mimeType);
 return <dialog ref={dialog} className={"solmaria-prompt-dialog"+(pop||ata?" solmaria-word-dialog":"")} aria-labelledby="solmaria-prompt-title" onCancel={e=>{e.preventDefault();if(saveBusy)return;if(picker!==null)closePicker();else onCancel();}}>
  <header className="solmaria-task-dialog-header"><div><p>FUNÇÃO PREDEFINIDA</p><h2 id="solmaria-prompt-title">{picker===null?title:currentField?.label}</h2></div><button type="button" className="solmaria-task-close" disabled={saveBusy} aria-label="Fechar" onClick={picker===null?onCancel:closePicker}><X size={19}/></button></header>
  {picker===null?<form className={"solmaria-prompt-form"+(pop||ata?" solmaria-word-form":"")} onSubmit={submit}>
   {(pop||ata)&&<div className="solmaria-word-toolbar"><div><small>NOME AUTOMÁTICO DO ARQUIVO</small><strong>{outputName||"Preencha título, setor e data ou versão"}</strong></div><button type="submit" className="solmaria-task-primary" disabled={!connected||!templateVerified||!previewDocx||analysisState==="running"||saveBusy||(ata&&!ataReady)}>{saveBusy?<LoaderCircle size={16} className="solmaria-task-spin"/>:<Folder size={16}/>} Salvar no Drive</button></div>}
   <div className={(pop||ata)?"solmaria-word-grid":"solmaria-prompt-flow"}><div className={(pop||ata)?"solmaria-word-fields":"solmaria-prompt-flow"}><fieldset disabled={saveBusy} className="solmaria-word-fieldset">
   <p className="solmaria-prompt-explanation">{pop||ata?"Preencha manualmente ou anexe documentos, áudios e fotos manuscritas. A prévia ao lado é atualizada durante a edição.":"Preencha ou confira os dados da tarefa. O formulário será convertido em um prompt editável antes da execução."} {analyzesAttachments?"Ao anexar um arquivo, a análise automática será enviada à Manus e poderá consumir Célis. Nenhum documento será criado ou salvo até sua confirmação.":"Nenhuma solicitação será enviada à Manus até a confirmação no chat."}</p>
   <section className="solmaria-prompt-attachments">
    <strong>Material de origem / referências</strong>
    <small>Anexe até 30 arquivos, inclusive ZIP. Limite de 512 MB por arquivo no envio direto. {analyzesAttachments?"A IA analisa automaticamente os anexos para sugerir valores.":"O material será usado ao confirmar o envio no chat."}</small>
    <input ref={fileInput} type="file" hidden multiple accept={ATTACHMENT_ACCEPT} onChange={e=>addFiles(e.target.files)}/>
    <button type="button" className="solmaria-task-secondary" disabled={attachments.length>=MAX_ATTACHMENTS} onClick={()=>fileInput.current?.click()}><Paperclip size={16}/> Adicionar arquivos</button>
    {ata&&<><input ref={photoInput} type="file" hidden multiple accept="image/jpeg,image/png" onChange={e=>{const chosen=e.target.files;if(chosen&&Array.from(chosen).some(f=>!["image/jpeg","image/png"].includes(f.type))){setError("Selecione apenas imagens JPEG ou PNG.");return;}addFiles(chosen,true);e.target.value="";}}/><button type="button" className="solmaria-task-secondary" disabled={attachments.length>=MAX_ATTACHMENTS} onClick={()=>photoInput.current?.click()}><Paperclip size={16}/> Adicionar imagens à ata (opcional)</button><small>Use “Adicionar arquivos” para fotos de manuscritos que servirão de fonte. Somente imagens adicionadas pelo botão de registro fotográfico serão incorporadas à ata (até quatro, 5 MB cada).</small></>}
    {attachments.map((f,i)=><div className="solmaria-task-attachment" key={f.name+i}><LocalAttachmentPreview file={f}/><small>{(f.size/1024/1024).toFixed(2)} MB{photoFiles.includes(f)?" · registro fotográfico":""}</small><button type="button" aria-label={"Remover "+f.name} onClick={()=>changeAttachments(activeFiles.current.filter((_,j)=>i!==j))}><X size={15}/></button></div>)}
    {analyzesAttachments&&analysisMessage&&<div className="solmaria-prompt-analysis" role="status">{analysisState==="running"&&<LoaderCircle size={16} className="solmaria-task-spin"/>}<span>{analysisMessage}</span>{analysisState==="running"?<button type="button" className="solmaria-task-secondary" onClick={()=>{analysisVersion.current++;setAnalysisState("idle");setAnalysisMessage("Preenchimento automático interrompido. Você pode preencher manualmente.");}}>Ignorar análise</button>:analysisState==="error"&&attachments.length>0?<button type="button" className="solmaria-task-secondary" onClick={()=>void analyze(activeFiles.current)}>Tentar novamente</button>:null}</div>}
   </section>
   {videoEdit&&<p className="solmaria-prompt-template-status">Anexe o vídeo original e descreva as alterações. A edição será solicitada somente após a confirmação no chat e poderá consumir Célis. O resultado será entregue no chat, sem publicação automática.</p>}
   {instagram&&<p className="solmaria-prompt-template-status">Manual de Identidade Visual e logo oficial vinculados automaticamente. Vídeos são tratados como Reels por padrão. As artes e a legenda serão apresentadas no chat para aprovação; nenhuma publicação será enviada nesta etapa.</p>}
   {(pop||ata)&&<div className="solmaria-prompt-template-status" role="status"><p>{templateStatus||(ata?"Template e pasta de atas predefinidos.":"Template institucional de POP predefinido.")}</p>{!templateVerified&&!templateLoading&&<div className="solmaria-documentation-actions">{connected&&<button type="button" className="solmaria-task-secondary" onClick={()=>setTemplateRetry(v=>v+1)}>Consultar novamente</button>}{canReconnect&&onReconnect&&<button type="button" className="solmaria-task-secondary" disabled={reconnecting||saveBusy} onClick={()=>{if(window.confirm("Reconectar a conta institucional? A autorização abre o Google e os campos ainda não salvos podem ser perdidos."))onReconnect();}}>Reconectar Google Drive</button>}{!canReconnect&&<small>Solicite a reconexão ao administrador da equipe.</small>}</div>}</div>}
   <div className="solmaria-prompt-fields">
    {fields.map((f,i)=>pop&&f.label==="Materiais"?<div key={i} className="solmaria-task-field solmaria-prompt-full"><strong>MATERIAL NECESSÁRIO</strong>{listValue<Material>(f.value).map((m,j,a)=><div key={j} className="solmaria-prompt-link-row"><input aria-label="Material" placeholder="Material" value={m.name} onChange={e=>update(i,JSON.stringify(a.map((x,k)=>k===j?{...x,name:e.target.value}:x)))}/><input aria-label="Quantidade" placeholder="Qtd. / unidade" value={m.quantity} onChange={e=>update(i,JSON.stringify(a.map((x,k)=>k===j?{...x,quantity:e.target.value}:x)))}/><button type="button" onClick={()=>update(i,JSON.stringify(a.filter((_,k)=>k!==j)))} aria-label="Excluir material"><X size={15}/></button></div>)}<button type="button" className="solmaria-task-secondary" onClick={()=>update(i,JSON.stringify([...listValue<Material>(f.value),{name:"",quantity:""}]))}>+ Adicionar material</button></div>:pop&&f.label==="PROCEDIMENTOS"?<div key={i} className="solmaria-task-field solmaria-prompt-full"><strong>PROCEDIMENTO</strong>{listValue<string>(f.value).map((step,j,a)=><div key={j} className="solmaria-prompt-link-row"><span>{j+1}.</span><textarea aria-label={"Etapa "+(j+1)} value={step} onChange={e=>update(i,JSON.stringify(a.map((x,k)=>k===j?e.target.value:x)))}/><button type="button" aria-label="Excluir etapa" onClick={()=>update(i,JSON.stringify(a.filter((_,k)=>k!==j)))}><X size={15}/></button></div>)}<button type="button" className="solmaria-task-secondary" onClick={()=>update(i,JSON.stringify([...listValue<string>(f.value),""]))}>+ Adicionar etapa</button></div>:(ata&&/^Campo do modelo — Data(?: da reunião)?$/i.test(f.label)?null:<div key={i} className={"solmaria-task-field"+(isLong(f.label)||isDrive(f.label)?" solmaria-prompt-full":"") }>
     {pop&&({"TÍTULO":"IDENTIFICAÇÃO DO POP","Rev.":"HISTÓRICO DE REVISÕES","Documento":"DOCUMENTOS RELACIONADOS","PROCEDIMENTOS":"PROCEDIMENTOS","Setor":"CONFIGURAÇÃO DA TAREFA"} as Record<string,string>)[f.label]&&<strong className="solmaria-prompt-group">{({"TÍTULO":"IDENTIFICAÇÃO DO POP","Rev.":"HISTÓRICO DE REVISÕES","Documento":"DOCUMENTOS RELACIONADOS","PROCEDIMENTOS":"PROCEDIMENTOS","Setor":"CONFIGURAÇÃO DA TAREFA"} as Record<string,string>)[f.label]}</strong>}
     <label htmlFor={"solmaria-prompt-field-"+i}>{f.label==="Setor"&&createDocument?"Setor responsável (obrigatório; usado no nome do arquivo)":f.label.replace(/^Campo do modelo — /,"")} {autoLabels.includes(f.label)&&<small className="solmaria-prompt-ai-label">Sugerido pela IA</small>}</label>
     {instagram&&f.label==="Formato (post, carrossel, story ou Reel)"?<select id={"solmaria-prompt-field-"+i} value={f.value} required onChange={e=>update(i,e.target.value)}><option value="">Selecione o formato</option>{instagramFormats.map(format=><option key={format}>{format}</option>)}</select>:f.label==="Setor"?<select id={"solmaria-prompt-field-"+i} required={createDocument} value={sectors.includes(f.value)?f.value:""} onChange={e=>update(i,e.target.value)}><option value="">{createDocument?"Selecione o setor":"Selecione o setor (opcional)"}</option>{sectors.map(s=><option key={s}>{s}</option>)}</select>:f.label==="Tipo de documento"?<input id={"solmaria-prompt-field-"+i} value={f.value} readOnly/>:isLong(f.label)?<textarea id={"solmaria-prompt-field-"+i} rows={3} value={f.value} onChange={e=>update(i,e.target.value)}/>:<div className={isDrive(f.label)?"solmaria-prompt-link-row":""}><input id={"solmaria-prompt-field-"+i} value={f.value===auto?"":f.value} placeholder={f.value===auto?"Identificar automaticamente":isDrive(f.label)?"Cole o link ou escolha no Drive":""} readOnly={(pop&&f.label==="Template (link)")||(ata&&isDrive(f.label))||(instagram&&f.label==="Manual de Identidade Visual (link)")} onChange={e=>update(i,e.target.value)} />{isDrive(f.label)&&!ata&&!(pop&&f.label==="Template (link)")&&<button type="button" className="solmaria-task-secondary" disabled={!connected} onClick={()=>openPicker(i)}><Folder size={15}/> Escolher no Drive</button>}</div>}
     {pop&&f.label==="Data"&&<small>Data do dia, no formato DD/MM/AAAA (horário de Brasília). Não é alterada pela análise dos anexos.</small>}
     {f.label==="Template (link)"&&f.value.includes("1etM_QvF7uC42J1L5LQ0enhnsnUnsAlnl")&&<small>Modelo institucional de POP predefinido.</small>}
    </div>))}
   </div>
   {ata&&<div className="solmaria-prompt-template-status"><strong>Modelo institucional · {ataLabels.length} campos identificados</strong><p>Destino fixo: pasta de atas indicada. O nome seguirá ATA - AAAA-MM-DD - Título - Setor.docx.</p></div>}
   {pop&&<div className="solmaria-prompt-template-status"><strong>Nome do arquivo de saída</strong><p>{outputName||"Selecione o setor e confira o título para gerar o nome padronizado."}</p></div>}
   {!(pop||ata)&&<label className="solmaria-task-field"><span>Instruções do prompt</span><textarea rows={5} value={instructions} onChange={e=>setInstructions(e.target.value)}/></label>}
   {error&&<p className="solmaria-task-error" role="alert">{error}</p>}
   {savedUrl&&<p role="status">Documento salvo. <a href={savedUrl} target="_blank" rel="noreferrer">Abrir no Google Drive</a></p>}
   </fieldset></div>
   {(pop||ata)&&<aside className="solmaria-word-preview"><div className="solmaria-word-preview-title"><small>PRÉVIA DO TEMPLATE INSTITUCIONAL</small><strong>{pop?"Procedimento Operacional Padrão":"Ata de reunião"}</strong><span>Visualização em tempo real · a paginação final pode variar no Word</span></div><div className="solmaria-word-scroll">{previewDocx?<SolmariaWordPreview encoded={previewDocx} ata={ata} fields={ata?fields.map(f=>/^Campo do modelo — Data(?: da reunião)?$/i.test(f.label)?{...f,value:meetingDate}:f):fields} photos={photoFiles}/>:<div className="solmaria-word-reference"><small>Prévia estrutural · não reproduz a formatação original</small><h3>{pop?"POP - PROCEDIMENTO OPERACIONAL PADRÃO":"Reunião geral do SolMar Celeris"}</h3>{(pop?["NÚMERO","TÍTULO","Data","Local","Setor","Responsável","Versão do arquivo","Materiais","PROCEDIMENTOS","Ações corretivas","Elaboração","Periodicidade da revisão"]:ATA_REFERENCE_LABELS).map(label=><section key={label}><strong>{label}</strong><p>{ata?label==="Data"?meetingDate:fieldValue("Campo do modelo — "+label):fieldValue(label)||"[INFORMAR]"}</p></section>)}</div>}</div></aside>}</div>
   {!(pop||ata)&&<footer className="solmaria-task-form-footer"><button type="button" className="solmaria-task-secondary" onClick={onCancel}>Cancelar</button><button type="submit" className="solmaria-task-primary" disabled={analysisState==="running"||(ata&&!ataReady)}>Gerar prompt para conferência <ChevronRight size={16}/></button></footer>}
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
