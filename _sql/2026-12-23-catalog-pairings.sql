-- Font and photo pairings for the private catalog. Run after 2026-12-23-catalog.sql.

-- ---------- pairings: which of our fonts suit which photos ----------
-- Plain counting, no AI. A font is tagged with the photo series it fits and the moods it carries, in the same words
-- the photos use. Rare words count more than common ones. On top: his ratings of both, and every Good or Cut he has
-- given a pairing, which moves that font up or down for photos sharing the tags of the one he judged.
-- Worked out once per photo: when it is tagged, when he rates it and when he judges one of its pairings. make_pairs() with
-- no photo does the whole library, for a new method only.
drop function if exists catalog.make_pairs();  -- the first draft took no photo
create or replace function catalog.make_pairs(p_photo text default null) returns jsonb language plpgsql security definer set search_path to '' as $$
declare n int; g int;
begin
  create temp table _ph on commit drop as
    select a.id, coalesce(f.rating, p.stars, 3)::numeric stars, w.t from catalog.assets a
      join public.photos ph on a.source = 'site-photos' and ph.id::text = a.source_key and not ph.hidden
      join public.photo_smart_tags s on s.photo_id = ph.id
      left join public.photo_favorites f on f.photo_id = ph.id left join catalog.predictions p on p.asset_id = a.id
      cross join lateral (select distinct unnest(s.series || s.mood) t) w
    where a.same_as is null and coalesce(f.rating, p.stars, 3) >= 3;
  create temp table _fo on commit drop as
    select a.id, r.stars, w.t, count(*) over (partition by a.id) many from catalog.assets a join catalog.tags t on t.asset_id = a.id left join catalog.ratings r on r.asset_id = a.id
      cross join lateral (select distinct jsonb_array_elements_text((t.tags->'fits') || (t.tags->'mood')) t) w
    where a.kind = 'font' and a.same_as is null and coalesce(r.stars, 3) >= 2;
  create temp table _new on commit drop as select a, b, score, reason from catalog.pairs where false;
  create temp table _wt on commit drop as select t, ln((select count(distinct id) from _ph)::numeric / count(*)) w from _ph group by t;
  create temp table _said on commit drop as  -- his latest word on each pairing
    select distinct on (asset_id, with_id) asset_id, with_id, verdict from catalog.feedback
    where with_id like 'FN-%' and verdict in ('good', 'cut') order by asset_id, with_id, at desc, id desc;
  create temp table _learn on commit drop as
    select f.with_id font, x.t, sum(case f.verdict when 'good' then 0.6 when 'cut' then -0.6 end) lean
      from _said f join _ph x on x.id = f.asset_id group by 1, 2;
  insert into _new select photo, font, round(score::numeric, 3), reason from (
    select *, row_number() over (partition by photo order by score desc, font) place from (
      select p.id photo, f.id font,
        (sum(w.w * (1 + greatest(-0.9, least(1.5, coalesce(l.lean, 0))))) / sqrt(max(f.many))) * (0.7 + 0.1 * max(p.stars)) * (0.7 + 0.1 * coalesce(max(f.stars), 3)) score,
        'both: ' || string_agg(p.t, ', ' order by w.w desc) || case when sum(l.lean) > 0 then '; you liked this font on similar photos' when sum(l.lean) < 0 then '; you cut this font on similar photos' else '' end reason, count(*) shared
      from (select * from _ph where p_photo is null or id = p_photo) p join _fo f on f.t = p.t join _wt w on w.t = p.t left join _learn l on l.font = f.id and l.t = p.t
      group by p.id, f.id) s
    where shared >= 2 and score > 0
      and not exists (select 1 from _said c where c.asset_id = s.photo and c.with_id = s.font and c.verdict = 'cut')) r
  where place <= 3;
  delete from catalog.pairs t where (p_photo is null or t.a = p_photo) and not exists (select 1 from _new w where w.a = t.a and w.b = t.b);  -- only its own old suggestions
  get diagnostics g = row_count;
  insert into catalog.pairs as t (a, b, score, reason, made_at) select a, b, score, reason, now() from _new
    on conflict (a, b) do update set score = excluded.score, reason = excluded.reason, made_at = now() where (t.score, t.reason) is distinct from (excluded.score, excluded.reason);
  get diagnostics n = row_count;
  drop table _ph, _fo, _wt, _said, _learn, _new;
  return jsonb_build_object('pairs', n, 'dropped', g);
end $$;

create or replace function catalog.on_pairing_news() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    if tg_table_name = 'feedback' then
      if new.with_id like 'FN-%' then perform catalog.make_pairs(new.asset_id); end if;
    else perform catalog.make_pairs(a.id) from catalog.assets a where a.source = 'site-photos' and a.source_key = new.photo_id::text; end if;
  exception when others then raise warning 'catalog.on_pairing_news: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists trg_catalog_pairs on catalog.feedback;
create trigger trg_catalog_pairs after insert on catalog.feedback for each row execute function catalog.on_pairing_news();
drop trigger if exists trg_catalog_pairs on public.photo_favorites;
create trigger trg_catalog_pairs after insert or update of rating on public.photo_favorites for each row execute function catalog.on_pairing_news();
drop trigger if exists trg_catalog_pairs on public.photo_smart_tags;
create trigger trg_catalog_pairs after insert or update of series, mood on public.photo_smart_tags for each row execute function catalog.on_pairing_news();
revoke all on function catalog.make_pairs(text), catalog.on_pairing_news() from public, anon, authenticated;
grant execute on function catalog.make_pairs(text) to service_role;

select catalog.make_pairs();
