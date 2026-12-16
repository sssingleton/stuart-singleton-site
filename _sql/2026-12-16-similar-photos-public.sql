-- Similar photos for the public photo view, ranked by meaning (Cosmos-style), not by star rating.
-- Before this, the photo view ranked "Similar photos" by Stuart's own tags only; ~1,000 newer photos
-- have none, so every score tied and the gallery's rating order showed through.
--
-- photo_tag_terms(): one row per (photo, term, weight) from Claude's smart tags (photo_smart_tags,
-- admin-only table) + Stuart's tags. similar_photos_public(): weighted cosine over those terms,
-- visible photos only. It returns ids and scores only, so no smart tag ever reaches the public.
create or replace function public.photo_tag_terms()
returns table(photo_id bigint, term text, w real)
language sql stable security definer set search_path = public as $$
  with raw as (
    select s.photo_id, lower(trim(t)) term, 3.0 w from photo_smart_tags s, unnest(s.subjects) t
    union all select s.photo_id, lower(trim(t)), 2.0 from photo_smart_tags s, unnest(s.setting) t
    union all select s.photo_id, lower(trim(t)), 2.0 from photo_smart_tags s, unnest(s.mood) t
    union all select s.photo_id, lower(trim(t)), 1.5 from photo_smart_tags s, unnest(s.light) t
    union all select s.photo_id, lower(trim(t)), 1.0 from photo_smart_tags s, unnest(s.composition) t
    union all select s.photo_id, lower(trim(t)), 1.5 from photo_smart_tags s, unnest(s.style) t
    union all select s.photo_id, lower(trim(t)), 1.0 from photo_smart_tags s, unnest(s.keywords) t
    union all select s.photo_id, 'series:' || lower(trim(t)), 3.0 from photo_smart_tags s, unnest(s.series) t
    union all select s.photo_id, 'color:' || lower(trim(t)), 0.7 from photo_smart_tags s, unnest(s.color_names) t
    union all select p.id, lower(trim(t)),
      case when lower(trim(t)) in ('color','outdoor','indoor','day','travel','unedited') then 0.5 else 2.5 end
      from photos p, unnest(string_to_array(coalesce(p.tags, ''), ',')) t
  )
  select r.photo_id, r.term, max(r.w)::real
  from raw r join photos p on p.id = r.photo_id and not p.hidden
  where r.term <> '' and r.term <> 'series:' and r.term <> 'color:'
  group by r.photo_id, r.term
$$;
revoke all on function public.photo_tag_terms() from public, anon, authenticated;

create or replace function public.similar_photos_public(photo bigint, lim integer default 30)
returns table(photo_id bigint, score real)
language sql stable security definer set search_path = public as $$
  with t as (select * from public.photo_tag_terms()),
  me as (select term, w from t where t.photo_id = photo),
  norms as (select t.photo_id, sqrt(sum(t.w * t.w)) n from t group by t.photo_id),
  bw as (select t.photo_id, bool_or(t.term in ('black and white', 'black & white', 'b&w', 'monochrome')) is_bw from t group by t.photo_id),
  dot as (
    select t.photo_id, sum(t.w * me.w) d
    from t join me using (term)
    where t.photo_id <> photo
    group by t.photo_id
  )
  select d.photo_id,
    (d.d / nullif(n.n * (select n from norms where norms.photo_id = photo), 0)
      - case when b.is_bw is distinct from (select is_bw from bw where bw.photo_id = photo) then 0.15 else 0 end)::real
  from dot d join norms n using (photo_id) join bw b using (photo_id)
  where exists (select 1 from photos p where p.id = photo and not p.hidden)
  order by 2 desc, d.photo_id desc
  limit least(greatest(lim, 1), 60)
$$;
revoke all on function public.similar_photos_public(bigint, integer) from public;
grant execute on function public.similar_photos_public(bigint, integer) to anon, authenticated;
