import type { SupabaseClient } from "@supabase/supabase-js";

type Detail={label:string;value:string};
export type ResourceWrite={title:string;details:Detail[];commit:()=>Promise<string>};
const fail=(message:string):never=>{throw new Error(message)};
const labels:Record<string,string>={item_type:"Tipo",name:"Nome",description:"Descrição",code:"Código",category:"Categoria",unit:"Unidade",minimum_quantity:"Estoque mínimo",item_code:"Código do item",asset_tag:"Etiqueta patrimonial",serial_number:"Número de série",brand:"Marca",model:"Modelo",acquisition_date:"Data de aquisição",acquisition_value:"Valor de aquisição (R$)",current_estimated_value:"Valor estimado (R$)",condition:"Conservação",status:"Situação",area:"Setor",location:"Local",responsible:"Responsável",notes:"Observações",movement_type:"Movimentação",quantity:"Quantidade",source:"Origem",destination:"Destino",reason:"Motivo",log_type:"Tipo de ocorrência",material_label:"Material / atividade",hours:"Horas",cycle:"Ciclo",occurred_on:"Data",task_reference:"Tarefa / projeto"};
const translations:Record<string,string>={asset:"Patrimônio",consumable:"Consumível",entry:"Entrada",exit:"Saída",transfer:"Transferência",return:"Devolução",adjustment_in:"Ajuste de entrada",adjustment_out:"Ajuste de saída",reuse:"Reaproveitamento",purchase:"Compra / entrada",use:"Consumo / utilização",waste:"Resíduo / descarte",loss:"Perda",rework:"Retrabalho",training:"Capacitação",new:"Novo",good:"Bom",fair:"Regular",damaged:"Danificado",inoperative:"Inoperante",available:"Disponível",in_use:"Em uso",loaned:"Emprestado",maintenance:"Em manutenção",written_off:"Baixado"};
const titles:Record<string,string>={category:"Cadastrar categoria",location:"Cadastrar local",item:"Cadastrar item",asset:"Cadastrar patrimônio",movement:"Registrar movimentação",eco_log:"Registrar ocorrência do BSC",deactivate_location:"Desativar local de armazenamento",asset_value:"Atualizar valor patrimonial",asset_note:"Atualizar observação patrimonial"};
export async function prepareResourceWrite(client:SupabaseClient,userId:string,isAdmin:boolean,raw:unknown):Promise<ResourceWrite>{
 const plan=raw as {operation?:string;fields?:Detail[]};
 const operation=plan?.operation||"";
 if(!Object.hasOwn(titles,operation))fail("Operação não reconhecida. Nada foi gravado.");
 if(operation!=="eco_log"&&!isAdmin)fail("Somente administradores podem realizar operações de inventário.");
 const fields=Object.fromEntries((Array.isArray(plan.fields)?plan.fields:[]).filter(f=>typeof f?.label==="string"&&typeof f?.value==="string"&&Object.hasOwn(labels,f.label)).map(f=>[f.label,f.value.trim()]));
 const details:Detail[]=[];
 const show=(k:string,v:string)=>{details.push({label:labels[k]||k,value:v});};
 const text=(k:string,required=false,max=500,defaultValue="")=>{
  const v=fields[k]||defaultValue;
  if((required&&!v)||v.length>max)fail("Confira o campo "+(labels[k]||k)+".");
  if(v)show(k,v);
  return v;
 };
 const pick=(k:string,allowed:string[],defaultValue="")=>{
  const v=fields[k]||defaultValue;
  if(!allowed.includes(v))fail("Escolha um valor válido para "+labels[k]+".");
  show(k,translations[v]||v);return v;
 };
 const num=(k:string,positive=false,defaultValue?:number)=>{
  const raw=fields[k];if(!raw&&defaultValue===undefined)fail("Informe "+labels[k]+".");
  const n=raw?Number(raw):Number(defaultValue);
  if(!Number.isFinite(n)||n<0||(positive&&n<=0)||n>999999999)fail("Valor inválido em "+labels[k]+".");
  show(k,String(n));return n;
 };
 const date=(k:string,required=false)=>{
  const v=fields[k]||"";
  if(!v&&!required)return null;
  const d=new Date(v+"T00:00:00Z");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)fail("Data inválida: "+labels[k]+".");
  show(k,v);return v;
 };
 async function lookup(table:string,column:string,value:string,select="id,name",activeColumn="is_active",extra?:{column:string;value:string}){
  let query=client.from(table).select(select).eq(column,value);
  if(activeColumn)query=query.eq(activeColumn,activeColumn==="status"?"active":true);
  if(extra)query=query.eq(extra.column,extra.value);
  const {data,error}=await query.limit(2);
  if(error)fail(error.message);
  const rows=(data||[]) as unknown as Record<string,any>[];
  if(rows.length!==1)fail("Referência inexistente ou ambígua: "+value+". Informe o código ou nome exato.");
  return rows[0];
 }
 async function item(required=true){
  const code=text("item_code",required,40);
  if(!code)return null;
  const row=await lookup("inventory_items","code",code,"id,name,code,item_type,unit");
  show("Item identificado",row.name+" · "+row.code+" · "+row.unit);
  return row;
 }
 async function location(k:string,required=false){
  const name=text(k,required,120);return name?(await lookup("inventory_locations","name",name,"id,name")).id:null;
 }
 async function area(){const name=text("area",false,120);return name?(await lookup("areas","name",name,"id,name")).id:null;}
 async function insert(table:string,values:Record<string,unknown>){
  const {error}=await client.from(table).insert(values);if(error)fail(error.message);
 }
 let commit:()=>Promise<string>;
 if(operation==="category"){
  const data={item_type:pick("item_type",["asset","consumable"]),name:text("name",true,100),description:text("description"),created_by:userId};
  commit=async()=>{await insert("inventory_categories",data);return "Categoria cadastrada: "+data.name+".";};
 }else if(operation==="location"){
  const data={name:text("name",true,120),description:text("description"),location_type:"other",created_by:userId};
  commit=async()=>{await insert("inventory_locations",data);return "Local cadastrado: "+data.name+".";};
 }else if(operation==="item"){
  const type=pick("item_type",["asset","consumable"]),category=text("category",true,100);
  const cat=await lookup("inventory_categories","name",category,"id,name","is_active",{column:"item_type",value:type});
  const data={item_type:type,code:text("code",true,40),name:text("name",true,160),category_id:cat.id,unit:text("unit",true,24),minimum_quantity:num("minimum_quantity",false,0),description:text("description"),created_by:userId,updated_by:userId};
  commit=async()=>{await insert("inventory_items",data);return "Item cadastrado: "+data.name+" · "+data.code+". O saldo não foi alterado.";};
 }else if(operation==="asset"){
  const it=await item();if(!it||it.item_type!=="asset")fail("Selecione um tipo de patrimônio ativo.");
  const responsible=text("responsible",false,160);
  const assigned=responsible?(await lookup("profiles","full_name",responsible,"user_id,full_name","status")).user_id:null;
  const data={item_id:it!.id,asset_tag:text("asset_tag",true,60),serial_number:text("serial_number"),brand:text("brand"),model:text("model"),acquisition_date:date("acquisition_date"),acquisition_value:num("acquisition_value",false,0),current_estimated_value:num("current_estimated_value",false,0),condition:pick("condition",["new","good","fair","damaged","inoperative"],"good"),status:pick("status",["available","in_use","loaned","maintenance","damaged","written_off"],"available"),area_id:await area(),location_id:await location("location"),assigned_to:assigned,notes:text("notes",false,2000),created_by:userId,updated_by:userId};
  commit=async()=>{await insert("inventory_assets",data);return "Patrimônio cadastrado: "+data.asset_tag+".";};
 }else if(operation==="movement"){
  const type=pick("movement_type",["entry","exit","transfer","return","adjustment_in","adjustment_out"]),it=await item();
  if(!it||it.item_type!=="consumable")fail("A movimentação exige um consumível ativo.");
  const sourceRequired=["exit","transfer","adjustment_out"].includes(type),destRequired=["entry","return","adjustment_in","transfer"].includes(type);
  if((!sourceRequired&&fields.source)||(!destRequired&&fields.destination))fail("Origem ou destino incompatível com a movimentação.");
  const source=sourceRequired?await location("source",true):null,destination=destRequired?await location("destination",true):null;
  if(source&&source===destination)fail("Origem e destino devem ser diferentes.");
  const amount=num("quantity",true);show("Unidade do saldo",it!.unit);
  const reason=text("reason",true,500);if(reason.length<3)fail("Informe o motivo.");
  const params={p_movement_type:type,p_item_id:it!.id,p_quantity:amount,p_reason:reason,p_source_location_id:source,p_destination_location_id:destination,p_area_id:await area(),p_notes:text("notes",false,2000)};
  commit=async()=>{const {error}=await client.rpc("inventory_record_stock_movement",params);if(error)fail(error.message);return "Movimentação registrada. O saldo de "+it!.name+" foi atualizado pelo banco.";};
 }else if(operation==="eco_log"){
  const type=pick("log_type",["reuse","purchase","use","waste","loss","rework","training"]),it=await item(false);
  const material=text("material_label",!it,160,it?.name||"");
  const training=type==="training";
  const unit=training?"h":it?.unit||text("unit",true,24);if(it&&!training)show("unit",unit);
  const data={log_type:type,item_id:it?.id||null,material_label:material,quantity:training?0:num("quantity",true),unit,hours:training?num("hours",true):0,cycle:text("cycle",true,80),occurred_on:date("occurred_on",true),task_reference:text("task_reference"),destination:text("destination",type==="waste"),notes:text("notes",false,2000),responsible_id:userId,created_by:userId};
  show("Responsável","Você (membro autenticado)");
  commit=async()=>{await insert("ecoceleris_logs",data);return "Ocorrência registrada no BSC Sustentável: "+translations[type]+". O saldo físico não foi alterado.";};
 }else if(operation==="deactivate_location"){
  const id=await location("location",true);show("Efeito","Desativação lógica; histórico e vínculos permanecem.");
  commit=async()=>{const {data,error}=await client.from("inventory_locations").update({is_active:false}).eq("id",id).eq("is_active",true).select("id");if(error)fail(error.message);if(!data?.length)fail("O local não foi alterado.");return "Local desativado. Histórico preservado.";};
 }else {
  const tag=text("asset_tag",true,60);
  const asset=await lookup("inventory_assets","asset_tag",tag,"id,asset_tag,area_id,location_id,assigned_to,current_estimated_value,notes,updated_at","");
  const valueUpdate=operation==="asset_value";
  show("Valor anterior (R$)",String(asset.current_estimated_value));
  if(!valueUpdate)show("Observação anterior",asset.notes||"Sem observação");
  const patch=valueUpdate?{current_estimated_value:num("current_estimated_value")}:{notes:text("notes",true,2000)};
  commit=async()=>{
   const {data,error}=await client.from("inventory_assets").update({...patch,updated_by:userId,updated_at:new Date().toISOString()}).eq("id",asset.id).eq("updated_at",asset.updated_at).select("id");
   if(error)fail(error.message);if(!data?.length)fail("O patrimônio foi alterado desde a prévia. Solicite outra proposta.");
   try{await insert("inventory_asset_events",{asset_id:asset.id,event_type:valueUpdate?"value_updated":"condition_changed",from_area_id:asset.area_id,to_area_id:asset.area_id,from_location_id:asset.location_id,to_location_id:asset.location_id,from_responsible_id:asset.assigned_to,to_responsible_id:asset.assigned_to,previous_value:asset.current_estimated_value,new_value:valueUpdate?Number((patch as {current_estimated_value:number}).current_estimated_value):asset.current_estimated_value,reason:valueUpdate?"Atualização do valor estimado":"Atualização cadastral",created_by:userId});}
   catch(e){fail("Patrimônio atualizado, mas o evento de auditoria não foi registrado: "+(e instanceof Error?e.message:"erro desconhecido"));}
   return "Patrimônio atualizado: "+tag+".";
  };
 }
 return {title:titles[operation],details,commit};
}
