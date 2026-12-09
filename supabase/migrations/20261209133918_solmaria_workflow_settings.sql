create table if not exists public.solmaria_workflow_settings (
 id integer primary key check(id=1), config jsonb not null check(jsonb_typeof(config)='object'),
 scheduler_secret text not null default (replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','')),
 revision bigint not null default 0, pilot_owner uuid references auth.users(id) on delete set null,
 next_run_at timestamptz, lease_until timestamptz, run_id uuid, job_token text,
 pilot_status text not null default 'idle' check(pilot_status in ('idle','starting','pending','ready','error')),
 last_result jsonb, last_error text, updated_at timestamptz not null default now()
);
alter table public.solmaria_workflow_settings enable row level security;
revoke all on public.solmaria_workflow_settings from public, anon, authenticated;
grant select,insert,update on public.solmaria_workflow_settings to service_role;
insert into public.solmaria_workflow_settings(id,config) values(1,'{"inventory_folder":"1cl_OxDNUFCij2LmKpF1vsREosQ6se3fi","marketing_folder":"1aikVPebqctgv1odJTQDOE2a-WyVLGnVa","history_file":"1BQwfG7m7NrBGIvb32md9Icn1FFVqV7M_","brand_file":"1_b30kaJB3kkXOM3ZyF5iM6djs4Wmb9Q1","media_directories":[{"id":"160XYGquuqhms7rQIJTKIQeAcpf-71jZF","label":"Fotos da equipe no DSB"},{"id":"1o7_HXh-vpnKD56ma1AupbZVU_R1aHtIc","label":"Vídeos no DSB"},{"id":"1Jl9piaL2IPU6DS_ItlzsER3JDPENCZf3","label":"Membros trabalhando — fotos e vídeos"},{"id":"1NpRJOT12jrsFBz47ZmJY1ydlLHOnW4-p","label":"Acervo histórico"}],"pilot_enabled":false,"pilot_interval_hours":168,"pilot_min_credits":300,"pilot_brief":"Crie um post institucional original sobre a trajetória, atividades ou desenvolvimento tecnológico da equipe, a partir de evidências reais. Entregue a arte e a legenda, sem publicar."}'::jsonb) on conflict(id) do nothing;