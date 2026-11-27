-- Gestión: batches for "Importar cuenta existente" (one import = one client).
-- Additive only: new table, indexes, RLS and grants. Does not alter existing
-- documents constraints or assign_document_number.

create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  party_id uuid not null references public.parties(id) on delete cascade,
  note text,
  file_name text,
  created_by uuid references auth.users(id),
  status text not null default 'confirmed' check (status in ('draft','confirmed','cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists import_batches_org_party_idx on public.import_batches (org_id, party_id, created_at desc);

alter table public.import_batches enable row level security;

drop policy if exists "tenant read" on public.import_batches;
drop policy if exists "tenant write" on public.import_batches;
drop policy if exists "tenant update" on public.import_batches;
drop policy if exists "tenant delete" on public.import_batches;

create policy "tenant read" on public.import_batches for select
  using (public.is_member(org_id) and public.org_has_crm(org_id));
create policy "tenant write" on public.import_batches for insert
  with check (public.has_role(org_id, array['owner','admin','member']) and public.org_has_crm(org_id));
create policy "tenant update" on public.import_batches for update
  using (public.has_role(org_id, array['owner','admin','member']) and public.org_has_crm(org_id));
create policy "tenant delete" on public.import_batches for delete
  using (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id));

grant select, insert, update, delete on public.import_batches to authenticated;

-- Extra party fields for CUIT autocomplete (all nullable, additive).
alter table public.parties add column if not exists legal_form text;
alter table public.parties add column if not exists activity text;
alter table public.parties add column if not exists admin_email text;
alter table public.parties add column if not exists admin_phone text;
alter table public.parties add column if not exists purchases_email text;
alter table public.parties add column if not exists purchases_phone text;
