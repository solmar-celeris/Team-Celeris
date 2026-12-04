alter table public.solmaria_drive_scan_files
  add column if not exists extracted_text text,
  add column if not exists processing_status text not null default 'pending',
  add column if not exists processing_error text,
  add column if not exists processed_at timestamptz;
alter table public.solmaria_drive_scans
  add column if not exists analysis_markdown text,
  add column if not exists analyzed_at timestamptz;
create index if not exists solmaria_drive_scan_files_processing_idx
  on public.solmaria_drive_scan_files(scan_id, processing_status, name);