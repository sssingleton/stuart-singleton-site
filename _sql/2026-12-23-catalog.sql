-- One private catalog: a permanent ID per asset, everywhere it was used, repeats, predicted ratings, pairings.
-- It holds pointers, not copies. Titles, tags, sale state and photo ratings are read live from photos,
-- photo_smart_tags and photo_favorites; font names come from labs/type-library. Schema `catalog` is not exposed
-- by the API: the only ways in are the three public functions at the end.
-- IDs: PH-0590 = site photo 590. PH-90001 and up = posted photos that are not on the site. FN-0001 and up = fonts.

create schema if not exists catalog;
revoke all on schema catalog from public, anon, authenticated;
grant usage on schema catalog to service_role;

create table if not exists catalog.assets (
  id text primary key,
  kind text not null check (kind in ('photo','font','song','reel','3d-print')),
  source text not null,          -- where the original lives: 'site-photos', 'socials-folder', 'type-library'
  source_key text not null,      -- its key there: photo id, file name, font family
  same_as text references catalog.assets(id),  -- a repeat of this asset; history is read together
  added_at timestamptz not null default now(),
  unique (kind, source, source_key)
);
create sequence if not exists catalog.font_no;
create sequence if not exists catalog.offsite_photo_no start 90001;

-- Every place an asset was used or is planned. Synced from the real source, never typed twice.
create table if not exists catalog.uses (
  asset_id text not null references catalog.assets(id) on delete cascade,
  source text not null,          -- which record says so: 'ig-tracker', 'reel-queue', 'feed-sets', 'bluesky', 'manual'
  ref text not null,             -- its key there: post link, queue id, folder
  state text not null check (state in ('posted','planned')),
  channel text not null, account text, kind text,
  used_on date, url text, evidence text,
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),  -- last time this row changed
  gone_at timestamptz,           -- the source stopped listing it
  primary key (asset_id, source, ref)
);

create table if not exists catalog.ratings (      -- Stuart's own stars for everything but photos
  asset_id text primary key references catalog.assets(id) on delete cascade,
  stars smallint not null check (stars between 1 and 5), note text, rated_at timestamptz not null default now()
);
create table if not exists catalog.tags (         -- tags for assets with no tag table of their own (fonts)
  asset_id text primary key references catalog.assets(id) on delete cascade,
  tags jsonb not null, made_by text not null, tagged_at timestamptz not null default now()
);
create table if not exists catalog.predictions (  -- Claude's guess, always apart from his rating
  asset_id text primary key references catalog.assets(id) on delete cascade,
  stars numeric(3,2) not null, confidence numeric(3,2) not null check (confidence between 0 and 1),
  model text not null, ask_rank int,  -- 1 = the most useful one to ask him about next
  made_at timestamptz not null default now()
);
create table if not exists catalog.feedback (     -- every Good, Cut and note, about one asset or a pair
  id bigint generated always as identity primary key,
  asset_id text not null references catalog.assets(id) on delete cascade,
  with_id text references catalog.assets(id) on delete cascade,
  verdict text not null check (verdict in ('good','cut','note')), note text, context text,
  at timestamptz not null default now()
);
create table if not exists catalog.pairs (
  a text not null references catalog.assets(id) on delete cascade,
  b text not null references catalog.assets(id) on delete cascade,
  score numeric(4,3) not null, reason text, made_at timestamptz not null default now(), primary key (a, b)
);
create table if not exists catalog.fingerprints ( -- fonts: file bytes + letter shapes. Photos: 'look' = photos.drop_hash.
  asset_id text not null references catalog.assets(id) on delete cascade,
  type text not null, value text not null, primary key (asset_id, type)
);
create table if not exists catalog.repeats (      -- look-alikes found after filing
  a text not null references catalog.assets(id) on delete cascade,
  b text not null references catalog.assets(id) on delete cascade,
  distance int, certainty text not null check (certainty in ('same','possible')),
  verdict text check (verdict in ('repeat','different')), found_at timestamptz not null default now(), primary key (a, b)
);
create table if not exists catalog.search_misses (-- weekly search report rows
  week date not null, library text not null, phrase text not null, searches int, best_match numeric(4,3),
  cause text check (cause in ('missing tag','phrase not understood','wrong order','we do not have it','fine')),
  detail text, fixed text, primary key (week, library, phrase)
);
create table if not exists catalog.tokens (name text primary key, token_sha256 text not null, created_at timestamptz not null default now());
create table if not exists catalog.sync_log (id bigint generated always as identity primary key, source text, rows int, gone int, at timestamptz not null default now());

create index if not exists uses_url on catalog.uses (url);

-- Every worked-out result is saved once with its date and method version (Stuart, Dec 23 2026). It is redone only when
-- the file changes (basis = the look it was worked out from) or the method changes. Photo tags keep theirs in
-- photo_smart_tags (model, tagged_at) and font tags in catalog.tags (made_by, tagged_at).
alter table catalog.fingerprints add column if not exists method text, add column if not exists made_at timestamptz not null default now();
alter table catalog.predictions add column if not exists basis text;

create or replace function catalog.bits_apart(x text, y text) returns int language sql immutable set search_path to '' as $$
  -- both hex, same length; compared 16 digits at a time
  select case when length(x) <> length(y) or length(x) % 16 <> 0 then null else
    (select sum(bit_count(('x' || substr(x, i, 16))::bit(64) # ('x' || substr(y, i, 16))::bit(64)))::int from generate_series(1, length(x), 16) i) end $$;

-- '590' -> '0590', and longer numbers stay whole (lpad alone would cut them).
create or replace function catalog.pad(n text) returns text language sql immutable set search_path to '' as $$ select lpad(n, greatest(4, length(n)), '0') $$;

-- ---------- new site photos get an ID, and look-alikes are flagged, without ever blocking the photo itself ----------
create or replace function catalog.on_photo() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    insert into catalog.assets (id, kind, source, source_key)
      values ('PH-' || catalog.pad(new.id::text), 'photo', 'site-photos', new.id::text) on conflict do nothing;
    if new.drop_hash ~ '^[0-9a-f]{16}$' and (tg_op = 'INSERT' or new.drop_hash is distinct from old.drop_hash) then
      insert into catalog.fingerprints as f (asset_id, type, value, method) select a.id, 'look', new.drop_hash, 'dhash 9x8, photo-drop-intake v9'
        from catalog.assets a where a.source = 'site-photos' and a.source_key = new.id::text
        on conflict (asset_id, type) do update set value = excluded.value, method = excluded.method, made_at = now() where f.value is distinct from excluded.value;
      insert into catalog.assets (id, kind, source, source_key)  -- photos added in the same statement may not have theirs yet
        select 'PH-' || catalog.pad(p.id::text), 'photo', 'site-photos', p.id::text from public.photos p
        where p.id <> new.id and p.drop_hash ~ '^[0-9a-f]{16}$' and catalog.bits_apart(p.drop_hash, new.drop_hash) <= 5 on conflict do nothing;
      insert into catalog.repeats (a, b, distance, certainty)
      select 'PH-' || catalog.pad(p.id::text), 'PH-' || catalog.pad(new.id::text), catalog.bits_apart(p.drop_hash, new.drop_hash),
             case when p.captured_at is null or new.captured_at is null or abs(extract(epoch from p.captured_at - new.captured_at)) < 2 then 'same' else 'possible' end
      from public.photos p
      where p.id <> new.id and p.drop_hash ~ '^[0-9a-f]{16}$' and catalog.bits_apart(p.drop_hash, new.drop_hash) <= 5
      on conflict do nothing;
    end if;
  exception when others then raise warning 'catalog.on_photo: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists trg_catalog_photo on public.photos;
create trigger trg_catalog_photo after insert or update of drop_hash on public.photos for each row execute function catalog.on_photo();

-- When a photo's public file is swapped, what was worked out from the old file no longer holds. Clearing drop_hash makes the
-- photo drop fingerprint it again (its fill_hashes), which renews the catalog's copy and then the guess; its tags are redone once.
create or replace function catalog.on_new_file() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    if new.src is not null and new.src is distinct from old.src then
      if new.drop_hash is not distinct from old.drop_hash then new.drop_hash := null; end if;
      if old.src is not null then
        perform net.http_post(url := 'https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/smart-tag-photos',
          headers := jsonb_build_object('Content-Type', 'application/json', 'x-job-token', (select token from public.app_job_tokens where name = 'smart-tag')),
          body := jsonb_build_object('ids', jsonb_build_array(new.id), 'retag', true), timeout_milliseconds := 140000);
      end if;
    end if;
  exception when others then raise warning 'catalog.on_new_file: %', sqlerrm;
  end;
  return new;
end $$;
drop trigger if exists trg_catalog_new_file on public.photos;
create trigger trg_catalog_new_file before update of src on public.photos for each row execute function catalog.on_new_file();

-- ---------- the door: is this already here? ----------
create or replace function catalog.check_repeat(p jsonb) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare k text := coalesce(p->>'kind', 'photo'); out jsonb;
begin
  if k = 'photo' then
    select jsonb_agg(jsonb_build_object('id', id, 'certainty', certainty, 'why', why) order by certainty desc, id) into out from (
      select distinct on (id) id, certainty, why from (
        select 'PH-' || catalog.pad(photo_id::text) id, 'same' certainty, 'same file' why from public.photo_assets where sha256 = p->>'sha256'
        union all
        select 'PH-' || catalog.pad(f.id::text), 'same', 'same file name and day' from public.photos f
          where p ? 'filename' and p ? 'captured_at' and f.captured_at is not null
            and lower(regexp_replace(f.source_filename, '\.[a-z]+$', '', 'i')) = lower(regexp_replace(p->>'filename', '\.[a-z]+$', '', 'i'))
            and abs(extract(epoch from f.captured_at - (p->>'captured_at')::timestamptz)) < 86400
        union all
        select 'PH-' || catalog.pad(f.id::text),
          case when d <= 5 and (f.captured_at is null or p->>'captured_at' is null or abs(extract(epoch from f.captured_at - (p->>'captured_at')::timestamptz)) < 2) then 'same' else 'possible' end,
          'looks alike, ' || d || ' of 64 bits differ'
        from (select ph.id, ph.captured_at, catalog.bits_apart(ph.drop_hash, p->>'hash') d from public.photos ph
              where p->>'hash' ~ '^[0-9a-f]{16}$' and ph.drop_hash ~ '^[0-9a-f]{16}$') f where d <= 10
      ) m order by id, certainty desc) x;
  else
    select jsonb_agg(jsonb_build_object('id', id, 'certainty', certainty, 'why', why) order by certainty desc, id) into out from (
      select distinct on (id) id, certainty, why from (
        select a.id, 'same' certainty, 'same name' why from catalog.assets a where a.kind = k and lower(a.source_key) = lower(p->>'source_key')
        union all select asset_id, 'same', 'same file' from catalog.fingerprints where type = 'sha256' and value = p->>'sha256'
        union all select asset_id, case when d <= 12 then 'same' else 'possible' end, 'letter shapes match, ' || d || ' of 768 bits differ'
          from (select asset_id, catalog.bits_apart(value, p->>'letters') d from catalog.fingerprints where type = 'letters' and p->>'letters' ~ '^[0-9a-f]+$') s where d <= 45
      ) m order by id, certainty desc) x;
  end if;
  return coalesce(out, '[]'::jsonb);
end $$;

-- File something new. Photos are filed by the photo drop; this is for everything else. A sure repeat is refused.
create or replace function catalog.file_asset(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare hits jsonb := catalog.check_repeat(p); nid text; k text := p->>'kind';
begin
  if k is distinct from 'font' then return jsonb_build_object('error', 'photos are filed by the photo drop; only fonts can be filed here so far'); end if;
  if coalesce(p->>'source_key', '') = '' then return jsonb_build_object('error', 'source_key is required'); end if;
  if exists (select 1 from jsonb_array_elements(hits) h where h->>'certainty' = 'same') then
    return jsonb_build_object('filed', false, 'repeat_of', hits); end if;
  nid := 'FN-' || catalog.pad(nextval('catalog.font_no')::text);
  insert into catalog.assets (id, kind, source, source_key) values (nid, k, coalesce(p->>'source', 'type-library'), p->>'source_key');
  insert into catalog.fingerprints (asset_id, type, value, method) select nid, t, v, m from (values ('sha256', p->>'sha256', 'sha256'), ('letters', p->>'letters', 'letter shapes, 768 bits, v1')) f(t, v, m) where v is not null;
  if p ? 'tags' then insert into catalog.tags (asset_id, tags, made_by) values (nid, p->'tags', coalesce(p->>'made_by', 'claude')); end if;
  insert into catalog.repeats (a, b, certainty) select h->>'id', nid, 'possible' from jsonb_array_elements(hits) h;
  return jsonb_build_object('filed', true, 'id', nid, 'looks_like', hits);
end $$;

-- ---------- one full record, read live ----------
create or replace function catalog.record(p_id text) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare a catalog.assets; pid bigint; own jsonb; used jsonb; fam text[]; out jsonb;
begin
  select * into a from catalog.assets where id = p_id;
  if not found then return null; end if;
  select array_agg(id) into fam from catalog.assets where coalesce(same_as, id) = coalesce(a.same_as, a.id);
  select jsonb_build_object(
      'posted', coalesce(jsonb_agg(x order by x->>'date' desc) filter (where st = 'posted'), '[]'::jsonb),
      'planned', coalesce(jsonb_agg(x order by x->>'date') filter (where st = 'planned'), '[]'::jsonb)) into used
  from (select distinct on (coalesce(url, source || ref)) state st,
          jsonb_strip_nulls(jsonb_build_object('date', used_on, 'channel', channel, 'account', account, 'kind', kind, 'url', url,
            'ref', case when source <> 'ig-tracker' then ref end, 'from', source, 'evidence', evidence)) x
        from catalog.uses where asset_id = any (fam) and gone_at is null
        order by coalesce(url, source || ref), (source = 'ig-tracker') desc) u;
  out := jsonb_build_object('id', a.id, 'type', a.kind, 'same_as', a.same_as, 'also_filed_as', array_remove(fam, a.id), 'uses', used,
    'predicted', (select jsonb_build_object('stars', stars, 'confidence', confidence, 'made_at', made_at::date, 'method', model) from catalog.predictions where asset_id = a.id),
    'fingerprint', (select jsonb_build_object('method', method, 'made_at', made_at::date) from catalog.fingerprints where asset_id = a.id order by type limit 1),
    'feedback', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('verdict', verdict, 'note', note, 'with', with_id, 'at', at::date)) order by at desc) from catalog.feedback where a.id in (asset_id, with_id)),
    'pairs_with', (select jsonb_agg(p order by (p->>'score')::numeric desc) from (
        select jsonb_build_object('id', case when pr.a = p_id then pr.b else pr.a end, 'score', pr.score, 'reason', pr.reason) p from catalog.pairs pr where p_id in (pr.a, pr.b) order by pr.score desc limit 6) q));
  if a.source = 'site-photos' then
    pid := a.source_key::bigint;
    select jsonb_build_object('title', p.title, 'place', p.place, 'taken', p.captured_at, 'file', p.source_filename,
      'original', jsonb_build_object('site_photo', p.id, 'page', case when not p.hidden then 'https://stuartsingleton.com/photos?photo=' || p.id end, 'image', p.src,
         'master', (select jsonb_build_object('bucket', bucket, 'path', path, 'width', width, 'height', height) from public.photo_assets where photo_id = p.id order by is_print_default desc nulls last, width desc nulls last limit 1)),
      'status', case when p.hidden then 'hidden' else 'on the site' end, 'for_sale', p.for_sale, 'agent_licensing', p.agent_library,
      'rating', (select jsonb_build_object('stars', rating, 'note', note, 'rated_at', starred_at::date) from public.photo_favorites where photo_id = p.id and rating is not null),
      'tags', (select to_jsonb(t) - 'photo_id' - 'search' - 'palette' - 'model' - 'tagged_at' from public.photo_smart_tags t where photo_id = p.id),
      'tagged', (select jsonb_build_object('method', model, 'made_at', tagged_at::date) from public.photo_smart_tags where photo_id = p.id),
      'print_sets', (select jsonb_agg(name) from public.print_sets where pid = any (photo_ids::bigint[]) and active),
      'collections', (select jsonb_agg(name) from public.collections where pid = any (photo_ids::bigint[]))) into own
    from public.photos p where p.id = pid;
    own := coalesce(own, jsonb_build_object('status', 'removed from the site'));
  elsif a.kind = 'photo' then
    own := jsonb_build_object('file', a.source_key, 'status', 'not on the site', 'original', jsonb_build_object('folder', a.source, 'file', a.source_key));
  else
    own := jsonb_build_object('title', regexp_replace(a.source_key, '^SS ', ''), 'original', jsonb_build_object('library', a.source, 'name', a.source_key,
        'page', case when a.kind = 'font' then 'https://stuartsingleton.com/fonts' end),
      'rating', (select jsonb_build_object('stars', stars, 'note', note, 'rated_at', rated_at::date) from catalog.ratings where asset_id = a.id),
      'tags', (select tags from catalog.tags where asset_id = a.id),
      'tagged', (select jsonb_build_object('method', made_by, 'made_at', tagged_at::date) from catalog.tags where asset_id = a.id),
      'shop', (select jsonb_build_object('product', name, 'price_cents', price_cents, 'selling', is_active) from public.font_products
               where not is_test and lower(name) = lower(regexp_replace(a.source_key, '^SS ', '')) limit 1));
  end if;
  return own || out;
end $$;

-- Find by ID, site photo number, file name, font name or title. Up to p_limit full records.
create or replace function catalog.lookup(q text, p_limit int default 5) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare s text := btrim(q); ids text[];
begin
  if s ~* '^(PH|FN)-?\d+$' then
    ids := array[upper(substr(s, 1, 2)) || '-' || catalog.pad(regexp_replace(s, '\D', '', 'g'))];
  elsif s ~ '^\d+$' then ids := array['PH-' || catalog.pad(s)];
  elsif s ~* 'instagram\.com/' then
    select array_agg(distinct asset_id) into ids from catalog.uses where gone_at is null and url ilike '%/' || substring(s from '(?:p|reel|tv)/([A-Za-z0-9_-]+)') || '%';
  else
    select array_agg(id order by rank, id) into ids from (
      select id, min(rank) rank from (
        select a.id, 0 rank from catalog.assets a where lower(a.source_key) in (lower(s), 'ss ' || lower(s), 'ss untitled ' || lower(s))
        union all select 'PH-' || catalog.pad(id::text), 1 from public.photos where lower(regexp_replace(source_filename, '\.[a-z]+$', '', 'i')) = lower(regexp_replace(s, '\.[a-z]+$', '', 'i'))
        union all select 'PH-' || catalog.pad(id::text), 2 from public.photos where title ilike '%' || s || '%'
        union all select a.id, 2 from catalog.assets a where a.source <> 'site-photos' and a.source_key ilike '%' || s || '%') m
      group by id order by 2, 1 limit least(greatest(p_limit, 1), 40)) x;
  end if;
  -- a copy answers with the record it is filed under, which has the rating, the tags and the posts of every copy
  select array_agg(id order by o) into ids from (select coalesce(a.same_as, a.id) id, min(o) o from unnest(ids) with ordinality u(i, o) join catalog.assets a on a.id = u.i group by 1) x;
  return (select coalesce(jsonb_agg(catalog.record(i) order by o) filter (where catalog.record(i) is not null), '[]'::jsonb) from unnest(ids) with ordinality u(i, o));
end $$;

-- ---------- writers ----------
create or replace function catalog.photo_ref(p text) returns text language plpgsql security definer set search_path to '' as $$
declare r text; n text;
begin
  -- 'site:590' or 'socials:DSCF5632.jpg'
  if p like 'site:%' then select id into r from catalog.assets where source = 'site-photos' and source_key = substr(p, 6); return r; end if;
  if p like 'font:%' then select id into r from catalog.assets where kind = 'font' and source_key = substr(p, 6); return r; end if;
  if p not like 'socials:%' then return null; end if;
  n := substr(p, 9);
  select id into r from catalog.assets where source = 'socials-folder' and source_key = n;
  if r is null then
    r := 'PH-' || nextval('catalog.offsite_photo_no');
    insert into catalog.assets (id, kind, source, source_key) values (r, 'photo', 'socials-folder', n);
  end if;
  return r;
end $$;

-- A source sends either {"changed": [...], "gone": [{"asset", "ref"}]} or, the first time, its whole list as an array.
-- Only rows that really differ are written, so sending the same thing twice changes nothing. Nothing is ever deleted.
create or replace function catalog.sync_uses(p_source text, p_rows jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare had int; got int; n int; g int; whole boolean := jsonb_typeof(p_rows) = 'array'; list jsonb; t timestamptz := clock_timestamp(); missing jsonb;
begin
  list := case when whole then p_rows else p_rows->'changed' end;
  if jsonb_typeof(list) is distinct from 'array' or (not whole and jsonb_typeof(p_rows->'gone') is distinct from 'array') then return jsonb_build_object('error', 'refused: no list of rows'); end if;
  create temp table if not exists _in (asset_id text, raw text, r jsonb) on commit drop; truncate _in;
  insert into _in select catalog.photo_ref(x->>'asset'), x->>'asset', x from jsonb_array_elements(list) x;
  select jsonb_agg(distinct raw) into missing from _in where asset_id is null;
  if whole then
    create temp table if not exists _gone (asset_id text, ref text) on commit drop; truncate _gone;
    insert into _gone select u.asset_id, u.ref from catalog.uses u where u.source = p_source and u.gone_at is null and not exists (select 1 from _in where _in.asset_id = u.asset_id and _in.r->>'ref' = u.ref);
  else
    create temp table if not exists _gone (asset_id text, ref text) on commit drop; truncate _gone;
    insert into _gone select a.id, x->>'ref' from jsonb_array_elements(p_rows->'gone') x join catalog.assets a on (x->>'asset') in ('site:' || case when a.source = 'site-photos' then a.source_key end, 'socials:' || case when a.source = 'socials-folder' then a.source_key end, 'font:' || case when a.kind = 'font' then a.source_key end);
  end if;
  select count(*) into had from catalog.uses where source = p_source and gone_at is null; select count(*) into got from _gone;
  if had > 10 and got > had / 2.0 then return jsonb_build_object('error', format('refused: this would mark %s of %s rows gone', got, had)); end if;
  insert into catalog.uses as u (asset_id, source, ref, state, channel, account, kind, used_on, url, evidence, last_seen)
    select distinct on (asset_id, r->>'ref') asset_id, p_source, r->>'ref', r->>'state', r->>'channel', r->>'account', r->>'kind', (r->>'date')::date, r->>'url', r->>'evidence', t
    from _in where asset_id is not null order by asset_id, r->>'ref', r::text
  on conflict (asset_id, source, ref) do update set state = excluded.state, channel = excluded.channel, account = excluded.account, kind = excluded.kind,
    used_on = excluded.used_on, url = excluded.url, evidence = excluded.evidence, last_seen = t, gone_at = null
    where (u.state, u.channel, u.account, u.kind, u.used_on, u.url, u.evidence, u.gone_at) is distinct from
          (excluded.state, excluded.channel, excluded.account, excluded.kind, excluded.used_on, excluded.url, excluded.evidence, null::timestamptz);
  get diagnostics n = row_count;
  update catalog.uses u set gone_at = t, last_seen = t from _gone x where u.source = p_source and u.gone_at is null and u.asset_id = x.asset_id and u.ref = x.ref;
  get diagnostics g = row_count;
  insert into catalog.sync_log (source, rows, gone) values (p_source, n, g);
  return jsonb_build_object('rows', n, 'gone', g, 'unknown_assets', coalesce(missing, '[]'::jsonb));
end $$;

-- What still needs working out, in one read: photos with no rating and no guess by this method for the file they have
-- now, photos added since the caller last looked, and how many ratings he has given since the method was last taught.
create or replace function catalog.todo(p jsonb) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'guess', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'src', ph.src, 'look', fp.value, 'new_file', pr.basis is not null and pr.basis is distinct from fp.value) order by ph.id), '[]'::jsonb) from public.photos ph
        join catalog.assets a on a.source = 'site-photos' and a.source_key = ph.id::text and a.same_as is null
        left join catalog.fingerprints fp on fp.asset_id = a.id and fp.type = 'look'
        left join catalog.predictions pr on pr.asset_id = a.id
        where ph.src is not null and (pr.asset_id is null or pr.model <> p->>'model' or pr.basis is distinct from fp.value)
          and not exists (select 1 from public.photo_favorites f where f.photo_id = ph.id and f.rating is not null)
          and not exists (select 1 from catalog.feedback b where b.asset_id = a.id and b.with_id is null and b.verdict in ('good', 'cut'))),
    'added', (select coalesce(jsonb_agg(jsonb_build_object('id', ph.id, 'src', ph.src, 'title', ph.title, 'place', ph.place, 'source_filename', ph.source_filename, 'captured_at', ph.captured_at) order by ph.id), '[]'::jsonb)
        from public.photos ph where p ? 'after' and ph.id > (p->>'after')::bigint and ph.src is not null),
    'no_fingerprint', (select count(*) from public.photos where drop_hash is null and src is not null),
    'rated_since', (select count(*) from public.photo_favorites where p ? 'taught' and rating is not null and starred_at > (p->>'taught')::timestamptz)
                 + (select count(*) from catalog.feedback where p ? 'taught' and with_id is null and verdict in ('good', 'cut') and at > (p->>'taught')::timestamptz)) $$;

-- Claude's guesses, for the photos sent only. A guess that hasn't changed isn't written again. Never touches his ratings.
create or replace function catalog.save_predictions(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare n int;
begin
  insert into catalog.predictions as t (asset_id, stars, confidence, model, ask_rank, made_at, basis)
    select a.id, (r->>'stars')::numeric, (r->>'confidence')::numeric, p->>'model', (r->>'ask')::int, now(), f.value
    from jsonb_array_elements(p->'rows') r join catalog.assets a on a.id = r->>'id' left join catalog.fingerprints f on f.asset_id = a.id and f.type = 'look'
  on conflict (asset_id) do update set stars = excluded.stars, confidence = excluded.confidence, model = excluded.model, ask_rank = excluded.ask_rank, made_at = now(), basis = excluded.basis
    where (t.stars, t.confidence, t.model, t.ask_rank, t.basis) is distinct from (excluded.stars, excluded.confidence, excluded.model, excluded.ask_rank, excluded.basis);
  get diagnostics n = row_count;
  return jsonb_build_object('rows', n);
end $$;

-- What the guesses learn from: his ratings, or a Good (4) or Cut (2) where he left no stars, plus the pictures still without either.
-- shoot = the day it was taken, or the day it was added when the photo has no date.
create or replace function catalog.learning_set() returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_agg(jsonb_build_object('id', a.id, 'src', p.src, 'stars', coalesce(f.rating, (select case b.verdict when 'good' then 4 else 2 end from catalog.feedback b
      where b.asset_id = a.id and b.with_id is null and b.verdict in ('good', 'cut') order by b.at desc limit 1)), 'hidden', p.hidden, 'same_as', a.same_as, 'look', p.drop_hash,
      'shoot', coalesce(((p.captured_at at time zone 'UTC')::date)::text, 'added ' || ((p.created_at at time zone 'UTC')::date)::text)))
  from catalog.assets a join public.photos p on a.source = 'site-photos' and p.id::text = a.source_key left join public.photo_favorites f on f.photo_id = p.id $$;

create or replace function catalog.rate(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare a catalog.assets; s smallint := (p->>'stars')::smallint;
begin
  select * into a from catalog.assets where id = p->>'id';
  if not found then return jsonb_build_object('error', 'no such asset'); end if;
  if s is null or s not between 1 and 5 then return jsonb_build_object('error', 'stars must be 1 to 5'); end if;
  if a.source = 'site-photos' then
    insert into public.photo_favorites (photo_id, rating, starred_at) values (a.source_key::bigint, s, now())
      on conflict (photo_id) do update set rating = excluded.rating, starred_at = now();
  else
    insert into catalog.ratings (asset_id, stars, note) values (a.id, s, p->>'note')
      on conflict (asset_id) do update set stars = excluded.stars, note = coalesce(excluded.note, catalog.ratings.note), rated_at = now();
  end if;
  return jsonb_build_object('id', a.id, 'stars', s);
end $$;

create or replace function catalog.add_feedback(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  insert into catalog.feedback (asset_id, with_id, verdict, note, context) values (p->>'id', p->>'with', p->>'verdict', p->>'note', p->>'context');
  return jsonb_build_object('ok', true);
end $$;

-- ---------- the page ----------
create or replace function catalog.card(a catalog.assets) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('id', a.id, 'type', a.kind, 'key', a.source_key, 'title', coalesce(ph.title, regexp_replace(a.source_key, '^SS ', '')), 'image', ph.src,
    'stars', coalesce(f.rating, r.stars), 'note', r.note, 'tags', t.tags, 'predicted', p.stars, 'confidence', p.confidence)
  from (select 1) o left join public.photos ph on a.source = 'site-photos' and ph.id::text = a.source_key
    left join public.photo_favorites f on f.photo_id = ph.id left join catalog.ratings r on r.asset_id = a.id
    left join catalog.tags t on t.asset_id = a.id left join catalog.predictions p on p.asset_id = a.id $$;

create or replace function catalog.page_data(p jsonb) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'counts', (select jsonb_object_agg(k, n) from (select kind k, count(*) n from catalog.assets where same_as is null group by 1) c),
    'rated', (select count(*) from public.photo_favorites where rating is not null),
    'posted', (select count(distinct asset_id) from catalog.uses where state = 'posted' and gone_at is null),
    'synced', (select max(at) from catalog.sync_log where rows + gone > 0),
    'fonts', (select jsonb_agg(catalog.card(a) order by a.id) from catalog.assets a where kind = 'font'),
    'ask', (select jsonb_agg(c) from (select catalog.card(a) c from catalog.assets a join catalog.predictions p on p.asset_id = a.id join public.photos ph on a.source = 'site-photos' and ph.id::text = a.source_key
        where p.ask_rank is not null and not ph.hidden and a.same_as is null and not exists (select 1 from public.photo_favorites f where f.photo_id = ph.id and f.rating is not null)
          and not exists (select 1 from catalog.feedback b where b.asset_id = a.id and b.with_id is null and b.verdict in ('good', 'cut'))
        order by p.ask_rank limit 12) q),
    'repeats', (select jsonb_agg(jsonb_build_object('a', catalog.card(x), 'b', catalog.card(y), 'distance', r.distance)) from catalog.repeats r join catalog.assets x on x.id = r.a join catalog.assets y on y.id = r.b
        where r.verdict is null and y.same_as is null and x.same_as is null),
    'pairs', (select jsonb_agg(q) from (select jsonb_build_object('a', catalog.card(x), 'b', catalog.card(y), 'score', pr.score, 'reason', pr.reason) q
        from catalog.pairs pr join catalog.assets x on x.id = pr.a join catalog.assets y on y.id = pr.b
        where (pr.a, pr.b) in (select distinct on (b) a, b from catalog.pairs w
              where not exists (select 1 from catalog.feedback f where f.asset_id = w.a and f.with_id = w.b and f.verdict in ('good','cut'))
              order by b, score desc, a)  -- one photo per font, so nine cards show nine fonts
        order by pr.score desc, pr.a limit 9) z)) $$;

-- After a verdict on two photos: everyone either one is grouped with is grouped again from his verdicts alone, so the
-- order he answers in never matters. The oldest photo leads. Only rows that change are written.
create or replace function catalog.regroup(x text, y text) returns void language plpgsql security definer set search_path to '' as $$
declare who text[];
begin
  select array_agg(id) into who from catalog.assets where id in (x, y) or coalesce(same_as, id) in (select coalesce(same_as, id) from catalog.assets where id in (x, y));
  with recursive links as (
    select a, b from catalog.repeats where verdict = 'repeat' and a = any (who) and b = any (who)
  ), reach as (
    select w id, w lead from unnest(who) w
    union select case when l.a = r.id then l.b else l.a end, r.lead from reach r join links l on r.id in (l.a, l.b)
  ), grp as (select distinct on (id) id, lead from reach order by id, length(lead), lead)
  update catalog.assets t set same_as = nullif(g.lead, g.id) from grp g where t.id = g.id and t.same_as is distinct from nullif(g.lead, g.id);
end $$;

create or replace function catalog.api(p_action text, p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if p_action = 'pairs' then return catalog.make_pairs(p->>'id'); end if;  -- on its own: that function comes from 2026-12-23-catalog-pairings.sql
  return case p_action
    when 'lookup' then catalog.lookup(p->>'q', coalesce((p->>'limit')::int, 5))
    when 'check' then catalog.check_repeat(p)
    when 'file' then catalog.file_asset(p)
    when 'sync' then catalog.sync_uses(p->>'source', p->'rows')
    when 'feedback' then catalog.add_feedback(p)
    when 'learning_set' then catalog.learning_set()
    when 'predictions' then catalog.save_predictions(p)
    when 'todo' then catalog.todo(p)
    when 'ping' then jsonb_build_object('ok', true)
    else jsonb_build_object('error', 'unknown action') end;
end $$;

-- 1. Scripts on Stuart's machines: a token whose SHA-256 is in catalog.tokens. They can't rate.
create or replace function public.catalog_job(p_token text, p_action text, p_args jsonb default '{}') returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from catalog.tokens where token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  return catalog.api(p_action, p_args);
end $$;
-- 2. Stuart signed in at /mr.manager/catalog.
create or replace function public.catalog_admin(p_action text, p_args jsonb default '{}') returns jsonb language plpgsql security definer set search_path to '' as $$
declare v text;
begin
  if not public.is_site_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_action = 'page' then return catalog.page_data(p_args); end if;
  if p_action = 'rate' then return catalog.rate(p_args); end if;
  if p_action = 'repeat' then
    v := p_args->>'verdict';
    update catalog.repeats set verdict = v where a = p_args->>'a' and b = p_args->>'b';
    perform catalog.regroup(p_args->>'a', p_args->>'b');
    return jsonb_build_object('ok', true);
  end if;
  return catalog.api(p_action, p_args);
end $$;

revoke all on all functions in schema catalog from public, anon, authenticated;
revoke all on all tables in schema catalog from public, anon, authenticated;
grant all on all tables in schema catalog to service_role;
grant usage on all sequences in schema catalog to service_role;
grant execute on all functions in schema catalog to service_role;
revoke all on function public.catalog_job(text, text, jsonb) from public;
revoke all on function public.catalog_admin(text, jsonb) from public, anon;
grant execute on function public.catalog_job(text, text, jsonb) to anon, authenticated, service_role;
grant execute on function public.catalog_admin(text, jsonb) to authenticated;

-- ---------- first fill ----------
insert into catalog.assets (id, kind, source, source_key) select 'PH-' || catalog.pad(id::text), 'photo', 'site-photos', id::text from public.photos on conflict do nothing;
insert into catalog.repeats (a, b, certainty, verdict) select same_as, id, 'same', 'repeat' from catalog.assets s  -- merged before verdicts were kept
  where same_as is not null and not exists (select 1 from catalog.repeats r where r.verdict = 'repeat' and s.id in (r.a, r.b)) on conflict (a, b) do update set verdict = 'repeat';
insert into catalog.fingerprints (asset_id, type, value, method, made_at)
  select a.id, 'look', p.drop_hash, 'dhash 9x8, photo-drop-intake v9', '2026-12-23 11:20-06' from public.photos p join catalog.assets a on a.source = 'site-photos' and a.source_key = p.id::text
  where p.drop_hash ~ '^[0-9a-f]{16}$' on conflict do nothing;
update catalog.fingerprints set method = case type when 'sha256' then 'sha256' else 'letter shapes, 768 bits, v1' end where method is null;
update catalog.predictions p set basis = f.value from catalog.fingerprints f where f.asset_id = p.asset_id and f.type = 'look' and p.basis is null;
