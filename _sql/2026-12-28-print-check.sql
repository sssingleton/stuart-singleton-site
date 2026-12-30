-- Print check (2026-12-28): a photo can only be for sale while the file that prints shows the same picture.
--
-- Why: in December 20 of 613 for-sale photos had a print file that didn't match (5 of another picture, 1 sideways).
-- Every way of adding a print file (/mr.manager, photo-drop-intake, by hand) saved it without looking at the picture,
-- and swapping one side never touched the other. So the rule lives here, under all of them:
--   * any change to photos.src or to a print file asks the print-check function to compare the two (plain code, no AI);
--   * until they match, for_sale stays off and the photo waits in print_holds. When they match it goes on sale by itself;
--   * a result belongs to the exact bytes of both files, so changing either one ends it, approvals included;
--   * stripe-webhook asks print_order_check() before it sends an order to the lab.
-- Nothing here changes, replaces or removes a photo or a print file. There is no repeating job.
-- Safe to run twice. Undo: drop the four trg_print_* triggers, then set for_sale back on for the ids in print_holds.

create table if not exists public.print_checks (
  photo_id bigint not null references public.photos(id) on delete cascade,
  asset_id bigint not null references public.photo_assets(id) on delete cascade,
  files text not null,                     -- fingerprint of both files (print_pairs.files)
  result text not null check (result in ('match','color','crop','close','sideways','picture','unreadable')),
  numbers jsonb not null default '{}',     -- what the comparison measured
  checked_at timestamptz not null default now(),
  approved_at timestamptz,                 -- set = this difference is fine, for these exact files
  approved_by text,
  primary key (photo_id, asset_id, files)
);
alter table public.print_checks drop constraint if exists print_checks_result_check;
alter table public.print_checks add constraint print_checks_result_check
  check (result in ('match','color','crop','close','sideways','picture','unreadable'));
-- Photos that should be for sale and aren't, because their pair isn't cleared.
create table if not exists public.print_holds (
  photo_id bigint primary key references public.photos(id) on delete cascade deferrable initially deferred,
  since timestamptz not null default now()
);
alter table public.print_checks enable row level security;
alter table public.print_holds enable row level security;
revoke all on public.print_checks, public.print_holds from anon, authenticated;
grant select on public.print_checks, public.print_holds to authenticated;
grant all on public.print_checks, public.print_holds to service_role;
drop policy if exists "admins read" on public.print_checks;
create policy "admins read" on public.print_checks for select to authenticated using ((select public.is_site_admin()));
drop policy if exists "admins read" on public.print_holds;
create policy "admins read" on public.print_holds for select to authenticated using ((select public.is_site_admin()));

insert into public.app_job_tokens (name, token)
select 'print-check', encode(extensions.gen_random_bytes(32), 'hex')
where not exists (select 1 from public.app_job_tokens where name = 'print-check');

-- 'held' = paid, but the print file didn't pass, so nothing was sent to the lab.
alter table public.print_orders drop constraint if exists print_orders_status_check;
alter table public.print_orders add constraint print_orders_status_check
  check (status in ('pending','paid','held','submitted','shipped','cancelled','error'));

-- The files that would print for a photo, each beside the site picture. The pick is the same as in checkout and
-- stripe-webhook: is_print_default first, then newest. files is null when either file isn't in storage.
create or replace function public.print_pairs(p_photo bigint, p_src text default null)
returns table (asset_id bigint, variant text, bucket text, path text, src text, src_bucket text, src_path text, files text, same_file boolean)
language sql stable security definer set search_path = '' as $$
  with s as (
    select x.src, split_part(x.rest, '/', 1) b, substr(x.rest, length(split_part(x.rest, '/', 1)) + 2) n
    from (select y.src, split_part(split_part(y.src, '/object/public/', 2), '?', 1) rest
          from (select coalesce(p_src, (select ph.src from public.photos ph where ph.id = p_photo)) src) y) x
  ), a as (
    select distinct on (pa.variant) pa.id, pa.variant, pa.bucket, pa.path from public.photo_assets pa
    where pa.photo_id = p_photo and pa.variant in ('print-master','bordered','alt-crop')
    order by pa.variant, pa.is_print_default desc, pa.created_at desc
  )
  select a.id, a.variant, a.bucket, a.path, s.src, s.b, s.n,
         md5(s.b || '/' || s.n || so.tag || a.bucket || '/' || a.path || po.tag), so.tag = po.tag
  from a cross join s
  left join lateral (select o.metadata->>'eTag' tag from storage.objects o
    where o.bucket_id = s.b and o.name collate "C" = s.n collate "C" and o.archived_at is null limit 1) so on true
  left join lateral (select o.metadata->>'eTag' tag from storage.objects o
    where o.bucket_id = a.bucket and o.name collate "C" = a.path collate "C" and o.archived_at is null limit 1) po on true
$$;

-- Which of those pairs may print, and if not, why.
create or replace function public.print_pair_status(p_photo bigint, p_src text default null)
returns table (asset_id bigint, variant text, files text, ok boolean, why text)
language sql stable security definer set search_path = '' as $$
  select p.asset_id, p.variant, p.files,
         coalesce(p.same_file or c.result = 'match' or c.approved_at is not null, false),
         case when p.files is null then 'missing' else coalesce(c.result, 'unchecked') end
  from public.print_pairs(p_photo, p_src) p
  left join public.print_checks c on c.photo_id = p_photo and c.asset_id = p.asset_id and c.files = p.files
$$;

create or replace function public.print_photo_ok(p_photo bigint, p_src text default null)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(bool_and(s.ok), true) from public.print_pair_status(p_photo, p_src) s
$$;

-- Ask the print-check function to compare a photo's pairs. A failed call never blocks a save: the photo just stays held.
create or replace function public.print_check_ask(p_photo bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/print-check',
    headers := jsonb_build_object('Content-Type','application/json','x-job-token',(select token from public.app_job_tokens where name='print-check')),
    body := jsonb_build_object('ids', jsonb_build_array(p_photo)),
    timeout_milliseconds := 60000);
exception when others then
  raise warning 'print check could not be asked for photo %: %', p_photo, sqlerrm;
end $$;

-- Put a photo on hold or release it, from what is known about its files right now.
create or replace function public.print_gate(p_photo bigint, p_ask boolean default true)
returns void language plpgsql security definer set search_path = '' as $$
declare v_sale boolean; v_held boolean;
begin
  select ph.for_sale into v_sale from public.photos ph where ph.id = p_photo for update;
  if not found then return; end if;
  v_held := exists (select 1 from public.print_holds h where h.photo_id = p_photo);
  if public.print_photo_ok(p_photo) then
    if v_held then
      perform set_config('app.print_gate', 'on', true);
      update public.photos set for_sale = true where id = p_photo;
      perform set_config('app.print_gate', '', true);
      delete from public.print_holds where photo_id = p_photo;
    end if;
    return;
  end if;
  if v_sale then
    insert into public.print_holds (photo_id) values (p_photo) on conflict do nothing;
    perform set_config('app.print_gate', 'on', true);
    update public.photos set for_sale = false where id = p_photo;
    perform set_config('app.print_gate', '', true);
  end if;
  if p_ask and exists (select 1 from public.print_pair_status(p_photo) s where s.why = 'unchecked') then
    perform public.print_check_ask(p_photo);
  end if;
end $$;

-- photos.for_sale: turning it on needs a cleared pair, otherwise it waits in print_holds. Turning it off cancels the wait.
create or replace function public.print_on_sale()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.print_gate', true), '') = 'on' then return new; end if;
  if new.for_sale then
    if not public.print_photo_ok(new.id, new.src) then
      new.for_sale := false;
      insert into public.print_holds (photo_id) values (new.id) on conflict do nothing;
      if exists (select 1 from public.print_pair_status(new.id, new.src) s where s.why = 'unchecked') then
        perform public.print_check_ask(new.id);
      end if;
    end if;
  elsif tg_op = 'UPDATE' then
    delete from public.print_holds where photo_id = new.id;
  end if;
  return new;
end $$;

create or replace function public.print_on_file()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'photos' then
    perform public.print_gate(new.id);
    return null;
  end if;
  if tg_op <> 'INSERT' and old.variant <> 'preview' then perform public.print_gate(old.photo_id); end if;
  if tg_op <> 'DELETE' and new.variant <> 'preview' and (tg_op = 'INSERT' or new.photo_id <> old.photo_id or old.variant = 'preview') then
    perform public.print_gate(new.photo_id);
  end if;
  return null;
end $$;

-- The print-check function saves one result here. Returns whether it is new and whether the photo is waiting to be sold.
create or replace function public.print_check_save(p_photo bigint, p_asset bigint, p_files text, p_result text, p_numbers jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_new boolean;
begin
  insert into public.print_checks (photo_id, asset_id, files, result, numbers)
  select p_photo, p_asset, p_files, p_result, coalesce(p_numbers, '{}') from public.photo_assets a where a.id = p_asset and a.photo_id = p_photo
  on conflict do nothing;
  v_new := found;
  perform public.print_gate(p_photo, false);
  return jsonb_build_object('new', v_new,
    'held', exists (select 1 from public.print_holds h where h.photo_id = p_photo),
    'title', (select ph.title from public.photos ph where ph.id = p_photo));
end $$;

-- Photos on hold for over two minutes that still have no result: an earlier try failed. The next check takes them along.
create or replace function public.print_check_waiting()
returns setof bigint language sql stable security definer set search_path = '' as $$
  select h.photo_id from public.print_holds h
  where h.since < now() - interval '2 minutes'
    and exists (select 1 from public.print_pair_status(h.photo_id) s where s.why = 'unchecked')
  order by h.since limit 3
$$;

-- stripe-webhook, before the lab: which lines of an order may not print. Client gallery lines print their own files.
create or replace function public.print_order_check(p_items jsonb)
returns table (photo_id bigint, title text, variant text, why text)
language sql stable security definer set search_path = '' as $$
  select distinct i.id, ph.title, s.variant, s.why
  from (select (x->>'photo_id')::bigint id, coalesce(x->>'variant', 'print-master') v
        from jsonb_array_elements(p_items) x where x->>'gallery_photo_id' is null) i
  left join public.photos ph on ph.id = i.id
  join lateral (select st.* from public.print_pair_status(i.id) st where st.variant in (i.v, 'print-master')
                order by (st.variant = i.v) desc limit 1) s on not s.ok
$$;

-- ── /mr.manager ──
create or replace function public.print_check_list()
returns table (photo_id bigint, title text, src text, held boolean, asset_id bigint, variant text, bucket text, path text, files text, why text, numbers jsonb, approved_by text)
language sql stable security definer set search_path = '' as $$
  select ph.id, ph.title, ph.src, h.photo_id is not null, p.asset_id, p.variant, p.bucket, p.path, p.files,
         case when p.files is null then 'missing' else coalesce(c.result, 'unchecked') end, c.numbers, c.approved_by
  from public.photos ph
  left join public.print_holds h on h.photo_id = ph.id
  cross join lateral public.print_pairs(ph.id) p
  left join public.print_checks c on c.photo_id = ph.id and c.asset_id = p.asset_id and c.files = p.files
  where public.is_site_admin()
    and (h.photo_id is not null or exists (select 1 from public.print_checks b where b.photo_id = ph.id and b.result <> 'match'))
    and not coalesce(p.same_file or c.result = 'match', false)
    and (c.approved_by is null or c.approved_by = 'waiting for Stuart')
  order by (h.photo_id is null), ph.id
$$;

-- "This difference is on purpose." For color, crop, and look-alikes a person has to judge, and only for the two files that were on screen.
create or replace function public.print_check_approve(p_photo bigint, p_asset bigint, p_files text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_site_admin() then raise exception 'not allowed'; end if;
  update public.print_checks c set approved_at = now(), approved_by = 'admin'
  where c.photo_id = p_photo and c.asset_id = p_asset and c.files = p_files and c.result in ('color','crop','close')
    and exists (select 1 from public.print_pairs(p_photo) p where p.asset_id = p_asset and p.files = p_files);
  if not found then return false; end if;
  perform public.print_gate(p_photo, false);
  return true;
end $$;

create or replace function public.print_check_again(p_photo bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_site_admin() then raise exception 'not allowed'; end if;
  delete from public.print_checks c where c.photo_id = p_photo and c.result <> 'match' and c.approved_at is null;
  perform public.print_gate(p_photo);
end $$;

do $$ declare f text; begin
  foreach f in array array['print_pairs(bigint,text)','print_pair_status(bigint,text)','print_photo_ok(bigint,text)','print_check_ask(bigint)',
    'print_gate(bigint,boolean)','print_on_sale()','print_on_file()','print_check_save(bigint,bigint,text,text,jsonb)','print_order_check(jsonb)','print_check_waiting()',
    'print_check_list()','print_check_approve(bigint,bigint,text)','print_check_again(bigint)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;
grant execute on function public.print_check_list(), public.print_check_approve(bigint,bigint,text), public.print_check_again(bigint) to authenticated;
