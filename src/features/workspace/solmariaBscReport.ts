import {exportPresentation,loadTemplate,newSlide,type DraftSlide,type Layout} from "./solmariaPresentation";
type Cell=string|number|boolean;
type Sheet={values:Cell[][];computed:Cell[][];tab_title:string;partial:boolean;sheet_id:string;tab_id:number};
export type Indicator={name:string;perspective:string;dimension:string;unit:string;target:Cell;actual:Cell;period:string;direction:string;test:boolean;sector:string};
const clean=(v:unknown)=>String(v??"").trim();
const norm=(v:unknown)=>clean(v).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
export function bscIndicators(s:Sheet):Indicator[]{
 if(s.partial||norm(s.tab_title)!=="dados bsc")throw Error("Selecione a guia Dados BSC com leitura completa.");
 const headers=(s.values[0]||[]).map(norm);
 const required=["nome_indicador","perspectiva_estrategica","dimensao_sustentabilidade","unidade_medida","meta","resultado","periodo","direcao_meta","identificacao_dados_teste","setor_responsavel"];
 if(required.some(k=>!headers.includes(k)))throw Error("A guia Dados BSC não contém todas as colunas institucionais.");
 const ix=(k:string)=>headers.indexOf(k);
 return s.values.slice(1).flatMap((row,i)=>{
  const get=(k:string)=>row[ix(k)]??"",name=clean(get("nome_indicador")),period=clean(get("periodo"));
  if(!name||!period)return [];
  const computed=s.computed[i+1]||[];
  const actual=computed[ix("resultado")]??"",target=computed[ix("meta")]??get("meta");
  return [{name,period,perspective:clean(get("perspectiva_estrategica"))||"Sem perspectiva",dimension:clean(get("dimensao_sustentabilidade")),unit:clean(get("unidade_medida")),target,actual,direction:clean(get("direcao_meta")),test:/teste|ficticio|demonstracao|demo/.test(norm(get("identificacao_dados_teste"))),sector:clean(get("setor_responsavel"))}];
 });
}
export function indicatorStatus(i:Indicator){
 if(typeof i.actual!=="number"||!Number.isFinite(i.actual)||typeof i.target!=="number"||!Number.isFinite(i.target))return "Sem comparação";
 const d=norm(i.direction);
 if(d==="maior e melhor")return i.actual>=i.target?"Meta atingida":"Abaixo da meta";
 if(d==="menor e melhor")return i.actual<=i.target?"Meta atingida":"Acima da meta";
 return "Sem comparação";
}
export function formatMetric(v:Cell,unit:string){
 if(typeof v==="number"&&Number.isFinite(v))return v.toLocaleString("pt-BR",{maximumFractionDigits:3})+(unit?" "+unit:"");
 const t=clean(v);return t&&!t.startsWith("#")?t:"Sem dados";
}
export const todayBsc=()=>new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
export async function createBscPptx(items:Indicator[],period:string){
 const list=items.filter(i=>i.period===period);
 if(!list.length)throw Error("Não há indicadores neste período.");
 const template=await loadTemplate(),cover=template.layouts.find(l=>l.id===1),cards=template.layouts.find(l=>l.id===13);
 if(!cover||!cards)throw Error("Layouts de capa e três blocos não encontrados no template.");
 const check=(l:Layout,indices:string[])=>{if(indices.some(idx=>!l.slots.some(s=>s.idx===idx&&s.kind==="text")))throw Error("O layout institucional mudou. Revise os campos antes de exportar.");};
 check(cover,["0","1","2","3"]);check(cards,["0","1","2","3","4","5","6"]);
 const slides:DraftSlide[]=[],testCount=list.filter(i=>i.test).length;
 const front=newSlide(cover.id);front.text={"0":"BSC Sustentável","1":"SOLMAR CELERIS","2":"Indicadores de desempenho • "+period,"3":"Extraído em "+todayBsc()+(testCount?" | CONTÉM DADOS DE TESTE":"")};slides.push(front);
 function cardSlide(title:string,blocks:{title:string;body:string}[]){const s=newSlide(cards!.id);s.text["0"]=title;blocks.forEach((b,i)=>{s.text[String(i*2+1)]=b.title;s.text[String(i*2+2)]=b.body;});slides.push(s);}
 const achieved=list.filter(i=>indicatorStatus(i)==="Meta atingida").length,uncompared=list.filter(i=>indicatorStatus(i)==="Sem comparação").length;
 cardSlide("Visão geral • "+period,[{title:"Indicadores",body:String(list.length)+" registros\n"+(testCount?testCount+" de demonstração":"Sem marcação de teste")},{title:"Metas atingidas",body:String(achieved)+" de "+(list.length-uncompared)+" comparáveis"},{title:"Acompanhamento",body:String(list.length-uncompared-achieved)+" fora da meta\n"+uncompared+" sem comparação"}]);
 const groups=new Map<string,Indicator[]>();for(const item of list){const group=groups.get(item.perspective)||[];group.push(item);groups.set(item.perspective,group);}
 for(const [perspective,group] of groups)for(let j=0;j<group.length;j+=3){
  cardSlide(perspective+(group.length>3?" • "+(Math.floor(j/3)+1)+"/"+Math.ceil(group.length/3):""),group.slice(j,j+3).map(v=>({title:v.name,body:"Resultado: "+formatMetric(v.actual,v.unit)+"\nMeta: "+formatMetric(v.target,v.unit)+"\n"+indicatorStatus(v)+"\n"+[v.sector,v.dimension].filter(Boolean).join(" · ")+(v.test?"\nDADO DE TESTE":"")})));
 }
 if(slides.length>80)throw Error("O período excede o limite de 80 slides. Selecione um período menor.");
 return exportPresentation(template,slides);
}
