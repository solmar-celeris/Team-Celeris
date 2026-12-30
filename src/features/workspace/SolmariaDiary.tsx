import {useEffect,useRef,useState} from "react";
import {audioAccept,isAudioFile} from "./solmariaAudio";
import {mapAttachments,MAX_ATTACHMENTS,MAX_ATTACHMENT_BYTES} from "./solmariaAttachments";
import "./solmaria-diary.css";

const formats:Record<string,string>={
 docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
 pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",
 txt:"text/plain",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",heic:"image/heic",heif:"image/heif"
};
const accept=Object.keys(formats).map(ext=>"."+ext).concat([...new Set(Object.values(formats))]).join(",");

const url="https://docs.google.com/document/d/1Dj-dV5iBSpKGK9jtaGBNK2nliiPWdtJE/edit";
const sectors=["Gestão","Financeiro","Marketing","Mecânica Naval","Elétrica","Telemetria"];
const labels={date:"Data da atividade",title:"Título",sector:"Setor",responsible:"Responsável",location:"Local",participants:"Participantes",description:"O que foi realizado",next:"Próximos passos"};
type Key=keyof typeof labels;
const keys=Object.keys(labels) as Key[];
const limits={date:10,title:150,sector:120,responsible:250,location:250,participants:1500,description:14000,next:4000};
const empty={date:"",title:"",sector:"",responsible:"",location:"",participants:"",description:"",next:""};
type Props={encodeAttachment:(file:File)=>Promise<{name:string;mime_type:string;base64?:string;upload_token?:string}>;connected:boolean;request:(payload:Record<string,unknown>)=>Promise<any>;transcribe:(file:File)=>Promise<string>;close:()=>void;initial:string};
export default function SolmariaDiary({encodeAttachment,connected,request,transcribe,close,initial}:Props){
 const [files,setFiles]=useState<File[]>([]);
 function attach(incoming:File[]){
  setError("");
  const batch=[...files];
  for(const file of incoming){
   const mime=formats[file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()||""];
   if(!mime&&!isAudioFile(file))return setError("Use áudio, foto, DOCX, PPTX ou TXT.");
   if(!file.size||file.size>MAX_ATTACHMENT_BYTES)return setError(file.name+" está vazio ou excede 512 MB.");
   if(batch.some(f=>f.name===file.name&&f.size===file.size&&f.lastModified===file.lastModified))continue;
   batch.push(!mime||file.type===mime?file:new File([file],file.name,{type:mime,lastModified:file.lastModified}));
  }
  if(batch.length>MAX_ATTACHMENTS)return setError("Selecione até "+MAX_ATTACHMENTS+" anexos.");
  setFiles(batch);
 }
 const ref=useRef<HTMLDialogElement>(null);
 const [notes,setNotes]=useState(initial),[entry,setEntry]=useState(empty),[version,setVersion]=useState(""),[saved,setSaved]=useState(false);
 const [busy,setBusy]=useState(""),[error,setError]=useState("");
 useEffect(()=>{ref.current?.showModal()},[]);
 function exit(){if(!busy&&(saved||(!Object.values(entry).some(Boolean)&&!files.length&&notes===initial)||confirm("Descartar o rascunho do diário?")))close()}
 async function run(label:string,work:()=>Promise<void>){
 if(busy)return;
 setBusy(label);setError("");
 try{await work()}catch(e){setError(e instanceof Error?e.message:"Operação não concluída. Confira o diário antes de tentar novamente.")}finally{setBusy("")}
 }
 async function organize(){
 if(Object.values(entry).some(Boolean)&&!confirm("Substituir o rascunho pelas informações das notas?"))return;
 let combined=notes;
 const audios=files.filter(isAudioFile);
 for(const [i,file] of audios.entries()){
  setBusy("Transcrevendo áudio "+(i+1)+" de "+audios.length+"…");
  const text=await transcribe(file);
  if(!text.trim())throw Error("Não foi possível transcrever "+file.name+".");
  combined=[combined,text].filter(Boolean).join("\n");
  setNotes(combined);
  setFiles(current=>current.filter(f=>f!==file));
 }
 if(combined.length>30000)throw Error("Reduza as notas e transcrições para até 30 mil caracteres.");
 setBusy("Organizando relato…");
 const attachments=await mapAttachments(files.filter(f=>!isAudioFile(f)),encodeAttachment);
 const r=await request({action:"diary_draft",notes:combined,attachments});
 if(!r.entry||!keys.every(k=>typeof r.entry[k]==="string"))throw Error("Resposta incompleta. Preencha os campos manualmente.");
 const sector=sectors.find(s=>s.localeCompare(r.entry.sector.trim(),"pt-BR",{sensitivity:"base"})===0);
 setEntry({...r.entry,sector:entry.sector||sector||""})
 }
 function send(){
  if(!connected){setError("Conecte o Drive institucional para enviar.");return}
  const invalid=keys.find(k=>!entry[k].trim()||entry[k].length>limits[k]);
  if(invalid){
   setError("Revise o campo “"+labels[invalid]+"” antes de enviar.");
   ref.current?.querySelector<HTMLElement>('[name="'+invalid+'"]')?.focus();
   return;
  }
  void run("Conferindo o arquivo…",review)
 }
 async function review(){
 const r=await request({action:"diary_status"});
 if(!r.version)throw Error("Não foi possível conferir o diário.");
 setVersion(r.version);
 ref.current?.querySelector(".sm-diary-body")?.scrollTo(0,0);
 }
 async function save(){
 try{
 const r=await request({action:"diary_append",entry,version,confirm:true});
 if(!r.saved)throw Error("Confira o documento antes de repetir.");
 setSaved(true);
 ref.current?.querySelector(".sm-diary-body")?.scrollTo(0,0);
 }catch(e){setVersion("");throw e}
 }
 return <dialog className="sm-diary" ref={ref} onCancel={e=>{e.preventDefault();exit()}}>
 <header><div><small>SolMar.IA</small><h2>Diário de atividades</h2></div><button type="button" onClick={exit} disabled={!!busy}>Fechar</button></header>
 <div className="sm-diary-body">
 <a href={url} target="_blank" rel="noreferrer">Abrir diário institucional no Drive ↗</a>
 {saved?<h3>Atividade adicionada ao diário no Drive.</h3>:version?<section>
 <p>Confira os dados. Ao confirmar, você atualizará o próprio documento da equipe no Drive.</p>
 <h3>{entry.date.split("-").reverse().join("/")} — {entry.title}</h3>
 {keys.slice(2).map(k=><div key={k}><strong>{labels[k]}</strong><p>{entry[k]}</p></div>)}
 <p>O registro entrará em ordem cronológica no documento Word da equipe.</p>
 </section>:<fieldset disabled={!!busy}>
 <p>O envio adiciona a atividade ao diário original no Drive. Você poderá revisar os dados antes de confirmar.</p>
 <label>Notas ou transcrição<textarea rows={4} value={notes} maxLength={30000} placeholder="Cole seu relato ou selecione um áudio do WhatsApp." onChange={e=>setNotes(e.target.value)}/></label>
 <label>Áudios (incluindo OGG e Opus), fotos, DOCX, PPTX e TXT
 <input type="file" multiple accept={audioAccept+","+accept} onChange={e=>{const selected=Array.from(e.target.files||[]);e.target.value="";attach(selected)}}/></label>
 {files.map((file,i)=><div className="sm-diary-file" key={i}><span>{file.name}</span><button type="button" aria-label={"Remover "+file.name} onClick={()=>{setFiles(files.filter((_,j)=>j!==i));setError("")}}>Remover</button></div>)}
 <small>Selecione vários arquivos de uma vez. Ao organizar as notas, a IA transcreve os áudios e combina o texto com os demais anexos.</small>
 <small>A transcrição e a organização usam a Manus e podem consumir Célis. Você também pode preencher os campos manualmente.</small>
 <button type="button" disabled={!notes.trim()&&!files.length} onClick={()=>void run("Organizando relato…",organize)}>Organizar notas com IA</button>
 <div className="sm-diary-fields">{keys.map(k=>{
 if(k==="sector")return <label key={k}>Setor<select required name={k} value={entry.sector} onChange={e=>{setEntry({...entry,sector:e.target.value});setError("")}}>
 <option value="">Selecione o setor</option>
 {sectors.map(s=><option key={s} value={s}>{s}</option>)}
 </select></label>;
 const props={name:k,required:true,value:entry[k],maxLength:limits[k],onChange:(e:{target:{value:string}})=>{setEntry({...entry,[k]:e.target.value});setError("")}};
 return <label key={k}>{labels[k]}{k==="description"||k==="next"?<textarea {...props} rows={k==="description"?5:3} placeholder={k==="next"?"Uma ação por linha":""}/>:<input {...props} type={k==="date"?"date":"text"}/>}</label>
 })}</div>
 {!connected&&<p>Conecte o Drive institucional para salvar.</p>}
 </fieldset>}</div>
 <footer>{error&&<span role="alert">{error}</span>}{busy&&<span role="status">{busy}</span>}
 {saved?<button type="button" onClick={()=>{setEntry(empty);setFiles([]);setNotes("");setSaved(false);setVersion("")}}>Novo registro</button>:version?<><button type="button" disabled={!!busy} onClick={()=>setVersion("")}>Voltar e editar</button><button type="button" disabled={!!busy} onClick={()=>void run("Salvando no Drive…",save)}>Confirmar envio</button></>:<button type="button" disabled={!!busy} onClick={send}>Enviar para o diário</button>}
 </footer></dialog>
}
