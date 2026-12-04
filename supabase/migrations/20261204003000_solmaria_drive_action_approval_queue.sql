create table if not exists public.solmaria_drive_actions (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.solmaria_drive_scans(id) on delete cascade,
  proposed_by uuid not null references auth.users(id),
  action_type text not null check (action_type in ('create_folder','create_doc','copy_file','rename_file','move_file')),
  title text not null,
  description text not null default '',
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','executing','executed','rejected','failed')),
  result jsonb,
  error_message text,
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  executed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists solmaria_drive_actions_scan_status_idx on public.solmaria_drive_actions(scan_id, status, created_at);
alter table public.solmaria_drive_actions enable row level security;
revoke all on public.solmaria_drive_actions from anon, authenticated;
