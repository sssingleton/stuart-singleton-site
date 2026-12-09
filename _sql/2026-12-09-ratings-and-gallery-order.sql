-- Photo ratings (2026-12-09): Stuart's single favorite star becomes 1-5 stars.
-- Every photo already starred counts as 5 stars. Still admin-only, never public.
alter table public.photo_favorites
  add column if not exists rating smallint not null default 5 check (rating between 1 and 5);
update public.photo_favorites set rating = 5 where rating is null;
comment on table public.photo_favorites is 'Stuart''s 1-5 star ratings for photos (admin-only). No row = not rated. Pre-2026-12-09 favorites = 5.';

-- search_photos_smart: favorites_only now means "rated at all"; min_rating filters by stars;
-- returns rating. Within equal search rank, higher-rated photos come first.
drop function if exists public.search_photos_smart(text, text, text, boolean, integer, boolean);
create or replace function public.search_photos_smart(q text default null, color text default null, near_hex text default null,
  include_hidden boolean default true, lim integer default 120, favorites_only boolean default false, min_rating integer default null)
 returns table(id bigint, src text, title text, tags text, hidden boolean, for_sale boolean, palette jsonb, color_names text[],
   series text[], keywords text[], rank real, color_distance real, favorite boolean, starred_at timestamptz, rating smallint)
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
    (f.photo_id is not null), f.starred_at, f.rating
  from public.photos p
  left join public.photo_smart_tags s on s.photo_id = p.id
  left join public.photo_favorites f on f.photo_id = p.id
  where (include_hidden or not p.hidden)
    and (not favorites_only or f.photo_id is not null)
    and (min_rating is null or coalesce(f.rating, 0) >= min_rating)
    and (tsq is null or s.search @@ tsq or to_tsvector('english', coalesce(p.tags,'') || ' ' || coalesce(p.title,'') || ' ' || coalesce(p.description,'')) @@ tsq)
    and (color is null or btrim(color) = '' or lower(color) = any(s.color_names))
    and (r is null or s.photo_id is not null)
  order by 12 asc nulls last, 11 desc, 15 desc nulls last, 14 desc nulls last, p.id desc
  limit least(greatest(lim, 1), 600);
end $function$;
grant execute on function public.search_photos_smart(text, text, text, boolean, integer, boolean, integer) to authenticated;

-- Public gallery order (2026-12-09): "All photos" shows top-rated first, and each Sets
-- tile uses its best photo as the cover. Returns only an order position for visible
-- photos, never the ratings themselves.
create or replace function public.gallery_photo_order()
 returns table(photo_id bigint, pos integer)
 language sql stable security definer set search_path to 'public'
as $$
  select p.id, (row_number() over (order by f.rating desc nulls last, p.sort_order asc nulls last, p.created_at desc, p.id desc))::int
  from public.photos p
  left join public.photo_favorites f on f.photo_id = p.id
  where not p.hidden
$$;
revoke all on function public.gallery_photo_order() from public;
grant execute on function public.gallery_photo_order() to anon, authenticated;
