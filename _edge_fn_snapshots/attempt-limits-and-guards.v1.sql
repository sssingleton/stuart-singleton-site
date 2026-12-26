-- Applied 2026-12-26, in this order: attempt limits, then the site guards. Rollback notes are in VERSIONS.md.
-- Attempt limits for edge functions. Only the service role can touch them.
create table if not exists public.rate_hits (
  key text primary key,
  n integer not null default 0,
  resets_at timestamptz not null
);
alter table public.rate_hits enable row level security;
revoke all on public.rate_hits from public, anon, authenticated;
create index if not exists rate_hits_resets_idx on public.rate_hits (resets_at);

-- Counts one try. True while the key is within p_max tries per p_secs seconds. A refused try isn't counted.
create or replace function public.rate_hit(p_key text, p_max integer, p_secs integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_ok boolean;
begin
  insert into public.rate_hits as r (key, n, resets_at)
  values (left(p_key, 200), 1, now() + make_interval(secs => p_secs))
  on conflict (key) do update set
    n = case when r.resets_at <= now() then 1 else r.n + 1 end,
    resets_at = case when r.resets_at <= now() then excluded.resets_at else r.resets_at end
  where r.resets_at <= now() or r.n < p_max
  returning true into v_ok;
  if random() < 0.02 then
    delete from public.rate_hits where key in (
      select key from public.rate_hits where resets_at < now() - interval '1 hour'
      limit 500 for update skip locked);
  end if;
  return coalesce(v_ok, false);
end $$;

-- Gives a try back after a right answer, so only wrong ones add up.
create or replace function public.rate_refund(p_key text)
returns void language sql security definer set search_path = '' as $$
  update public.rate_hits set n = greatest(n - 1, 0) where key = left(p_key, 200) and resets_at > now();
$$;

revoke execute on function public.rate_hit(text, integer, integer), public.rate_refund(text) from public, anon, authenticated;
grant execute on function public.rate_hit(text, integer, integer), public.rate_refund(text) to service_role;
grant select, insert, update, delete on public.rate_hits to service_role;
-- Run limits.sql first: the caps in part 4 use rate_hit().
-- 1. One code use at a time: the count can't pass max_redemptions, however many requests arrive together.
create or replace function public.claim_code_use(p_code_id uuid)
returns boolean language sql security definer set search_path = '' as $$
  with u as (
    update public.codes set redeemed_count = coalesce(redeemed_count, 0) + 1
    where id = p_code_id and (coalesce(max_redemptions, 0) = 0 or coalesce(redeemed_count, 0) < max_redemptions)
    returning 1)
  select exists (select 1 from u);
$$;
revoke execute on function public.claim_code_use(uuid) from public, anon, authenticated;
grant execute on function public.claim_code_use(uuid) to service_role;

-- 2. File lists are for the admin. Public buckets still serve every file by its address.
drop policy if exists "Public read photos" on storage.objects;
drop policy if exists "Public read nomo" on storage.objects;
drop policy if exists "Public read campsnap" on storage.objects;
drop policy if exists "Public read mockups" on storage.objects;
drop policy if exists "Admin list public photo buckets" on storage.objects;
create policy "Admin list public photo buckets" on storage.objects for select
  using (bucket_id in ('photos', 'photos-nomo', 'photos-campsnap', 'photo-mockups') and public.is_site_admin());

-- 3. Visitors see file records for visible photos only (admins keep their own full-access policy).
drop policy if exists "Anyone can read photo_assets" on public.photo_assets;
drop policy if exists "Anyone can read assets of visible photos" on public.photo_assets;
create policy "Anyone can read assets of visible photos" on public.photo_assets for select
  using (photo_id in (select p.id from public.photos p where p.hidden = false));

-- 4. Caps on the two tables anyone may add to.
create or replace function public.cap_site_events()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') then return new; end if;
  new.ts := now();
  new.session := left(new.session, 64);  new.event := left(new.event, 40);
  new.path := left(new.path, 200);       new.referrer := left(new.referrer, 200);
  new.country := left(new.country, 2);   new.region := left(new.region, 64);
  new.city := left(new.city, 80);        new.device := left(new.device, 20);
  if length(new.meta::text) > 2000 then new.meta := null; end if;
  -- Busiest so far: 11 a minute, 217 a day. Past the cap the event is dropped quietly.
  if not public.rate_hit('site_events:minute', 300, 60) then return null; end if;
  if not public.rate_hit('site_events:day', 50000, 86400) then return null; end if;
  return new;
end $$;
drop trigger if exists cap_site_events on public.site_events;
create trigger cap_site_events before insert on public.site_events for each row execute function public.cap_site_events();

create or replace function public.cap_messages()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') then return new; end if;
  new.created_at := now();
  if length(new.name) > 200 or length(new.email) > 254 or length(new.message) > 5000 then
    raise exception 'message too long' using errcode = '22001';
  end if;
  if not public.rate_hit('messages:day', 100, 86400) then
    raise exception 'too many messages today' using errcode = '53400';
  end if;
  return new;
end $$;
drop trigger if exists cap_messages on public.messages;
create trigger cap_messages before insert on public.messages for each row execute function public.cap_messages();
revoke execute on function public.cap_site_events(), public.cap_messages() from public, anon, authenticated;

-- 5. Pin the search path (the function only uses built-ins, so results don't change).
alter function public.smart_join(text[]) set search_path = '';
