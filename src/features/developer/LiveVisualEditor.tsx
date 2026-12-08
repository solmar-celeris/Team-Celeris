import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlignLeft, Image, Layout, Minus, Plus, Save, Send, Trash2, Type, X, Link2, Paperclip, FolderPlus, Monitor, Smartphone, ArrowUp, ArrowDown, Code, Eye, Layers, Undo2, Redo2, Settings, GripVertical, Play, RefreshCw } from 'lucide-react';
import './live-visual-editor.css';

type Device='desktop'|'mobile';
type StyleMap=Record<string,string>;
type TabItem={id:string;label:string;content:string;filePath?:string;fileName?:string;fileUrl?:string};
type Step={id:string;type:'message'|'navigate'|'link';value:string};
type WidgetType='heading'|'text'|'button'|'image'|'divider'|'container'|'file'|'tabs'|'flow'|'code'|'page';
type VisualItem={id:string;kind:'widget';page:string;type:WidgetType;content:string;url?:string;href?:string;target?:'_self'|'_blank';filePath?:string;fileName?:string;tabs?:TabItem[];steps?:Step[];action?:'link'|'navigate'|'message';destination?:string;html?:string;css?:string;js?:string;styles?:StyleMap;desktop?:StyleMap;mobile?:StyleMap;color?:string;backgroundColor?:string;fontSize?:string};
type SelectorRule={selector:string;page?:string;text?:string;href?:string;target?:'_self'|'_blank';styles?:StyleMap;desktop?:StyleMap;mobile?:StyleMap;color?:string;backgroundColor?:string;fontSize?:string};
type StoredItem=VisualItem|SelectorRule;
export type EditorPage={id:string;label:string};
const builtInPages:EditorPage[]=[{id:'home',label:'Início'},{id:'activities',label:'Atividades'},{id:'agenda',label:'Calendário'},{id:'availability',label:'Disponibilidades'},{id:'files',label:'Arquivos'},{id:'conversations',label:'Comunicados'},{id:'manual',label:'Normas'},{id:'solmaria',label:'SolMar.IA'},{id:'chat',label:'Chat'},{id:'meetings',label:'Reuniões'}];
const actions=builtInPages;
const labels:Record<WidgetType,string>={heading:'Título',text:'Texto',button:'Botão',image:'Imagem',divider:'Divisor',container:'Contêiner',file:'Arquivo',tabs:'Guias / abas',flow:'Fluxo',code:'Código HTML/CSS/JS',page:'Página'};
const styleFields=[
 {key:'color',label:'Cor do texto',hint:'#183047',color:true},{key:'backgroundColor',label:'Fundo',hint:'#ffffff',color:true},{key:'borderColor',label:'Cor da borda',hint:'#ccd8e2',color:true},
 {key:'fontSize',label:'Fonte',hint:'18px'},{key:'fontWeight',label:'Peso da fonte',hint:'600'},{key:'textAlign',label:'Alinhamento do texto',hint:'center'},
 {key:'width',label:'Largura',hint:'100%'},{key:'maxWidth',label:'Largura máxima',hint:'400px'},{key:'height',label:'Altura',hint:'auto'},{key:'minHeight',label:'Altura mínima',hint:'60px'},
 {key:'padding',label:'Espaço interno',hint:'12px 16px'},{key:'margin',label:'Margem',hint:'8px 0'},{key:'gap',label:'Espaço entre itens',hint:'12px'},{key:'borderRadius',label:'Arredondamento',hint:'12px'},{key:'borderWidth',label:'Espessura da borda',hint:'1px'},{key:'borderStyle',label:'Estilo da borda',hint:'solid'},
 {key:'order',label:'Ordem em flex/grid',hint:'0'},{key:'translate',label:'Deslocamento X Y',hint:'10px 0px'},{key:'justifyContent',label:'Distribuição',hint:'center'},{key:'alignItems',label:'Alinhar itens',hint:'center'},{key:'flexDirection',label:'Direção',hint:'row'},{key:'display',label:'Exibição',hint:'flex / none'},{key:'opacity',label:'Opacidade',hint:'0.8'}
] as const;
const kebab=(key:string)=>key.replace(/[A-Z]/g,x=>'-'+x.toLowerCase());
const allowedStyles=new Set<string>(styleFields.map(f=>f.key));
function safeStyle(key:string,value:unknown):value is string {
 return allowedStyles.has(key)&&typeof value==='string'&&value.length<=100&&!/[;{}<>\\]/.test(value)&&!/(?:url\s*\(|expression\s*\(|@import)/i.test(value)&&CSS.supports(kebab(key),value);
}
function stylesFor(item:StoredItem,device:Device):StyleMap{
 const legacy={color:item.color||'',backgroundColor:item.backgroundColor||'',fontSize:item.fontSize||''};
 return Object.fromEntries(Object.entries({...legacy,...item.styles,...item[device]}).filter(([k,v])=>safeStyle(k,v)));
}
function isWidget(item:StoredItem):item is VisualItem{return 'kind' in item&&item.kind==='widget';}
function getPages(items:StoredItem[]):EditorPage[]{return items.filter((i):i is VisualItem=>isWidget(i)&&i.type==='page').map(i=>({id:i.page,label:i.content||'Nova página'}));}
function safeUrl(value:string|undefined,local=true):string{
 if(!value)return '';
 try{const u=new URL(value,window.location.origin);return !u.username&&!u.password&&(u.protocol==='https:'||(local&&u.origin===window.location.origin))?u.href:'';}catch{return '';}
}
function eligibleDesktop(){return window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches&&!/Android|iPhone|iPad|iPod|Mobile|Median|GoNative/i.test(navigator.userAgent)&&!(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);}
export function useDesktopEditor(){const [allowed,setAllowed]=useState(()=>eligibleDesktop());useEffect(()=>{const m=window.matchMedia('(min-width: 1024px) and (pointer: fine)');const update=()=>setAllowed(eligibleDesktop());m.addEventListener('change',update);window.addEventListener('resize',update);return()=>{m.removeEventListener('change',update);window.removeEventListener('resize',update);};},[]);return allowed;}

function selectorOf(el:HTMLElement,root:HTMLElement){
 if(el===root)return '.workspace-screen';
 if(el.id){const selector='#'+CSS.escape(el.id);if(root.querySelectorAll(selector).length===1)return selector;}
 const nav=el.closest('.workspace-desktop-nav,.workspace-bottom-nav');
 const button=el.closest('button[aria-label]');
 if(nav&&button===el){const key=nav.classList.contains('workspace-desktop-nav')?'.workspace-desktop-nav':'.workspace-bottom-nav';const selector=key+' button[aria-label="'+CSS.escape(el.getAttribute('aria-label')||'')+'"]';if(root.querySelectorAll(selector).length===1)return selector;}
 const parts:string[]=[];let node:HTMLElement|null=el;
 while(node&&node!==root){const parent:HTMLElement|null=node.parentElement;if(!parent)break;const siblings=Array.from(parent.children).filter(x=>x.tagName===node!.tagName);parts.unshift(node.tagName.toLowerCase()+':nth-of-type('+(siblings.indexOf(node)+1)+')');node=parent;}
 return ':scope > '+parts.join(' > ');
}
function findElement(root:HTMLElement,selector:string):HTMLElement|null{
 if(selector==='.workspace-screen')return root;
 if(!selector||selector.length>1200||/[,{};]|::|:has\(/.test(selector))return null;
 try{const el=root.querySelector(selector);return el instanceof HTMLElement&&!el.closest('.tc-builder-canvas,.tc-visual-editor,input[type=password]')?el:null;}catch{return null;}
}
function applyRules(root:HTMLElement,items:StoredItem[],page:string,device:Device){
 const undo:(()=>void)[]=[];
 for(const item of items){
  if(isWidget(item)||(item.page&&item.page!==page))continue;
  const el=findElement(root,item.selector);if(!el)continue;
  for(const [key,value] of Object.entries(stylesFor(item,device))){
   const prop=kebab(key),previous=el.style.getPropertyValue(prop),priority=el.style.getPropertyPriority(prop);
   el.style.setProperty(prop,value,'important');
   undo.push(()=>{if(el.style.getPropertyValue(prop)===value){if(previous)el.style.setProperty(prop,previous,priority);else el.style.removeProperty(prop);}});
  }
  if(typeof item.text==='string'&&el.childNodes.length<=1&&el.children.length===0&&!el.matches('input,textarea,select,script,style')){
   const old=el.textContent;el.textContent=item.text;
   undo.push(()=>{if(el.textContent===item.text)el.textContent=old;});
  }
  if(el instanceof HTMLAnchorElement&&safeUrl(item.href)){
   const old=el.getAttribute('href'),previousTarget=el.getAttribute('target'),href=safeUrl(item.href);
   el.setAttribute('href',href);el.target=item.target||'_self';
   undo.push(()=>{if(el.getAttribute('href')===href){if(old===null)el.removeAttribute('href');else el.setAttribute('href',old);if(previousTarget===null)el.removeAttribute('target');else el.setAttribute('target',previousTarget);}});
  }
 }
 return()=>{for(const restore of undo.reverse())restore();};
}
function colorHex(value:string|undefined){if(value&&/^#[\da-f]{6}$/i.test(value))return value;const rgb=value?.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);return rgb?'#'+rgb.slice(1,4).map(n=>Number(n).toString(16).padStart(2,'0')).join(''):'#183047';}
function CodeFrame({item,style}:{item:VisualItem;style?:CSSProperties}){
 const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
 const source='<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:14px system-ui;margin:12px}'+(item.css||'').replace(/<\/style/gi,'<\\/style')+'</style></head><body>'+(item.html||'<h2>Novo componente</h2>')+'<script>'+(item.js||'').replace(/<\/script/gi,'<\\/script')+'</script></body></html>';
 return <iframe className="tc-code-frame" style={style} title="Prévia isolada do componente" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={source}/>;
}
function FlowView({steps,onNavigate}:{steps:Step[];onNavigate:(id:string)=>void}){
 const [index,setIndex]=useState(0);const [feedback,setFeedback]=useState('');const step=steps[index];
 function next(){if(!step)return;if(step.type==='navigate'){onNavigate(step.value);}else if(step.type==='link'){const url=safeUrl(step.value);if(url)window.open(url,'_blank','noopener,noreferrer');else{setFeedback('Link inválido.');return;}}else setFeedback(step.value);setIndex(i=>i+1);}
 return <div className="tc-flow-view"><ol>{steps.map((s,i)=><li key={s.id} className={i===index?'is-current':i<index?'is-complete':''}>{s.type==='navigate'?'Abrir '+(actions.find(a=>a.id===s.value)?.label||'página'):s.type==='link'?'Abrir link':s.value||'Exibir mensagem'}</li>)}</ol>{feedback&&<p role="status">{feedback}</p>}<button type="button" onClick={next} disabled={!step}>{step?'Executar etapa '+(index+1):'Fluxo concluído'}</button>{!step&&<button type="button" onClick={()=>{setIndex(0);setFeedback('');}}>Reiniciar</button>}</div>;
}
function WidgetView({item,device,editing,onNavigate}:{item:VisualItem;device:Device;editing:boolean;onNavigate:(id:string)=>void}){
 const [activeTab,setActiveTab]=useState(0);const [notice,setNotice]=useState('');
 const style=stylesFor(item,device) as CSSProperties;
 const content=item.content||'Novo elemento';const tab=item.tabs?.[Math.min(activeTab,Math.max(0,(item.tabs?.length||1)-1))];
 const href=safeUrl(item.href),url=safeUrl(item.url);
 const act=()=>{if(editing)return;if(item.action==='navigate')onNavigate(item.destination||'home');else if(item.action==='message')setNotice(item.destination||'');else if(href){if(item.target==='_blank')window.open(href,'_blank','noopener,noreferrer');else window.location.assign(href);}};
 return <div data-tc-widget={item.id} className={'tc-builder-widget tc-builder-'+item.type} style={style}>
 {item.type==='heading'?<h2 style={{fontSize:item.styles?.fontSize||item.fontSize?'inherit':undefined}}>{content}</h2>:item.type==='text'?<p>{content}</p>:item.type==='button'?<><button type="button" className="tc-builder-action" style={{color:style.color,backgroundColor:style.backgroundColor,fontSize:style.fontSize,borderRadius:style.borderRadius}} onClick={act}>{content}</button>{notice&&<p role="status">{notice}</p>}</>:item.type==='image'?(url?<img src={url} alt={content}/>:<span className="tc-builder-image-placeholder"><Image size={20}/> Adicione uma imagem</span>):item.type==='divider'?<hr/>:item.type==='file'?(url?<a href={url} target="_blank" rel="noreferrer"><Paperclip size={16}/>{content}</a>:<span><Paperclip size={18}/> Anexe um arquivo</span>):item.type==='tabs'?<div className="tc-builder-tabs"><nav>{(item.tabs||[]).map((t,i)=><button type="button" key={t.id} className={activeTab===i?'active':''} onClick={()=>setActiveTab(i)}>{t.label}</button>)}</nav><div className="tc-builder-tab-content">{tab?.content}{tab?.fileUrl&&safeUrl(tab.fileUrl)&&<a href={safeUrl(tab.fileUrl)} target="_blank" rel="noreferrer"><Paperclip size={15}/>{tab.fileName||'Abrir anexo'}</a>}</div></div>:item.type==='flow'?<><strong>{content}</strong><FlowView steps={item.steps||[]} onNavigate={onNavigate}/></>:item.type==='code'?<><strong>{content}</strong>{editing?<div className="tc-code-placeholder">Componente HTML/CSS/JS · selecione para executar a prévia</div>:<CodeFrame item={item}/>}</>:<div className="tc-builder-container-inner"><Layout size={18}/><strong>{content}</strong></div>}
 </div>;
}
function normalizeItems(value:unknown,page?:string):StoredItem[]{
 if(!Array.isArray(value)||value.length>500)throw Error('Use uma lista JSON de até 500 elementos.');
 const ids=new Set<string>();
 return value.map((raw:unknown)=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Elemento inválido.');
  const item=raw as StoredItem;
  if(isWidget(item)){
   if(typeof item.id!=='string'||!item.id||ids.has(item.id)||typeof item.page!=='string'||!Object.hasOwn(labels,item.type)||typeof item.content!=='string'||item.content.length>20000)throw Error('Componente inválido ou ID duplicado.');
   ids.add(item.id);if(page&&item.page!==page)throw Error('O código deve pertencer à página selecionada.');
   if(item.type==='page'&&!/^custom-[a-z0-9-]+$/.test(item.page))throw Error('Identificador de página inválido.');
   for(const field of ['html','css','js'] as const)if(item[field]!==undefined&&(typeof item[field]!=='string'||item[field]!.length>30000))throw Error('Código excede 30 mil caracteres por campo.');
   if(item.tabs&&(!Array.isArray(item.tabs)||item.tabs.length>30||item.tabs.some(t=>!t||typeof t.id!=='string'||typeof t.label!=='string'||typeof t.content!=='string')))throw Error('Guias inválidas.');
   if(item.steps&&(!Array.isArray(item.steps)||item.steps.length>30||item.steps.some(s=>!s||typeof s.id!=='string'||!['message','navigate','link'].includes(s.type)||typeof s.value!=='string')))throw Error('Etapas inválidas.');
  }else if(typeof item.selector!=='string'||!item.selector||item.selector.length>1200||/[,{};]|::|:has\(/.test(item.selector)||(page&&item.page!==page))throw Error('Seletor inválido ou de outra página.');
  for(const key of ['styles','desktop','mobile'] as const)if(item[key]!==undefined){const data=item[key];if(!data||typeof data!=='object'||Array.isArray(data)||Object.entries(data).some(([k,v])=>!safeStyle(k,v)))throw Error('Propriedade CSS não suportada.');}
  return item;
 });
}
const emptyPreview='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\' https: http:; img-src https: http: data: blob:; font-src https: http: data:; script-src \'none\'; frame-src \'none\'; form-action \'none\'; object-src \'none\'"></head><body></body></html>';

function Preview({root,page,device,revision,selectedId,selectedSelector,onSelectWidget,onSelectElement,selection}:{root:HTMLElement|null;page:string;device:Device;revision:StoredItem[];selectedId:string|null;selectedSelector:string|null;onSelectWidget:(id:string)=>void;onSelectElement:(el:HTMLElement)=>void;selection:boolean}){
 const frame=useRef<HTMLIFrameElement>(null),stage=useRef<HTMLDivElement>(null);
 const [stageWidth,setStageWidth]=useState(900);const [loaded,setLoaded]=useState(0);
 const callbacks=useRef({onSelectWidget,onSelectElement,selection});callbacks.current={onSelectWidget,onSelectElement,selection};
 const size=device==='mobile'?390:1366,height=device==='mobile'?844:900;
 const scale=Math.min(1,Math.max(.18,(stageWidth-28)/size));
 useEffect(()=>{if(!stage.current)return;const observer=new ResizeObserver(entries=>setStageWidth(entries[0].contentRect.width));observer.observe(stage.current);return()=>observer.disconnect();},[]);
 useEffect(()=>{
  const doc=frame.current?.contentDocument;if(!doc||!root||!loaded)return;
  let lookup=new WeakMap<Element,Element>();let timeout:ReturnType<typeof setTimeout>|undefined;
  function sync(){
   if(!doc||!root)return;
   const scroll=doc.querySelector('.workspace-main')?.scrollTop||0;
   doc.documentElement.dataset.theme=document.documentElement.dataset.theme||'light';
   const base=doc.createElement('base');base.href=window.location.origin+'/';
   const css=Array.from(document.head.querySelectorAll('link[rel=stylesheet],style')).map(n=>{const copy=doc.importNode(n,true) as HTMLElement;if(n instanceof HTMLLinkElement)copy.setAttribute('href',n.href);return copy;});
   const custom=doc.createElement('style');custom.textContent='html,body{margin:0!important;width:100%;height:100%;overflow:hidden}body{display:block!important}body>.workspace-screen{width:100%!important;min-height:100dvh!important} [data-tc-selected]{outline:3px solid #12a1e8!important;outline-offset:1px!important} .tc-preview-placeholder{display:grid;min-height:100px;place-items:center;border:1px dashed #a3b6ca;color:#65788b;background:#f6f8fb}';
   if(!doc.head.querySelector('[data-tc-preview-style]')){custom.setAttribute('data-tc-preview-style','true');doc.head.querySelectorAll('base,style,link').forEach(n=>n.remove());doc.head.append(base,...css,custom);}
   const clone=doc.importNode(root,true) as HTMLElement;
   const originals=[root,...Array.from(root.querySelectorAll('*'))],copies=[clone,...Array.from(clone.querySelectorAll('*'))];
   lookup=new WeakMap();for(let i=0;i<copies.length;i++)lookup.set(copies[i],originals[i]);
   clone.querySelectorAll('script,object,embed,style,link,meta,base,.tc-visual-editor,.workspace-help-panel').forEach(n=>n.remove());
   clone.querySelectorAll('iframe,video,audio').forEach(n=>{const p=doc.createElement('div');p.className='tc-preview-placeholder';p.textContent='Componente multimídia · prévia visual';n.replaceWith(p);});
   for(const el of [clone,...Array.from(clone.querySelectorAll('*'))])for(const attr of Array.from(el.attributes))if(/^on/i.test(attr.name)||attr.name==='srcdoc'||attr.name==='autoplay')el.removeAttribute(attr.name);
   clone.querySelectorAll('input[type=password]').forEach(el=>{el.removeAttribute('value');(el as HTMLInputElement).value='';});
   const target=selectedId?Array.from(clone.querySelectorAll('[data-tc-widget]')).find(el=>el.getAttribute('data-tc-widget')===selectedId):selectedSelector?Array.from(copies).find(el=>lookup.get(el)===findElement(root,selectedSelector)):null;
   target?.setAttribute('data-tc-selected','true');
   doc.body.replaceChildren(clone);const main=doc.querySelector('.workspace-main');if(main)main.scrollTop=scroll;
  }
  function click(e:MouseEvent){e.preventDefault();e.stopPropagation();if(!callbacks.current.selection)return;const target=e.target as Element|null;if(!target?.closest)return;const widget=target.closest('[data-tc-widget]');if(widget){callbacks.current.onSelectWidget(widget.getAttribute('data-tc-widget')||'');return;}const chosen=target.closest('button,a,[role=button]')||target;let original=lookup.get(chosen);if(!(original instanceof HTMLElement)&&original?.parentElement)original=original.parentElement;if(original instanceof HTMLElement&&root?.contains(original))callbacks.current.onSelectElement(original);}
  function submit(e:Event){e.preventDefault();}
  sync();doc.addEventListener('click',click,true);doc.addEventListener('submit',submit,true);
  const observer=new MutationObserver(()=>{clearTimeout(timeout);timeout=setTimeout(sync,180);});
  observer.observe(root,{childList:true,subtree:true});
  return()=>{observer.disconnect();clearTimeout(timeout);doc.removeEventListener('click',click,true);doc.removeEventListener('submit',submit,true);};
 },[root,page,device,revision,selectedId,selectedSelector,loaded]);
 return <div className="tc-studio-stage" ref={stage}><div className="tc-stage-caption">{device==='desktop'?'Desktop':'Mobile'} · {size} × {height}px · {Math.round(scale*100)}%</div><div className="tc-preview-viewport" style={{width:size*scale,height:height*scale}}><iframe ref={frame} title="Prévia visual do workspace" className="tc-site-preview" sandbox="allow-same-origin" srcDoc={emptyPreview} onLoad={()=>setLoaded(n=>n+1)} style={{width:size,height,transform:'scale('+scale+')'}}/></div><small>Prévia visual do site real, com os estilos responsivos do navegador. Ações reais ficam bloqueadas durante a seleção.</small></div>;
}

type Props={client:SupabaseClient;userId:string;isDeveloper:boolean;open:boolean;onClose:()=>void;page:string;onNavigate:(id:string)=>void;onPagesChange:(pages:EditorPage[])=>void};
export default function LiveVisualEditor({client,userId,isDeveloper,open,onClose,page,onNavigate,onPagesChange}:Props){
 const [items,setItems]=useState<StoredItem[]>([]),[published,setPublished]=useState<StoredItem[]>([]);
 const [past,setPast]=useState<StoredItem[][]>([]),[future,setFuture]=useState<StoredItem[][]>([]);
 const [selectedId,setSelectedId]=useState<string|null>(null),[selectedSelector,setSelectedSelector]=useState<string|null>(null);
 const [mount,setMount]=useState<HTMLElement|null>(null),[root,setRoot]=useState<HTMLElement|null>(null);
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[dirty,setDirty]=useState(false);
 const [device,setDevice]=useState<Device>('desktop'),[scope,setScope]=useState<'styles'|Device>('styles'),[runtimeDevice,setRuntimeDevice]=useState<Device>(()=>window.matchMedia('(max-width:900px)').matches?'mobile':'desktop');
 const [mode,setMode]=useState<'design'|'layers'|'code'>('design'),[selection,setSelection]=useState(true),[json,setJson]=useState(''),[jsonError,setJsonError]=useState('');
 const [showCodePreview,setShowCodePreview]=useState(true);
 const [uploadTabId,setUploadTabId]=useState<string|undefined>();const fileInputRef=useRef<HTMLInputElement>(null);
 const desktopAvailable=useDesktopEditor();const editing=open&&isDeveloper&&desktopAvailable;
 const currentItems=editing?items:published;
 const pages=useMemo(()=>getPages(items),[items]);
 const widgets=useMemo(()=>currentItems.filter((x):x is VisualItem=>isWidget(x)&&x.page===page&&x.type!=='page'),[currentItems,page]);
 const selectedWidget=items.find((x):x is VisualItem=>isWidget(x)&&x.id===selectedId)||null;
 const selectedRule=items.find((x):x is SelectorRule=>!isWidget(x)&&x.selector===selectedSelector&&x.page===page)||items.find((x):x is SelectorRule=>!isWidget(x)&&x.selector===selectedSelector&&!x.page)||null;
 const selectedElement=selectedSelector&&root?findElement(root,selectedSelector):null;
 const selected=selectedWidget||selectedRule;
 const actualDevice=editing?device:runtimeDevice;
 const pageItems=items.filter(x=>isWidget(x)?x.page===page:x.page===page);
 const onCloseRef=useRef(onClose);onCloseRef.current=onClose;
 const exitRef=useRef<()=>void>(()=>{});

 async function resolveAssets(source:StoredItem[]):Promise<StoredItem[]>{
  return Promise.all(source.map(async entry=>{if(!isWidget(entry))return entry;let next={...entry};if(next.filePath){const {data}=await client.storage.from('developer-assets').createSignedUrl(next.filePath,3600);next.url=data?.signedUrl||'';}if(next.tabs)next.tabs=await Promise.all(next.tabs.map(async tab=>{if(!tab.filePath)return tab;const {data}=await client.storage.from('developer-assets').createSignedUrl(tab.filePath,3600);return {...tab,fileUrl:data?.signedUrl||''};}));return next;}));
 }
 useEffect(()=>{const media=window.matchMedia('(max-width:900px)');const change=()=>setRuntimeDevice(media.matches?'mobile':'desktop');media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
 useEffect(()=>{let alive=true;void (async()=>{const {data,error}=await client.from('developer_ui_config').select(isDeveloper?'draft_rules,published_rules':'published_rules').eq('id',1).maybeSingle();if(!alive)return;if(error){setMessage('Não foi possível carregar o editor: '+error.message);return;}try{const row=data as {draft_rules?:unknown;published_rules?:unknown}|null;const live=await resolveAssets(normalizeItems(row?.published_rules||[]));const draft=isDeveloper?await resolveAssets(normalizeItems(row?.draft_rules||[])):live;if(alive){setItems(draft);setPublished(live);setReady(true);}}catch(e){if(alive)setMessage(e instanceof Error?e.message:'Configuração inválida.');}})();return()=>{alive=false;};},[client,isDeveloper]);
 useEffect(()=>{onPagesChange(getPages(published));},[published,onPagesChange]);
 useEffect(()=>{setRoot(document.querySelector<HTMLElement>('.workspace-screen'));setMount(document.getElementById(page==='chat'?'tc-builder-chat':page==='meetings'?'tc-builder-meetings':'tc-builder-mount'));setSelectedId(null);setSelectedSelector(null);setJsonError('');},[page]);
 useEffect(()=>{if(!root)return;let restore=()=>{};let frame=0;const observer=new MutationObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(run);});function run(){if(!root)return;observer.disconnect();restore();restore=applyRules(root,currentItems,page,actualDevice);observer.observe(root,{childList:true,subtree:true});}run();return()=>{observer.disconnect();cancelAnimationFrame(frame);restore();};},[root,currentItems,page,actualDevice]);
 useEffect(()=>{if(open&&(!isDeveloper||!desktopAvailable))onCloseRef.current();},[open,isDeveloper,desktopAvailable]);
 useEffect(()=>{if(!editing)return;const handler=(e:KeyboardEvent)=>{if(e.key==='Escape')exitRef.current();};window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler);},[editing]);
 useEffect(()=>{if(mode==='code')setJson(JSON.stringify(pageItems,null,2));},[mode,page,items]);
 function change(next:StoredItem[]){setPast(p=>[...p.slice(-39),items]);setFuture([]);setItems(next);setDirty(true);}
 function undo(){const previous=past.at(-1);if(!previous)return;setFuture(f=>[items,...f]);setPast(p=>p.slice(0,-1));setItems(previous);setDirty(true);}
 function redo(){const next=future[0];if(!next)return;setPast(p=>[...p,items]);setFuture(f=>f.slice(1));setItems(next);setDirty(true);}
 function selectWidget(id:string){setSelectedId(id);setSelectedSelector(null);setMode('design');setShowCodePreview(true);}
 function selectElement(el:HTMLElement){if(!root)return;const selector=selectorOf(el,root);if(!findElement(root,selector))return;setSelectedSelector(selector);setSelectedId(null);setMode('design');}
 function add(type:WidgetType){const id=crypto.randomUUID();const item:VisualItem={id,kind:'widget',page,type,content:type==='heading'?'Novo título':type==='button'?'Clique aqui':type==='tabs'?'':type==='divider'?'':type==='flow'?'Novo fluxo':type==='code'?'Componente personalizado':type==='image'?'Imagem':type==='file'?'Arquivo para download':'Escreva seu conteúdo',...(type==='tabs'?{tabs:[{id:crypto.randomUUID(),label:'Guia 1',content:'Conteúdo'}]}:type==='flow'?{steps:[{id:crypto.randomUUID(),type:'message',value:'Primeira etapa'}]}:type==='code'?{html:'<h2>Meu componente</h2><button id="demo">Testar</button><p id="resultado"></p>',css:'button { padding: 10px; border-radius: 6px; }',js:'document.getElementById("demo").onclick = () => { document.getElementById("resultado").textContent = "Funcionou!"; };'}:type==='button'?{action:'navigate',destination:'home'}:{})};change([...items,item]);selectWidget(id);}
 function updateWidget(patch:Partial<VisualItem>){if(!selectedWidget)return;change(items.map(x=>isWidget(x)&&x.id===selectedWidget.id?{...x,...patch}:x));}
 function updateRule(patch:Partial<SelectorRule>){if(!selectedSelector)return;const next={...selectedRule,selector:selectedSelector,page,...patch};change([...items.filter(x=>isWidget(x)||x.selector!==selectedSelector||x.page!==page),next]);}
 function updateStyle(key:string,value:string){if(!selected&&!selectedSelector)return;const next={...(selected?.[scope]||{})};if(value.trim())next[key]=value.trim();else delete next[key];const legacy=scope==='styles'&&['color','backgroundColor','fontSize'].includes(key)?{[key]:undefined}:{};if(selectedWidget)updateWidget({...legacy,[scope]:next});else updateRule({...legacy,[scope]:next});}
 function move(id:string,offset:number){const current=items.findIndex(x=>isWidget(x)&&x.id===id);const ordered=items.map((x,i)=>isWidget(x)&&x.page===page&&x.type!=='page'?i:-1).filter(i=>i>=0);const target=ordered[ordered.indexOf(current)+offset];if(current<0||target===undefined)return;const next=items.slice();[next[current],next[target]]=[next[target],next[current]];change(next);}
 function reorder(from:string,to:string){const a=items.findIndex(x=>isWidget(x)&&x.id===from&&x.page===page),b=items.findIndex(x=>isWidget(x)&&x.id===to&&x.page===page);if(a<0||b<0||a===b)return;const next=items.slice(),[item]=next.splice(a,1);next.splice(b,0,item);change(next);}
 function removeSelected(){if(selectedWidget)change(items.filter(x=>!isWidget(x)||x.id!==selectedWidget.id));else if(selectedSelector)change(items.filter(x=>isWidget(x)||x.selector!==selectedSelector||(x.page&&x.page!==page)));setSelectedId(null);setSelectedSelector(null);}
 function createPage(){const title=window.prompt('Nome da nova aba');if(!title?.trim())return;const id='custom-'+crypto.randomUUID();change([...items,{id:crypto.randomUUID(),kind:'widget',type:'page',page:id,content:title.trim().slice(0,80)}]);onNavigate(id);}
 function renamePage(){const entry=items.find((x):x is VisualItem=>isWidget(x)&&x.type==='page'&&x.page===page);if(!entry)return;const title=window.prompt('Nome da aba',entry.content);if(title?.trim())change(items.map(x=>isWidget(x)&&x.id===entry.id?{...x,content:title.trim().slice(0,80)}:x));}
 function deletePage(){if(!page.startsWith('custom-')||!window.confirm('Excluir a aba e todos os seus componentes do rascunho?'))return;change(items.filter(x=>x.page!==page));onNavigate('home');}
 function applyJson(){try{const parsed=normalizeItems(JSON.parse(json),page);if(page.startsWith('custom-')&&parsed.filter(x=>isWidget(x)&&x.type==='page').length!==1)throw Error('Mantenha a definição da página personalizada.');change([...items.filter(x=>x.page!==page),...parsed]);setJsonError('');setMessage('Código aplicado ao rascunho.');}catch(e){setJsonError(e instanceof Error?e.message:'JSON inválido.');}}
 async function upload(file:File,tabId?:string){if(!selectedWidget||!editing)return;if(file.size>20*1024*1024){setMessage('O arquivo excede 20 MB.');return;}if(selectedWidget.type==='image'&&!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type)){setMessage('Selecione PNG, JPEG, WEBP, GIF ou AVIF.');return;}const id=selectedWidget.id;const safe=file.name.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g,'_').slice(-100);const path=userId+'/'+crypto.randomUUID()+'-'+safe;setBusy(true);try{const {error}=await client.storage.from('developer-assets').upload(path,file,{upsert:false,contentType:file.type||'application/octet-stream'});if(error)throw error;const {data}=await client.storage.from('developer-assets').createSignedUrl(path,3600);if(!data?.signedUrl)throw Error('Não foi possível gerar o link.');change(items.map(x=>isWidget(x)&&x.id===id?tabId?{...x,tabs:(x.tabs||[]).map(t=>t.id===tabId?{...t,filePath:path,fileName:file.name,fileUrl:data.signedUrl}:t)}:{...x,filePath:path,fileName:file.name,url:data.signedUrl,content:file.name}:x));setMessage('Arquivo anexado ao rascunho.');}catch(e){setMessage('Falha ao enviar: '+(e instanceof Error?e.message:String(e)));}finally{setBusy(false);}}
 function chooseFile(tabId?:string){setUploadTabId(tabId);fileInputRef.current?.click();}
 async function save(publish:boolean){if(!editing||busy||!ready)return;try{normalizeItems(items);}catch(e){setMessage(e instanceof Error?e.message:'Configuração inválida.');return;}if(publish&&!window.confirm('Publicar este rascunho para toda a equipe, nas versões desktop e mobile?'))return;setBusy(true);setMessage('');try{const stripped=items.map(x=>isWidget(x)?{...x,...(x.filePath?{url:undefined}:{}),tabs:x.tabs?.map(t=>t.filePath?{...t,fileUrl:undefined}:t)}:x);const now=new Date().toISOString();const {error}=await client.from('developer_ui_config').upsert({id:1,draft_rules:stripped,updated_by:userId,updated_at:now,...(publish?{published_rules:stripped,published_by:userId,published_at:now}:{})},{onConflict:'id'});if(error)throw error;if(publish)setPublished(await resolveAssets(stripped));setDirty(false);setMessage(publish?'Alterações publicadas.':'Rascunho salvo.');}catch(e){setMessage('Não foi possível salvar: '+(e instanceof Error?e.message:String(e)));}finally{setBusy(false);}}
 function exit(){if(dirty&&!window.confirm('Existem mudanças ainda não salvas. Sair do editor?'))return;if(page.startsWith('custom-')&&!getPages(published).some(p=>p.id===page))onNavigate('home');onClose();}
 exitRef.current=exit;
 const title=getPages(currentItems).find(p=>p.id===page)?.label;
 const portal=mount?createPortal(<div className="tc-builder-widgets">{title&&<h1 className="tc-custom-page-title">{title}</h1>}{widgets.map(item=><WidgetView key={item.id} item={item} device={actualDevice} editing={editing} onNavigate={onNavigate}/>)}</div>,mount):null;
 if(!editing)return portal;
 const allPages=[...builtInPages,...pages];
 const styleValue=(key:string)=>selected?.[scope]?.[key]||(scope==='styles'&&selected&&['color','backgroundColor','fontSize'].includes(key)?(selected as unknown as Record<string,string>)[key]||'':'');
 const computed=(key:string)=>selectedElement?getComputedStyle(selectedElement).getPropertyValue(kebab(key)):'';
 const updateStep=(id:string,patch:Partial<Step>)=>updateWidget({steps:(selectedWidget?.steps||[]).map(s=>s.id===id?{...s,...patch}:s)});
 const updateTab=(id:string,patch:Partial<TabItem>)=>updateWidget({tabs:(selectedWidget?.tabs||[]).map(t=>t.id===id?{...t,...patch}:t)});
 return <>{portal}{createPortal(<section className="tc-visual-editor tc-studio" aria-label="Estúdio visual Team Celeris">
 <header className="tc-studio-top"><button type="button" onClick={exit}><X size={17}/> Voltar ao workspace</button><strong>Team Celeris <span>· Visual Studio</span></strong><div><button type="button" onClick={undo} disabled={!past.length||busy} title="Desfazer"><Undo2 size={16}/></button><button type="button" onClick={redo} disabled={!future.length||busy} title="Refazer"><Redo2 size={16}/></button><button type="button" disabled={busy||!ready} onClick={()=>void save(false)}><Save size={16}/> Salvar</button><button type="button" className="tc-studio-publish" disabled={busy||!ready} onClick={()=>void save(true)}><Send size={16}/> Publicar</button></div></header>
 <div className="tc-studio-toolbar"><label>Página <select value={page} onChange={e=>onNavigate(e.target.value)}>{allPages.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label><button type="button" disabled={busy||!ready} onClick={createPage}><FolderPlus size={16}/> Nova aba</button>{page.startsWith('custom-')&&<><button type="button" onClick={renamePage}>Renomear</button><button type="button" onClick={deletePage}><Trash2 size={14}/> Excluir</button></>}<div className="tc-studio-devices"><button type="button" className={device==='desktop'?'is-active':''} aria-pressed={device==='desktop'} onClick={()=>setDevice('desktop')}><Monitor size={17}/> Desktop</button><button type="button" className={device==='mobile'?'is-active':''} aria-pressed={device==='mobile'} onClick={()=>setDevice('mobile')}><Smartphone size={17}/> Mobile</button></div><button type="button" aria-pressed={selection} className={selection?'is-active':''} onClick={()=>setSelection(v=>!v)}><Eye size={16}/> {selection?'Selecionar':'Visualizar'}</button><span className="tc-studio-dirty">{dirty?'Alterações não salvas':'Rascunho'}</span></div>
 <div className="tc-studio-body">
 <aside className="tc-studio-panel"><nav className="tc-studio-panel-tabs"><button type="button" className={mode==='design'?'is-active':''} onClick={()=>setMode('design')}><Settings size={16}/> Design</button><button type="button" className={mode==='layers'?'is-active':''} onClick={()=>setMode('layers')}><Layers size={16}/> Camadas</button><button type="button" className={mode==='code'?'is-active':''} onClick={()=>setMode('code')}><Code size={16}/> Código</button></nav>
 {!ready&&<p className="tc-editor-empty">Configuração ainda não carregada. {message}</p>}
 {mode==='code'?<section className="tc-editor-properties"><strong>Configuração da página (JSON)</strong><small>Edite estilos, componentes e ações. Aplique para conferir a prévia ao lado. Não é o código-fonte React do repositório.</small><textarea className="tc-code-editor" spellCheck={false} value={json} onChange={e=>setJson(e.target.value)} rows={24}/>{jsonError&&<p role="alert" className="tc-editor-danger">{jsonError}</p>}<button type="button" disabled={!ready||busy} onClick={applyJson}><Play size={15}/> Aplicar código</button></section>:<>
 <section className="tc-editor-add"><strong><Plus size={15}/> Adicionar componentes</strong><div>{([{type:'heading',icon:Type},{type:'text',icon:AlignLeft},{type:'button',icon:Link2},{type:'image',icon:Image},{type:'container',icon:Layout},{type:'divider',icon:Minus},{type:'file',icon:Paperclip},{type:'tabs',icon:FolderPlus},{type:'flow',icon:Play},{type:'code',icon:Code}] as const).map(x=><button key={x.type} type="button" disabled={!ready||busy} onClick={()=>add(x.type)}><x.icon size={15}/> {labels[x.type]}</button>)}</div></section>
 <section className="tc-editor-properties"><strong>Áreas do site</strong><div className="tc-area-grid">{[{selector:'.workspace-topbar',label:'Cabeçalho'},{selector:device==='mobile'?'.workspace-bottom-nav':'.workspace-desktop-nav',label:'Navegação'},{selector:page==='chat'?'.workspace-chat-overlay':page==='meetings'?'.workspace-meetings-dialog':'.workspace-main',label:'Conteúdo'},{selector:'.workspace-footer',label:'Rodapé'}].map(area=><button key={area.selector} type="button" onClick={()=>{const el=root?.querySelector<HTMLElement>(area.selector);if(el)selectElement(el);}}>{area.label}</button>)}</div></section>
 {mode==='layers'&&<section className="tc-editor-properties"><strong>Camadas da página</strong><small>Arraste os componentes ou use as setas.</small>{widgets.map(item=><div className={'tc-layer-row '+(selectedId===item.id?'is-active':'')} key={item.id} draggable onDragStart={e=>e.dataTransfer.setData('text/plain',item.id)} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();reorder(e.dataTransfer.getData('text/plain'),item.id);}}><GripVertical size={15}/><button type="button" onClick={()=>selectWidget(item.id)}>{item.content||labels[item.type]}</button><button type="button" onClick={()=>move(item.id,-1)} title="Subir"><ArrowUp size={14}/></button><button type="button" onClick={()=>move(item.id,1)} title="Descer"><ArrowDown size={14}/></button></div>)}{!widgets.length&&<small>Nenhum componente personalizado nesta página.</small>}<strong>Elementos originais</strong><small>Selecione diretamente na prévia à direita, incluindo botões e navegação.</small></section>}
 {selectedWidget||selectedSelector?<section className="tc-editor-properties"><strong>{selectedWidget?'Editar '+labels[selectedWidget.type]:'Elemento do site'}</strong>{selectedSelector&&<><code className="tc-selected-path">{selectedSelector}</code>{selectedElement?.parentElement&&selectedElement!==root&&<button type="button" onClick={()=>{if(selectedElement.parentElement)selectElement(selectedElement.parentElement);}}><ArrowUp size={14}/> Selecionar área superior</button>}</>}
 {selectedWidget&&selectedWidget.type!=='divider'&&selectedWidget.type!=='tabs'&&<label>Texto / nome<input value={selectedWidget.content} onChange={e=>updateWidget({content:e.target.value})}/></label>}
 {!selectedWidget&&selectedElement&&selectedElement.children.length===0&&!selectedElement.matches('input,textarea,select')&&<label>Texto<input value={selectedRule?.text??selectedElement.textContent??''} onChange={e=>updateRule({text:e.target.value})}/></label>}
 {selectedWidget?.type==='button'&&<><label>Ação<select value={selectedWidget.action||'link'} onChange={e=>updateWidget({action:e.target.value as VisualItem['action']})}><option value="navigate">Abrir módulo do Team Celeris</option><option value="link">Abrir link</option><option value="message">Exibir mensagem</option></select></label>{selectedWidget.action==='navigate'?<label>Destino<select value={selectedWidget.destination||'home'} onChange={e=>updateWidget({destination:e.target.value})}>{[...actions,...pages].map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>:selectedWidget.action==='message'?<label>Mensagem<input value={selectedWidget.destination||''} onChange={e=>updateWidget({destination:e.target.value})}/></label>:<><label>Endereço<input value={selectedWidget.href||''} onChange={e=>updateWidget({href:e.target.value})}/></label><label>Abrir em<select value={selectedWidget.target||'_self'} onChange={e=>updateWidget({target:e.target.value as '_self'|'_blank'})}><option value="_self">Mesma guia</option><option value="_blank">Nova guia</option></select></label></>}</>}
 {!selectedWidget&&selectedElement instanceof HTMLAnchorElement&&<label>Endereço do link<input value={selectedRule?.href??selectedElement.getAttribute('href')??''} onChange={e=>updateRule({href:e.target.value})}/></label>}
 {(selectedWidget?.type==='image'||selectedWidget?.type==='file')&&<><label>URL<input value={selectedWidget.filePath?'':selectedWidget.url||''} placeholder={selectedWidget.fileName||'https://…'} onChange={e=>updateWidget({url:e.target.value,filePath:undefined,fileName:undefined})}/></label><button type="button" disabled={busy} onClick={()=>chooseFile()}><Paperclip size={15}/> Enviar {selectedWidget.type==='image'?'imagem':'arquivo'}</button></>}
 {selectedWidget?.type==='tabs'&&<div className="tc-editor-tabs">{(selectedWidget.tabs||[]).map(t=><div key={t.id}><label>Nome<input value={t.label} onChange={e=>updateTab(t.id,{label:e.target.value})}/></label><label>Conteúdo<textarea value={t.content} onChange={e=>updateTab(t.id,{content:e.target.value})}/></label><button type="button" disabled={busy} onClick={()=>chooseFile(t.id)}><Paperclip size={15}/> {t.fileName||'Anexar arquivo'}</button><button type="button" onClick={()=>updateWidget({tabs:(selectedWidget.tabs||[]).filter(x=>x.id!==t.id)})}>Excluir guia</button></div>)}<button type="button" onClick={()=>updateWidget({tabs:[...(selectedWidget.tabs||[]),{id:crypto.randomUUID(),label:'Nova guia',content:''}]})}><Plus size={15}/> Nova guia</button></div>}
 {selectedWidget?.type==='flow'&&<div className="tc-editor-tabs"><small>Etapas acionadas pelo membro, sem gravação automática no banco.</small>{(selectedWidget.steps||[]).map((s,i)=><div key={s.id}><strong>Etapa {i+1}</strong><select value={s.type} onChange={e=>updateStep(s.id,{type:e.target.value as Step['type'],value:e.target.value==='navigate'?'home':''})}><option value="message">Exibir mensagem</option><option value="navigate">Abrir módulo</option><option value="link">Abrir link</option></select>{s.type==='navigate'?<select value={s.value} onChange={e=>updateStep(s.id,{value:e.target.value})}>{[...actions,...pages].map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select>:<input value={s.value} onChange={e=>updateStep(s.id,{value:e.target.value})}/>}<button type="button" onClick={()=>{const steps=[...(selectedWidget.steps||[])];if(i>0){[steps[i-1],steps[i]]=[steps[i],steps[i-1]];updateWidget({steps});}}} disabled={i===0}><ArrowUp size={14}/> Subir</button><button type="button" onClick={()=>updateWidget({steps:(selectedWidget.steps||[]).filter(x=>x.id!==s.id)})}><Trash2 size={14}/> Excluir etapa</button></div>)}<button type="button" onClick={()=>updateWidget({steps:[...(selectedWidget.steps||[]),{id:crypto.randomUUID(),type:'message',value:''}]})}><Plus size={15}/> Nova etapa</button></div>}
 {selectedWidget?.type==='code'&&<section className="tc-editor-properties"><small>HTML, CSS e JavaScript executados em iframe isolado, sem acesso ao Supabase, credenciais ou página principal.</small>{(['html','css','js'] as const).map(k=><label key={k}>{k.toUpperCase()}<textarea className="tc-code-editor" spellCheck={false} rows={6} value={selectedWidget[k]||''} onChange={e=>updateWidget({[k]:e.target.value})}/></label>)}<button type="button" onClick={()=>setShowCodePreview(v=>!v)}><Eye size={15}/> {showCodePreview?"Ver página inteira":"Testar componente ao lado"}</button></section>}
 <strong>Estilos e posicionamento</strong><label>Aplicar a<select value={scope} onChange={e=>setScope(e.target.value as typeof scope)}><option value="styles">Ambas as versões</option><option value="desktop">Somente desktop</option><option value="mobile">Somente mobile</option></select></label><small>Deixe vazio para herdar. Ordem altera a posição em contêineres flex/grid; deslocamento move visualmente o elemento.</small><div className="tc-style-grid">{styleFields.map(f=><label key={f.key}>{f.label}<div>{'color'in f&&<input type="color" aria-label={f.label} value={colorHex(styleValue(f.key)||computed(f.key))} onChange={e=>updateStyle(f.key,e.target.value)}/>}<input value={styleValue(f.key)} onChange={e=>updateStyle(f.key,e.target.value)} placeholder={f.hint} aria-invalid={!!styleValue(f.key)&&!safeStyle(f.key,styleValue(f.key))}/></div></label>)}</div>
 {selectedWidget&&<div className="tc-layer-row"><button type="button" onClick={()=>move(selectedWidget.id,-1)}><ArrowUp size={14}/> Subir</button><button type="button" onClick={()=>move(selectedWidget.id,1)}><ArrowDown size={14}/> Descer</button></div>}
 <button className="tc-editor-danger" type="button" onClick={removeSelected}><Trash2 size={15}/> {selectedWidget?'Remover componente':'Remover personalização'}</button></section>:<div className="tc-editor-empty">Clique em um elemento na prévia ou adicione um componente.</div>}
 </>}
 <button type="button" disabled={!ready||busy} onClick={()=>{if(window.confirm('Restaurar o último conteúdo publicado no rascunho?')){change(published);setMessage('Rascunho restaurado.');}}}><RefreshCw size={14}/> Restaurar versão publicada</button>
 <input ref={fileInputRef} className="tc-editor-file-input" type="file" onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file,uploadTabId);e.target.value='';setUploadTabId(undefined);}}/>
 </aside>
 {selectedWidget?.type==="code"&&mode==="design"&&showCodePreview?<div className="tc-studio-stage tc-interactive-stage"><div className="tc-stage-caption">Código · prévia interativa {device==="mobile"?"mobile":"desktop"}</div><CodeFrame item={selectedWidget} style={{width:device==="mobile"?"min(390px,100%)":"100%",height:device==="mobile"?"min(844px,100%)":"100%"}}/><button type="button" onClick={()=>setShowCodePreview(false)}><Eye size={15}/> Voltar à prévia do site</button><small>O componente funciona isoladamente; alterações em HTML, CSS e JavaScript aparecem aqui.</small></div>:<Preview root={root} page={page} device={device} revision={items} selectedId={selectedId} selectedSelector={selectedSelector} onSelectWidget={selectWidget} onSelectElement={selectElement} selection={selection}/>}
 </div>
 <footer className="tc-studio-status"><span>{message||'Editor disponível exclusivamente no navegador de computador.'}</span><span>{widgets.length} componentes · {published.length} regras publicadas</span></footer>
 </section>,document.body)}</>;
}
