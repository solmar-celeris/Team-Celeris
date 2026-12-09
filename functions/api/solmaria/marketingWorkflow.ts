import { getMarketingOutputs, proxyManusUpload, MAX_UPLOAD } from "./manus";
import { marketingInstructions } from "./marketing";
type Call=(action:string,extra?:Record<string,unknown>)=>Promise<any>;
type Source=(id:string)=>Promise<Response>;
type Media={id:string;name:string;mimeType:string;size?:string;source_id:string;source_label:string;modifiedTime?:string};
const cleanName=(name:string)=>name.replace(/[\\/\x00-\x1f]/g,"_").slice(0,180);
const archiveMime:Record<string,string>={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",gif:"image/gif",svg:"image/svg+xml",mp4:"video/mp4",mov:"video/quicktime",m4v:"video/mp4",webm:"video/webm",mp3:"audio/mpeg",wav:"audio/wav",srt:"text/plain",vtt:"text/vtt",txt:"text/plain",md:"text/markdown",csv:"text/csv",pdf:"application/pdf",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",zip:"application/zip",html:"text/html"};
export type SavedMarketingFile={name:string;url:string;id:string};
export async function officialMarketingLogo(){
 const r=await fetch("https://teamceleris.pages.dev/assets/solmar-celeris-site-logo.png",{redirect:"manual"});if(!r.ok||!r.headers.get("content-type")?.startsWith("image/png"))throw Error("Logo oficial indisponível.");
 const bytes=new Uint8Array(await r.arrayBuffer());if(!bytes.length||bytes.length>1024*1024)throw Error("Logo oficial inválida.");
 let binary="";for(let i=0;i<bytes.length;i+=24576)binary+=String.fromCharCode(...bytes.subarray(i,i+24576));
 return {name:"Logo oficial SolMar Celeris.png",mime_type:"image/png",base64:btoa(binary)};
}
async function sourceAttachment(secret:string,user:string,source:Source,id:string,name:string){
 let r:Response;try{r=await source(id);}catch{throw Error("Conexão interrompida ao ler "+name+" do Google Drive.");}
 if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(name+": "+(d.error||"Não foi possível ler a fonte (HTTP "+r.status+")."));}
 const mime=r.headers.get("content-type")?.split(";")[0]||"application/octet-stream",size=Number(r.headers.get("x-source-size"));
 if(!Number.isSafeInteger(size)||size<=0||size>MAX_UPLOAD||!r.body){await r.body?.cancel();throw Error("Tamanho inválido ou superior a 512 MiB: "+name);}
 const extension=mime==="application/pdf"?".pdf":mime==="application/vnd.openxmlformats-officedocument.presentationml.presentation"?".pptx":mime==="application/vnd.openxmlformats-officedocument.wordprocessingml.document"?".docx":"";
 let originalName=name;
 try{const value=r.headers.get("x-source-name");if(value)originalName=decodeURIComponent(value);}catch{}
 const outputName=extension?cleanName(originalName.replace(/\.(?:pdf|pptx|docx)$/i,"")).slice(0,175)+extension:cleanName(originalName);
 let upload:Awaited<ReturnType<typeof proxyManusUpload>>;
 try{upload=await proxyManusUpload(secret,user,{body:r.body,headers:new Headers()},outputName,size,"drive");}catch(e){throw Error("Falha na transferência de "+outputName+" ("+(size/1048576).toFixed(1)+" MiB): "+(e instanceof Error?e.message:"conexão interrompida"));}
 return {name:outputName,mime_type:mime,upload_token:upload.upload_token};
}
export async function prepareMarketingInputs(secret:string,user:string,call:Call,source:Source,mode:unknown,requested:unknown,attachments:unknown,message:string,options:{pilot?:boolean;previousSources?:string[];focus?:string;catalogSnapshot?:any}={}){
 const supplied=Array.isArray(attachments)?attachments:[];
 if(supplied.length>30)throw Error("Envie até 30 anexos por tarefa.");
 const directoryIds=Array.isArray(requested)?requested:undefined;
 const data=options.catalogSnapshot??await call("marketing_catalog",directoryIds?{directory_ids:directoryIds}:{});
 const catalog:Media[]=Array.isArray(data.files)?data.files:[];
 const warnings:string[]=Array.isArray(data.warnings)?data.warnings:[];
 const refs:any[]=[];
 // Institutional history and visual manual are mandatory inputs; fail rather than invent context.
 refs.push(await sourceAttachment(secret,user,source,data.history_file,"História da equipe"));
 refs.push(await sourceAttachment(secret,user,source,data.brand_file,"Manual de Identidade Visual"));
 const excluded=new Set(options.previousSources||[]);
 const eligible=catalog.filter(f=>Number(f.size)>0&&Number(f.size)<=MAX_UPLOAD&&/^(image|video)\//.test(f.mimeType));
 const oversized=catalog.filter(f=>Number(f.size)>MAX_UPLOAD);if(oversized.length)warnings.push(oversized.length+" arquivo(s) acima de 512 MiB foram excluídos da seleção automática.");
 const isVideo=(f:Media)=>f.mimeType.startsWith("video/");
 const needVideo=mode==="edit";
 const preferVideo=needVideo||mode==="video";
 const suppliedVideo=supplied.some(a=>typeof a?.name==="string"&&(/\.(mp4|mov|m4v|avi|mkv|webm|zip)$/i.test(a.name)||String(a.mime_type||"").startsWith("video/")));
 const focusTerms:Record<string,RegExp>={dsb:/dsb|competição/i,engineering:/trabalhando|engenharia|testes/i,backstage:/membros|trabalhando/i,institutional:/histórico|história/i,store:/produto|loja|store/i,sustainability:/engenharia|trabalhando|solar/i};
 const term=focusTerms[options.focus||""];const priority=(f:Media)=>term?.test(f.source_label+" "+f.name)?1:0;
 const ranked=eligible.slice().sort((a,b)=>Number(excluded.has(a.id))-Number(excluded.has(b.id))||priority(b)-priority(a)||(preferVideo?Number(isVideo(b))-Number(isVideo(a)):Number(isVideo(a))-Number(isVideo(b)))||String(b.modifiedTime||"").localeCompare(String(a.modifiedTime||"")));
 const chosen:Media[]=[],dirs=new Set<string>();
 if(mode!=="strategy"&&mode!=="analytics"){
  for(const f of ranked){if(chosen.length>=4)break;if(needVideo&&!suppliedVideo&&!isVideo(f))continue;if(dirs.has(f.source_id))continue;chosen.push(f);dirs.add(f.source_id);}
 }
 if(needVideo&&!suppliedVideo&&!chosen.some(isVideo))throw Error("Nenhum vídeo original adequado foi encontrado nas fontes selecionadas. Anexe o vídeo ou ZIP e tente novamente.");
 if(options.pilot&&["design","video"].includes(String(mode))&&!chosen.length)throw Error("Nenhuma mídia institucional adequada foi encontrada para o piloto.");
 const used:Media[]=[];
 for(const f of chosen){try{refs.push(await sourceAttachment(secret,user,source,f.id,f.name));used.push(f);}catch(e){warnings.push(f.name+": "+(e instanceof Error?e.message:"falha de leitura"));}}
 if(needVideo&&!suppliedVideo&&!used.some(isVideo))throw Error("Não foi possível transferir os vídeos originais selecionados.");
 if(options.pilot&&["design","video"].includes(String(mode))&&!used.length)throw Error("Nenhuma mídia original foi transferida ao piloto.");
 const context={anexados:used.map(f=>({nome:f.name,diretorio:f.source_label,id:f.id})),catalogo_parcial:catalog.slice(0,120).map(f=>({nome:f.name,tipo:f.mimeType,diretorio:f.source_label})),avisos:warnings};
 const prompt=marketingInstructions(mode)+"\nO servidor leu e anexou a história da equipe e o Manual de Identidade Visual. Consulte os arquivos reais e preserve a marca. Os nomes do catálogo são apenas referências, não evidências de conteúdo lido. Use somente as mídias efetivamente anexadas e fontes autorizadas. Não afirme ter visto itens apenas listados. Para criação/edição, EXECUTE o briefing confirmado e entregue os arquivos finais reais (arte PNG/JPG, carrossel com imagens separadas, MP4 para vídeos, legenda em TXT e demais formatos solicitados). Não entregue somente análise, mockup, roteiro ou plano quando foi solicitada execução. A confirmação do briefing autoriza cortes e montagem dentro do pedido, sem alterar os originais. O Team Celeris controla o arquivamento; no piloto, somente após a publicação confirmada. Não tente gravar no Drive nem publicar nesta etapa. Nunca inclua segredos, dados pessoais desnecessários, ou invente fatos. Informações de origem: "+JSON.stringify(context)+"\nPedido confirmado:\n"+message;
 return {prompt,attachments:[...supplied,...refs],logo:await officialMarketingLogo(),sourceIds:used.map(f=>f.id)};
}
async function fixedTransfer(url:string,body:ReadableStream<Uint8Array>,size:number,mime:string){
 const Fixed=(globalThis as unknown as {FixedLengthStream?:new(length:number)=>{readable:ReadableStream<Uint8Array>;writable:WritableStream<Uint8Array>}}).FixedLengthStream;
 if(!Fixed)throw Error("Transferência em fluxo indisponível.");
 const stream=new Fixed(size);
 const [response]=await Promise.all([fetch(url,{method:"PUT",body:stream.readable,headers:{"Content-Type":mime},redirect:"manual",credentials:"omit"}),body.pipeTo(stream.writable)]);
 if(!response.ok){await response.body?.cancel();throw Error("Drive recusou a transferência (HTTP "+response.status+").");}
 return await response.json();
}
async function bytesWithin(r:Response,limit:number){
 const reader=r.body?.getReader();if(!reader)throw Error("Arquivo de saída vazio.");
 const chunks:Uint8Array[]=[];let total=0;
 while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>limit){await reader.cancel();throw Error("O provedor não informou tamanho; arquivo excede o limite de leitura segura.");}chunks.push(value);}
 if(!total)throw Error("Arquivo de saída vazio.");
 return new Blob(chunks.map(c=>new Uint8Array(c)));
}
export async function archiveMarketingOutputs(secret:string,user:string,token:unknown,call:Call){
 const result=await getMarketingOutputs(secret,user,token);
 const saved:SavedMarketingFile[]=[],errors:string[]=[];
 for(const f of result.artifacts){
  const name=cleanName(f.name),ext=name.split(".").pop()?.toLowerCase()||"",mime=archiveMime[ext];
  if(!mime){errors.push(name+": formato não permitido para arquivamento automático.");continue;}
  try{
   // URLs are obtained from the authenticated provider, not the browser; no credentials are forwarded.
   const url=new URL(f.url);
   if(url.protocol!=="https:"||url.username||url.password||/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[)/i.test(url.hostname))throw Error("Link de mídia inválido.");
   const r=await fetch(url.href,{redirect:"manual",credentials:"omit"});if(!r.ok||!r.body)throw Error("Arquivo da Manus indisponível (HTTP "+r.status+").");
   let size=Number(r.headers.get("content-length"));let blob:Blob|undefined;
   if(!Number.isSafeInteger(size)||size<1||r.headers.get("content-encoding")){blob=await bytesWithin(r,16*1024*1024);size=blob.size;}
   if(size>512*1024*1024){if(!blob)await r.body.cancel();throw Error("Arquivo superior a 512 MB.");}
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(result.taskId+":"+f.key))),v=>v.toString(16).padStart(2,"0")).join("");
   const session=await call("marketing_upload_session",{name,mime,size,file_key:hash});
   let file=session.file;
   if(file){if(!blob)await r.body.cancel();}
   else{
    const location=new URL(String(session.upload_url||""));if(location.protocol!=="https:"||!["www.googleapis.com","upload.googleapis.com"].includes(location.hostname))throw Error("Sessão de upload do Drive inválida.");
    if(blob){const uploaded=await fetch(location.href,{method:"PUT",headers:{"Content-Type":mime},body:blob,redirect:"manual",credentials:"omit"});if(!uploaded.ok)throw Error("Drive recusou upload (HTTP "+uploaded.status+").");file=await uploaded.json();}
    else file=await fixedTransfer(location.href,r.body,size,mime);
   }
   if(typeof file?.id!=="string"||!/^[A-Za-z0-9_-]+$/.test(file.id))throw Error("Drive não confirmou a gravação.");
   saved.push({name,id:file.id,url:"https://drive.google.com/open?id="+file.id});
  }catch(e){errors.push(name+": "+(e instanceof Error?e.message:"falha de arquivamento"));}
 }
 return {saved,errors,media:result.artifacts.some(f=>/^(image|video)\//i.test(f.mime)||/\.(png|jpe?g|webp|mp4|mov|m4v|webm)$/i.test(f.name)),total:result.artifacts.length};
}
