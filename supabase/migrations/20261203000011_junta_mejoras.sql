-- Mejoras de la junta (dic-2026). ADDITIVE ONLY: new nullable columns, new tables,
-- wider checks (every existing value stays valid), extra RLS policies for guests
-- and create_document extended with the new fields (same behaviour otherwise).

-- ───────────────────────────────────────────── 1. Medios de pago unificados
-- Unified list: contado, efectivo, cheque_30, cheque_60, cheque_90, canje, tarjeta (Tarjeta/Nera).
-- Legacy values (transferencia, cheque, echeq, granos, insumo, vehiculo) stay valid for old rows;
-- retencion stays for withholdings.
alter table public.payment_items drop constraint if exists payment_items_method_check;
alter table public.payment_items add constraint payment_items_method_check
  check (method in ('contado','efectivo','cheque_30','cheque_60','cheque_90','canje','tarjeta','retencion',
                    'transferencia','cheque','echeq','granos','insumo','vehiculo'));
alter table public.payment_items add column if not exists notes text;               -- observación (obligatoria en canje)
alter table public.payment_items add column if not exists withholding_type text;    -- iibb | ganancias | percepcion | iva | suss | otra
alter table public.payment_items add column if not exists withholding_number text;  -- nº de certificado / constancia
alter table public.payment_items add column if not exists swap_id uuid references public.grain_swaps(id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'payment_items_withholding_type_check') then
    alter table public.payment_items add constraint payment_items_withholding_type_check
      check (withholding_type is null or withholding_type in ('iibb','ganancias','percepcion','iva','suss','otra'));
  end if;
end $$;

-- ───────────────────────────────────────────── 2. Tipo de pago en el comprobante
alter table public.documents add column if not exists payment_method text;  -- same list as payment_items.method
alter table public.documents add column if not exists payment_terms text;   -- cómo se paga exactamente (partes, plazos, notas)
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'documents_payment_method_check') then
    alter table public.documents add constraint documents_payment_method_check
      check (payment_method is null or payment_method in ('contado','efectivo','cheque_30','cheque_60','cheque_90','canje','tarjeta','mixto'));
  end if;
end $$;

-- ───────────────────────────────────────────── 3. Factura de compra: nº del emisor + adjunto
alter table public.documents add column if not exists issuer_invoice_number text;  -- tal cual figura en la factura del proveedor
alter table public.documents add column if not exists attachment_path text;        -- storage: campagrox-docs/<org_id>/...
alter table public.documents add column if not exists attachment_name text;

-- ───────────────────────────────────────────── 4. Lote y vencimiento por renglón
alter table public.document_lines add column if not exists lot_number text;
alter table public.document_lines add column if not exists lot_expiry date;

-- ───────────────────────────────────────────── 5. Motivo de la ND
alter table public.documents add column if not exists nd_reason text;
alter table public.documents add column if not exists nd_reason_detail text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'documents_nd_reason_check') then
    alter table public.documents add constraint documents_nd_reason_check
      check (nd_reason is null or nd_reason in ('cheque_rechazado','diferencia_cambio','gastos_administrativos','otros'));
  end if;
end $$;

-- ───────────────────────────────────────────── Extra: cuentas bancarias (origen / destino)
create table if not exists public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  holder text not null,          -- titular (ej. Juan)
  bank text,
  account_type text,             -- CA / CC
  number text,
  cbu text,
  alias text,
  currency text not null default 'ARS',
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists bank_accounts_org_idx on public.bank_accounts(org_id);
alter table public.bank_accounts enable row level security;
drop policy if exists "tenant read" on public.bank_accounts;
drop policy if exists "tenant write" on public.bank_accounts;
drop policy if exists "tenant update" on public.bank_accounts;
drop policy if exists "tenant delete" on public.bank_accounts;
create policy "tenant read" on public.bank_accounts for select using (public.is_member(org_id) and public.org_has_crm(org_id));
create policy "tenant write" on public.bank_accounts for insert with check (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id));
create policy "tenant update" on public.bank_accounts for update using (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id));
create policy "tenant delete" on public.bank_accounts for delete using (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id));
grant select, insert, update, delete on public.bank_accounts to authenticated;

alter table public.payment_items add column if not exists bank_account_id uuid references public.bank_accounts(id) on delete set null;
alter table public.documents add column if not exists bank_account_id uuid references public.bank_accounts(id) on delete set null;

-- ───────────────────────────────────────────── 8. Portal de clientes invitados
create table if not exists public.party_guests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  party_id uuid not null references public.parties(id) on delete cascade,
  email text not null,
  user_id uuid references auth.users(id) on delete set null,
  can_edit boolean not null default false,
  notify boolean not null default true,
  invited_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_login_at timestamptz
);
create unique index if not exists party_guests_party_email_uidx on public.party_guests(party_id, lower(email));
create index if not exists party_guests_email_idx on public.party_guests(lower(email));
alter table public.party_guests enable row level security;

/** The signed-in user is an active guest of that party (matched by verified auth email). */
create or replace function public.is_party_guest(p_party uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from party_guests g
     where g.party_id = p_party and g.revoked_at is null
       and (g.user_id = auth.uid() or lower(g.email) = lower(coalesce(auth.jwt()->>'email', '')))
       and org_has_crm(g.org_id));
$$;

create or replace function public.is_party_guest_editor(p_party uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from party_guests g
     where g.party_id = p_party and g.revoked_at is null and g.can_edit
       and (g.user_id = auth.uid() or lower(g.email) = lower(coalesce(auth.jwt()->>'email', '')))
       and org_has_crm(g.org_id));
$$;

/** Guests only see Gestión documents of their party (Blanco only as totals, see guest_party_summary). */
create or replace function public.guest_can_read_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from documents d where d.id = p_doc and d.ledger = 'gestion' and public.is_party_guest(d.party_id));
$$;

drop policy if exists "admins manage guests" on public.party_guests;
drop policy if exists "guest reads own invitation" on public.party_guests;
create policy "admins manage guests" on public.party_guests for all
  using (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id))
  with check (public.has_role(org_id, array['owner','admin']) and public.org_has_crm(org_id));
create policy "guest reads own invitation" on public.party_guests for select
  using (revoked_at is null and (user_id = auth.uid() or lower(email) = lower(coalesce(auth.jwt()->>'email', ''))));
grant select, insert, update, delete on public.party_guests to authenticated;

-- Read-only guest access, enforced in the database (permissive policies OR'ed with "tenant read").
drop policy if exists "guest read" on public.parties;
create policy "guest read" on public.parties for select using (public.is_party_guest(id));
drop policy if exists "guest read" on public.documents;
create policy "guest read" on public.documents for select using (ledger = 'gestion' and public.is_party_guest(party_id));
drop policy if exists "guest read" on public.document_lines;
create policy "guest read" on public.document_lines for select using (public.guest_can_read_document(document_id));
drop policy if exists "guest read" on public.payment_items;
create policy "guest read" on public.payment_items for select using (public.guest_can_read_document(document_id));
drop policy if exists "guest read" on public.applications;
create policy "guest read" on public.applications for select
  using (public.guest_can_read_document(invoice_document_id) or public.guest_can_read_document(payment_document_id));

-- History: one immutable row per movement event (date + time + who).
create table if not exists public.movement_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  party_id uuid references public.parties(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  ledger text,
  kind text not null check (kind in ('created','note_updated','status_changed')),
  actor uuid,
  actor_email text,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists movement_events_party_idx on public.movement_events(party_id, at desc);
alter table public.movement_events enable row level security;
drop policy if exists "tenant read" on public.movement_events;
drop policy if exists "guest read" on public.movement_events;
create policy "tenant read" on public.movement_events for select using (public.is_member(org_id) and public.org_has_crm(org_id));
create policy "guest read" on public.movement_events for select using (ledger = 'gestion' and public.is_party_guest(party_id));
grant select on public.movement_events to authenticated;

create or replace function public.log_movement_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into movement_events(org_id, party_id, document_id, ledger, kind, actor, actor_email, detail)
    values (new.org_id, new.party_id, new.id, new.ledger, 'created', auth.uid(), auth.jwt()->>'email',
            jsonb_build_object('type', new.type, 'total', new.total, 'currency', new.currency, 'number', new.number));
  elsif new.notes is distinct from old.notes then
    insert into movement_events(org_id, party_id, document_id, ledger, kind, actor, actor_email, detail)
    values (new.org_id, new.party_id, new.id, new.ledger, 'note_updated', auth.uid(), auth.jwt()->>'email',
            jsonb_build_object('notes', new.notes));
  elsif new.status is distinct from old.status then
    insert into movement_events(org_id, party_id, document_id, ledger, kind, actor, actor_email, detail)
    values (new.org_id, new.party_id, new.id, new.ledger, 'status_changed', auth.uid(), auth.jwt()->>'email',
            jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return new;
end $$;
drop trigger if exists documents_movement_events on public.documents;
create trigger documents_movement_events after insert or update on public.documents
  for each row execute function public.log_movement_event();

/** Marmolada for a guest: balances per ledger of their party (Blanco only as a total, never its detail). */
create or replace function public.guest_party_summary(p_party uuid)
returns table(ledger text, balance numeric, movements bigint, org_name text, party_name text, base_currency text)
language sql stable security definer set search_path = public as $$
  select l.ledger,
         coalesce((select round(sum(m.amount), 2) from account_movements m where m.party_id = p_party and m.ledger = l.ledger), 0),
         (select count(*) from account_movements m where m.party_id = p_party and m.ledger = l.ledger),
         o.name, p.name, o.base_currency
    from parties p join organizations o on o.id = p.org_id
   cross join (values ('blanco'), ('gestion')) as l(ledger)
   where p.id = p_party and public.is_party_guest(p_party);
$$;

/** Guests with edit permission can change the observaciones of a Gestión movement of their party. */
create or replace function public.guest_update_document_notes(p_doc uuid, p_notes text) returns void
language plpgsql security definer set search_path = public as $$
declare v_party uuid;
begin
  select party_id into v_party from documents where id = p_doc and ledger = 'gestion';
  if v_party is null or not public.is_party_guest_editor(v_party) then
    raise exception 'GUEST: no tenés permiso para modificar este movimiento' using errcode = 'P0001';
  end if;
  update documents set notes = left(p_notes, 2000) where id = p_doc;
end $$;

/** Links the invitation to the signed-in user (first login). */
create or replace function public.claim_guest_invitations() returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if auth.uid() is null then return 0; end if;
  update party_guests set user_id = auth.uid(), last_login_at = now()
   where revoked_at is null and lower(email) = lower(coalesce(auth.jwt()->>'email', ''))
     and (user_id is null or user_id = auth.uid());
  get diagnostics v_n = row_count;
  return v_n;
end $$;

grant execute on function public.is_party_guest(uuid), public.is_party_guest_editor(uuid), public.guest_can_read_document(uuid),
  public.guest_party_summary(uuid), public.guest_update_document_notes(uuid, text), public.claim_guest_invitations() to authenticated;

-- Email notifications to guests (sent by the app; this is the outbox / audit).
create table if not exists public.guest_notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  guest_id uuid references public.party_guests(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  email text not null,
  status text not null check (status in ('sent','failed','no_provider')),
  error text,
  created_at timestamptz not null default now()
);
alter table public.guest_notifications enable row level security;
drop policy if exists "tenant read" on public.guest_notifications;
drop policy if exists "tenant write" on public.guest_notifications;
create policy "tenant read" on public.guest_notifications for select using (public.is_member(org_id) and public.org_has_crm(org_id));
create policy "tenant write" on public.guest_notifications for insert with check (public.has_role(org_id, array['owner','admin','member']) and public.org_has_crm(org_id));
grant select, insert on public.guest_notifications to authenticated;

-- ───────────────────────────────────────────── Storage: adjuntos de comprobantes (privado, por org)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('campagrox-docs', 'campagrox-docs', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;

create policy "docs members read" on storage.objects for select to authenticated
  using (bucket_id = 'campagrox-docs' and public.is_member(((storage.foldername(name))[1])::uuid));
create policy "docs members upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'campagrox-docs' and public.has_role(((storage.foldername(name))[1])::uuid, array['owner','admin','member']));
create policy "docs admins delete" on storage.objects for delete to authenticated
  using (bucket_id = 'campagrox-docs' and public.has_role(((storage.foldername(name))[1])::uuid, array['owner','admin']));

-- ───────────────────────────────────────────── create_document: new fields (rest unchanged)
create or replace function public.create_document(
  p_doc jsonb,
  p_lines jsonb default '[]'::jsonb,
  p_payments jsonb default '[]'::jsonb,
  p_applications jsonb default '[]'::jsonb,
  p_fx_notes jsonb default '[]'::jsonb
) returns uuid
language plpgsql security invoker set search_path = public as $$
declare
  v_id uuid;
  v_org uuid := (p_doc->>'org_id')::uuid;
  v_ledger text := coalesce(nullif(p_doc->>'ledger',''), 'blanco');
  v_currency text := coalesce(p_doc->>'currency','ARS');
  v_line jsonb;
  v_pay jsonb;
  v_app jsonb;
  v_cheque uuid;
  v_note jsonb;
  v_note_id uuid;
  v_issue date := coalesce(nullif(p_doc->>'issue_date','')::date, current_date);
  v_bcra record;
  v_method text;
  v_days int;
begin
  select b.date, b.rate into v_bcra from bcra_rates b where b.date <= v_issue order by b.date desc limit 1;
  insert into documents(org_id, party_id, type, letter, point_of_sale, number, issue_date, due_date, currency, fx_rate,
                        net, vat, other_taxes, total, status, source_document_id, notes, created_by, concept, meta, ledger, usd_rate,
                        bcra_rate, bcra_rate_date, payment_method, payment_terms, issuer_invoice_number, attachment_path,
                        attachment_name, nd_reason, nd_reason_detail, bank_account_id)
  values (v_org, (p_doc->>'party_id')::uuid, p_doc->>'type', nullif(p_doc->>'letter',''),
          coalesce((p_doc->>'point_of_sale')::int, 1), nullif(p_doc->>'number','')::bigint, v_issue,
          nullif(p_doc->>'due_date','')::date, v_currency, coalesce((p_doc->>'fx_rate')::numeric, 1),
          coalesce((p_doc->>'net')::numeric, 0), coalesce((p_doc->>'vat')::numeric, 0), coalesce((p_doc->>'other_taxes')::numeric, 0),
          coalesce((p_doc->>'total')::numeric, 0), coalesce(p_doc->>'status','issued'),
          nullif(p_doc->>'source_document_id','')::uuid, p_doc->>'notes', auth.uid(),
          nullif(p_doc->>'concept',''), coalesce(p_doc->'meta', '{}'::jsonb), v_ledger,
          coalesce(nullif(p_doc->>'usd_rate','')::numeric, case when v_currency = 'USD' then (p_doc->>'fx_rate')::numeric else v_bcra.rate end),
          coalesce(nullif(p_doc->>'bcra_rate','')::numeric, v_bcra.rate),
          coalesce(nullif(p_doc->>'bcra_rate_date','')::date, v_bcra.date),
          nullif(p_doc->>'payment_method',''), nullif(p_doc->>'payment_terms',''), nullif(p_doc->>'issuer_invoice_number',''),
          nullif(p_doc->>'attachment_path',''), nullif(p_doc->>'attachment_name',''),
          nullif(p_doc->>'nd_reason',''), nullif(p_doc->>'nd_reason_detail',''), nullif(p_doc->>'bank_account_id','')::uuid)
  returning id into v_id;

  if nullif(p_doc->>'source_document_id','') is not null and exists (
       select 1 from documents s where s.id = (p_doc->>'source_document_id')::uuid and s.ledger <> v_ledger) then
    raise exception 'LEDGER: el comprobante asociado pertenece a otra cuenta (Blanco / Gestión)' using errcode = 'P0001';
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    insert into document_lines(document_id, org_id, product_id, description, quantity, unit, unit_price, vat_rate, net, vat, lot_number, lot_expiry)
    values (v_id, v_org, nullif(v_line->>'product_id','')::uuid, v_line->>'description', (v_line->>'quantity')::numeric,
            coalesce(v_line->>'unit','u'), (v_line->>'unit_price')::numeric, (v_line->>'vat_rate')::numeric,
            (v_line->>'net')::numeric, (v_line->>'vat')::numeric,
            nullif(v_line->>'lot_number',''), nullif(v_line->>'lot_expiry','')::date);
  end loop;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_cheque := nullif(v_pay->>'cheque_id','')::uuid;
    v_method := v_pay->>'method';
    v_days := case v_method when 'cheque_30' then 30 when 'cheque_60' then 60 when 'cheque_90' then 90 else null end;
    if v_method in ('cheque','echeq','cheque_30','cheque_60','cheque_90') then
      if v_cheque is null then
        insert into cheques(org_id, kind, electronic, bank, number, drawer_name, drawer_tax_id, amount, issue_date, payment_date, status,
                            received_document_id, received_from, delivered_document_id, delivered_to, currency)
        values (v_org,
                case when p_doc->>'type' = 'orden_pago' then 'propio' else 'tercero' end,
                v_method = 'echeq' or coalesce((v_pay->'cheque'->>'electronic')::boolean, false),
                v_pay->'cheque'->>'bank', v_pay->'cheque'->>'number',
                v_pay->'cheque'->>'drawer_name', v_pay->'cheque'->>'drawer_tax_id', coalesce(nullif(v_pay->>'amount_currency','')::numeric, (v_pay->>'amount')::numeric),
                nullif(v_pay->'cheque'->>'issue_date','')::date,
                coalesce(nullif(v_pay->'cheque'->>'payment_date','')::date, v_issue + coalesce(v_days, 0)),
                case when p_doc->>'type' = 'orden_pago' then 'emitido' else 'en_cartera' end,
                case when p_doc->>'type' = 'orden_pago' then null else v_id end,
                case when p_doc->>'type' = 'orden_pago' then null else (p_doc->>'party_id')::uuid end,
                case when p_doc->>'type' = 'orden_pago' then v_id else null end,
                case when p_doc->>'type' = 'orden_pago' then (p_doc->>'party_id')::uuid else null end,
                coalesce(nullif(v_pay->>'currency',''), v_currency))
        returning id into v_cheque;
      else
        update cheques set status = 'endosado', delivered_document_id = v_id, delivered_to = (p_doc->>'party_id')::uuid
          where id = v_cheque and org_id = v_org and status = 'en_cartera';
        if not found then raise exception 'El cheque seleccionado ya no está en cartera'; end if;
      end if;
    end if;
    insert into payment_items(document_id, org_id, method, amount, cheque_id, reference, currency, fx_rate, amount_currency,
                              notes, withholding_type, withholding_number, swap_id, bank_account_id)
    values (v_id, v_org, v_method, (v_pay->>'amount')::numeric, v_cheque, v_pay->>'reference',
            nullif(v_pay->>'currency',''), nullif(v_pay->>'fx_rate','')::numeric, nullif(v_pay->>'amount_currency','')::numeric,
            nullif(v_pay->>'notes',''), nullif(v_pay->>'withholding_type',''), nullif(v_pay->>'withholding_number',''),
            nullif(v_pay->>'swap_id','')::uuid, nullif(v_pay->>'bank_account_id','')::uuid);
  end loop;

  for v_app in select * from jsonb_array_elements(p_applications) loop
    if exists (select 1 from documents i where i.id = (v_app->>'invoice_document_id')::uuid and i.ledger <> v_ledger) then
      raise exception 'LEDGER: no se puede imputar un comprobante de otra cuenta (Blanco / Gestión)' using errcode = 'P0001';
    end if;
    insert into applications(org_id, payment_document_id, invoice_document_id, amount, fx_rate)
    values (v_org, v_id, (v_app->>'invoice_document_id')::uuid, (v_app->>'amount')::numeric, coalesce((v_app->>'fx_rate')::numeric, 1));
  end loop;

  for v_note in select * from jsonb_array_elements(p_fx_notes) loop
    v_note_id := public.create_document(
      (v_note->'doc') || jsonb_build_object('org_id', v_org, 'party_id', p_doc->>'party_id', 'ledger', v_ledger),
      coalesce(v_note->'lines', '[]'::jsonb));
    if v_note->'doc'->>'type' in ('nota_debito_venta','nota_debito_compra') then
      insert into applications(org_id, payment_document_id, invoice_document_id, amount, fx_rate)
      values (v_org, v_id, v_note_id, (v_note->'doc'->>'total')::numeric, 1);
    elsif nullif(v_note->>'apply_to','') is not null then
      insert into applications(org_id, payment_document_id, invoice_document_id, amount, fx_rate)
      values (v_org, v_note_id, (v_note->>'apply_to')::uuid, (v_note->'doc'->>'total')::numeric, 1);
    end if;
  end loop;

  return v_id;
end $$;
