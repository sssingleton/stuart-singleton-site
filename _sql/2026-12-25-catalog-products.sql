-- What each asset could become: one row per asset and product ("bookmark" first). Any product and any kind of asset fits.
-- `fit` is a script's guess at the shape only, apart from Stuart's star rating. `pick` is a yes or no after looking, and Stuart's wins.
create table if not exists catalog.products (
  asset_id text not null references catalog.assets (id) on delete cascade,
  product text not null,
  fit smallint check (fit between 0 and 100),
  crop jsonb,                 -- [left, top, width, height] as shares of the picture
  pick boolean,
  picked_by text check (picked_by in ('stuart', 'claude')),
  note text,
  needs text,                 -- what has to be settled before it can be sold
  method text,
  made_at timestamptz not null default now(),
  primary key (asset_id, product)
);

-- Rows: [{id, product, fit, crop, method}] from a script, or [{id, product, pick, by, note, needs}] after looking. A field left out or null keeps its value;
-- Claude's note goes when Stuart's pick replaces it.
create or replace function catalog.save_products(p_rows jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare n int;
begin
  insert into catalog.products as t (asset_id, product, fit, crop, pick, picked_by, note, needs, method)
  select a.id, r->>'product', (r->>'fit')::smallint, nullif(r->'crop', 'null'), (r->>'pick')::boolean, case when coalesce(r->>'pick', r->>'note') is not null then coalesce(r->>'by', 'claude') end, r->>'note', r->>'needs', r->>'method'
  from jsonb_array_elements(p_rows) r join catalog.assets a on a.id = r->>'id' where r->>'product' <> ''
  on conflict (asset_id, product) do update set
    fit = coalesce(excluded.fit, t.fit), crop = coalesce(excluded.crop, t.crop), method = coalesce(excluded.method, t.method), needs = coalesce(excluded.needs, t.needs),
    pick = case when t.picked_by = 'stuart' and excluded.picked_by is distinct from 'stuart' then t.pick else coalesce(excluded.pick, t.pick) end,
    note = case when t.picked_by = 'stuart' and excluded.picked_by is distinct from 'stuart' then t.note
      when excluded.pick is not null and excluded.picked_by = 'stuart' and t.picked_by = 'claude' then excluded.note else coalesce(excluded.note, t.note) end,
    picked_by = case when t.picked_by = 'stuart' then t.picked_by else coalesce(excluded.picked_by, t.picked_by) end, made_at = now()
  where (coalesce(excluded.fit, t.fit), coalesce(excluded.crop, t.crop), coalesce(excluded.method, t.method), coalesce(excluded.needs, t.needs)) is distinct from (t.fit, t.crop, t.method, t.needs)
     or (excluded.picked_by is not null and (t.picked_by is distinct from 'stuart' or excluded.picked_by = 'stuart')
         and (coalesce(excluded.pick, t.pick), case when excluded.pick is not null and excluded.picked_by = 'stuart' and t.picked_by = 'claude' then excluded.note else coalesce(excluded.note, t.note) end, excluded.picked_by) is distinct from (t.pick, t.note, t.picked_by));
  get diagnostics n = row_count; return jsonb_build_object('changed', n);
end $$;

-- The best photos for a product: picks first, then fit. Hidden photos and ones turned down stay out.
create or replace function catalog.best_for(p jsonb) returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(x), '[]') from (
    select jsonb_strip_nulls(jsonb_build_object('id', t.asset_id, 'title', ph.title, 'place', ph.place, 'fit', t.fit, 'picked_by', t.picked_by, 'stars', f.rating, 'for_sale', ph.for_sale, 'needs', t.needs, 'note', t.note, 'crop', t.crop)) x
    from catalog.products t join catalog.assets a on a.id = t.asset_id and a.source = 'site-photos' join public.photos ph on ph.id = a.source_key::bigint
      left join public.photo_favorites f on f.photo_id = ph.id
    where t.product = p->>'product' and t.pick is distinct from false and not ph.hidden and a.same_as is null
    order by (t.pick and t.picked_by = 'stuart') desc nulls last, t.pick desc nulls last, (t.needs is null) desc, t.fit desc nulls last limit least(coalesce((p->>'limit')::int, 24), 200)) q
$$;

-- Each record shows its products, and scripts can save and ask. Adds to the functions in 2026-12-23-catalog.sql; safe to run twice.
do $do$
declare s text;
begin
  s := pg_get_functiondef('catalog.record(text)'::regprocedure);
  if position('catalog.products' in s) = 0 then
    s := replace(s, $a$'pairs_with', ($a$, $b$'products', (select jsonb_object_agg(product, jsonb_strip_nulls(to_jsonb(t) - 'asset_id' - 'product')) from catalog.products t where asset_id = a.id),
    'pairs_with', ($b$);
    if position('catalog.products' in s) = 0 then raise exception 'record() changed, nothing added'; end if;
    execute s;
  end if;
  s := pg_get_functiondef('catalog.api(text,jsonb)'::regprocedure);
  if position('best_for' in s) = 0 then
    s := replace(s, $a$when 'ping' then$a$, $b$when 'products' then catalog.save_products(p->'rows')
    when 'best_for' then catalog.best_for(p)
    when 'ping' then$b$);
    if position('best_for' in s) = 0 then raise exception 'api() changed, nothing added'; end if;
    execute s;
  end if;
end $do$;

revoke all on catalog.products from public, anon, authenticated;
grant all on catalog.products to service_role;
revoke all on function catalog.save_products(jsonb), catalog.best_for(jsonb) from public, anon, authenticated;
grant execute on function catalog.save_products(jsonb), catalog.best_for(jsonb) to service_role;
