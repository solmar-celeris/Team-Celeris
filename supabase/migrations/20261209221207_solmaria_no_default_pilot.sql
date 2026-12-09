-- Disable the old default without deleting conversation history or previous outputs.
update public.solmaria_pilot_jobs
set config=jsonb_set(config,'{pilot_enabled}','false'::jsonb), next_run_at=null,
    revision=revision+1, updated_at=now()
where legacy=true and pilot_status not in ('starting','pending');
