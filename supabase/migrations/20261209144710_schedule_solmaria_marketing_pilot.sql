create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.schedule('solmaria-marketing-pilot','* * * * *',$job$
select net.http_post(
 url := 'https://teamceleris.pages.dev/api/solmaria/marketing-pilot',
 headers := jsonb_build_object('Authorization','Bearer '||scheduler_secret,'Content-Type','application/json'),
 body := '{}'::jsonb,timeout_milliseconds := 120000
)
from public.solmaria_workflow_settings
where id=1 and pilot_owner is not null
and (lease_until is null or lease_until<=now())
and (pilot_status in ('pending','starting') or (
 config->>'pilot_enabled'='true' and next_run_at<=now()
 and config->>'pilot_time'=to_char(now() at time zone 'America/Sao_Paulo','HH24:MI')
 and (config->'pilot_days') @> jsonb_build_array(extract(dow from now() at time zone 'America/Sao_Paulo')::integer)
));
$job$);