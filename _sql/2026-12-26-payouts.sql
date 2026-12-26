-- Referral and photo-model payouts (2026-12-26). Additive only. Everything here starts switched off:
-- no code works and nothing is recorded until payout_settings.started_at is set from /mr.manager/payouts.
-- Only the service role (the `payouts` and checkout edge functions) can touch any of it.
-- Money rule: a row in payout_earnings is a promise, a row in payout_transfers is money sent.

-- Two order tables get a column below. Give up after 3 seconds rather than make checkouts wait; just run it again.
set local lock_timeout = '3s';

create table if not exists public.payout_settings (
  id integer primary key default 1 check (id = 1),
  is_on boolean not null default false,          -- may money be sent
  auto_pay boolean not null default false,       -- may the daily job send it (never someone's first payout)
  referral_print_pct numeric(5,2) check (referral_print_pct between 0 and 50),
  referral_digital_pct numeric(5,2) check (referral_digital_pct between 0 and 50),
  royalty_print_pct numeric(5,2) check (royalty_print_pct between 0 and 50),
  hold_days integer not null default 30 check (hold_days between 0 and 180),
  min_cents integer not null default 2500 check (min_cents >= 100),
  started_at timestamptz,                        -- orders from here on count; set the first time it is switched on
  updated_at timestamptz not null default now()
);
insert into public.payout_settings (id) values (1) on conflict do nothing;

create table if not exists public.payout_people (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  email text,
  code text unique check (code ~ '^[A-Z0-9][A-Z0-9-]{2,23}$'),   -- referral code, null = not a referrer
  photo_tag text,                                -- tag in photos.tags that means "this person is in the photo"
  release_signed_on date,                        -- signed model release. No date = no royalty
  agreement_signed_on date,                      -- signed payout terms. No date = no payout
  referral_pct numeric(5,2) check (referral_pct between 0 and 50),   -- null = the rate in payout_settings
  royalty_pct numeric(5,2) check (royalty_pct between 0 and 50),
  active boolean not null default true,
  signup_key text unique,                        -- secret in the person's own signup link
  stripe_account text unique,
  stripe_ready boolean not null default false,
  stripe_checked_at timestamptz,
  note text,
  created_at timestamptz not null default now()
);
create unique index if not exists payout_people_tag_idx on public.payout_people (lower(trim(photo_tag)));

create table if not exists public.payout_orders (
  session_id text primary key,                   -- Stripe checkout session
  charge_id text,
  paid_at timestamptz not null,
  refunded numeric not null default 0 check (refunded between 0 and 1),  -- share of the payment given back
  blocked boolean not null default false,        -- open dispute
  problem text,
  checked_at timestamptz not null default now()
);

create table if not exists public.payout_transfers (
  id uuid primary key default gen_random_uuid(), -- also Stripe's idempotency key and transfer_group
  person_id uuid not null references public.payout_people(id),
  amount_cents integer not null check (amount_cents > 0),
  status text not null default 'sending' check (status in ('sending','sent','failed')),
  stripe_transfer text,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  tried_at timestamptz not null default now()    -- whoever is sending it has it to themselves until 8 minutes after this
);
create unique index if not exists payout_transfers_one_at_a_time on public.payout_transfers (person_id) where status = 'sending';

create table if not exists public.payout_earnings (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.payout_people(id),
  session_id text references public.payout_orders(session_id),
  kind text not null check (kind in ('referral','digital','royalty','manual','refund')),
  base_cents integer,
  pct numeric(5,2),
  full_cents integer not null,                   -- before refunds
  amount_cents integer not null,                 -- what is owed now. 'refund' rows are what came back after payment
  status text not null default 'held' check (status in ('held','sending','paid','cancelled')),
  available_on timestamptz not null,
  transfer_id uuid references public.payout_transfers(id),
  refund_of uuid references public.payout_earnings(id),
  note text,
  created_at timestamptz not null default now()
);
create unique index if not exists payout_earnings_once on public.payout_earnings (session_id, person_id, kind) where kind in ('referral','digital','royalty');
create index if not exists payout_earnings_person on public.payout_earnings (person_id, status);
create index if not exists payout_earnings_session on public.payout_earnings (session_id);
create index if not exists payout_earnings_transfer on public.payout_earnings (transfer_id);
create index if not exists payout_earnings_refund_of on public.payout_earnings (refund_of);

alter table public.print_orders add column if not exists ref_person uuid references public.payout_people(id);
alter table public.preset_orders add column if not exists ref_person uuid references public.payout_people(id);
create index if not exists print_orders_ref_person on public.print_orders (ref_person) where ref_person is not null;
create index if not exists preset_orders_ref_person on public.preset_orders (ref_person) where ref_person is not null;

insert into public.app_job_tokens (name, token)
select 'payouts', encode(extensions.gen_random_bytes(32), 'hex')
where not exists (select 1 from public.app_job_tokens where name = 'payouts');

-- ── helpers ──
create or replace function public.payout_has_tag(p_tags text, p_tag text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(trim(p_tag), '') <> '' and exists (
    select 1 from unnest(string_to_array(coalesce(p_tags, ''), ',')) t where lower(trim(t)) = lower(trim(p_tag)));
$$;

create or replace function public.payout_job_ok(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_token, '') <> '' and exists (select 1 from public.app_job_tokens where name = 'payouts' and token = p_token);
$$;

-- Used by the checkouts. Returns the person's id, or null for any code that isn't live.
create or replace function public.payout_code(p_code text) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.payout_people p, public.payout_settings s
  where p.code = upper(trim(p_code)) and p.active and s.started_at is not null;
$$;

create or replace function public.payout_codes_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payout_settings where started_at is not null)
     and exists (select 1 from public.payout_people where code is not null and active);
$$;

-- ── orders → earnings ──
-- Paid orders that owe someone and aren't recorded yet. Client gallery orders never count.
create or replace function public.payout_candidates(p_limit integer default 40) returns text[]
language sql stable security definer set search_path = '' as $$
  with s as (select started_at from public.payout_settings where started_at is not null),
  o as (
    select po.stripe_session_id sid, po.created_at from public.print_orders po, s
    where po.created_at >= s.started_at and po.gallery_id is null and po.status not in ('pending','cancelled')
      and po.stripe_session_id is not null
      and (po.ref_person is not null or exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(po.items) = 'array' then po.items else '[]'::jsonb end) i
        join public.photos ph on ph.id::text = i->>'photo_id'
        join public.payout_people p on p.active and p.release_signed_on <= po.created_at::date and public.payout_has_tag(ph.tags, p.photo_tag)))
    union
    select pr.stripe_session_id, pr.created_at from public.preset_orders pr, s
    where pr.created_at >= s.started_at and pr.ref_person is not null and pr.status <> 'pending' and pr.stripe_session_id is not null)
  select coalesce(array_agg(sid), '{}') from (
    select sid from o where not exists (select 1 from public.payout_orders x where x.session_id = o.sid)
    group by sid order by min(created_at) limit p_limit) q;
$$;

-- What Stripe says has been given back or is disputed → what is still owed. Safe to run any number of times.
create or replace function public.payout_adjust(p_sid text, p_refunded numeric, p_blocked boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare e record; v_target integer; v_back integer; v_owed integer; v_more integer;
begin
  perform 1 from public.payout_orders where session_id = p_sid for update;
  if not found then return; end if;
  update public.payout_orders set refunded = least(1, greatest(0, p_refunded)), blocked = p_blocked, checked_at = now() where session_id = p_sid;
  for e in select * from public.payout_earnings where session_id = p_sid and kind in ('referral','digital','royalty') and status <> 'cancelled' order by id for update loop
    v_target := floor(e.full_cents * (1 - least(1, greatest(0, p_refunded))));
    -- A cancelled one was forgiven: it isn't asked for again, and it isn't given back if the refund is reversed.
    select coalesce(sum(amount_cents), 0), -coalesce(sum(amount_cents) filter (where status <> 'cancelled'), 0) into v_back, v_owed from public.payout_earnings where refund_of = e.id;
    v_more := least(v_target - e.amount_cents - v_back, v_owed);
    if e.status = 'held' then
      update public.payout_earnings set amount_cents = v_target - v_back where id = e.id and amount_cents <> v_target - v_back;
    elsif v_more <> 0 then
      -- Already sent: comes off (or goes back on) this person's next payout.
      insert into public.payout_earnings (person_id, session_id, kind, full_cents, amount_cents, available_on, refund_of, note)
      values (e.person_id, p_sid, 'refund', v_more, v_more, now(), e.id, 'Buyer was refunded after this was paid');
    end if;
  end loop;
end $$;

-- Records one paid order once. p_discount = share taken off a downloads-only order by a promotion code.
create or replace function public.payout_record(p_sid text, p_charge text, p_paid_at timestamptz, p_buyer text, p_discount numeric, p_refunded numeric, p_blocked boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare s public.payout_settings; po public.print_orders; pr public.preset_orders; r public.payout_people;
  v_items jsonb; v_when timestamptz; v_base integer; v_pct numeric; v_problem text; v_free timestamptz;
begin
  select * into s from public.payout_settings where id = 1;
  if s.started_at is null then return 'not started'; end if;
  select * into po from public.print_orders where stripe_session_id = p_sid and gallery_id is null;
  select * into pr from public.preset_orders where stripe_session_id = p_sid;
  if po.id is null and pr.id is null then return 'no order'; end if;
  v_when := coalesce(po.created_at, pr.created_at);
  if v_when < s.started_at then return 'before start'; end if;
  insert into public.payout_orders (session_id, charge_id, paid_at) values (p_sid, p_charge, p_paid_at) on conflict do nothing;
  if not found then return 'already'; end if;
  v_free := p_paid_at + make_interval(days => s.hold_days);
  v_items := case when jsonb_typeof(po.items) = 'array' then po.items else '[]'::jsonb end;
  if po.id is not null and (v_items = '[]'::jsonb or exists (select 1 from jsonb_array_elements(v_items) i where i->>'unit_cents' is null)) then
    v_problem := 'Print prices are missing on this order, so no print share was worked out';
    v_items := '[]'::jsonb;
  end if;

  -- Referral: whoever's code the order used. Never on their own order.
  select * into r from public.payout_people where id = coalesce(po.ref_person, pr.ref_person);
  if r.id is not null and coalesce(trim(r.email), '') <> '' and lower(trim(r.email)) = lower(trim(coalesce(p_buyer, ''))) then
    v_problem := concat_ws('. ', v_problem, r.name || ' used their own code, so no referral share');
    r := null;
  end if;
  if r.id is not null then
    select coalesce(sum((i->>'unit_cents')::integer * (i->>'copies')::integer), 0) into v_base from jsonb_array_elements(v_items) i;
    v_pct := coalesce(r.referral_pct, s.referral_print_pct);
    if floor(v_base * v_pct / 100) > 0 then
      insert into public.payout_earnings (person_id, session_id, kind, base_cents, pct, full_cents, amount_cents, available_on)
      values (r.id, p_sid, 'referral', v_base, v_pct, floor(v_base * v_pct / 100), floor(v_base * v_pct / 100), v_free);
    end if;
    v_base := floor(coalesce(pr.amount_total, 0) * (1 - least(1, greatest(0, p_discount))));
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
      select p.id person, (i.v->>'unit_cents')::integer * (i.v->>'copies')::integer cents,
             coalesce(p.royalty_pct, s.royalty_print_pct) pct, count(*) over (partition by i.k) n
      from jsonb_array_elements(v_items) with ordinality i(v, k)
      join public.photos ph on ph.id::text = i.v->>'photo_id'
      join public.payout_people p on p.active and p.release_signed_on <= v_when::date and public.payout_has_tag(ph.tags, p.photo_tag)) l
    group by l.person) q where floor(cents) > 0;

  update public.payout_orders set problem = v_problem where session_id = p_sid;
  perform public.payout_adjust(p_sid, p_refunded, p_blocked);
  return 'recorded';
end $$;

-- Orders whose refunds and disputes should be looked at again. p_person = everything about to be paid to them.
create or replace function public.payout_recheck(p_person uuid default null, p_limit integer default 40) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('sid', session_id, 'charge', charge_id)), '[]') from (
    select o.session_id, o.charge_id from public.payout_orders o
    where o.charge_id is not null and case when p_person is null
      then o.checked_at < now() - interval '20 hours' and o.paid_at > now() - interval '200 days'
           and exists (select 1 from public.payout_earnings e where e.session_id = o.session_id and e.status <> 'cancelled')
      else exists (select 1 from public.payout_earnings e where e.session_id = o.session_id and e.person_id = p_person and e.status = 'held' and e.available_on <= now()) end
    order by o.checked_at limit case when p_person is null then p_limit else 1000 end) q;
$$;

-- Stripe couldn't be asked about this order. It goes to the back of the line so it can't hold up the others.
create or replace function public.payout_recheck_later(p_sid text) returns void
language sql security definer set search_path = '' as $$
  update public.payout_orders set checked_at = now() where session_id = p_sid;
$$;

-- ── sending money ──
create or replace function public.payout_ready_cents(p_person uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(e.amount_cents), 0)::integer from public.payout_earnings e
  left join public.payout_orders o on o.session_id = e.session_id
  where e.person_id = p_person and e.status = 'held' and e.available_on <= now() and (e.kind = 'refund' or not coalesce(o.blocked, false));
$$;

-- Opens one payout and locks its earnings to it. A payout left half-sent is handed back instead of a new one, but only
-- after 8 minutes: an edge function can't live that long, so whoever started it is gone and no request is still on its way.
create or replace function public.payout_begin(p_person uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.payout_people; s public.payout_settings; t public.payout_transfers; v_sum integer; v_id uuid := gen_random_uuid();
begin
  select * into s from public.payout_settings where id = 1;
  select * into p from public.payout_people where id = p_person for update;
  if p.id is null then raise exception 'That person isn''t on the list'; end if;
  if not s.is_on then raise exception 'Payouts are switched off'; end if;
  select * into t from public.payout_transfers where person_id = p_person and status = 'sending';
  if t.id is not null then
    if t.tried_at > now() - interval '8 minutes' then raise exception 'A payout to % is already on its way. If it still says Sending in 10 minutes, press Finish payout', p.name; end if;
    update public.payout_transfers set tried_at = now() where id = t.id;
    return jsonb_build_object('id', t.id, 'cents', t.amount_cents, 'account', p.stripe_account, 'name', p.name, 'retry', true);
  end if;
  if not p.active then raise exception '% is switched off', p.name; end if;
  if p.agreement_signed_on is null then raise exception '% hasn''t signed the payout terms yet', p.name; end if;
  if p.stripe_account is null or not p.stripe_ready then raise exception '% hasn''t finished Stripe signup yet', p.name; end if;
  v_sum := public.payout_ready_cents(p_person);
  if v_sum < s.min_cents then raise exception 'Only $% is ready, and the smallest payout is $%', round(v_sum / 100.0, 2), round(s.min_cents / 100.0, 2); end if;
  insert into public.payout_transfers (id, person_id, amount_cents) values (v_id, p_person, v_sum);
  with u as (
    update public.payout_earnings e set status = 'sending', transfer_id = v_id
    where e.person_id = p_person and e.status = 'held' and e.available_on <= now()
      and (e.kind = 'refund' or not exists (select 1 from public.payout_orders o where o.session_id = e.session_id and o.blocked))
    returning amount_cents)
  select coalesce(sum(amount_cents), 0) into v_sum from u;
  if v_sum < s.min_cents then raise exception 'The amount changed while this was starting. Try again'; end if;
  update public.payout_transfers set amount_cents = v_sum where id = v_id;
  return jsonb_build_object('id', v_id, 'cents', v_sum, 'account', p.stripe_account, 'name', p.name, 'retry', false);
end $$;

create or replace function public.payout_finish(p_id uuid, p_stripe text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.payout_transfers;
begin
  select * into t from public.payout_transfers where id = p_id for update;
  if t.id is null or t.status = 'sent' or (t.status = 'failed' and p_stripe is null) then return; end if;
  if t.status = 'failed' then
    -- Should never happen: we gave up on this one, yet Stripe sent it. Its earnings are owed again, so take the money off the next payout.
    update public.payout_transfers set status = 'sent', stripe_transfer = p_stripe, sent_at = now() where id = p_id;
    insert into public.payout_earnings (person_id, kind, full_cents, amount_cents, available_on, status, transfer_id, note) values
      (t.person_id, 'manual', t.amount_cents, t.amount_cents, now(), 'paid', p_id, 'Stripe sent this after it was given up on'),
      (t.person_id, 'manual', -t.amount_cents, -t.amount_cents, now(), 'held', null, 'Takes back a payout that was sent after it was given up on');
    return;
  end if;
  if p_stripe is not null then
    update public.payout_transfers set status = 'sent', stripe_transfer = p_stripe, sent_at = now(), error = null where id = p_id;
    update public.payout_earnings set status = 'paid' where transfer_id = p_id;
  else
    update public.payout_transfers set status = 'failed', error = left(p_error, 400) where id = p_id;
    update public.payout_earnings set status = 'held', transfer_id = null where transfer_id = p_id;
  end if;
end $$;

-- Who the daily job may pay: only people Stuart has already paid once by hand, at most every 28 days.
create or replace function public.payout_auto_list() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.id), '{}') from public.payout_people p, public.payout_settings s
  where s.is_on and s.auto_pay and p.active and p.stripe_ready and p.agreement_signed_on is not null
    and (select max(t.sent_at) from public.payout_transfers t where t.person_id = p.id and t.status = 'sent') < now() - interval '28 days'
    and (public.payout_ready_cents(p.id) >= s.min_cents);
$$;

-- ── the person's own signup link ──
create or replace function public.payout_signup(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', id, 'name', name, 'email', email, 'account', stripe_account, 'ready', stripe_ready)
  from public.payout_people where length(p_key) >= 32 and signup_key = p_key and active;
$$;

create or replace function public.payout_set_stripe(p_person uuid, p_account text, p_ready boolean) returns void
language sql security definer set search_path = '' as $$
  update public.payout_people set stripe_account = coalesce(stripe_account, p_account), stripe_ready = p_ready, stripe_checked_at = now()
  where id = p_person and (stripe_account is null or stripe_account = p_account);
$$;

-- ── the admin page ──
create or replace function public.payout_admin(p_action text, p_args jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text; s public.payout_settings;
begin
  if p_action = 'page' then
    return jsonb_build_object(
      'settings', (select to_jsonb(x) - 'id' from public.payout_settings x where id = 1),
      'people', (select coalesce(jsonb_agg(to_jsonb(p) - 'signup_key' || jsonb_build_object(
          'has_link', p.signup_key is not null,
          'ready_cents', public.payout_ready_cents(p.id),
          'owed_cents', (select coalesce(sum(amount_cents), 0) from public.payout_earnings e where e.person_id = p.id and e.status in ('held','sending')),
          'paid_cents', (select coalesce(sum(amount_cents), 0) from public.payout_transfers t where t.person_id = p.id and t.status = 'sent'),
          'paid_year_cents', (select coalesce(sum(amount_cents), 0) from public.payout_transfers t where t.person_id = p.id and t.status = 'sent' and date_part('year', t.sent_at at time zone 'America/Chicago') = date_part('year', now() at time zone 'America/Chicago')),
          'sending', exists (select 1 from public.payout_transfers t where t.person_id = p.id and t.status = 'sending'),
          'photos', (select count(*) from public.photos ph where public.payout_has_tag(ph.tags, p.photo_tag)),
          'photos_for_sale', (select count(*) from public.photos ph where ph.for_sale and public.payout_has_tag(ph.tags, p.photo_tag))
        ) order by p.active desc, p.name), '[]') from public.payout_people p),
      'earnings', (select coalesce(jsonb_agg(x), '[]') from (
          select e.id, p.name, e.kind, e.base_cents, e.pct, e.full_cents, e.amount_cents, e.status, e.available_on, e.note, e.created_at, coalesce(o.blocked, false) blocked, coalesce(o.refunded, 0) refunded
          from public.payout_earnings e join public.payout_people p on p.id = e.person_id left join public.payout_orders o on o.session_id = e.session_id
          order by e.created_at desc limit 200) x),
      'transfers', (select coalesce(jsonb_agg(x), '[]') from (
          select t.id, p.name, t.amount_cents, t.status, t.error, t.created_at, t.sent_at from public.payout_transfers t join public.payout_people p on p.id = t.person_id order by t.created_at desc limit 50) x),
      'problems', (select coalesce(jsonb_agg(x), '[]') from (
          select session_id, paid_at, case when blocked then 'The buyer has disputed this payment' else problem end problem from public.payout_orders where problem is not null or blocked order by paid_at desc limit 30) x));

  elsif p_action = 'save_settings' then
    update public.payout_settings set
      referral_print_pct = (p_args->>'referral_print_pct')::numeric, referral_digital_pct = (p_args->>'referral_digital_pct')::numeric,
      royalty_print_pct = (p_args->>'royalty_print_pct')::numeric, hold_days = (p_args->>'hold_days')::integer,
      min_cents = (p_args->>'min_cents')::integer, is_on = coalesce((p_args->>'is_on')::boolean, false),
      auto_pay = coalesce((p_args->>'auto_pay')::boolean, false), updated_at = now()
    where id = 1 returning * into s;
    if (s.is_on or s.started_at is not null) and (s.referral_print_pct is null or s.referral_digital_pct is null or s.royalty_print_pct is null) then
      raise exception 'Fill in all three rates first'; end if;
    if s.is_on and s.started_at is null then update public.payout_settings set started_at = now() where id = 1; end if;
    return '{"ok":true}';

  elsif p_action = 'stop' then
    update public.payout_settings set is_on = false, updated_at = now() where id = 1;
    return '{"ok":true}';

  elsif p_action = 'save_person' then
    v_id := nullif(p_args->>'id', '')::uuid;
    if v_id is null then insert into public.payout_people (name) values (trim(p_args->>'name')) returning id into v_id; end if;
    update public.payout_people set
      name = trim(p_args->>'name'), email = nullif(trim(p_args->>'email'), ''), code = nullif(upper(trim(p_args->>'code')), ''),
      photo_tag = nullif(trim(p_args->>'photo_tag'), ''), release_signed_on = nullif(p_args->>'release_signed_on', '')::date,
      agreement_signed_on = nullif(p_args->>'agreement_signed_on', '')::date, referral_pct = nullif(p_args->>'referral_pct', '')::numeric,
      royalty_pct = nullif(p_args->>'royalty_pct', '')::numeric, active = coalesce((p_args->>'active')::boolean, true), note = nullif(trim(p_args->>'note'), '')
    where id = v_id;
    if not found then raise exception 'That person isn''t on the list'; end if;
    return jsonb_build_object('ok', true, 'id', v_id);

  elsif p_action = 'signup_link' then
    v_key := encode(extensions.gen_random_bytes(24), 'hex');
    update public.payout_people set signup_key = case when coalesce((p_args->>'fresh')::boolean, false) then v_key else coalesce(signup_key, v_key) end
    where id = (p_args->>'id')::uuid returning signup_key into v_key;
    if not found then raise exception 'That person isn''t on the list'; end if;
    return jsonb_build_object('key', v_key);

  elsif p_action = 'manual' then
    if (p_args->>'cents')::integer = 0 or abs((p_args->>'cents')::integer) > 500000 then raise exception 'Enter an amount up to $5,000'; end if;
    if coalesce(trim(p_args->>'note'), '') = '' then raise exception 'Say what this is for'; end if;
    insert into public.payout_earnings (person_id, kind, full_cents, amount_cents, available_on, note)
    values ((p_args->>'id')::uuid, 'manual', (p_args->>'cents')::integer, (p_args->>'cents')::integer, now(), left(trim(p_args->>'note'), 300));
    return '{"ok":true}';

  elsif p_action = 'cancel' then
    update public.payout_earnings set status = 'cancelled', note = concat_ws(' · ', note, 'Cancelled by hand') where id = (p_args->>'id')::uuid and status = 'held';
    if not found then raise exception 'Only money that hasn''t been sent can be cancelled'; end if;
    return '{"ok":true}';
  end if;
  raise exception 'Unknown action';
end $$;

-- ── locks ──
do $$ declare t text; f record; begin
  foreach t in array array['payout_settings','payout_people','payout_orders','payout_transfers','payout_earnings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to service_role', t);
  end loop;
  for f in select oid::regprocedure sig from pg_proc where pronamespace = 'public'::regnamespace and proname like 'payout\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- ── daily job, 9:10 AM Central in winter ── does nothing until payouts have been switched on once.
select cron.schedule('payouts-daily', '10 15 * * *', $job$
do $g$ begin if exists (select 1 from public.payout_settings where started_at is not null) then
  perform net.http_post(
    url := 'https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/payouts',
    headers := jsonb_build_object('Content-Type','application/json','x-job-token',(select token from public.app_job_tokens where name='payouts')),
    body := '{"action":"daily"}'::jsonb,
    timeout_milliseconds := 140000);
end if; end $g$ $job$);
