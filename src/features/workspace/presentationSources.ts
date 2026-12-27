import {unzip} from './solmariaPresentation';

export function attachmentsOnly(prompt:string){return /não\s+(?:utilize|use|buscar|busque|usar).{0,75}(?:internet|drive|extern)|(?:obrigat[oó]ri|exclusiv|apenas|somente).{0,90}(?:anex|incorporad)|(?:fotografias|imagens).{0,70}(?:dois arquivos|anexos|exclusivamente)/i.test(prompt)}
export function outline(prompt:string){
 const items=[...prompt.matchAll(/^\s*(?:[#>*_-]+\s*)?slide\s+(\d{1,2})\s*[—–:-]\s*(\d{1,2})\s*[·.:–—-]/gim)];
 if(items.some((m,i)=>Number(m[1])!==i+1))throw Error("Confira a sequência dos títulos SLIDE 1, SLIDE 2…");
 const count=Number(prompt.match(/(?:exatamente|total de)\s+(\d{1,2})\s+slides/i)?.[1]||items.length);
 if(items.length&&items.length!==count)throw Error("A quantidade de slides difere da lista de layouts.");
 const layouts=items.map(m=>Number(m[2]));
 const required=items.map((m,i)=>{
  const block=prompt.slice(m.index,items[i+1]?.index??prompt.length).split(/\n##\s+\d/)[0]
  return /(?:utilize|inclua|com uma|priorize|finalize com|fotografia de impacto|somente imagem).{0,85}(?:foto|image)|fotografia de impacto|somente imagem/i.test(block.replace(/n[aã]o\s+(utilize|use)[^\n]*/gi,''))
 })
 const onlyAttachments=attachmentsOnly(prompt)
 return {count,layouts,required,onlyAttachments}
}

async function pdfPictures(file:File,add:(f:File)=>boolean){
 const pdf=await import('pdfjs-dist')
 const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
 pdf.GlobalWorkerOptions.workerSrc=worker.default
 const task=pdf.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,maxImageSize:16000000})
 try{
 const doc=await task.promise
 const seen=new Set<string>()
 for(let n=1;n<=doc.numPages;n++){
 const page=await doc.getPage(n)
 try{
 const ops=await page.getOperatorList()
 const text=(await page.getTextContent()).items.map(i=>'str' in i?i.str:'').join(' ').replace(/\s+/g,' ').slice(0,65)
 for(let j=0;j<ops.fnArray.length;j++){
 if(ops.fnArray[j]!==pdf.OPS.paintImageXObject)continue
 const [key,w,h]=ops.argsArray[j]
 if(w<240||h<180||seen.has(key))continue
 seen.add(key)
 const objects=key.startsWith('g_')?page.commonObjs:page.objs
 const img=await new Promise<{bitmap?:ImageBitmap;data?:Uint8Array;kind?:number}|null>(resolve=>objects.get(key,resolve))
 if(!img)continue
 const canvas=document.createElement('canvas')
 canvas.width=w;canvas.height=h
 const ctx=canvas.getContext('2d')!
 if(img.bitmap)ctx.drawImage(img.bitmap,0,0)
 else if(img.data&&(img.kind===pdf.ImageKind.RGB_24BPP||img.kind===pdf.ImageKind.RGBA_32BPP)){
 const pixels=ctx.createImageData(w,h)
 if(img.kind===pdf.ImageKind.RGBA_32BPP)pixels.data.set(img.data)
 else for(let k=0,l=0;k<img.data.length;){pixels.data[l++]=img.data[k++];pixels.data[l++]=img.data[k++];pixels.data[l++]=img.data[k++];pixels.data[l++]=255}
 ctx.putImageData(pixels,0,0)
 }else continue
 const blob=await new Promise<Blob|null>(ok=>canvas.toBlob(ok,'image/jpeg',.96))
 if(blob&&!add(new File([blob],file.name+' p. '+n+' '+text+' '+j+'.jpg',{type:blob.type})))return
 }
 }finally{page.cleanup()}
 }
 }finally{await task.destroy()}
}

export async function embedded(files:File[]){
 const extracted:File[]=[]
 let size=0
 function add(f:File){
 if(f.size>8388608)return true
 if(extracted.length>=120||size+f.size>80*1024*1024)throw Error("O acervo excedeu 120 imagens ou 80 MB. Separe os anexos.")
 size+=f.size;extracted.push(f);return true
 }
 for(const f of files){
 if(/\.pdf$/i.test(f.name))await pdfPictures(f,add)
 if(!/\.pptx$/i.test(f.name))continue
 const zip=await unzip(await f.arrayBuffer(),160*1024*1024)
 const seen=new Set<string>()
 for(const [path,data] of zip){
 const m=path.match(/^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/)
 if(!m)continue
 const doc=new DOMParser().parseFromString(new TextDecoder().decode(data),'application/xml')
 for(const el of Array.from(doc.getElementsByTagNameNS('*','Relationship'))){
 const key=(el.getAttribute('Target')||'').replace(/^\.\.\//,'ppt/').replace(/^\//,'')
 if(!/^ppt\/media\/[^/]+\.(png|jpe?g)$/i.test(key)||seen.has(key))continue
 seen.add(key)
 const raw=zip.get(key)
 if(!raw||raw.length>8388608)continue
 const image=new File([new Uint8Array(raw)],f.name+' slide '+m[1]+' '+key.slice(10),{type:/png$/i.test(key)?'image/png':'image/jpeg'})
 const bitmap=await createImageBitmap(image).catch(()=>null)
 if(bitmap&&bitmap.width>=240&&bitmap.height>=180)add(image)
 bitmap?.close()
 }
 }
 }
 return extracted
}
