-- Photo favorites (2026-12-08): Stuart stars his above-average photos in /mr.manager so
-- Claude starts with them for reels, Instagram sets and posts. Admin-only and never public:
-- it is its own table (photos is publicly readable, so a column there would leak).
create table if not exists public.photo_favorites (
  photo_id   bigint primary key references public.photos(id) on delete cascade,
  starred_at timestamptz not null default now(),
  note       text
);
alter table public.photo_favorites enable row level security;
drop policy if exists "site admin manages favorites" on public.photo_favorites;
create policy "site admin manages favorites" on public.photo_favorites
  for all using (public.is_site_admin()) with check (public.is_site_admin());
revoke all on public.photo_favorites from anon;
grant select, insert, update, delete on public.photo_favorites to authenticated;

-- search_photos_smart gains favorites_only and returns a favorite flag + starred_at.
drop function if exists public.search_photos_smart(text, text, text, boolean, integer);
create or replace function public.search_photos_smart(q text default null, color text default null, near_hex text default null,
  include_hidden boolean default true, lim integer default 120, favorites_only boolean default false)
 returns table(id bigint, src text, title text, tags text, hidden boolean, for_sale boolean, palette jsonb, color_names text[],
   series text[], keywords text[], rank real, color_distance real, favorite boolean, starred_at timestamptz)
 language plpgsql stable security definer set search_path to 'public'
as $function$
declare tsq tsquery; r int; g int; b int;
begin
  if not public.is_site_admin() then raise exception 'not allowed'; end if;
  if q is not null and btrim(q) <> '' then
    tsq := websearch_to_tsquery('english', q);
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
       select min(sqrt(power(r - ('x' || substr(e->>'hex',2,2))::bit(8)::int, 2) + power(g - ('x' || substr(e->>'hex',4,2))::bit(8)::int, 2) + power(b - ('x' || substr(e->>'hex',6,2))::bit(8)::int, 2))
                  * (1.5 - least((e->>'pct')::real, 50) / 100))
       from jsonb_array_elements(s.palette) e) end)::real,
    (f.photo_id is not null), f.starred_at
  from public.photos p
  left join public.photo_smart_tags s on s.photo_id = p.id
  left join public.photo_favorites f on f.photo_id = p.id
  where (include_hidden or not p.hidden)
    and (not favorites_only or f.photo_id is not null)
    and (tsq is null or s.search @@ tsq or to_tsvector('english', coalesce(p.tags,'') || ' ' || coalesce(p.title,'') || ' ' || coalesce(p.description,'')) @@ tsq)
    and (color is null or btrim(color) = '' or lower(color) = any(s.color_names))
    and (r is null or s.photo_id is not null)
  order by 12 asc nulls last, 11 desc, 14 desc nulls last, p.id desc
  limit least(greatest(lim, 1), 600);
end $function$;
grant execute on function public.search_photos_smart(text, text, text, boolean, integer, boolean) to authenticated;
