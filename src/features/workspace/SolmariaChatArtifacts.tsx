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
export default function SolmariaChatArtifacts({token,initial,request}:{token:string;initial?:ChatArtifact[];request:(payload:Record<string,unknown>)=>Promise<any>}){
 const [files,setFiles]=useState<ChatArtifact[]>(initial||[]);
 const [loading,setLoading]=useState(initial===undefined);
 const [error,setError]=useState("");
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
 if(!files.length&&!loading&&!error)return null;
 return <section className="solmaria-chat-artifacts" aria-label="Arquivos gerados pela Manus">
  {files.map((f,i)=>{
   const href=typeof f.url==="string"?safeUrl(f.url):"";
   if(!href||!href.startsWith("https://"))return null;
   const image=/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(f.mime)||(f.type==="image"&&/\.(png|jpe?g|webp|gif|avif)$/i.test(f.name));
   return <div className="solmaria-chat-artifact" key={f.key||i}>
    {image&&<a href={href} target="_blank" rel="noreferrer"><img src={href} alt={f.name} loading="lazy" referrerPolicy="no-referrer" onError={()=>setError("A imagem não carregou. Atualize os links abaixo.")}/></a>}
    {/^audio\//i.test(f.mime)&&<audio controls preload="none" src={href}/>}
    {(/^video\/(?:mp4|webm|quicktime)$/i.test(f.mime)||/\.(mp4|webm|mov)$/i.test(f.name))&&<video controls playsInline preload="metadata" src={href} onError={()=>setError("Não foi possível reproduzir o vídeo. Use o link do arquivo ou atualize os links.")}/>}
    <a className="solmaria-chat-artifact-link" href={href} target="_blank" rel="noreferrer"><FileText size={17}/><span>{f.name}</span><Download size={16}/></a>
   </div>;
  })}
  {error&&<small role="alert">{error}</small>}
  <button type="button" className="solmaria-chat-refresh-files" onClick={()=>void refresh()} disabled={loading}><RefreshCw size={13}/>{loading?"Recuperando arquivos…":"Atualizar links dos arquivos"}</button>
 </section>;
}
