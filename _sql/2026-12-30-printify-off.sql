-- SWITCH OFF: posters go back to Prodigi at their old prices, and postcards and the 24x36 poster stop selling. Safe to run twice.
-- Orders already at Printify finish there. The hourly quote-sweep refills Prodigi's shipping numbers; until it has, a poster can't be bought.
begin;
delete from public.prodigi_quotes where carrier = 'Printify';
update public.print_products p set printify = null, active = v.active, quote_sweep = v.active, price_cents = v.price, set_price_cents = v.set_price,
  countries = v.countries, attributes = '{"paperType":"Silk"}', updated_at = now()
from (values
  ('GLOBAL-BLP-8X12', true, 3500, 2100, '{AT,AU,BE,BG,CH,CZ,DE,DK,EE,ES,FI,FR,GB,GR,HR,HU,IE,IS,IT,LT,LU,LV,NL,NO,NZ,PL,PT,RO,SE,SI,SK,US}'::text[]),
  ('GLOBAL-BLP-12X18', true, 3900, 2400, '{AT,BE,BG,CH,CZ,DE,DK,EE,ES,FI,FR,GB,GR,HR,HU,IE,IS,IT,LT,LU,LV,NL,NO,PL,PT,RO,SE,SI,SK,US}'),
  ('GLOBAL-BLP-16X24', true, 4500, 3000, '{AT,BE,BG,CH,CZ,DE,DK,EE,ES,FI,FR,GB,GR,HR,HU,IE,IS,IT,LT,LU,LV,NL,NO,PL,PT,RO,SE,SI,SK,US}'),
  ('GLOBAL-BLP-24X36', false, 100, null, '{}')) v(sku, active, price, set_price, countries)
where p.sku = v.sku and p.printify is not null;
update public.print_products set active = false, printify = null, updated_at = now() where sku like 'PF-POSTCARD-%';
commit;
