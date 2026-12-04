
create table if not exists public.solmaria_drive_scans (
  id uuid primary key default gen_random_uuid(),
  root_folder_id text not null,
  root_folder_name text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','running','completed','failed')),
  total_files integer not null default 0,
  total_folders integer not null default 1,
  processed_folders integer not null default 0,
  error_message text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists solmaria_drive_scans_owner_created_idx on public.solmaria_drive_scans(created_by, created_at desc);
create table if not exists public.solmaria_drive_scan_queue (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.solmaria_drive_scans(id) on delete cascade,
  folder_id text not null,
  folder_name text not null,
  folder_path text[] not null default '{}',
  page_token text,
  state text not null default 'pending' check (state in ('pending','processing','done')),
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(scan_id, folder_id)
);
create index if not exists solmaria_drive_scan_queue_work_idx on public.solmaria_drive_scan_queue(scan_id, state, created_at);
create table if not exists public.solmaria_drive_scan_files (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.solmaria_drive_scans(id) on delete cascade,
  file_id text not null,
  name text not null,
  mime_type text not null,
  parent_id text,
  folder_path text[] not null default '{}',
  modified_time timestamptz,
  size_bytes bigint,
  web_view_link text,
  md5_checksum text,
  metadata jsonb not null default '{}'::jsonb,
  indexed_at timestamptz not null default now(),
  unique(scan_id, file_id)
);
create index if not exists solmaria_drive_scan_files_lookup_idx on public.solmaria_drive_scan_files(scan_id, mime_type, name);
alter table public.solmaria_drive_scans enable row level security;
alter table public.solmaria_drive_scan_queue enable row level security;
alter table public.solmaria_drive_scan_files enable row level security;
comment on table public.solmaria_drive_scans is 'Execuções de varredura recursiva do Google Drive pela SolMarIA; acesso via Edge Function autenticada.';
comment on table public.solmaria_drive_scan_queue is 'Fila durável de pastas e páginas para varredura retomável do Google Drive.';
comment on table public.solmaria_drive_scan_files is 'Índice de metadados dos arquivos encontrados em cada varredura; originais permanecem no Google Drive.';
