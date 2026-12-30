const oggTypes=["audio/ogg","audio/x-ogg","application/ogg","audio/opus","audio/x-opus"];
export const audioAccept="audio/*,.ogg,.oga,.opus,application/ogg,.m4a,.mp3,.wav,.webm";
const typeOf=(f:File)=>f.type.split(";")[0].trim().toLowerCase();
const isOgg=(f:File)=>oggTypes.includes(typeOf(f))||/\.(ogg|oga|opus)$/i.test(f.name);
export const isAudioFile=(f:File)=>isOgg(f)||typeOf(f).startsWith("audio/")||/\.(mp3|m4a|wav|aac|flac|webm)$/i.test(f.name);
const cache=new WeakMap<File,Promise<File>>();
export function prepareAudio(f:File){
 if(!isAudioFile(f))return Promise.resolve(f);
 const previous=cache.get(f);
 if(previous)return previous;
 const result=normalize(f).catch(e=>{cache.delete(f);throw e;});
 cache.set(f,result);
 return result;
}
async function normalize(f:File){
 const mime=typeOf(f);
 if(!isOgg(f)){
 const inferred:Record<string,string>={m4a:"audio/mp4",mp3:"audio/mpeg",wav:"audio/wav",webm:"audio/webm",aac:"audio/aac",flac:"audio/flac"};
 const type=inferred[f.name.split(".").pop()!.toLowerCase()]||mime;
 return f.type===type?f:new File([f],f.name,{type});
 }
 if(await f.slice(0,4).text()!=="OggS")throw Error("O arquivo não contém um áudio OGG válido.");
 const stem=f.name.replace(/\.(?:ogg|oga|opus)$/i,"");
 const original=new File([f],stem+".ogg",{type:"audio/ogg"});
 // A Manus também aceita o contêiner original quando o navegador não decodifica Opus.
 if(f.size>16*1024*1024||typeof OfflineAudioContext==="undefined")return original;
 try{
 const ctx=new OfflineAudioContext(1,1,16000);
 const buffer=await ctx.decodeAudioData(await f.arrayBuffer());
 const {Mp3Encoder}=await import("@breezystack/lamejs");
 const encoder=new Mp3Encoder(1,16000,48),parts:BlobPart[]=[];
 const channels=Array.from({length:buffer.numberOfChannels},(_,c)=>buffer.getChannelData(c));
 for(let i=0;i<buffer.length;i+=1152){
 const samples=new Int16Array(Math.min(1152,buffer.length-i));
 for(let j=0;j<samples.length;j++){
 let sum=0;for(const ch of channels)sum+=ch[i+j];
 samples[j]=Math.round(Math.max(-1,Math.min(1,sum/channels.length))*32767);
 }
 const part=encoder.encodeBuffer(samples);
 if(part.length)parts.push(new Uint8Array(part));
 if(i%(1152*250)===0)await new Promise(ok=>setTimeout(ok,0));
 }
 parts.push(new Uint8Array(encoder.flush()));
 const mp3=new File(parts,stem+".mp3",{type:"audio/mpeg"});
 return mp3.size?mp3:original;
 }catch{return original;}
}
