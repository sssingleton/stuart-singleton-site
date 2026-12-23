-- Backs /conversations/drafts (conversations-admin.html): draft previews and per-post stats.
-- Both functions check is_site_admin() themselves and are not callable with the public key.

create or replace function public.conversations_admin(p_days int default 30)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  span int := least(greatest(coalesce(p_days, 30), 1), 365);
  today date := (now() at time zone 'America/Chicago')::date;
  d0 date := today - (span - 1);
  p0 date := today - (2 * span - 1);
  out jsonb;
begin
  if not public.is_site_admin() then raise exception 'not allowed' using errcode = '42501'; end if;

  with ev as (
    select session, event, referrer, (ts at time zone 'America/Chicago')::date as day,
           coalesce(nullif(substring(path from '^/conversations/([a-z0-9-]+)'), 'index'), '') as slug
    from public.site_events
    where device <> 'bot' and path ~ '^/conversations(/|$)' and event in ('page_view', 'conversation_read')
  ),
  cur as (select * from ev where day >= d0),
  per as (
    select slug,
      count(*) filter (where event = 'page_view' and day >= d0) as views,
      count(distinct session) filter (where event = 'page_view' and day >= d0) as visitors,
      count(distinct session) filter (where event = 'conversation_read' and day >= d0) as reads,
      count(*) filter (where event = 'page_view' and day >= p0 and day < d0) as prev_views,
      count(*) filter (where event = 'page_view') as all_views
    from ev group by slug
  ),
  src as (
    select slug, jsonb_agg(jsonb_build_object('key', key, 'n', n) order by n desc, key) as top from (
      select slug, coalesce(substring(referrer from '^https?://(?:www\.)?([^/:?#]+)'), 'Direct or unknown') as key, count(distinct session) as n,
             row_number() over (partition by slug order by count(distinct session) desc) as rn
      from cur where event = 'page_view' group by 1, 2) x
    where rn <= 5 group by slug
  )
  select jsonb_build_object(
    'days', span,
    'since', (select min(day) from ev),
    'posts', coalesce((select jsonb_agg(jsonb_build_object(
        'slug', c.slug, 'no', c.no, 'title', c.title, 'topic', c.topic, 'teaser', c.teaser, 'read_min', c.read_min,
        'release_at', c.release_at, 'approved', c.approved, 'listed', c.listed, 'list_from', c.list_from, 'updated_at', c.updated_at,
        'open', (c.approved and c.release_at is not null and c.release_at <= now()),
        'stored', c.html is not null,
        'views', coalesce(p.views, 0), 'visitors', coalesce(p.visitors, 0), 'reads', coalesce(p.reads, 0),
        'prev_views', coalesce(p.prev_views, 0), 'all_views', coalesce(p.all_views, 0),
        'sources', coalesce(s.top, '[]'::jsonb)
      ) order by coalesce(p.views, 0) desc, c.release_at desc nulls last, c.title)
      from public.conversations c left join per p on p.slug = c.slug left join src s on s.slug = c.slug), '[]'::jsonb),
    'hub', (select jsonb_build_object('views', views, 'visitors', visitors) from per where slug = ''),
    'glossary', (select jsonb_build_object('views', views, 'visitors', visitors) from per where slug = 'glossary'),
    'totals', (select jsonb_build_object(
        'views', count(*) filter (where event = 'page_view'),
        'visitors', count(distinct session) filter (where event = 'page_view'),
        'reads', count(distinct (session, slug)) filter (where event = 'conversation_read')) from cur),
    'prev', (select jsonb_build_object(
        'views', count(*) filter (where event = 'page_view'),
        'visitors', count(distinct session) filter (where event = 'page_view'),
        'reads', count(distinct (session, slug)) filter (where event = 'conversation_read')) from ev where day >= p0 and day < d0),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'n', n) order by n desc, key) from (
        select coalesce(substring(referrer from '^https?://(?:www\.)?([^/:?#]+)'), 'Direct or unknown') as key, count(distinct session) as n
        from cur where event = 'page_view' group by 1 order by 2 desc limit 8) x), '[]'::jsonb),
    'daily', (select jsonb_agg(jsonb_build_object('day', g.day::date, 'views', coalesce(v.n, 0)) order by g.day)
        from generate_series(d0::timestamp, today::timestamp, interval '1 day') g(day)
        left join (select day, count(*) as n from cur where event = 'page_view' group by day) v on v.day = g.day::date)
  ) into out;
  return out;
end $$;

create or replace function public.conversation_draft(p_slug text)
returns text language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_site_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return (select html from public.conversations where slug = p_slug);
end $$;

revoke all on function public.conversations_admin(int) from public, anon;
revoke all on function public.conversation_draft(text) from public, anon;
grant execute on function public.conversations_admin(int) to authenticated, service_role;
grant execute on function public.conversation_draft(text) to authenticated, service_role;
