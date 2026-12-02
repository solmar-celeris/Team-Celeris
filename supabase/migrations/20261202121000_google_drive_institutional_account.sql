-- One shared Google Drive connection for the entire Team Celeris workspace.
-- The previous per-user table remains unused for compatibility; only this singleton is used.
create table if not exists public.google_drive_institutional_connection (
  id text primary key default 'institutional' check (id = 'institutional'),
  connected_by uuid references auth.users(id) on delete set null,
  google_email text not null default '',
  encrypted_access_token text not null,
  encrypted_refresh_token text not null,
  token_expires_at timestamptz not null,
  scopes text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.google_drive_institutional_connection enable row level security;
revoke all on table public.google_drive_institutional_connection from anon, authenticated;
grant all on table public.google_drive_institutional_connection to service_role;
