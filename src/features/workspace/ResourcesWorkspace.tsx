import { useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Bot, Leaf, Package } from 'lucide-react';
import InventoryWorkspace from './InventoryWorkspace';
import EcoCelerisPanel from './EcoCelerisPanel';

type Props={client:SupabaseClient;userId:string;isAdmin:boolean;initialSection:'inventory'|'sustainability';onAnalyze:()=>void};
export default function ResourcesWorkspace({client,userId,isAdmin,initialSection,onAnalyze}:Props){
 const [section,setSection]=useState(initialSection);
 return <section className="resources-workspace" aria-label="Recursos e Sustentabilidade">
  <div className="resources-overview">
   <div><strong>Setor responsável: Financeiro</strong><p>Gestão acompanha os indicadores e a capacitação. Todos os setores colaboram com o uso responsável dos recursos.</p></div>
   <button type="button" className="inventory-primary" onClick={onAnalyze}><Bot size={17}/> Analisar com SolMar.IA</button>
  </div>
  <nav className="inventory-tabs resources-tabs" aria-label="Áreas de recursos e sustentabilidade">
   <button type="button" className={section==='inventory'?'is-active':''} aria-pressed={section==='inventory'} onClick={()=>setSection('inventory')}><Package size={17}/> Inventário e patrimônio</button>
   <button type="button" className={section==='sustainability'?'is-active':''} aria-pressed={section==='sustainability'} onClick={()=>setSection('sustainability')}><Leaf size={17}/> BSC Sustentável</button>
  </nav>
  {section==='inventory'?<InventoryWorkspace client={client} userId={userId} isAdmin={isAdmin}/>:<EcoCelerisPanel client={client} userId={userId}/>}
 </section>;
}
