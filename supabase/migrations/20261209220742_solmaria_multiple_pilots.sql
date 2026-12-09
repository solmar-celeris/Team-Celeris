create table if not exists public.solmaria_pilot_jobs (
 id uuid primary key default gen_random_uuid(),
 name text not null check (length(trim(name)) between 1 and 100),
 config jsonb not null,
 scheduler_secret text not null unique default (replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','')),
 revision bigint not null default 0,
 pilot_owner uuid not null,
 next_run_at timestamptz,
 lease_until timestamptz,
 run_id uuid,
 job_token text,
 pilot_status text not null default 'idle' check (pilot_status in ('idle','starting','pending','ready','error')),
 last_result jsonb,
 last_error text,
 pilot_scan jsonb,
 updated_at timestamptz not null default now(),
 legacy boolean not null default false
);
alter table public.solmaria_pilot_jobs enable row level security;
revoke all on public.solmaria_pilot_jobs from public, anon, authenticated;
grant select,insert,update,delete on public.solmaria_pilot_jobs to service_role;
create unique index if not exists solmaria_pilot_jobs_legacy on public.solmaria_pilot_jobs(legacy) where legacy;
create index if not exists solmaria_pilot_jobs_schedule on public.solmaria_pilot_jobs(next_run_at, pilot_status);
do $$
begin
 if exists(select 1 from public.solmaria_workflow_settings where id=1 and pilot_status in ('starting','pending')) then
  raise exception 'Aguarde a execução atual terminar antes de migrar o piloto.';
 end if;
end $$;
insert into public.solmaria_pilot_jobs(name,config,pilot_owner,next_run_at,run_id,pilot_status,last_result,last_error,legacy)
select 'Piloto principal',jsonb_build_object('pilot_enabled',coalesce(config->'pilot_enabled','false'::jsonb),'pilot_time',coalesce(config->'pilot_time','""'::jsonb),'pilot_days',coalesce(config->'pilot_days','[]'::jsonb),'pilot_focus',coalesce(config->'pilot_focus','"auto"'::jsonb),'pilot_tasks',coalesce(config->'pilot_tasks','["design","video","strategy","copy","analytics"]'::jsonb),'pilot_min_credits',coalesce(config->'pilot_min_credits','300'::jsonb),'pilot_brief',coalesce(config->'pilot_brief','"Crie conteúdo com mídias reais e aguarde aprovação." '::jsonb),'pilot_format','auto','directory_ids',coalesce((select jsonb_agg(d->>'id') from jsonb_array_elements(config->'media_directories') d),'[]'::jsonb)),pilot_owner,next_run_at,run_id,pilot_status,last_result,last_error,true
from public.solmaria_workflow_settings where id=1 and pilot_owner is not null
on conflict do nothing;
update public.solmaria_workflow_settings set config=jsonb_set(config,'{pilot_enabled}','false'::jsonb),next_run_at=null,pilot_status='idle',lease_until=null,job_token=null,pilot_scan=null,revision=revision+1,updated_at=now() where id=1;
select cron.schedule('solmaria-marketing-pilot','* * * * *',$job$
select net.http_post(
 url := 'https://teamceleris.pages.dev/api/solmaria/marketing-pilot',
 headers := jsonb_build_object('Authorization','Bearer '||scheduler_secret,'Content-Type','application/json'),
 body := '{}'::jsonb,timeout_milliseconds := 120000
)
from public.solmaria_pilot_jobs
where (lease_until is null or lease_until<=now())
and (pilot_status in ('pending','starting') or (
 config->>'pilot_enabled'='true' and next_run_at<=now()
 and config->>'pilot_time'=to_char(now() at time zone 'America/Sao_Paulo','HH24:MI')
 and (config->'pilot_days') @> jsonb_build_array(extract(dow from now() at time zone 'America/Sao_Paulo')::integer)
));
$job$);
