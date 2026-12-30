import {useEffect,useRef,useState} from "react";
import {audioAccept} from "./solmariaAudio";
import "./solmaria-diary.css";

const url="https://docs.google.com/document/d/1Dj-dV5iBSpKGK9jtaGBNK2nliiPWdtJE/edit";
const labels={date:"Data da atividade",title:"Título",sector:"Setor",responsible:"Responsável",location:"Local",participants:"Participantes",description:"O que foi realizado",next:"Próximos passos"};
type Key=keyof typeof labels;
const keys=Object.keys(labels) as Key[];
const limits={date:10,title:150,sector:120,responsible:250,location:250,participants:1500,description:14000,next:4000};
const empty={date:"",title:"",sector:"",responsible:"",location:"",participants:"",description:"",next:""};
type Props={connected:boolean;request:(payload:Record<string,unknown>)=>Promise<any>;transcribe:(file:File)=>Promise<string>;close:()=>void;initial:string};
export default function SolmariaDiary({connected,request,transcribe,close,initial}:Props){
 const ref=useRef<HTMLDialogElement>(null);
 const [notes,setNotes]=useState(initial),[entry,setEntry]=useState(empty),[version,setVersion]=useState(""),[saved,setSaved]=useState(false);
 const [busy,setBusy]=useState(""),[error,setError]=useState("");
 useEffect(()=>{ref.current?.showModal()},[]);
 function exit(){if(!busy&&(saved||(!Object.values(entry).some(Boolean)&&notes===initial)||confirm("Descartar o rascunho do diário?")))close()}
 async function run(label:string,work:()=>Promise<void>){
 if(busy)return;
 setBusy(label);setError("");
 try{await work()}catch(e){setError(e instanceof Error?e.message:"Operação não concluída. Confira o diário antes de tentar novamente.")}finally{setBusy("")}
 }
 async function organize(){
 if(Object.values(entry).some(Boolean)&&!confirm("Substituir o rascunho pelas informações das notas?"))return;
 const r=await request({action:"diary_draft",notes});
 if(!r.entry||!keys.every(k=>typeof r.entry[k]==="string"))throw Error("Resposta incompleta. Preencha os campos manualmente.");
 setEntry(r.entry)
 }
 async function review(){
 const r=await request({action:"diary_status"});
 if(!r.version)throw Error("Não foi possível conferir o diário.");
 setVersion(r.version);
 }
 async function save(){
 try{
 const r=await request({action:"diary_append",entry,version,confirm:true});
 if(!r.saved)throw Error("Confira o documento antes de repetir.");
 setSaved(true);
 }catch(e){setVersion("");throw e}
 }
 return <dialog className="sm-diary" ref={ref} onCancel={e=>{e.preventDefault();exit()}}>
 <header><div><small>SolMar.IA</small><h2>Diário de atividades</h2></div><button type="button" onClick={exit} disabled={!!busy}>Fechar</button></header>
 <div className="sm-diary-body">
 <a href={url} target="_blank" rel="noreferrer">Abrir diário institucional no Drive ↗</a>
 {saved?<h3>Atividade registrada no diário.</h3>:version?<section>
 <h3>{entry.date.split("-").reverse().join("/")} — {entry.title}</h3>
 {keys.slice(2).map(k=><div key={k}><strong>{labels[k]}</strong><p>{entry[k]}</p></div>)}
 <p>O registro entrará em ordem cronológica no documento Word da equipe.</p>
 </section>:<fieldset disabled={!!busy}>
 <label>Notas ou transcrição<textarea rows={4} value={notes} maxLength={30000} placeholder="Cole seu relato ou selecione um áudio do WhatsApp." onChange={e=>setNotes(e.target.value)}/></label>
 <label>Transcrever áudio, inclusive OGG e Opus<input type="file" accept={audioAccept} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void run("Transcrevendo áudio…",async()=>{const text=await transcribe(f);setNotes(old=>[old,text].filter(Boolean).join("\n"))})}}/></label>
 <small>A transcrição e a organização usam a Manus e podem consumir Célis. Você também pode preencher os campos manualmente.</small>
 <button type="button" disabled={!notes.trim()} onClick={()=>void run("Organizando relato…",organize)}>Organizar notas com IA</button>
 <div className="sm-diary-fields">{keys.map(k=>{
 const props={required:true,value:entry[k],maxLength:limits[k],onChange:(e:{target:{value:string}})=>setEntry({...entry,[k]:e.target.value})};
 return <label key={k}>{labels[k]}{k==="description"||k==="next"?<textarea {...props} rows={k==="description"?5:3} placeholder={k==="next"?"Uma ação por linha":""}/>:<input {...props} type={k==="date"?"date":"text"}/>}</label>
 })}</div>
 {!connected&&<p>Conecte o Drive institucional para salvar.</p>}
 </fieldset>}</div>
 <footer>{error&&<span role="alert">{error}</span>}{busy&&<span role="status">{busy}</span>}
 {saved?<button type="button" onClick={()=>{setEntry(empty);setNotes("");setSaved(false);setVersion("")}}>Novo registro</button>:version?<><button type="button" disabled={!!busy} onClick={()=>setVersion("")}>Voltar e editar</button><button type="button" disabled={!!busy} onClick={()=>void run("Salvando no Drive…",save)}>Confirmar e atualizar diário</button></>:<button type="button" disabled={!connected||!!busy||keys.some(k=>!entry[k].trim()||entry[k].length>limits[k])} onClick={()=>void run("Conferindo o arquivo…",review)}>Revisar registro</button>}
 </footer></dialog>
}
