-- Adds the deals MCP server (/mcp/deals) to the usage counts from mcp-usage-2026-12-26.sql.
-- For deals, item is the offer returned; the search words are never sent or stored.
-- mcp_usage() changes in three places: 'items' now covers Conversations only, so offers don't show up as posts,
-- and 'offers' counts how often each deal was the top offer in a lookup, and 'clients' has room for every server.
alter table public.mcp_events drop constraint if exists mcp_events_server_check;
alter table public.mcp_events add constraint mcp_events_server_check check (server in ('sunbalance', 'conversations', 'deals'));

create or replace function public.log_mcp_event(p_server text, p_kind text, p_client text default null, p_item text default null,
  p_q text default null, p_results integer default null, p_ip text default null, p_test boolean default false)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if p_server is null or p_server not in ('sunbalance', 'conversations', 'deals') or p_kind is null
     or p_kind not in ('connect', 'sun_white_balance', 'sun_pack', 'night_white_balance', 'night_pack',
                       'search_conversations', 'get_conversation', 'list_conversations',
                       'search_deals', 'get_deal') then return; end if;
  -- The key that calls this is public, so cap what anyone can add.
  if not public.rate_hit('mcp_log:' || p_server, 3000, 3600) then return; end if;
  insert into public.mcp_events (server, kind, client, item, q, results, visitor, is_test)
  values (p_server, p_kind, left(p_client, 80),
    case when p_server in ('conversations', 'deals') then left(p_item, 80) end,
    case when p_server = 'conversations' then left(p_q, 200) end,
    p_results,
    case when p_ip <> '' then left(encode(extensions.digest(
      (select value from public.mcp_usage_config where key = 'salt') || '|' || (now() at time zone 'utc')::date || '|' || p_ip, 'sha256'), 'hex'), 12) end,
    coalesce(p_test, false));
end $$;

create or replace function public.mcp_usage(p_token text, p_days integer default 14)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare since timestamptz; n integer := least(greatest(coalesce(p_days, 14), 1), 90);
begin
  if not exists (select 1 from public.mcp_usage_config where key = 'reader'
                 and value = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')) then return null; end if;
  since := ((now() at time zone 'utc')::date - (n - 1))::timestamp at time zone 'utc';
  return jsonb_build_object(
    'since', (select min(ts) from public.mcp_events),
    'totals', (select coalesce(jsonb_agg(t), '[]') from (select server, kind, count(*) n from public.mcp_events where not is_test group by 1, 2) t),
    'days', (select coalesce(jsonb_agg(t), '[]') from (select server, (ts at time zone 'utc')::date as day, kind, count(*) n from public.mcp_events where not is_test and ts >= since group by 1, 2, 3) t),
    'agents', (select coalesce(jsonb_agg(t), '[]') from (select server, (ts at time zone 'utc')::date as day, count(distinct visitor) n from public.mcp_events where not is_test and ts >= since group by 1, 2) t),
    'clients', (select coalesce(jsonb_agg(t), '[]') from (select server, coalesce(client, '(none)') client, count(*) n from public.mcp_events where not is_test and ts >= since and kind = 'connect' group by 1, 2 order by 3 desc limit 200) t),
    'items', (select coalesce(jsonb_agg(t), '[]') from (select item, count(*) filter (where kind = 'get_conversation') opens, count(*) filter (where kind = 'search_conversations') answers from public.mcp_events where server = 'conversations' and not is_test and ts >= since and item is not null group by 1) t),
    'offers', (select coalesce(jsonb_agg(t), '[]') from (select item, count(*) n from public.mcp_events where server = 'deals' and not is_test and ts >= since and item is not null group by 1 order by 2 desc) t),
    'searches', (select coalesce(jsonb_agg(t), '[]') from (select ts, q, results, item, client from public.mcp_events where not is_test and kind = 'search_conversations' order by id desc limit 25) t),
    -- People reading the guides on the site, from the same page-view log as /mr.manager.
    'guide_visits', (select coalesce(jsonb_agg(t), '[]') from (select regexp_replace(path, '^/guides/?|/$|\.html$', '', 'g') slug, count(distinct session) n from public.site_events
       where event = 'page_view' and device <> 'bot' and path like '/guides%' and ts >= since group by 1) t));
end $$;
