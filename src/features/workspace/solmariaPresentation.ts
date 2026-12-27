import {cellStyle,points,type Grid} from './presentationData';
// Exact institutional PPTX template; no third-party renderer or network AI required for manual export.
const P="http://schemas.openxmlformats.org/presentationml/2006/main", A="http://schemas.openxmlformats.org/drawingml/2006/main", R="http://schemas.openxmlformats.org/officeDocument/2006/relationships", REL="http://schemas.openxmlformats.org/package/2006/relationships", CT="http://schemas.openxmlformats.org/package/2006/content-types";
export const PPTX_MIME="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const encoder=new TextEncoder(),decoder=new TextDecoder(),serializer=new XMLSerializer();
const xml=(s:string)=>{const d=new DOMParser().parseFromString(s,"application/xml");if(d.getElementsByTagName("parsererror").length)throw Error("XML inválido no template.");return d;};
const all=(n:Document|Element,ns:string,tag:string)=>Array.from(n.getElementsByTagNameNS(ns,tag));
const first=(n:Document|Element,ns:string,tag:string)=>all(n,ns,tag)[0];
const child=(n:Element|undefined,ns:string,tag:string)=>n?Array.from(n.children).find(x=>x.namespaceURI===ns&&x.localName===tag):undefined;
const attr=(n:Element|undefined,k:string,d="")=>n?.getAttribute(k)??d;
const num=(n:Element|undefined,k:string,d=0)=>Number(attr(n,k,String(d)));
const xmlText=(s:string)=>s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,"");
const escapeXml=(s:string)=>xmlText(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]||c));
type Archive=Map<string,Uint8Array>;
const bytes=(v:Uint8Array)=>new Uint8Array(v);
const get=(z:Archive,n:string)=>{const v=z.get(n);if(!v)throw Error("Parte ausente: "+n);return v;};
const read=(z:Archive,n:string)=>xml(decoder.decode(get(z,n)));
const put=(z:Archive,n:string,d:Document|string)=>z.set(n,encoder.encode(typeof d==="string"?d:serializer.serializeToString(d)));
const base64=(data:Uint8Array)=>{let s="";for(let i=0;i<data.length;i+=8192)s+=String.fromCharCode(...data.subarray(i,i+8192));return btoa(s);};
export async function blobBase64(blob:Blob){return base64(new Uint8Array(await blob.arrayBuffer()));}
export async function unzip(buffer:ArrayBuffer,maxBytes=Infinity):Promise<Archive>{
 const d=new DataView(buffer);let end=buffer.byteLength-22;while(end>=Math.max(0,buffer.byteLength-65557)&&d.getUint32(end,true)!==0x06054b50)end--;if(end<0||d.getUint32(end,true)!==0x06054b50)throw Error("Template PPTX inválido.");
 let expanded=0;
 let pos=d.getUint32(end+16,true);const count=d.getUint16(end+10,true),z:Archive=new Map();
 for(let i=0;i<count;i++){if(d.getUint32(pos,true)!==0x02014b50)throw Error("Diretório ZIP inválido.");const method=d.getUint16(pos+10,true),length=d.getUint32(pos+20,true),nameLen=d.getUint16(pos+28,true),extra=d.getUint16(pos+30,true),comment=d.getUint16(pos+32,true),offset=d.getUint32(pos+42,true);const name=decoder.decode(new Uint8Array(buffer,pos+46,nameLen));const start=offset+30+d.getUint16(offset+26,true)+d.getUint16(offset+28,true);const compressed=new Uint8Array(buffer,start,length);
 expanded+=d.getUint32(pos+24,true);
 if(expanded>maxBytes)throw Error("PowerPoint descompactado muito grande.");
 if(!name.endsWith("/")){if(method===0)z.set(name,bytes(compressed));else if(method===8){const stream=new Blob([bytes(compressed)]).stream().pipeThrough(new DecompressionStream("deflate-raw" as CompressionFormat));z.set(name,new Uint8Array(await new Response(stream).arrayBuffer()));}else throw Error("Compressão ZIP não suportada.");}pos+=46+nameLen+extra+comment;}
 return z;
}
const crcTable=Array.from({length:256},(_,i)=>{let x=i;for(let j=0;j<8;j++)x=(x>>>1)^((x&1)?0xedb88320:0);return x>>>0;});
function crc(data:Uint8Array){let c=0xffffffff;for(const b of data)c=(c>>>8)^crcTable[(c^b)&255];return (c^0xffffffff)>>>0;}
function zip(z:Archive):Blob{
 const dosDate=0x21; // 1980-01-01, primeira data válida do formato ZIP.
 const chunks:BlobPart[]=[],directory:BlobPart[]=[];let offset=0,size=0;
 for(const [key,data] of z){const name=encoder.encode(key),sum=crc(data),n=data.length;const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,2048,true);l.setUint16(12,dosDate,true);l.setUint32(14,sum,true);l.setUint32(18,n,true);l.setUint32(22,n,true);l.setUint16(26,name.length,true);local.set(name,30);chunks.push(local,bytes(data));
 const central=new Uint8Array(46+name.length),c=new DataView(central.buffer);c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,2048,true);c.setUint16(14,dosDate,true);c.setUint32(16,sum,true);c.setUint32(20,n,true);c.setUint32(24,n,true);c.setUint16(28,name.length,true);c.setUint32(42,offset,true);central.set(name,46);directory.push(central);size+=central.length;offset+=local.length+n;}
 const end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,z.size,true);e.setUint16(10,z.size,true);e.setUint32(12,size,true);e.setUint32(16,offset,true);return new Blob([...chunks,...directory,end],{type:PPTX_MIME});
}
type Box={x:number;y:number;w:number;h:number};
type TextStyle={size:number;color:string;bold:boolean;align:string;anchor:string;left:number;right:number;top:number;bottom:number};
export type Slot=Box & TextStyle & {idx:string;kind:"text"|"image"|"number";label:string;shape:Element};
export type Decoration=Box & TextStyle & {kind:"image"|"shape"|"text"|"line";fill:string;opacity:number;geometry:string;text:string;src?:string;line:string;lineWidth:number;radius:number};
export type Layout={id:number;name:string;file:string;slots:Slot[];decorations:Decoration[];background:string};
export type Template={archive:Archive;width:number;height:number;layouts:Layout[]};
export type SlideImage={file:File;src:string;width:number;height:number};
export type DraftSlide={cefet?:boolean;grid?:Grid;id:string;layout:number;text:Record<string,string>;images:Record<string,SlideImage>};
const labels:Record<number,Record<string,string>>={1:{"1":"Identificação","0":"Título","2":"Subtítulo","3":"Informação complementar"},3:{"1":"Introdução","2":"Texto esquerdo superior","3":"Texto esquerdo inferior","4":"Item 1","5":"Item 2","6":"Item 3","7":"Item 4"},4:{"1":"Identificação da seção","2":"Subtítulo"},13:{"1":"Título do bloco 1","2":"Texto do bloco 1","3":"Título do bloco 2","4":"Texto do bloco 2","5":"Título do bloco 3","6":"Texto do bloco 3"},14:{"1":"Introdução","2":"Título esquerdo","3":"Ponto esquerdo 1","4":"Ponto esquerdo 2","5":"Ponto esquerdo 3","6":"Título direito","7":"Ponto direito 1","8":"Ponto direito 2","9":"Ponto direito 3"},17:{"1":"Subtítulo","2":"Conteúdo"}};
function geometry(shape:Element):Box{const t=first(shape,A,"xfrm"),o=t&&first(t,A,"off"),e=t&&first(t,A,"ext");return {x:num(o,"x"),y:num(o,"y"),w:num(e,"cx"),h:num(e,"cy")};}
function color(n:Element|undefined,fallback="transparent"){const rgb=n&&first(n,A,"srgbClr"),scheme=n&&first(n,A,"schemeClr");return rgb?"#"+attr(rgb,"val"):scheme?({lt1:"#FFFFFF",dk1:"#000000",accent1:"#022C62",accent2:"#07AAE7"} as Record<string,string>)[attr(scheme,"val")]||fallback:fallback;}
function style(shape:Element):TextStyle{
 const body=first(shape,A,"bodyPr"),level=first(shape,A,"lvl1pPr"),paragraph=first(shape,A,"pPr"),run=first(shape,A,"rPr")||level&&first(level,A,"defRPr")||first(shape,A,"endParaRPr");
 return {size:num(run,"sz",1800)/100,color:color(child(run,A,"solidFill"),"#1B2733"),bold:attr(run,"b")==="1",align:attr(paragraph,"algn",attr(level,"algn","l")),anchor:attr(body,"anchor","t"),left:num(body,"lIns",0)+Math.max(0,num(level,"marL")+num(level,"indent")),right:num(body,"rIns"),top:num(body,"tIns")+num(level&&first(level,A,"spcPts"),"val")*127,bottom:num(body,"bIns")};
}
function resolve(file:string,target:string){const parts=file.split("/").slice(0,-1);for(const part of target.split("/")){if(part==="..")parts.pop();else if(part!==".")parts.push(part);}return parts.join("/");}
function relations(z:Archive,file:string){const parts=file.split("/"),name=parts.pop(),rel=parts.join("/")+"/_rels/"+name+".rels";const map:Record<string,string>={};if(z.has(rel))for(const r of all(read(z,rel),REL,"Relationship"))map[attr(r,"Id")]=resolve(file,attr(r,"Target"));return map;}
function shapeTree(doc:Document){return Array.from(first(doc,P,"spTree").children).filter(e=>["sp","pic","cxnSp"].includes(e.localName));}
function decorations(z:Archive,doc:Document,file:string):Decoration[]{
 const rels=relations(z,file);return shapeTree(doc).filter(s=>!first(s,P,"ph")).map(s=>{
 const props=first(s,P,"spPr"),solid=child(props,A,"solidFill"),ln=child(props,A,"ln"),blip=first(s,A,"blip"),rid=blip?.getAttributeNS(R,"embed")||"",media=rels[rid],txt=all(s,A,"t").map(t=>t.textContent||"").join("");
 const fill=color(solid),alpha=solid&&first(solid,A,"alpha");
 return {...geometry(s),...style(s),kind:media&&z.has(media)?"image":s.localName==="cxnSp"?"line":txt?"text":"shape",fill,opacity:num(alpha,"val",100000)/100000,geometry:attr(props&&first(props,A,"prstGeom"),"prst","rect"),text:txt,src:media&&z.has(media)?"data:image/"+(media.endsWith(".png")?"png":"jpeg")+";base64,"+base64(get(z,media)):undefined,line:color(child(ln,A,"solidFill")),lineWidth:num(ln,"w",12700),radius:0};
 });
}
export async function loadTemplate():Promise<Template>{
 const response=await fetch("/assets/solmar-presentation-template.pptx");if(!response.ok)throw Error("Não foi possível carregar o template institucional.");
 const archive=await unzip(await response.arrayBuffer()),pres=read(archive,"ppt/presentation.xml"),size=first(pres,P,"sldSz"),width=num(size,"cx"),height=num(size,"cy"),masterFile="ppt/slideMasters/slideMaster1.xml",master=read(archive,masterFile),masterDecor=decorations(archive,master,masterFile);
 const layouts=Array.from(archive.keys()).filter(x=>/^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(x)).map(file=>{
 const id=Number(file.match(/(\d+)\.xml$/)?.[1]),doc=read(archive,file),root=doc.documentElement;
 const slots:Slot[]=shapeTree(doc).filter(s=>first(s,P,"ph")).map(s=>{const ph=first(s,P,"ph"),idx=attr(ph,"idx","0"),type=attr(ph,"type","body"),kind:Slot["kind"]=type==="pic"?"image":type==="sldNum"?"number":"text";return {...geometry(s),...style(s),idx,kind,label:labels[id]?.[idx]||(type==="title"||type==="ctrTitle"?"Título":type==="subTitle"?"Subtítulo":kind==="number"?"Número":kind==="image"?"Imagem "+idx:"Texto "+idx),shape:s};});
 // Espaços adicionais para fotos em layouts institucionais sem moldura.
 const frame:Record<number,number[]>={1:[74,333,216,160],4:[38,178,144,219],16:[56,351,280,162]};
 if(frame[id]&&slots.length){
 const [x,y,w,h]=frame[id].map(v=>v*12700);
 slots.push({...slots[0],idx:"91",kind:"image",label:"Fotografia complementar",x,y,w,h});
 }
 function caption(idx:string,label:string,x:number,y:number,w:number,h:number,size:number){
 const shape=xml(`<p:sp xmlns:p="${P}" xmlns:a="${A}"><p:nvSpPr><p:cNvPr id="1" name="${label}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x*12700}" y="${y*12700}"/><a:ext cx="${w*12700}" cy="${h*12700}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0" anchor="ctr"/><a:lstStyle><a:lvl1pPr><a:buNone/><a:defRPr sz="${size*100}"><a:solidFill><a:srgbClr val="062F5C"/></a:solidFill><a:latin typeface="Montserrat"/></a:defRPr></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>`).documentElement;
 slots.push({...geometry(shape),...style(shape),idx,kind:"text",label,shape});
 }
 if(id===2)caption("92","Apresentação da equipe",50,244,850,180,21);
 if(id===10){
 caption("92","Legenda esquerda",50,414,415,72,15);
 caption("93","Legenda direita",492,414,415,72,15);
 }
 if(id===16)caption("92","E-mail de contato",380,370,555,45,18);
 return {id,file,name:attr(root,"matchingName",attr(first(doc,P,"cSld"),"name","Layout "+id)),slots,decorations:[...(attr(root,"showMasterSp","1")==="0"?[]:masterDecor),...decorations(archive,doc,file)],background:"#FFFFFF"};
 }).sort((a,b)=>a.id-b.id);if(!width||!height||!layouts.length)throw Error("O template não contém layouts válidos.");return {archive,width,height,layouts};
}
export const newSlide=(layout:number):DraftSlide=>({id:crypto.randomUUID(),layout,text:{},images:{}});
export async function readImage(file:File):Promise<SlideImage>{if(!["image/jpeg","image/png"].includes(file.type))throw Error("Escolha uma imagem PNG ou JPEG.");if(file.size>8*1024*1024)throw Error("Cada imagem deve ter até 8 MB.");const src="data:"+file.type+";base64,"+base64(new Uint8Array(await file.arrayBuffer()));const image=new Image();image.src=src;await image.decode();return {file,src,width:image.naturalWidth,height:image.naturalHeight};}
export function fitImage(box:Box,image:{width:number;height:number}){const ratio=Math.min(box.w/image.width,box.h/image.height),w=Math.round(image.width*ratio),h=Math.round(image.height*ratio);return {x:Math.round(box.x+(box.w-w)/2),y:Math.round(box.y+(box.h-h)/2),w,h};}
function textShape(slot:Slot,value:string,slideDoc:Document,id:number){
 const s=slideDoc.importNode(slot.shape,true);first(s,P,"cNvPr").setAttribute("id",String(id));
 const tx=first(s,P,"txBody");if(!tx)return s;for(const p of Array.from(tx.children).filter(x=>x.namespaceURI===A&&x.localName==="p"))p.remove();
 const defaultProps=first(s,A,"lvl1pPr"),rProps=defaultProps&&first(defaultProps,A,"defRPr");
 for(const line of value.split(/\r?\n/)){const p=slideDoc.createElementNS(A,"a:p");if(defaultProps){const pp=slideDoc.createElementNS(A,"a:pPr");for(const att of Array.from(defaultProps.attributes))pp.setAttribute(att.name,att.value);for(const c of Array.from(defaultProps.children))pp.appendChild(c.cloneNode(true));p.appendChild(pp);}
 const r=slideDoc.createElementNS(A,"a:r"),rp=slideDoc.createElementNS(A,"a:rPr");if(rProps){for(const a of Array.from(rProps.attributes))rp.setAttribute(a.name,a.value);for(const c of Array.from(rProps.children))rp.appendChild(c.cloneNode(true));}r.appendChild(rp);const t=slideDoc.createElementNS(A,"a:t");t.textContent=xmlText(line);r.appendChild(t);p.appendChild(r);tx.appendChild(p);}
 return s;
}
function nativeTable(data:Grid,slot:Slot,id:number){
 const w=Math.floor(slot.w/data.rows[0].length),h=Math.floor(slot.h/data.rows.length),size=points(data)*100;
 const doc=xml(`<p:graphicFrame xmlns:p="${P}" xmlns:a="${A}"><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${data.comparison?'Quadro comparativo':'Tabela'}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${slot.x}" y="${slot.y}"/><a:ext cx="${slot.w}" cy="${slot.h}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" firstCol="${data.comparison?1:0}"/><a:tblGrid>${data.rows[0].map(()=>`<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>${data.rows.map((row,r)=>`<a:tr h="${h}">${row.map((_,c)=>{
 const s=cellStyle(data,r,c);
 return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr lang="pt-BR" sz="${size}" b="${s.bold?1:0}"><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:latin typeface="Montserrat"/></a:rPr><a:t/></a:r></a:p></a:txBody><a:tcPr marL="76200" marR="76200" marT="25400" marB="25400" anchor="ctr">${['L','R','T','B'].map(d=>`<a:ln${d} w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln${d}>`).join('')}<a:solidFill><a:srgbClr val="${s.background}"/></a:solidFill></a:tcPr></a:tc>`
 }).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
 const cells=data.rows.flat()
 all(doc,A,'t').forEach((node,i)=>{node.textContent=xmlText(cells[i])})
 return doc.documentElement
}
export async function exportPresentation(template:Template,slides:DraftSlide[]):Promise<Blob>{
 if(!slides.length||slides.length>80)throw Error("Crie entre 1 e 80 slides.");
 const z=new Map(template.archive),presentation=read(z,"ppt/presentation.xml"),relationships=read(z,"ppt/_rels/presentation.xml.rels"),types=read(z,"[Content_Types].xml"),list=first(presentation,P,"sldIdLst");
 if(slides.some(slide=>slide.cefet)){
 for(const path of ["ppt/slideMasters/slideMaster1.xml","ppt/slideLayouts/slideLayout4.xml","ppt/slideLayouts/slideLayout16.xml"]){
 if(!z.has(path))continue;
 const doc=read(z,path);
 for(const t of all(doc,A,"t"))t.textContent=(t.textContent||"").replaceAll("do UFCIRJ","do CEFET/RJ").replaceAll("UFCIRJ","CEFET/RJ");
 put(z,path,doc);
 }
 }
 // O mapa de slides do Google vale apenas para a apresentação original.
 for(const ext of all(presentation,P,"ext")){
   if(!first(ext,"http://customooxmlschemas.google.com/","slidesCustomData"))continue;
   const parent=ext.parentElement;
   ext.remove();
   if(parent?.localName==="extLst"&&!parent.childElementCount)parent.remove();
 }
 list.replaceChildren();
 for(const r of all(relationships,REL,"Relationship")){
   if(attr(r,"Type").endsWith("/slide"))r.remove();
   else if(attr(r,"Type")==="http://customschemas.google.com/relationships/presentationmetadata"){
     const file=resolve("ppt/presentation.xml",attr(r,"Target"));
     z.delete(file);
     for(const o of all(types,CT,"Override"))if(attr(o,"PartName")==="/"+file)o.remove();
     r.remove();
   }
 }
 for(const o of all(types,CT,"Override"))if(/^\/ppt\/(?:slides|notesSlides)\//.test(attr(o,"PartName")))o.remove();
 for(const key of Array.from(z.keys()))if(/^ppt\/(?:slides|notesSlides)\//.test(key))z.delete(key);
 let imageCount=0,total=0;
 for(let i=0;i<slides.length;i++){const slide=slides[i],layout=template.layouts.find(l=>l.id===slide.layout);if(!layout)throw Error("Layout inválido.");const n=i+1,relId="rIdCeleris"+n;
 const slideDoc=xml('<p:sld xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'),tree=first(slideDoc,P,"spTree");
 let rel='<Relationship Id="rId1" Type="'+R+'/slideLayout" Target="../slideLayouts/slideLayout'+layout.id+'.xml"/>';
 let shapeId=2;
 for(const slot of layout.slots){const value=slot.kind==="number"?String(n):slide.text[slot.idx]||"",image=slide.images[slot.idx];
 if(slide.grid&&slot.idx==="1"){tree.appendChild(slideDoc.importNode(nativeTable(slide.grid,slot,shapeId++),true));continue;}
 if(slot.kind!=="image"){tree.appendChild(textShape(slot,value,slideDoc,shapeId++));continue;}
 if(!image&&slot.idx==="91")continue;
 if(!image){const placeholder=slideDoc.importNode(slot.shape,true);first(placeholder,P,"cNvPr").setAttribute("id",String(shapeId++));tree.appendChild(placeholder);continue;}
 const data=new Uint8Array(await image.file.arrayBuffer());total+=data.length;if(total>48*1024*1024)throw Error("Reduza as imagens: limite total de 48 MB.");const ext=image.file.type==="image/png"?"png":"jpg",name="celerisImage"+(++imageCount)+"."+ext,rid="rIdImage"+imageCount;
 z.set("ppt/media/"+name,data);rel+='<Relationship Id="'+rid+'" Type="'+R+'/image" Target="../media/'+name+'"/>';
 const frame=layout.id===10&&slide.text[slot.idx==="2"?"92":"93"]?{...slot,h:265*12700}:slot;
 const b=fitImage(frame,image),pic=xml('<p:pic xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:nvPicPr><p:cNvPr id="'+shapeId+++'" name="'+escapeXml(image.file.name)+'"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr><p:ph type="pic" idx="'+slot.idx+'"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="'+rid+'"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="'+b.x+'" y="'+b.y+'"/><a:ext cx="'+b.w+'" cy="'+b.h+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>');if(slot.idx==="91")first(pic,P,"ph").remove();tree.appendChild(slideDoc.importNode(pic.documentElement,true));
 }
 const part="ppt/slides/slide"+n+".xml";put(z,part,slideDoc);put(z,"ppt/slides/_rels/slide"+n+".xml.rels",'<Relationships xmlns="'+REL+'">'+rel+'</Relationships>');
 const entry=presentation.createElementNS(P,"p:sldId");entry.setAttribute("id",String(255+n));entry.setAttributeNS(R,"r:id",relId);list.appendChild(entry);
 const relationship=relationships.createElementNS(REL,"Relationship");relationship.setAttribute("Id",relId);relationship.setAttribute("Type",R+"/slide");relationship.setAttribute("Target","slides/slide"+n+".xml");relationships.documentElement.appendChild(relationship);
 const override=types.createElementNS(CT,"Override");override.setAttribute("PartName","/"+part);override.setAttribute("ContentType","application/vnd.openxmlformats-officedocument.presentationml.slide+xml");types.documentElement.appendChild(override);
 }
 for(const [extension,mime] of [["png","image/png"],["jpg","image/jpeg"]])if(!all(types,CT,"Default").some(x=>attr(x,"Extension")===extension)){const d=types.createElementNS(CT,"Default");d.setAttribute("Extension",extension);d.setAttribute("ContentType",mime);types.documentElement.appendChild(d);}
 const ids=new Set(all(relationships,REL,"Relationship").map(r=>attr(r,"Id")));
 for(const el of all(presentation,"*","*")){
   const id=el.getAttributeNS(R,"id");
   if(id&&!ids.has(id))throw Error("Referência inválida no modelo da apresentação: "+id);
 }
 put(z,"ppt/presentation.xml",presentation);put(z,"ppt/_rels/presentation.xml.rels",relationships);put(z,"[Content_Types].xml",types);
 if(z.has("docProps/app.xml")){const app=read(z,"docProps/app.xml"),count=app.getElementsByTagNameNS("*","Slides")[0];if(count)count.textContent=String(slides.length);put(z,"docProps/app.xml",app);}
 return zip(z);
}
