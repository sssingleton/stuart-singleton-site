-- Referral shares and model royalties come out of net, not the price (Stuart, Dec 26 2026). Run after 2026-12-26-payouts.sql.
-- Safe to run twice. Deploy payouts v2 right after: v1 can't call the new payout_record.
set local lock_timeout = '3s';

drop function if exists public.payout_record(text, text, timestamptz, text, numeric, numeric, boolean);
-- Records one paid order once. p_discount = share taken off a downloads-only order by a promotion code.
-- p_fee = Stripe's card fee as a share of the whole payment, so each item carries its part of it.
create or replace function public.payout_record(p_sid text, p_charge text, p_paid_at timestamptz, p_buyer text, p_discount numeric, p_fee numeric, p_refunded numeric, p_blocked boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare s public.payout_settings; po public.print_orders; pr public.preset_orders; r public.payout_people;
  v_items jsonb; v_when timestamptz; v_base integer; v_pct numeric; v_problem text; v_free timestamptz;
begin
  select * into s from public.payout_settings where id = 1;
  if s.started_at is null then return 'not started'; end if;
  if p_fee is null or p_fee < 0 or p_fee >= 1 then raise exception 'The card fee on this order isn''t known yet'; end if;
  select * into po from public.print_orders where stripe_session_id = p_sid and gallery_id is null;
  select * into pr from public.preset_orders where stripe_session_id = p_sid;
  if po.id is null and pr.id is null then return 'no order'; end if;
  -- Downloads arrive first in a mixed cart, before the prints have an address. After 3 days something is wrong with the prints.
  if po.status = 'pending' and p_paid_at > now() - interval '3 days' then return 'waiting'; end if;
  v_when := coalesce(po.created_at, pr.created_at);
  if v_when < s.started_at then return 'before start'; end if;
  insert into public.payout_orders (session_id, charge_id, paid_at) values (p_sid, p_charge, p_paid_at) on conflict do nothing;
  if not found then return 'already'; end if;
  v_free := p_paid_at + make_interval(days => s.hold_days);
  v_items := case when jsonb_typeof(po.items) = 'array' then po.items else '[]'::jsonb end;
  if po.status = 'cancelled' then v_items := '[]'::jsonb;
  elsif po.status = 'pending' then
    v_problem := 'This order was paid, but its prints never went through, so no print share was worked out';
    v_items := '[]'::jsonb;
  elsif po.id is not null and (v_items = '[]'::jsonb or exists (select 1 from jsonb_array_elements(v_items) i where i->>'unit_cents' is null)) then
    v_problem := 'Print prices are missing on this order, so no print share was worked out';
    v_items := '[]'::jsonb;
  end if;
  -- What is left of each line: its price, less its part of the card fee, less what the lab charges to make it with the
  -- lab's tax on that. The lab's shipping stays out, because the buyer pays shipping on top.
  select coalesce(jsonb_agg(i.v || jsonb_build_object('net', case when c.cost is not null then
           greatest(0, round((i.v->>'copies')::integer * ((i.v->>'unit_cents')::integer * (1 - p_fee) - c.cost))) end)), '[]'::jsonb)
    into v_items from jsonb_array_elements(v_items) i(v)
    left join lateral (select nullif(pq.items_cents, 0)::numeric * pq.cost_cents / nullif(pq.items_cents + pq.shipping_cents, 0) cost from public.prodigi_quotes pq
      where pq.sku = i.v->>'sku' and pq.country = upper(po.shipping_address->>'country')) c on true;
  if exists (select 1 from jsonb_array_elements(v_items) i where i->>'net' is null) then
    v_problem := 'The lab''s cost for a print on this order isn''t known, so no print share was worked out';
    v_items := '[]'::jsonb;
  end if;

  -- Referral: whoever's code the order used. Never on their own order.
  select * into r from public.payout_people where id = coalesce(po.ref_person, pr.ref_person);
  if r.id is not null and coalesce(trim(r.email), '') <> '' and lower(trim(r.email)) = lower(trim(coalesce(p_buyer, ''))) then
    v_problem := concat_ws('. ', v_problem, r.name || ' used their own code, so no referral share');
    r := null;
  end if;
  if r.id is not null then
    select coalesce(sum((i->>'net')::integer), 0) into v_base from jsonb_array_elements(v_items) i;
    v_pct := coalesce(r.referral_pct, s.referral_print_pct);
    if floor(v_base * v_pct / 100) > 0 then
      insert into public.payout_earnings (person_id, session_id, kind, base_cents, pct, full_cents, amount_cents, available_on)
      values (r.id, p_sid, 'referral', v_base, v_pct, floor(v_base * v_pct / 100), floor(v_base * v_pct / 100), v_free);
    end if;
    v_base := round(coalesce(pr.amount_total, 0) * (1 - least(1, greatest(0, p_discount))) * (1 - p_fee));
    v_pct := s.referral_digital_pct;
    if floor(v_base * v_pct / 100) > 0 then
      insert into public.payout_earnings (person_id, session_id, kind, base_cents, pct, full_cents, amount_cents, available_on)
      values (r.id, p_sid, 'digital', v_base, v_pct, floor(v_base * v_pct / 100), floor(v_base * v_pct / 100), v_free);
    end if;
  end if;

  -- Royalty: everyone tagged in the photo who had signed a release by then shares one royalty per print.
  insert into public.payout_earnings (person_id, session_id, kind, base_cents, pct, full_cents, amount_cents, available_on)
  select person, p_sid, 'royalty', base, pct, floor(cents), floor(cents), v_free from (
    select l.person, sum(l.cents)::integer base, max(l.pct) pct, sum(l.cents * l.pct / 100 / l.n) cents from (
      select p.id person, (i.v->>'net')::integer cents,
             coalesce(p.royalty_pct, s.royalty_print_pct) pct, count(*) over (partition by i.k) n
      from jsonb_array_elements(v_items) with ordinality i(v, k)
      join public.photos ph on ph.id::text = i.v->>'photo_id'
      join public.payout_people p on p.active and p.release_signed_on <= v_when::date and public.payout_has_tag(ph.tags, p.photo_tag)) l
    group by l.person) q where floor(cents) > 0;

  update public.payout_orders set problem = v_problem where session_id = p_sid;
  perform public.payout_adjust(p_sid, p_refunded, p_blocked);
  return 'recorded';
end $$;

revoke execute on function public.payout_record(text, text, timestamptz, text, numeric, numeric, numeric, boolean) from public, anon, authenticated;
grant execute on function public.payout_record(text, text, timestamptz, text, numeric, numeric, numeric, boolean) to service_role;
