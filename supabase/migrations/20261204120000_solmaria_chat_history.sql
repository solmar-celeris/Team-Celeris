create table if not exists public.solmaria_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Nova conversa',
  messages jsonb not null default '[]'::jsonb,
  proposal jsonb,
  sector text,
  workflow_type text not null default 'documento',
  drive_folder_id text,
  drive_folder_name text,
  template_file_id text,
  template_file_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint solmaria_conversations_messages_is_array check (jsonb_typeof(messages) = 'array')
);
create index if not exists solmaria_conversations_user_updated_idx
  on public.solmaria_conversations (user_id, updated_at desc);
alter table public.solmaria_conversations enable row level security;
drop policy if exists "Users can read their own SolMarIA conversations" on public.solmaria_conversations;
create policy "Users can read their own SolMarIA conversations"
  on public.solmaria_conversations for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Users can create their own SolMarIA conversations" on public.solmaria_conversations;
create policy "Users can create their own SolMarIA conversations"
  on public.solmaria_conversations for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users can update their own SolMarIA conversations" on public.solmaria_conversations;
create policy "Users can update their own SolMarIA conversations"
  on public.solmaria_conversations for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users can delete their own SolMarIA conversations" on public.solmaria_conversations;
create policy "Users can delete their own SolMarIA conversations"
  on public.solmaria_conversations for delete to authenticated
  using ((select auth.uid()) = user_id);
grant select, insert, update, delete on public.solmaria_conversations to authenticated;
