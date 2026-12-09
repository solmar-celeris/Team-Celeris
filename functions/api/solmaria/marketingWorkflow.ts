import { getMarketingOutputs, proxyManusUpload, MAX_UPLOAD } from "./manus";
import { marketingInstructions, publicationBrandRules, realMediaRules } from "./marketing";
type Call=(action:string,extra?:Record<string,unknown>)=>Promise<any>;
type Source=(id:string)=>Promise<Response>;
type Media={id:string;name:string;mimeType:string;size?:string;source_id:string;source_label:string;modifiedTime?:string;createdTime?:string;folder_path?:string;imageMediaMetadata?:{time?:string}};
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
 const brief=(message.match(/(?:^|\n)Briefing:\s*([^\n]+)/i)?.[1]||message.split(/\nFoco:/i)[0]).slice(0,5000);
 const tbt=options.focus==="tbt"||/\b(tbt|throwback|retrospectiva)\b/i.test(brief)||/\nFoco:\s*TBT\b/i.test(message);
 const history=!tbt&&(options.focus==="history"||/\b(hist[oó]ria|trajet[oó]ria|acervo hist[oó]rico)\b/i.test(brief)||/\nFoco:\s*Hist[oó]ria\b/i.test(message));
 const theme=tbt?"tbt":history?"history":"";
 const fast=!options.pilot&&/\nVelocidade de produ[cç][aã]o:\s*R[aá]pido/i.test(message);
 const data=theme?await call("marketing_catalog",{theme}):options.catalogSnapshot??await call("marketing_catalog",directoryIds?{directory_ids:directoryIds}:{});

 const all:Media[]=Array.isArray(data.files)?data.files:[];
 const normalize=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 const catalog=theme?all.filter(f=>tbt?/eventos.*competic/.test(normalize(f.source_label||"")):/acervo historico/.test(normalize(f.source_label||""))):all;
 if(tbt&&!catalog.length)throw Error("Para TBT, cadastre a pasta Eventos e Competições nas Configurações de Marketing. Não substitua pelo Acervo histórico.");
 if(history&&!catalog.length)throw Error("Nenhuma mídia encontrada no Acervo histórico.");

 const warnings:string[]=Array.isArray(data.warnings)?data.warnings:[];
 const refs:any[]=[];
 // Institutional history and visual manual are mandatory inputs; fail rather than invent context.
 if(history)refs.push(await sourceAttachment(secret,user,source,data.history_file,"História da equipe"));
 refs.push(await sourceAttachment(secret,user,source,data.brand_file,"Manual de Identidade Visual"));
 const excluded=new Set(options.previousSources||[]);
 const eligible=catalog.filter(f=>Number(f.size)>0&&Number(f.size)<=MAX_UPLOAD&&/^(image|video)\//.test(f.mimeType));
 const oversized=catalog.filter(f=>Number(f.size)>MAX_UPLOAD);if(oversized.length)warnings.push(oversized.length+" arquivo(s) acima de 512 MiB foram excluídos da seleção automática.");
 const isVideo=(f:Media)=>f.mimeType.startsWith("video/");
 const needVideo=mode==="edit";
 const preferVideo=needVideo||mode==="video";
 const suppliedVideo=supplied.some(a=>typeof a?.name==="string"&&(/\.(mp4|mov|m4v|avi|mkv|webm|zip)$/i.test(a.name)||String(a.mime_type||"").startsWith("video/")));
 const focusTerms:Record<string,RegExp>={dsb:/dsb|competição/i,engineering:/trabalhando|engenharia|testes/i,backstage:/membros|trabalhando/i,institutional:/histórico|história/i,store:/produto|loja|store/i,sustainability:/engenharia|trabalhando|solar/i};
 const requestText=normalize(brief+" "+(options.focus||""));
 const boatRequested=/\b(barco|embarcacao|casco|catamara|propulsao|navegacao|solar boat)\b/.test(requestText)||options.focus==="dsb"||/\bdsb\b/.test(requestText);
 const term=focusTerms[options.focus||""];
 const priority=(f:Media)=>{
  const location=normalize((f.folder_path||"")+" "+f.source_label),name=normalize(f.name);
  return (term?.test(location+" "+name)?2:0)+(boatRequested?(/\b(barco|embarcacao|casco|catamara|navegacao|solar boat)\b/.test(name)?12:0)+(/\b(barco|embarcacao|casco|catamara)\b/.test(location)?6:0)+(/\bdsb\b|desafio solar brasil/.test(location)?4:0):0);
 };
 const age=(f:Media)=>{
  const capture=Date.parse(String(f.imageMediaMetadata?.time||"").replace(/^(\d{4}):(\d{2}):(\d{2})/,"$1-$2-$3"));if(Number.isFinite(capture))return capture;
  const year=(String(f.folder_path||"")+" "+f.name).match(/\b(19[89]\d|20[012]\d)\b/);if(year)return Date.UTC(Number(year[1]),0,1);
  return Date.parse(f.createdTime||f.modifiedTime||"")||Number.MAX_SAFE_INTEGER;
 };
 const ranked=eligible.slice().sort((a,b)=>Number(excluded.has(a.id))-Number(excluded.has(b.id))||(theme?Number(isVideo(a))-Number(isVideo(b))||age(a)-age(b):priority(b)-priority(a)||(preferVideo?Number(isVideo(b))-Number(isVideo(a)):Number(isVideo(a))-Number(isVideo(b)))||String(b.modifiedTime||"").localeCompare(String(a.modifiedTime||""))));
 const visualRequested=["design","video","edit"].includes(String(mode))||(mode==="auto"&&/\b(arte|post|carrossel|reel|video|imagem|foto|capa|publicacao)\b/.test(requestText));
 const suppliedVisual=supplied.some(a=>typeof a?.name==="string"&&(typeof a.upload_token==="string"||typeof a.base64==="string")&&(/^(image|video)\//i.test(String(a.mime_type||""))||/\.(png|jpe?g|webp|heic|heif|gif|mp4|mov|m4v|avi|mkv|webm|zip)$/i.test(a.name)));
 const chosen:Media[]=[],dirs=new Set<string>();
 const limit=fast&&!boatRequested?2:4;
 if(mode!=="strategy"&&mode!=="analytics"){
  const candidates=ranked.filter(f=>!needVideo||suppliedVideo||isVideo(f)||!!theme);
  // Prioritize real boat and event files; don't exclude useful photos just because they share a folder.
  for(const f of candidates){if(chosen.length>=limit)break;if(!theme&&!boatRequested&&dirs.has(f.source_id))continue;chosen.push(f);dirs.add(f.source_id);}
  for(const f of candidates){if(chosen.length>=limit)break;if(!chosen.some(x=>x.id===f.id))chosen.push(f);}
 }
 if(visualRequested&&!suppliedVisual&&!chosen.length)throw Error("Não foram encontradas fotos ou vídeos originais adequados. Selecione os diretórios institucionais do Drive ou anexe mídias reais; não será criada imagem fictícia.");
 if(needVideo&&!suppliedVideo&&!chosen.some(isVideo)&&!theme)throw Error("Nenhum vídeo original adequado foi encontrado nas fontes selecionadas. Anexe o vídeo ou ZIP e tente novamente.");
 if(options.pilot&&["design","video"].includes(String(mode))&&!chosen.length)throw Error("Nenhuma mídia institucional adequada foi encontrada para o piloto.");
 const used:Media[]=[];
 for(const f of chosen){try{refs.push(await sourceAttachment(secret,user,source,f.id,f.name));used.push(f);}catch(e){warnings.push(f.name+": "+(e instanceof Error?e.message:"falha de leitura"));}}
 if(needVideo&&!suppliedVideo&&!used.some(isVideo)&&!theme)throw Error("Não foi possível transferir os vídeos originais selecionados.");
 if(options.pilot&&["design","video"].includes(String(mode))&&!used.length)throw Error("Nenhuma mídia original foi transferida ao piloto.");
 if(visualRequested&&!suppliedVisual&&!used.length)throw Error("Nenhuma foto ou vídeo original pôde ser transferido. Confira os diretórios e tente novamente; nenhuma mídia fictícia será produzida.");
 const context={anexados:used.map(f=>({nome:f.name,diretorio:f.folder_path||f.source_label,id:f.id})),catalogo_parcial:catalog.slice(0,120).map(f=>({nome:f.name,tipo:f.mimeType,diretorio:f.source_label})),avisos:warnings};
 const prompt=marketingInstructions(mode)+"\nManual de Identidade Visual anexado. "+(history?"Use apresentação histórica e Acervo histórico para este tema. ":tbt?"TBT: exclusivamente registros antigos de Eventos e Competições (DSB, SEPEX, PAC e outros eventos), preferindo fotografias mais antigas. Use datas de captura, nomes e pastas apenas para selecionar registros; não escreva nenhuma data nem referência temporal na publicação. ": "Não use a história como tema obrigatório. ")+(fast?"Modo rápido: monte com as mídias disponíveis e evite pesquisa demorada. ":"")+"Consulte os arquivos reais e preserve a marca. Os nomes do catálogo são apenas referências, não evidências de conteúdo lido. Use somente as mídias efetivamente anexadas e fontes autorizadas. Não afirme ter visto itens apenas listados. Para criação/edição, EXECUTE o briefing confirmado e entregue os arquivos finais reais (arte PNG/JPG, carrossel com imagens separadas, MP4 para vídeos, legenda em TXT e demais formatos solicitados). Não entregue somente análise, mockup, roteiro ou plano quando foi solicitada execução. A confirmação do briefing autoriza cortes e montagem dentro do pedido, sem alterar os originais. O Team Celeris controla o arquivamento; no piloto, somente após a publicação confirmada. Não tente gravar no Drive nem publicar nesta etapa. Nunca inclua segredos, dados pessoais desnecessários, ou invente fatos. Informações de origem: "+JSON.stringify(context)+"\nPedido confirmado:\n"+message+"\n\n"+publicationBrandRules+"\n\n"+realMediaRules+(boatRequested?"\nTema com embarcação: inspecione os originais enviados; somente mostre o barco quando identificado visualmente como a embarcação institucional. Se faltar uma foto adequada, solicite mídia real.":"");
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
