import JSZip from "https://esm.sh/jszip@3.10.1?target=deno";

export const diaryId="1Dj-dV5iBSpKGK9jtaGBNK2nliiPWdtJE";
const mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const endpoint="https://www.googleapis.com/drive/v3/files/"+diaryId;
type Entry={date:string;title:string;sector:string;responsible:string;location:string;participants:string;description:string;next:string};
function validate(entry:Entry){
 for(const key of ["date","title","sector","responsible","location","participants","description","next"] as const){
  const v=entry?.[key];
  if(typeof v!=="string"||!v.trim()||v.length>({date:10,title:150,sector:120,responsible:250,location:250,participants:1500,description:14000,next:4000})[key]||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(v))throw Error("Revise os campos do registro.");
 }
 if(!/^\d{4}-\d\d-\d\d$/.test(entry.date)||!Number.isFinite(Date.parse(entry.date))||new Date(entry.date).toISOString().slice(0,10)!==entry.date)throw Error("Data inválida.");
}
const escape=(s:string)=>s.trim().replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const plain=(p:string)=>Array.from(p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g),m=>m[1]).join("").trim();
function paragraph(text:string,style="",page=false){
 return '<w:p><w:pPr>'+(style?'<w:pStyle w:val="'+style+'"/>':'')+(page?'<w:pageBreakBefore/>':'')+'</w:pPr><w:r><w:t>'+escape(text)+'</w:t></w:r></w:p>';
}
export async function insertEntry(bytes:ArrayBuffer,e:Entry){
 validate(e);
 const zip=await JSZip.loadAsync(bytes);
 const xml=await zip.file("word/document.xml")?.async("string");
 if(!xml)throw Error("Diário Word inválido.");
 const section=xml.lastIndexOf("<w:sectPr");
 const headers=Array.from(xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)).filter(m=>m[0].includes('w:val="Ttulo1"')).map(m=>{
  const label=plain(m[0]),day=label.match(/^(\d\d)\/(\d\d)\/(\d{4})/);
  if(!day)throw Error("O modelo do diário mudou. Confira as datas.");
  return {date:day[3]+"-"+day[2]+"-"+day[1],label,index:m.index!};
 });
 if(!headers.length||section<headers[headers.length-1].index||headers.some((h,i)=>i>0&&h.date<headers[i-1].date))throw Error("Confira o formato e a ordem das datas no diário.");
 const heading=e.date.split("-").reverse().join("/")+" — "+e.title.trim();
 const normalized=(s:string)=>s.replace(/\s+/g," ").trim().toLowerCase();
 if(headers.some(h=>normalized(h.label)===normalized(escape(heading))))throw Error("Já existe um registro com essa data e título.");
 const table=xml.slice(xml.lastIndexOf("<w:tbl>"),xml.lastIndexOf("</w:tbl>")+8);
 const cells=Array.from(table.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g),m=>m[0]);
 const labels=["Setor","Responsável","Local","Participantes"];
 if(cells.length!==8||labels.some((v,i)=>plain(cells[2*i])!==v))throw Error("A tabela do diário mudou. Confira o arquivo antes de salvar.");
 const values=[e.sector,e.responsible,e.location,e.participants];
 const grid=table.match(/<w:tblPr>[\s\S]*?<\/w:tblGrid>/)?.[0];
 if(!grid)throw Error("Estrutura da tabela não reconhecida.");
 const rows=labels.map((label,i)=>'<w:tr>'+[label,values[i]].map((value,j)=>{
  const props=cells[2*i+j].match(/<w:tcPr>[\s\S]*?<\/w:tcPr>/)?.[0]||"";
  return '<w:tc>'+props+'<w:p><w:r>'+(j?'':'<w:rPr><w:b/></w:rPr>')+'<w:t>'+escape(value)+'</w:t></w:r></w:p></w:tc>';
 }).join("")+'</w:tr>').join("");
 const lines=(v:string,style="")=>v.split(/\r?\n/).filter(x=>x.trim()).map(x=>paragraph(x,style)).join("");
 const block=paragraph(heading,"Ttulo1",true)+"<w:tbl>"+grid+rows+"</w:tbl>"+paragraph("O que foi realizado","Ttulo2")+lines(e.description)+paragraph("Próximos passos","Ttulo2")+lines(e.next.replace(/^\s*[-•]\s+/gm,""),"Commarcadores")+paragraph("");
 const at=headers.find(h=>h.date>e.date)?.index??section;
 zip.file("word/document.xml",xml.slice(0,at)+block+xml.slice(at));
 return zip.generateAsync({type:"uint8array",compression:"DEFLATE"});
}

export async function diaryAction(body:Record<string,unknown>,call:(url:string,init?:RequestInit)=>Promise<Response>){
 const meta=async()=>{
  const r=await call(endpoint+"?supportsAllDrives=true&fields=id,name,mimeType,trashed,version,size,capabilities(canEdit)");
  const f=await r.json();
  if(!f.version||f.trashed||f.mimeType!==mime||!f.capabilities?.canEdit||Number(f.size)>20*1024*1024)throw Error("Confira o acesso de edição e o formato do diário no Drive.");
  return {version:f.version,name:f.name,etag:r.headers.get("etag")};
 };
 const current=await meta();
 if(body.action==="diary_status")return {version:current.version,name:current.name};
 if(body.action!=="diary_append"||body.confirm!==true||body.version!==current.version)throw Error("O diário mudou. Atualize a prévia antes de salvar.");
 const bytes=await (await call(endpoint+"?alt=media&supportsAllDrives=true")).arrayBuffer();
 const output=await insertEntry(bytes,body.entry as Entry);
 const latest=await meta();
 if(latest.version!==current.version)throw Error("Outra pessoa atualizou o diário. Revise antes de confirmar de novo.");
 const result=await call("https://www.googleapis.com/upload/drive/v3/files/"+diaryId+"?uploadType=media&supportsAllDrives=true&fields=id,version",{
 method:"PATCH",headers:{"Content-Type":mime,...(latest.etag?{"If-Match":latest.etag}:{})},body:new Uint8Array(output)
 });
 const file=await result.json();
 if(file.id!==diaryId||!file.version)throw Error("Confira o diário antes de repetir. O Drive não confirmou a atualização.");
 return {saved:true,version:file.version};
}
