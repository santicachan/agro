-- Marketplace: categorías Campos a la venta y Estancias a la venta, más hectáreas en la ficha.
-- ADDITIVE ONLY: new category rows and a nullable column.

insert into public.listing_categories (slug, name, parent_slug, sort) values
  ('campos', 'Campos a la venta', null, 5),
  ('estancias', 'Estancias a la venta', null, 6)
on conflict (slug) do nothing;

alter table public.listings add column if not exists hectares numeric(12,2);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'listings_hectares_check') then
    alter table public.listings add constraint listings_hectares_check
      check (hectares is null or hectares > 0);
  end if;
end $$;

-- Sellers can update the new field (column grants are explicit on listings).
grant update (hectares) on public.listings to authenticated;
