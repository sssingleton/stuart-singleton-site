-- SWITCH ON: posters move from Prodigi to Printify, and postcards and the 24x36 poster go on sale.
-- Only after Stuart says go, with create-checkout-session v41, stripe-webhook v35 and printify-shipping v1 live. Safe to run twice.
-- Numbers read from Printify on 2026-12-29 (satin poster 1697, postcards 1073 on paper coated on both sides, provider 99).
-- Undo: 2026-12-30-printify-off.sql.
begin;
create temp table want on commit drop as
with small as ( -- 8x12, 12x18, 16x24
  select jsonb_object_agg(c, case when c = 'US' then '[699,99]' when c = 'CA' then '[1209,299]'
    when c = any ('{FI,AT,BE,BG,HR,CZ,FR,GR,HU,IT,MT,NL,PL,PT,RO,SK,SI,ES,IE,DE,DK,LV,LT,SE,EE}') then '[1569,299]' else '[1219,299]' end::jsonb) ship
  from unnest('{US,CA,AU,NZ,JP,PH,IN,GB,IE,FR,DE,NL,BE,LU,ES,PT,IT,AT,CH,DK,SE,NO,FI,IS,PL,CZ,SK,HU,SI,HR,RO,BG,GR,EE,LV,LT,MT}'::text[]) c
), large as ( -- 24x36: no rate for Canada
  select jsonb_object_agg(c, case when c = 'US' then '[1319,99]' else '[1319,499]' end::jsonb) ship from small, jsonb_object_keys(small.ship) c where c <> 'CA'
)
select v.sku, v.label, v.price, v.short_in::numeric, v.long_in::numeric, v.sort, v.cost, jsonb_build_object('blueprint', 1697, 'provider', 99,
    'tall', jsonb_build_object('variant', v.variant, 'w', v.w, 'h', v.h), 'ship', case when v.long_in = 36 then large.ship else small.ship end) printify
  from small, large, (values
    ('GLOBAL-BLP-8X12', 'Poster — 8×12"', 2300, 8, 12, 80, 687, 116645, 2430, 3645),
    ('GLOBAL-BLP-12X18', 'Poster — 12×18"', 2500, 12, 18, 81, 769, 116646, 3630, 5445),
    ('GLOBAL-BLP-16X24', 'Poster — 16×24"', 2700, 16, 24, 82, 867, 116647, 4830, 7245),
    ('GLOBAL-BLP-24X36', 'Poster — 24×36"', 4900, 24, 36, 84, 1606, 116648, 7260, 10890)) v(sku, label, price, short_in, long_in, sort, cost, variant, w, h)
union all
select 'PF-POSTCARD-' || n, 'Postcards, pack of ' || n || ' — 4.25×5.5"', price, 4.25, 5.5, sort, cost, jsonb_build_object('blueprint', 1073, 'provider', 99, 'trim', 0.27,
    'tall', jsonb_build_object('variant', tall, 'w', 1350, 'h', 1725), 'wide', jsonb_build_object('variant', wide, 'w', 1725, 'h', 1350), 'ship', jsonb_build_object('US', jsonb_build_array(ship1, ship2)))
  from (values (10, 3200, 90, 1073, 81771, 80963, 699, 289), (30, 4200, 91, 1427, 81772, 80964, 1009, 309), (50, 5600, 92, 1923, 81773, 80965, 1279, 529)) v(n, price, sort, cost, tall, wide, ship1, ship2);

-- price_cents is the older all-in price, which only tabs opened before Dec 19 and client galleries use: print plus US shipping, US only.
insert into public.print_products as p (sku, family, label, price_cents, set_price_cents, short_in, long_in, ratio, min_dpi, attributes, option_attributes, countries, channel, shipping_method, active, sort, notes, quote_sweep, printify)
select sku, case when sku like 'PF-%' then 'postcard' else 'poster' end, label, price + (ceil((printify->'ship'->'US'->>0)::numeric / 100) * 100)::int, price, short_in, long_in, round(long_in / short_in, 4), 150,
  '{}', '{}', '{US}', 'public', 'Standard', true, sort, 'Printify.', false, printify from want
on conflict (sku) do update set label = excluded.label, price_cents = excluded.price_cents, set_price_cents = excluded.set_price_cents, countries = excluded.countries,
  active = true, quote_sweep = false, printify = excluded.printify, notes = excluded.notes, updated_at = now();

-- What each one costs to make and ship, so referral shares (payout_record) use Printify's numbers.
insert into public.prodigi_quotes as q (sku, country, ok, items_cents, shipping_cents, tax_cents, total_cents, cost_cents, carrier, method, quoted_at)
select sku, s.key, true, cost, (s.value->>0)::int, 0, cost + (s.value->>0)::int, cost + (s.value->>0)::int, 'Printify', 'Standard', now() from want, jsonb_each(printify->'ship') s
on conflict (sku, country) do update set ok = true, items_cents = excluded.items_cents, shipping_cents = excluded.shipping_cents, tax_cents = 0, total_cents = excluded.total_cents,
  cost_cents = excluded.cost_cents, carrier = 'Printify', ships_from = null, method = 'Standard', error = null, quoted_at = now();
commit;
