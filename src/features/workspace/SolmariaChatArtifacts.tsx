import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, FileText, RefreshCw } from "lucide-react";
export type ChatArtifact={name:string;mime:string;type:string;url:string;key:string};
function safeUrl(value:string){
 try{const u=new URL(value);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password?value:"";}catch{return "";}
}
function inline(text:string):ReactNode[]{
 const parts:ReactNode[]=[];
 const re=/!?\[([^\]]*)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
 let end=0;
 for(const m of text.matchAll(re)){
  const i=m.index??0;
  if(i>end)parts.push(text.slice(end,i));
  const label=m[1],url=m[2];
  if(label!==undefined){
   const href=safeUrl(url.trim().replace(/^<|>$/g,""));
   parts.push(href?<a key={i} href={href} target="_blank" rel="noreferrer">{label||href}</a>:<span key={i}>{label}</span>);
  }else if(m[3]!==undefined)parts.push(<strong key={i}>{m[3]}</strong>);
  else parts.push(<code key={i}>{m[4]}</code>);
  end=i+m[0].length;
 }
 if(end<text.length)parts.push(text.slice(end));
 return parts;
}
export function ChatText({content}:{content:string}){
 const sections=content.split(/(```[^\n]*\n[\s\S]*?```)/g);
 return <div className="solmaria-chat-rich">{sections.map((part,i)=>{
  if(part.startsWith("```")){const code=part.slice(part.indexOf("\n")+1,-3);return <pre key={i}><code>{code}</code></pre>;}
  return <div key={i} className="solmaria-chat-rich-text">{inline(part)}</div>;
 })}</div>;
}

function fileKind(name:string,mime:string){
 if(/^image\/(?:png|jpeg|webp|gif|avif|bmp)$/i.test(mime)||/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(name))return "image";
 if(/^video\//i.test(mime)||/\.(mp4|webm|mov)$/i.test(name))return "video";
 if(/^audio\//i.test(mime)||/\.(mp3|wav|ogg|m4a|aac)$/i.test(name))return "audio";
 if(mime==="application/pdf"||/\.pdf$/i.test(name))return "pdf";
 if(/^text\//i.test(mime)||/\.(txt|md|csv|json|log|xml|html|css|js|ts|py)$/i.test(name))return "text";
 if(/\.(docx|pptx|xlsx)$/i.test(name))return "office";
 return "other";
}
async function officeExcerpt(blob:Blob,name:string){
 if(blob.size>10*1024*1024)throw Error("Arquivo muito grande para prévia.");
 const bytes=new Uint8Array(await blob.arrayBuffer()),v=new DataView(bytes.buffer);
 let eocd=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(v.getUint32(i,true)===0x06054b50){eocd=i;break;}
 if(eocd<0)throw Error("Formato Office inválido.");
 let p=v.getUint32(eocd+16,true),total=v.getUint16(eocd+10,true);
 const entries:{name:string;offset:number;size:number;raw:number;method:number}[]=[];
 const dec=new TextDecoder();
 for(let i=0;i<total&&i<3000;i++){
  if(p+46>bytes.length||v.getUint32(p,true)!==0x02014b50)break;
  const len=v.getUint16(p+28,true),extra=v.getUint16(p+30,true),comment=v.getUint16(p+32,true);
  const filename=dec.decode(bytes.subarray(p+46,p+46+len));
  if(/^(word\/document\.xml|ppt\/slides\/slide[1-9]\d*\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet[1-9]\d*\.xml)$/.test(filename))entries.push({name:filename,offset:v.getUint32(p+42,true),size:v.getUint32(p+20,true),raw:v.getUint32(p+24,true),method:v.getUint16(p+10,true)});
  p+=46+len+extra+comment;
 }
 const result:string[]=[];
 for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true})).slice(0,4)){
  if(entry.raw>2*1024*1024||entry.offset+30>bytes.length||v.getUint32(entry.offset,true)!==0x04034b50)continue;
  const offset=entry.offset+30+v.getUint16(entry.offset+26,true)+v.getUint16(entry.offset+28,true);
  if(offset+entry.size>bytes.length)continue;
  const chunk=bytes.slice(offset,offset+entry.size);
  let xml:string;
  if(entry.method===0)xml=dec.decode(chunk);
  else if(entry.method===8){
   const reader=new Blob([chunk]).stream().pipeThrough(new DecompressionStream("deflate-raw" as CompressionFormat)).getReader();
   const parts:Uint8Array[]=[];let size=0;
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024){await reader.cancel();throw Error("Prévia excede limite.");}parts.push(value);}
   xml=await new Blob(parts.map(x=>new Uint8Array(x))).text();
  }else continue;
  const doc=new DOMParser().parseFromString(xml,"application/xml");
  const tags=Array.from(doc.getElementsByTagName("*")).filter(el=>el.localName==="t"||(/\.xlsx$/i.test(name)&&el.localName==="v"));
  const text=tags.map(el=>el.textContent||"").filter(Boolean).join(" ");
  if(text)result.push(text.slice(0,3500));
 }
 return result.join("\n\n").slice(0,7000);
}
export function AttachmentPreview({name,mime,url,file}:{name:string;mime:string;url:string;file?:File}){
 const kind=fileKind(name,mime),[expanded,setExpanded]=useState(false),[excerpt,setExcerpt]=useState(""),[failure,setFailure]=useState(false);
 useEffect(()=>{
  setFailure(false);setExcerpt("");
  if(!expanded||!["text","office"].includes(kind))return;
  let alive=true;const ctrl=new AbortController();
  void (async()=>{
   let blob:Blob;
   if(file)blob=file;
   else{
    const response=await fetch(url,{signal:ctrl.signal,credentials:"omit"});
    if(!response.ok)throw Error("Preview indisponível");
    if(Number(response.headers.get("content-length")||0)>10*1024*1024)throw Error("Arquivo grande");
    const reader=response.body?.getReader();if(!reader)throw Error("Sem conteúdo");
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>10*1024*1024){await reader.cancel();throw Error("Arquivo grande");}chunks.push(value);}
    blob=new Blob(chunks.map(x=>new Uint8Array(x)));
   }
   const text=kind==="office"?await officeExcerpt(blob,name):await blob.slice(0,12000).text();
   if(alive)setExcerpt(text||"Sem texto extraível neste arquivo.");
  })().catch(()=>{if(alive)setFailure(true);});
  return ()=>{alive=false;ctrl.abort();};
 },[expanded,kind,url,file,name]);
 return <div className="solmaria-chat-artifact" style={{maxWidth:560,minWidth:0,margin:"6px 0"}}>
  {kind==="image"&&!failure&&<a href={url} target="_blank" rel="noreferrer"><img src={url} alt={name} loading="lazy" referrerPolicy="no-referrer" style={{maxHeight:420,maxWidth:"100%",objectFit:"contain"}} onError={()=>setFailure(true)}/></a>}
  {kind==="video"&&!failure&&<video controls playsInline preload="metadata" src={url} style={{maxHeight:420,maxWidth:"100%"}} onError={()=>setFailure(true)}/>}
  {kind==="audio"&&!failure&&<audio controls preload="metadata" src={url} style={{maxWidth:"100%"}} onError={()=>setFailure(true)}/>}
  {["pdf","text","office"].includes(kind)&&<button type="button" className="solmaria-task-secondary" onClick={()=>setExpanded(v=>!v)}>{expanded?"Fechar prévia":kind==="office"?"Prévia do conteúdo":"Visualizar arquivo"}</button>}
  {expanded&&kind==="pdf"&&<iframe title={"Prévia de "+name} src={url} sandbox="" referrerPolicy="no-referrer" style={{width:"100%",height:360,border:0}}/>}
  {expanded&&["text","office"].includes(kind)&&!failure&&<pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:300,overflow:"auto",fontSize:"0.8rem"}}>{excerpt||"Carregando prévia…"}</pre>}
  {failure&&<small>Prévia indisponível neste navegador. Abra ou baixe o arquivo.</small>}
  {kind==="other"&&<small>Formato sem renderização nativa. Abra o arquivo original.</small>}
  <a className="solmaria-chat-artifact-link" href={url} target="_blank" rel="noreferrer" download={file?name:undefined}><FileText size={17}/><span>{name}</span><Download size={16}/></a>
 </div>;
}
export function LocalAttachmentPreview({file}:{file:File}){
 const [url,setUrl]=useState("");
 useEffect(()=>{const next=URL.createObjectURL(file);setUrl(next);return ()=>URL.revokeObjectURL(next);},[file]);
 return url?<AttachmentPreview name={file.name} mime={file.type} url={url} file={file}/>:<small>{file.name}</small>;
}

export default function SolmariaChatArtifacts({token,initial,request,canSaveInventory=false}:{token:string;initial?:ChatArtifact[];request:(payload:Record<string,unknown>)=>Promise<any>;canSaveInventory?:boolean}){
 const [files,setFiles]=useState<ChatArtifact[]>(initial||[]);
 const [loading,setLoading]=useState(initial===undefined);
 const [error,setError]=useState("");
 const [saving,setSaving]=useState(false),[saved,setSaved]=useState<{sheet:string;html:string}|null>(null),[saveError,setSaveError]=useState("");
 const sheets=files.filter(f=>/\.xlsx$/i.test(f.name)),dashboards=files.filter(f=>/\.html$/i.test(f.name));
 const eligible=canSaveInventory&&sheets.length===1&&dashboards.length===1;
 const requestRef=useRef(request);
 requestRef.current=request;
 useEffect(()=>{
  if(initial!==undefined)return;
  let alive=true;
  void requestRef.current({action:"chat_files",artifact_token:token}).then(result=>{
   if(alive)setFiles(Array.isArray(result.artifacts)?result.artifacts:[]);
  }).catch(()=>{if(alive)setError("Não foi possível recuperar os arquivos desta resposta.");}).finally(()=>{if(alive)setLoading(false);});
  return ()=>{alive=false;};
 },[token,initial]);
 async function refresh(){
  setLoading(true);setError("");
  try{const result=await requestRef.current({action:"chat_files",artifact_token:token});setFiles(Array.isArray(result.artifacts)?result.artifacts:[]);}
  catch{setError("Não foi possível renovar os links. A tarefa pode ter expirado.");}
  finally{setLoading(false);}
 }
 async function saveInventory(){
  if(!eligible||saving||saved)return;
  if(!window.confirm("Salvar a planilha "+sheets[0].name+" como Google Sheets e "+dashboards[0].name+" na pasta Financeiro / Inventário? Nenhum arquivo existente será substituído e nenhuma guia será publicada."))return;
  setSaving(true);setSaveError("");
  try{
   const result=await requestRef.current({action:"chat_files",artifact_token:token});
   const fresh:ChatArtifact[]=Array.isArray(result.artifacts)?result.artifacts:[];
   const encode=async(file:ChatArtifact)=>{
    const item=fresh.find(f=>f.key===file.key);
    const url=item&&safeUrl(item.url);
    if(!url||!url.startsWith("https://"))throw Error("Link de arquivo indisponível. Atualize os links.");
    const r=await fetch(url,{credentials:"omit"});
    if(!r.ok)throw Error("Não foi possível baixar "+file.name+".");
    const reader=r.body?.getReader();if(!reader)throw Error("Arquivo sem conteúdo.");
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024){await reader.cancel();throw Error("Cada arquivo deve ter até 2 MB para salvamento integrado.");}chunks.push(value);}
    const blob=new Blob(chunks.map(x=>new Uint8Array(x)));
    return await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]||"");reader.onerror=()=>reject(Error("Falha ao preparar arquivo."));reader.readAsDataURL(blob);});
   };
   const [xlsx,html]=await Promise.all([encode(sheets[0]),encode(dashboards[0])]);
   const data=await requestRef.current({action:"save_inventory_files",confirm_inventory_save:true,xlsx,html});
   if(!data.sheet_url||!data.html_url)throw Error(data.message||"Não foi possível confirmar a gravação dos dois arquivos.");
   setSaved({sheet:data.sheet_url,html:data.html_url});
  }catch(e){setSaveError((e instanceof Error?e.message:"Falha no salvamento.")+" Confira a pasta antes de repetir a operação. Se o navegador bloquear o download, baixe os anexos e faça o upload manual.");}
  finally{setSaving(false);}
 }
 if(!files.length&&!loading&&!error)return null;
 return <section className="solmaria-chat-artifacts" aria-label="Arquivos gerados pela Manus">
  {files.map((f,i)=>{
   const href=typeof f.url==="string"?safeUrl(f.url):"";
   if(!href||!href.startsWith("https://"))return null;
   return <AttachmentPreview key={f.key||i} name={f.name} mime={f.mime||""} url={href}/>;
  })}
  {eligible&&!saved&&<button type="button" className="solmaria-task-primary" onClick={()=>void saveInventory()} disabled={saving}>{saving?"Salvando no Drive…":"Salvar planilha e BSC na pasta Inventário"}</button>}
  {saved&&<div><strong>Arquivos salvos no Drive</strong><p><a href={saved.sheet} target="_blank" rel="noreferrer">Abrir Inventário Geral</a> · <a href={saved.html} target="_blank" rel="noreferrer">Abrir BSC Sustentável.html</a></p><small>Publicação automática da guia Dados BSC não realizada.</small></div>}
  {saveError&&<small role="alert">{saveError}</small>}
  {error&&<small role="alert">{error}</small>}
  <button type="button" className="solmaria-chat-refresh-files" onClick={()=>void refresh()} disabled={loading}><RefreshCw size={13}/>{loading?"Recuperando arquivos…":"Atualizar links dos arquivos"}</button>
 </section>;
}
