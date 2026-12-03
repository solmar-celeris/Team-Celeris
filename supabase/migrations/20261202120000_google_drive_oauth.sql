create table if not exists public.google_drive_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  google_email text not null default '',
  encrypted_access_token text not null,
  encrypted_refresh_token text not null,
  token_expires_at timestamptz not null,
  scopes text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.google_drive_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists google_drive_oauth_states_expires_at_idx
  on public.google_drive_oauth_states (expires_at);

alter table public.google_drive_connections enable row level security;
alter table public.google_drive_oauth_states enable row level security;

revoke all on table public.google_drive_connections from anon, authenticated;
revoke all on table public.google_drive_oauth_states from anon, authenticated;
grant all on table public.google_drive_connections to service_role;
grant all on table public.google_drive_oauth_states to service_role;

delete from public.google_drive_oauth_states where expires_at < now();
