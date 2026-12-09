import { getManusBalance, pollManus, startManus, ManusRateLimitError } from "./manus";
import { archiveMarketingOutputs, prepareMarketingInputs } from "./marketingWorkflow";
interface Ctx{request:Request;env:{MANUS_API_KEY?:string}}
const out=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const DRIVE="https://kmiugljweahzfhtmbvwl.supabase.co/functions/v1/google-drive";
export async function onRequestPost({request,env}:Ctx){
 const authorization=request.headers.get("Authorization")||"";
 if(!/^Bearer [a-f0-9]{64}$/.test(authorization))return out({error:"Agendador não autorizado."},403);
 let runId:string|undefined,revision:number|undefined;
 const raw=(action:string,extra:Record<string,unknown>={})=>fetch(DRIVE,{method:"POST",headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify({action,scheduler:true,run_id:runId,revision,...extra}),redirect:"manual"});
 const call=async(action:string,extra:Record<string,unknown>={})=>{const r=await raw(action,extra);const d=await r.json().catch(()=>({}));if(!r.ok||d.error)throw Error(d.error||"Falha na fila do piloto.");return d;};
 let claim:any;
 try{claim=await call("pilot_claim");}catch{return out({error:"Agendador não autorizado ou indisponível."},403);}
 if(claim.skip)return out({skip:true});
 runId=claim.run_id;revision=Number(claim.revision);
 if(!runId||!Number.isSafeInteger(revision)||typeof claim.user_id!=="string")return out({error:"Execução inválida."},409);
 const secret=env.MANUS_API_KEY,user=claim.user_id;
 try{
  if(!secret)throw Error("MANUS_API_KEY não configurada.");
  if(claim.job_token){
   const result:any=await pollManus(secret,user,claim.job_token);
   if(result.pending){await call("pilot_update",{state:"pending",job_token:claim.job_token});return out({pending:true});}
   if(result.task_error)throw Error(result.task_error);
   if(typeof result.artifact_token!=="string"||typeof result.reply!=="string")throw Error("O piloto não retornou conteúdo final.");
   const archive=await archiveMarketingOutputs(secret,user,result.artifact_token,call);
   const reply=result.reply+(archive.errors.length?"\n\nArquivamento incompleto: "+archive.errors.join("; "):"");
   const payload={reply,artifact_token:result.artifact_token,marketingMedia:archive.media,credits:result.credits,saved:archive.saved};
   if(!archive.media||archive.errors.length||!archive.saved.length){await call("pilot_update",{state:"error",message:!archive.media?"Nenhuma mídia foi gerada.":archive.errors.join("; ")||"Arquivamento incompleto.",result:payload});return out({ready:false});}
   await call("pilot_update",{state:"ready",result:payload});return out({ready:true});
  }
  const balance=await getManusBalance(secret);
  if(balance.available_credits<Number(claim.config.pilot_min_credits))throw Error("Saldo de Célis abaixo do mínimo configurado. Nenhuma tarefa foi iniciada.");
  const brief=String(claim.config.pilot_brief||"").slice(0,4000);
  const prepared=await prepareMarketingInputs(secret,user,call,id=>raw("marketing_source",{file_id:id}),"design",undefined,[],brief+"\nGere uma publicação de fato, com arte final e legenda em arquivo TXT. Priorize novidade, contexto verdadeiro, identidade visual e mídia original. Nunca publique. É uma única proposta de conteúdo por execução.",{pilot:true});
  const result=await startManus(secret,user,"chat",prepared.prompt,prepared.attachments,undefined,false,undefined,[],undefined,false,prepared.logo);
  await call("pilot_update",{state:"pending",job_token:result.job_token});
  return out({started:true});
 }catch(e){
  if(e instanceof ManusRateLimitError&&claim.job_token){try{await call("pilot_update",{state:"pending",job_token:claim.job_token});}catch{}return out({pending:true});}
  try{await call("pilot_update",{state:"error",message:e instanceof Error?e.message:"Falha no piloto."});}catch{}
  return out({error:"Execução não concluída. Consulte as configurações do piloto."},502);
 }
}
