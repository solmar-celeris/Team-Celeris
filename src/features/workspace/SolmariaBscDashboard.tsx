import {useEffect,useRef,useState} from "react";
import {RefreshCw,ChartNoAxesCombined,ExternalLink} from "lucide-react";
type Cell=string|number|boolean;
type Props={request:(p:Record<string,unknown>)=>Promise<any>;sheet:string;tabId:number;connected:boolean};
type Indicator={id:string;name:string;period:string;perspective:string;dimension:string;sector:string;unit:string;target:Cell;actual:Cell;direction:string;test:boolean;objective:string;method:string;source:string;decision:string;action:string;question:string;responsible:string;frequency:string;availability:string};
const text=(v:unknown)=>String(v??"").trim();
const norm=(v:unknown)=>text(v).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const unique=(a:string[])=>[...new Set(a.filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
export function parseBscSnapshot(s:any):Indicator[]{
 if(s?.partial||norm(s?.tab_title)!=="dados bsc"||!Array.isArray(s?.computed))throw Error("A guia Dados BSC não pôde ser lida integralmente.");
 const rows=s.computed as Cell[][],h=(rows[0]||[]).map(norm);
 const required=["indicador_id","nome_indicador","periodo","perspectiva_estrategica","dimensao_sustentabilidade","setor_responsavel","unidade_medida","meta","resultado","direcao_meta","identificacao_dados_teste"];
 if(required.some(k=>!h.includes(k)))throw Error("As colunas da guia Dados BSC foram alteradas. Confira a estrutura institucional.");
 return rows.slice(1).flatMap((r,i)=>{
  const get=(k:string)=>r[h.indexOf(k)]??"",name=text(get("nome_indicador")),period=text(get("periodo"));
  if(!name&&!period)return [];
  if(!name||!period)throw Error("Registro incompleto na linha "+(i+2)+" da guia Dados BSC.");
  return [{id:text(get("indicador_id"))||String(i+2),name,period,perspective:text(get("perspectiva_estrategica")),dimension:text(get("dimensao_sustentabilidade")),sector:text(get("setor_responsavel")),unit:text(get("unidade_medida")),target:get("meta"),actual:get("resultado"),direction:text(get("direcao_meta")),test:/teste|ficticio|demonstracao|demo/.test(norm(get("identificacao_dados_teste"))),objective:text(get("objetivo_estrategico")),method:text(get("metodo_calculo")),source:text(get("fonte_verificacao")),decision:text(get("decisao_associada")),action:text(get("plano_acao")),question:text(get("pergunta_gestao")),responsible:text(get("responsavel")),frequency:text(get("periodicidade")),availability:text(get("disponibilidade_dados"))}];
 });
}
export function bscStatus(i:Indicator):"met"|"miss"|"unknown"{
 if(typeof i.actual!=="number"||typeof i.target!=="number"||!Number.isFinite(i.actual)||!Number.isFinite(i.target))return "unknown";
 const d=norm(i.direction);return d==="maior e melhor"?(i.actual>=i.target?"met":"miss"):d==="menor e melhor"?(i.actual<=i.target?"met":"miss"):"unknown";
}
function summary(list:Indicator[]){const met=list.filter(i=>bscStatus(i)==="met").length,miss=list.filter(i=>bscStatus(i)==="miss").length;return {total:list.length,met,miss,unknown:list.length-met-miss};}
const statusLabel={met:"Meta atingida",miss:"Fora da meta",unknown:"Sem comparação"};
function metric(v:Cell,unit:string){if(typeof v==="number"&&Number.isFinite(v))return unit==="R$"?v.toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):v.toLocaleString("pt-BR",{maximumFractionDigits:3})+(unit?" "+unit:"");return text(v)&&!text(v).startsWith("#")?text(v):"Sem dados";}
const periodLabel=(p:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(p)?new Date(p+"-15T12:00:00Z").toLocaleDateString("pt-BR",{month:"long",year:"numeric",timeZone:"UTC"}):p;
function Segment({items}:{items:Indicator[]}){const s=summary(items);return <div className="bsc-segment" role="img" aria-label={s.met+" metas atingidas, "+s.miss+" fora da meta, "+s.unknown+" sem comparação"}>{(["met","miss","unknown"] as const).map(k=><span key={k} className={"bsc-"+k} style={{width:(s.total?100*s[k]/s.total:0)+"%"}}/>)}</div>;}
export default function SolmariaBscDashboard({request,sheet,tabId,connected}:Props){
 const req=useRef(request);req.current=request;
 const refreshRef=useRef<()=>void>(()=>{});
 const [items,setItems]=useState<Indicator[]>([]),[period,setPeriod]=useState(""),[perspective,setPerspective]=useState(""),[dimension,setDimension]=useState(""),[sector,setSector]=useState(""),[search,setSearch]=useState(""),[status,setStatus]=useState(""),[dataKind,setDataKind]=useState("all"),[updated,setUpdated]=useState<number|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState("");
 useEffect(()=>{
  let active=true,running=false;
  setItems([]);setUpdated(null);setError("");setPeriod("");setPerspective("");setDimension("");setSector("");setStatus("");setSearch("");
  if(!connected){setLoading(false);setError("Conecte o Google Drive institucional.");return;}
  async function refresh(){
   if(!active||running||document.visibilityState==="hidden")return;
   running=true;setLoading(true);
   try{const snap=await req.current({action:"inventory_snapshot",sheet_id:sheet,tab_id:tabId});if(snap.sheet_id!==sheet||Number(snap.tab_id)!==tabId)throw Error("A resposta não corresponde à planilha selecionada.");const next=parseBscSnapshot(snap);
    if(active){setItems(next);const periods=unique(next.map(x=>x.period));setPeriod(p=>periods.includes(p)?p:periods.at(-1)||"");setUpdated(Date.now());setError("");}
   }catch(e){if(active)setError(e instanceof Error?e.message:"Falha ao consultar Google Sheets.");}finally{running=false;if(active)setLoading(false);}
  }
  const resume=()=>{if(document.visibilityState==="visible")void refresh();};
  refreshRef.current=()=>void refresh();
  void refresh();const timer=window.setInterval(resume,30000);
  window.addEventListener("focus",resume);window.addEventListener("online",resume);document.addEventListener("visibilitychange",resume);
  return()=>{active=false;window.clearInterval(timer);window.removeEventListener("focus",resume);window.removeEventListener("online",resume);document.removeEventListener("visibilitychange",resume);refreshRef.current=()=>{};};
 },[sheet,tabId,connected]);
 const periods=unique(items.map(i=>i.period)).reverse(),base=items.filter(i=>(dataKind==="all"||dataKind==="test"&&i.test||dataKind==="real"&&!i.test)&&(!perspective||i.perspective===perspective)&&(!dimension||i.dimension===dimension)&&(!sector||i.sector===sector)&&(!search||norm([i.name,i.objective,i.question].join(" ")).includes(norm(search))));
 const selected=base.filter(i=>i.period===period),s=summary(selected),shown=selected.filter(i=>!status||bscStatus(i)===status),tests=selected.filter(i=>i.test).length;
 const groups=unique(selected.map(i=>i.perspective)),history=periods.slice().reverse().map(p=>({period:p,items:base.filter(i=>i.period===p)}));
 const select=(label:string,value:string,onChange:(v:string)=>void,options:string[]) => <label>{label}<select value={value} onChange={e=>onChange(e.target.value)}><option value="">Todos</option>{options.map(x=><option key={x}>{x}</option>)}</select></label>;
 return <section className="bsc-live-dashboard" aria-label="Dashboard BSC Sustentável">
 <header className="bsc-live-hero"><div><small>ECOCELERIS · SOLMAR CELERIS</small><h2><ChartNoAxesCombined size={25}/> BSC Sustentável</h2><p>Indicadores estratégicos · {period?periodLabel(period):"Google Sheets"}</p></div><button type="button" className="bsc-refresh" disabled={loading||!connected} onClick={()=>refreshRef.current()}><RefreshCw size={16} className={loading?"solmaria-task-spin":""}/> {loading?"Consultando…":"Atualizar"}</button></header>
 <div className="bsc-live-meta"><span>{updated?"Última consulta: "+new Date(updated).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Aguardando primeira leitura"} · Atualização automática a cada 30 s enquanto aberto</span><a href={"https://docs.google.com/spreadsheets/d/"+sheet+"/edit#gid="+tabId} target="_blank" rel="noreferrer"><ExternalLink size={14}/> Fonte: Dados BSC</a></div>
 {error&&<p className="bsc-warning" role="alert">{updated?"Dados da última leitura bem-sucedida; atualização falhou. ":""}{error}</p>}
 <div className="bsc-live-filters"><label>Período<select value={period} onChange={e=>setPeriod(e.target.value)}>{!periods.length&&<option value="">Sem períodos</option>}{periods.map(p=><option key={p} value={p}>{periodLabel(p)}</option>)}</select></label>{select("Perspectiva",perspective,setPerspective,unique(items.map(i=>i.perspective)))}{select("Dimensão",dimension,setDimension,unique(items.map(i=>i.dimension)))}{select("Setor",sector,setSector,unique(items.map(i=>i.sector)))}<label>Base de dados<select value={dataKind} onChange={e=>setDataKind(e.target.value)}><option value="all">Todos</option><option value="real">Somente reais</option><option value="test">Somente teste</option></select></label><label>Buscar indicador<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nome ou objetivo"/></label></div>
 {tests>0&&<p className="bsc-warning">{tests} de {s.total} registros selecionados são dados de teste/demonstração. Não representam desempenho real.</p>}
 {updated&&<><div className="bsc-live-kpis">{([{key:"",title:"Indicadores",value:s.total},{key:"met",title:"Metas atingidas",value:s.met},{key:"miss",title:"Fora da meta",value:s.miss},{key:"unknown",title:"Sem comparação",value:s.unknown}]).map(k=><button type="button" key={k.key} aria-pressed={status===k.key} className={"bsc-kpi "+(status===k.key?"is-selected":"")} onClick={()=>setStatus(k.key)}><small>{k.title}</small><strong className={"bsc-value-"+k.key}>{k.value}</strong></button>)}</div>
 <div className="bsc-live-charts"><article><h3>Evolução por período</h3><p>Quantidade de metas atingidas, fora da meta e sem comparação.</p>{history.map(x=>{const a=summary(x.items);return <button className="bsc-history-row" key={x.period} type="button" aria-pressed={period===x.period} onClick={()=>setPeriod(x.period)}><span>{x.period}</span><Segment items={x.items}/><small>{a.met}/{a.total}</small></button>;})}<div className="bsc-legend"><span><i className="bsc-met"/> Atingidas</span><span><i className="bsc-miss"/> Fora</span><span><i className="bsc-unknown"/> Sem comparação</span></div></article><article><h3>Perspectivas estratégicas</h3><p>Distribuição no período selecionado.</p>{groups.map(g=>{const list=selected.filter(x=>x.perspective===g),a=summary(list);return <div key={g} className="bsc-perspective-row"><span>{g}</span><Segment items={list}/><small>{a.met} atingidas de {a.total}</small></div>;})}</article></div>
 <div className="bsc-indicator-heading"><h3>Indicadores detalhados</h3><label>Situação<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">Todas</option><option value="met">Meta atingida</option><option value="miss">Fora da meta</option><option value="unknown">Sem comparação</option></select></label></div>
 <div className="bsc-live-indicators">{shown.map((i,index)=><article key={i.id+"-"+index}><div className="bsc-indicator-top"><small>{i.perspective} · {i.dimension}</small><span className={"bsc-status-"+bscStatus(i)}>{statusLabel[bscStatus(i)]}</span></div><h4>{i.name}</h4><div className="bsc-metrics"><div><small>Resultado</small><strong>{metric(i.actual,i.unit)}</strong></div><div><small>Meta</small><strong>{metric(i.target,i.unit)}</strong></div></div><small>{i.sector}{i.test?" · DADO DE TESTE":""}</small><details><summary>Detalhes do indicador</summary>{[["Objetivo",i.objective],["Pergunta de gestão",i.question],["Método de cálculo",i.method],["Fonte de verificação",i.source],["Direção da meta",i.direction],["Periodicidade",i.frequency],["Responsável",i.responsible],["Decisão associada",i.decision],["Plano de ação",i.action],["Disponibilidade",i.availability]].filter(x=>x[1]).map(([label,value])=><p key={label}><b>{label}: </b>{value}</p>)}</details></article>)}</div>{!shown.length&&<p>Nenhum indicador corresponde aos filtros.</p>}</>}
 {!updated&&!error&&<p>Consultando os resultados calculados no Google Sheets…</p>}
 <footer>Resultados e metas lidos da planilha. O dashboard não altera fórmulas nem registros; as contagens de situação são apenas resumos visuais. Alterações externas aparecem na próxima consulta bem-sucedida.</footer>
 </section>;
}
