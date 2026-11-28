-- Applied 2026-11-28 (migration photo_smart_tags).
-- Claude's own tag layer for internal search. Never touches photos.tags (Stuart's tags),
-- never shown on the public site. Filled by edge function smart-tag-photos (cron below).

create or replace function public.smart_join(a text[]) returns text
language sql immutable parallel safe as $$ select coalesce(array_to_string(a, ' '), '') $$;

create table public.photo_smart_tags (
  photo_id bigint primary key references public.photos(id) on delete cascade,
  palette jsonb not null default '[]',          -- [{hex,name,pct}] measured from pixels, biggest first
  color_names text[] not null default '{}',     -- color families covering >= 8% of the frame
  dominant_color text,
  brightness smallint,                          -- 0-100 mean luminance
  saturation smallint,                          -- 0-100 mean saturation
  warmth smallint,                              -- -100 cool .. +100 warm
  subjects text[] not null default '{}',
  setting text[] not null default '{}',
  mood text[] not null default '{}',
  light text[] not null default '{}',
  composition text[] not null default '{}',
  style text[] not null default '{}',
  keywords text[] not null default '{}',        -- free association words (Cosmos-style)
  series text[] not null default '{}',          -- book / collection candidates, e.g. reflections
  people_count smallint,
  orientation text,
  print_appeal smallint,                        -- 1-5 model guess, internal only
  summary text,
  model text,
  tagged_at timestamptz not null default now(),
  search tsvector generated always as (
    setweight(to_tsvector('english'::regconfig, public.smart_join(subjects) || ' ' || public.smart_join(series)), 'A') ||
    setweight(to_tsvector('english'::regconfig, public.smart_join(mood) || ' ' || public.smart_join(light) || ' ' || public.smart_join(setting) || ' ' || public.smart_join(color_names)), 'B') ||
    setweight(to_tsvector('english'::regconfig, public.smart_join(composition) || ' ' || public.smart_join(style) || ' ' || public.smart_join(keywords)), 'C') ||
    setweight(to_tsvector('english'::regconfig, coalesce(summary, '')), 'D')
  ) stored
);
comment on table public.photo_smart_tags is 'Claude smart tags (colors measured from pixels + vision words). Internal search only, never public. Filled by edge fn smart-tag-photos (cron). Stuart''s own tags stay in photos.tags.';
create index photo_smart_tags_search_idx on public.photo_smart_tags using gin (search);
create index photo_smart_tags_colors_idx on public.photo_smart_tags using gin (color_names);
create index photo_smart_tags_series_idx on public.photo_smart_tags using gin (series);
alter table public.photo_smart_tags enable row level security;
create policy "admin read smart tags" on public.photo_smart_tags for select using (public.is_site_admin());

-- Admin search: words (ranked; matches smart tags + Stuart's tags + title/description),
-- and/or a color family, and/or "close to this hex".
create or replace function public.search_photos_smart(q text default null, color text default null, near_hex text default null, include_hidden boolean default true, lim int default 120)
returns table (id bigint, src text, title text, tags text, hidden boolean, for_sale boolean, palette jsonb, color_names text[], series text[], keywords text[], rank real, color_distance real)
language plpgsql stable security definer set search_path = public as $$
declare tsq tsquery; r int; g int; b int;
begin
  if not public.is_site_admin() then raise exception 'not allowed'; end if;
  if q is not null and btrim(q) <> '' then
    tsq := websearch_to_tsquery('english', q);
    -- OR the words so "moody blue water" still finds partial matches; rank sorts by how many hit
    begin tsq := replace(tsq::text, ' & ', ' | ')::tsquery; exception when others then null; end;
  end if;
  if near_hex ~* '^#?[0-9a-f]{6}$' then
    near_hex := ltrim(near_hex, '#');
    r := ('x' || substr(near_hex,1,2))::bit(8)::int; g := ('x' || substr(near_hex,3,2))::bit(8)::int; b := ('x' || substr(near_hex,5,2))::bit(8)::int;
  end if;
  return query
  select p.id, p.src, p.title, p.tags, p.hidden, p.for_sale, s.palette, s.color_names, s.series, s.keywords,
    (case when tsq is null then 0 else
       coalesce(ts_rank(s.search, tsq), 0) + ts_rank(to_tsvector('english', coalesce(p.tags,'') || ' ' || coalesce(p.title,'') || ' ' || coalesce(p.description,'')), tsq) * 0.6 end)::real,
    (case when r is null then null else (
       -- distance to the closest palette swatch, discounted by how much of the frame it covers
       select min(sqrt(power(r - ('x' || substr(e->>'hex',2,2))::bit(8)::int, 2) + power(g - ('x' || substr(e->>'hex',4,2))::bit(8)::int, 2) + power(b - ('x' || substr(e->>'hex',6,2))::bit(8)::int, 2))
                  * (1.5 - least((e->>'pct')::real, 50) / 100))
       from jsonb_array_elements(s.palette) e) end)::real
  from public.photos p
  left join public.photo_smart_tags s on s.photo_id = p.id
  where (include_hidden or not p.hidden)
    and (tsq is null or s.search @@ tsq or to_tsvector('english', coalesce(p.tags,'') || ' ' || coalesce(p.title,'') || ' ' || coalesce(p.description,'')) @@ tsq)
    and (color is null or btrim(color) = '' or lower(color) = any(s.color_names))
    and (r is null or s.photo_id is not null)
  order by 12 asc nulls last, 11 desc, p.id desc
  limit least(greatest(lim, 1), 600);
end $$;
revoke all on function public.search_photos_smart(text,text,text,boolean,int) from public, anon;
grant execute on function public.search_photos_smart(text,text,text,boolean,int) to authenticated;

-- "More like this": shared smart words + shared color families.
create or replace function public.similar_photos_smart(photo bigint, lim int default 24)
returns table (id bigint, src text, title text, hidden boolean, score real)
language sql stable security definer set search_path = public as $$
  select p.id, p.src, p.title, p.hidden,
    (cardinality(array(select unnest(o.subjects || o.mood || o.light || o.composition || o.style || o.keywords || o.series)
                       intersect select unnest(t.subjects || t.mood || t.light || t.composition || t.style || t.keywords || t.series)))
     + 2 * cardinality(array(select unnest(o.color_names) intersect select unnest(t.color_names))))::real
  from public.photo_smart_tags t
  join public.photo_smart_tags o on o.photo_id <> t.photo_id
  join public.photos p on p.id = o.photo_id
  where t.photo_id = photo and public.is_site_admin()
  order by 5 desc, p.id desc
  limit least(greatest(lim, 1), 100);
$$;
revoke all on function public.similar_photos_smart(bigint,int) from public, anon;
grant execute on function public.similar_photos_smart(bigint,int) to authenticated;

-- Series progress (e.g. the reflections book).
create or replace function public.smart_series_counts()
returns table (series text, photos bigint, for_sale bigint, hidden bigint, stuart_tagged bigint)
language sql stable security definer set search_path = public as $$
  select x, count(*), count(*) filter (where p.for_sale), count(*) filter (where p.hidden),
         count(*) filter (where p.tags ilike '%' || rtrim(x, 's') || '%')
  from public.photo_smart_tags s cross join unnest(s.series) x join public.photos p on p.id = s.photo_id
  where public.is_site_admin()
  group by x order by 2 desc;
$$;
revoke all on function public.smart_series_counts() from public, anon;
grant execute on function public.smart_series_counts() to authenticated;

insert into public.app_job_tokens (name, token) values ('smart-tag', encode(gen_random_bytes(24), 'hex'));

-- ── migration smart_tag_queue ──
create table public.smart_tag_failures (photo_id bigint primary key references public.photos(id) on delete cascade, tries int not null default 1, last_error text, last_at timestamptz not null default now());
alter table public.smart_tag_failures enable row level security;
create policy "admin read smart tag failures" on public.smart_tag_failures for select using (public.is_site_admin());
-- smart_tag_note_failure(pid, err), photos_needing_smart_tags(lim) (newest first, skips 3x failures),
-- photos_needing_smart_tags_count(): security definer helpers for the edge function. See the migration for bodies.

-- ── migration photo_drops ──
-- public.photo_drops: one row per file the MacBook watcher sent (status review|published|rejected|duplicate).
-- RLS: admin only. Token name 'photo-drop' in app_job_tokens is the Mac's x-drop-token.

-- ── migration smart_tag_cron ──
-- Cron job "smart-tag-photos": every 5 min, {"limit":12}, only while photos_needing_smart_tags_count() > 0.
-- Check runs: select status_code, left(content,300) from net._http_response order by id desc limit 5;

-- ── migration photo_drops_auto_publish ── (Stuart approved "Send and auto-publish")
-- publish_titled_drops(): unhides drop photos once titled, marks photo_drops published. Cron publish-titled-drops */5.

-- ── migration photos_source_filename ──
-- photos.source_filename (original export name, e.g. DSCF6837.jpg) + photos.captured_at (EXIF capture time).
-- Backfilled from photo_drops and photo_geo.taken_at. Intake fills them for new drops and for the existing
-- photo when a drop is a duplicate; photo-drop.sh --match-names backfills the back catalog (match_only=1).
-- match_photo_file(fname, shot): same base name (any extension, ignores -2 suffix), capture day within 36h.
-- Camera file numbers restart, so always match on filename AND capture date.

-- ── migration photo_drops_possible_duplicate ── (Stuart: "figure out a rule to fix duplicating")
-- photo_drops.status adds 'possible_duplicate'. publish_titled_drops() only publishes 'review' drops and
-- skips (and flags) any whose filename + capture day already belongs to another photo.
-- Intake v5 rule: same bytes / same filename + capture day / dHash <= 5 = same photo -> never create,
-- attach the master to the existing photo if bigger. Weaker hint (same name, unknown date; dHash <= 10)
-- -> create hidden, status possible_duplicate, Drop Inbox asks. master_only=1 (+ attach_to) attaches a
-- print master to an existing photo and never creates one.
