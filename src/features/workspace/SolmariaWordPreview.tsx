import {useEffect,useState,type CSSProperties,type ReactNode} from "react";
import {unzip} from "./solmariaPresentation";
type Field={label:string;value:string};
type Part={doc:Document;media:Record<string,string>};
type Model={body:Part;header?:Part;width:number;height:number;margin:number[]};
const W="http://schemas.openxmlformats.org/wordprocessingml/2006/main",A="http://schemas.openxmlformats.org/drawingml/2006/main",R="http://schemas.openxmlformats.org/officeDocument/2006/relationships",WP="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",REL="http://schemas.openxmlformats.org/package/2006/relationships";
const ch=(n:Element|undefined,tag?:string)=>n?Array.from(n.children).filter(x=>!tag||x.localName===tag):[];
const one=(n:Element|undefined,tag:string)=>ch(n,tag)[0];
const all=(n:Document|Element,ns:string,tag:string)=>Array.from(n.getElementsByTagNameNS(ns,tag));
const w=(n:Element|undefined,k:string)=>n?.getAttributeNS(W,k)||"";
const num=(v:string,d=0)=>v&&Number.isFinite(Number(v))?Number(v):d;
const tw=(v:string,d=0)=>num(v,d)/20;
const txt=(e:Element)=>all(e,W,"t").map(x=>x.textContent||"").join("");
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
const aliases:Record<string,string>={poplocal:"local",popsetor:"setor",popresponsavel:"responsavel",popversao:"versaodoarquivo",popacoescorretivas:"acoescorretivas",popperiodicidade:"periodicidadedarevisao",popnumero:"numero",poptitulo:"titulo",popobjetivo:"objetivo",popdata:"data",popdestaques:"destaques",popmotivacao:"motivacao",popautor:"elaboracao",poprevisor:"revisora",popdocumento:"documento",poplink:"linkdeacesso",popprocedimentos:"procedimentos"};
const samples=/^(?:\d+\)\s*Pauta\s+\d+|\d+\.\s*Observa[cç][aã]o\s+\d+|Encaminhamento|…|\.\.\.)$/i;
const sections=/^(?:pauta|observacoes|encaminhamentosepontospendentes)$/;
const color=(v:string)=>/^[0-9a-f]{6}$/i.test(v)?"#"+v:undefined;
const xml=(s:string)=>new DOMParser().parseFromString(s,"application/xml");
async function parseDocx(b64:string):Promise<Model>{
 const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),zip=await unzip(bytes.buffer),decode=new TextDecoder();
 function part(path:string):Part{
  const file=zip.get(path);if(!file)throw Error("Parte ausente do template.");
  const doc=xml(decode.decode(file)),rels=zip.get("word/_rels/"+path.split("/").pop()+".rels"),media:Record<string,string>={};
  if(rels)for(const r of all(xml(decode.decode(rels)),REL,"Relationship")){
   if(!r.getAttribute("Type")?.endsWith("/image")||r.getAttribute("TargetMode")==="External")continue;
   const target=r.getAttribute("Target")||"",asset=zip.get(target.startsWith("/")?target.slice(1):"word/"+target);if(!asset)continue;
   let raw="";for(let i=0;i<asset.length;i+=8192)raw+=String.fromCharCode(...asset.subarray(i,i+8192));media[r.getAttribute("Id")||""]="data:image/"+(target.endsWith(".png")?"png":"jpeg")+";base64,"+btoa(raw);
  }return {doc,media};
 }
 const body=part("word/document.xml"),sect=all(body.doc,W,"sectPr").at(-1),size=one(sect,"pgSz"),margin=one(sect,"pgMar");
 return {body,header:zip.has("word/header1.xml")?part("word/header1.xml"):undefined,width:tw(w(size,"w"),11910),height:tw(w(size,"h"),16845),margin:["top","right","bottom","left"].map(k=>tw(w(margin,k),1440))};
}
export default function SolmariaWordPreview({encoded,fields,ata,photos}:{encoded:string;fields:Field[];ata:boolean;photos:File[]}){
 const [model,setModel]=useState<Model|null>(null),[error,setError]=useState(""),[photoUrls,setPhotoUrls]=useState<string[]>([]);
 useEffect(()=>{let live=true;setModel(null);setError("");if(encoded)void parseDocx(encoded).then(m=>{if(live)setModel(m);}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Falha ao ler Word.");});return()=>{live=false;};},[encoded]);
 useEffect(()=>{const urls=photos.map(f=>URL.createObjectURL(f));setPhotoUrls(urls);return()=>urls.forEach(u=>URL.revokeObjectURL(u));},[photos]);
 if(!model)return <div className="solmaria-word-preview-empty">{error||"Carregando o modelo Word original do Drive…"}</div>;
 const m=model,unit=(pt:number)=>100*pt/m.width+"cqw";
 const lookup=(label:string)=>{const key=norm(label),alias=aliases[key]||key;return fields.find(f=>norm(f.label.replace(/^Campo do modelo — /,""))===alias)?.value.trim().replace(/^\[identificar pelo material ou informar\]$/i,"")||"";};
 const filled=(label:string)=>{const key=norm(label);try{if(/^pop(material|qtd)\d+$/.test(key)){const a=JSON.parse(lookup("Materiais")||"[]");const m=a[Number(key.match(/\d+$/)?.[0])-1];return (key.includes("qtd")?m?.quantity:m?.name)||"";}if(/^popetapa\d+$/.test(key))return JSON.parse(lookup("PROCEDIMENTOS")||"[]")[Number(key.match(/\d+$/)?.[0])-1]||"";}catch{return "";}return lookup(label)||"[INFORMAR]";};
 function drawing(e:Element,part:Part,key:number):ReactNode{
  const src=part.media[all(e,A,"blip")[0]?.getAttributeNS(R,"embed")||""],extent=all(e,WP,"extent")[0];if(!src)return null;
  return <img key={key} src={src} alt="" style={{width:unit(num(extent?.getAttribute("cx")||"",914400)/12700),maxWidth:"100%",height:"auto",verticalAlign:"middle"}}/>;
 }
 function runStyle(pr:Element|undefined):CSSProperties{const rf=one(pr,"rFonts");return {fontFamily:w(rf,"ascii")||w(rf,"hAnsi")||"Arial",fontSize:unit(num(w(one(pr,"sz"),"val"),ata?24:21)/2),fontWeight:one(pr,"b")&&w(one(pr,"b"),"val")!=="0"?700:400,fontStyle:one(pr,"i")?"italic":"normal",color:color(w(one(pr,"color"),"val"))};}
 function paragraph(e:Element,part:Part,key:number):ReactNode{
  const pr=one(e,"pPr"),align=w(one(pr,"jc"),"val"),space=one(pr,"spacing"),text=txt(e),runs=ch(e,"r"),style:CSSProperties={marginTop:unit(tw(w(space,"before"))),marginBottom:unit(tw(w(space,"after"),ata?80:30)),textAlign:align==="center"?"center":align==="right"?"right":align==="both"?"justify":"left",minHeight:unit(ata?12:8),whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.18};
  if(ata&&samples.test(text.trim()))return null;
  if(ata&&text.trim().endsWith(":")){
   const label=text.trim().slice(0,-1),field=fields.find(f=>f.label.startsWith("Campo do modelo — ")&&norm(f.label.slice("Campo do modelo — ".length))===norm(label));
   if(field){const section=sections.test(norm(label));return <div key={key} style={style}><span style={runStyle(one(runs[0],"rPr"))}>{text.trim()}</span>{section?<div style={{fontWeight:400,marginTop:unit(5),whiteSpace:"pre-wrap"}}>{field.value||"[INFORMAR]"}</div>:<span style={{fontWeight:400}}> {field.value||"[INFORMAR]"}</span>}</div>;}
  }
  const marker=text.match(/\{\{\s*NUMERO\s*\}\}|\[POP[A-ZÀ-ÖØ-Þ0-9]+\]/i);
  if(!ata&&marker){const prefix=text.slice(0,marker.index||0);return <div key={key} style={style}>{prefix&&<div style={runStyle(one(runs[0],"rPr"))}>{prefix}</div>}<span style={runStyle(one(runs.find(r=>txt(r).includes("[POP"))||runs.at(-1),"rPr"))}>{filled(marker[0])}</span></div>;}
  return <div key={key} style={style}>{runs.map((r,i)=><span key={i} style={runStyle(one(r,"rPr"))}>{ch(r).map((x,j)=>x.localName==="t"?<span key={j}>{x.textContent}</span>:x.localName==="br"?<br key={j}/>:x.localName==="drawing"?drawing(x,part,j):null)}</span>)}</div>;
 }
 function table(e:Element,part:Part,key:number):ReactNode{
  const widths=ch(one(e,"tblGrid"),"gridCol").map(x=>num(w(x,"w"))),total=widths.reduce((a,b)=>a+b,0),borders=one(one(e,"tblPr"),"tblBorders"),border=w(one(borders,"top"),"val")==="nil"?"none":"1px solid #252525";
  return <table key={key} style={{borderCollapse:"collapse",width:total?unit(total/20):"100%",maxWidth:"100%",tableLayout:"fixed",margin:"0 auto"}}><colgroup>{widths.map((v,i)=><col key={i} style={{width:(total?100*v/total:0)+"%"}}/>)}</colgroup><tbody>{ch(e,"tr").map((row,i)=><tr key={i}>{ch(row,"tc").map((cell,j)=>{const cp=one(cell,"tcPr"),span=num(w(one(cp,"gridSpan"),"val"),1),valign=w(one(cp,"vAlign"),"val"),height=tw(w(one(one(row,"trPr"),"trHeight"),"val"));return <td key={j} colSpan={span} style={{border,background:color(w(one(cp,"shd"),"fill")),padding:unit(4),height:height?unit(height):undefined,verticalAlign:valign==="center"?"middle":valign==="bottom"?"bottom":"top"}}>{ch(cell).map((p,k)=>p.localName==="p"?paragraph(p,part,k):p.localName==="tbl"?table(p,part,k):null)}</td>;})}</tr>)}</tbody></table>;
 }
 function blocks(root:Element,part:Part){return ch(root).map((e,i)=>e.localName==="p"?paragraph(e,part,i):e.localName==="tbl"?table(e,part,i):null);}
 return <div className="solmaria-word-paper" style={{minHeight:unit(m.height),padding:m.margin.map(unit).join(" "),fontFamily:"Arial, sans-serif",fontSize:unit(ata?12:10.5),lineHeight:1.2}}>
 {m.header&&<div className="solmaria-word-header">{blocks(m.header.doc.documentElement,m.header)}</div>}
 {blocks(all(m.body.doc,W,"body")[0],m.body)}
 {ata&&photoUrls.length>0&&<section><b>REGISTRO FOTOGRÁFICO</b>{photoUrls.map((src,i)=><div key={src}><img src={src} alt={photos[i]?.name||"Foto"} style={{maxWidth:"100%",maxHeight:unit(504),objectFit:"contain"}}/><p>Foto {i+1} — {photos[i]?.name}</p></div>)}</section>}
 </div>;
}
