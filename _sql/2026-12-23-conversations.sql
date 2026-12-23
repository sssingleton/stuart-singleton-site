-- Conversations: locked posts, release dates, mailing list. Applied 2026-12-23 (migration conversations_locked_posts).
-- To add a post: insert a row. To hold one: approved = false. To move one: change release_at.
create table if not exists public.conversations (
  slug text primary key check (slug ~ '^[a-z0-9-]{2,80}$'),
  no int,
  title text not null,
  topic text not null check (topic in ('music','photo','make')),
  teaser text not null default '',
  read_min int,
  release_at timestamptz,                  -- null = coming up, no date yet
  approved boolean not null default false, -- never opens until this is true
  listed boolean not null default true,    -- false = only visible with the preview cookie
  html text,                               -- full page for posts that aren't in this public repo; null = conversations/<slug>/index.html
  notified_at timestamptz,                 -- set once the release email has gone out
  updated_at timestamptz not null default now()
);
create table if not exists public.conversation_subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  all_posts boolean not null default false,
  slugs text[] not null default '{}',
  token uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now(),
  confirm_sent_at timestamptz,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz
);
create table if not exists public.conversation_sends (
  slug text not null references public.conversations(slug) on delete cascade,
  subscriber_id uuid not null references public.conversation_subscribers(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (slug, subscriber_id)
);
alter table public.conversations enable row level security;
alter table public.conversation_subscribers enable row level security;
alter table public.conversation_sends enable row level security;
revoke all on public.conversations, public.conversation_subscribers, public.conversation_sends from anon, authenticated;

insert into public.app_job_tokens (name, token)
select n, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
from unnest(array['conversations-release','conversations-preview']) n
where not exists (select 1 from public.app_job_tokens t where t.name = n);

create or replace function public.conversations_preview_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_key) >= 32 and exists (select 1 from public.app_job_tokens where name = 'conversations-preview' and token = p_key), false)
$$;
revoke all on function public.conversations_preview_ok(text) from public, anon, authenticated;

create or replace function public.conversations_schedule(p_key text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'preview', public.conversations_preview_ok(p_key),
    'posts', coalesce((select jsonb_agg(jsonb_build_object(
      'slug', slug, 'no', no, 'title', title, 'topic', topic, 'teaser', teaser, 'read_min', read_min,
      'release_at', release_at, 'open', (approved and release_at is not null and release_at <= now()),
      'approved', approved, 'stored', html is not null) order by release_at nulls last, no)
      from public.conversations where listed or public.conversations_preview_ok(p_key)), '[]'::jsonb))
$$;
create or replace function public.conversation_page(p_slug text, p_key text default null) returns text
language sql stable security definer set search_path = '' as $$
  select html from public.conversations
  where slug = p_slug and ((approved and release_at is not null and release_at <= now()) or public.conversations_preview_ok(p_key))
$$;
grant execute on function public.conversations_schedule(text), public.conversation_page(text, text) to anon, authenticated;

-- Hourly at :03, so a 9 AM Central release is emailed at 9:03.
select cron.schedule('conversations-release', '3 * * * *', $c$ select net.http_post(
  url := 'https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/conversation-list',
  headers := jsonb_build_object('Content-Type','application/json','x-job-token',(select token from public.app_job_tokens where name='conversations-release')),
  body := '{"action":"release"}'::jsonb, timeout_milliseconds := 60000) $c$);
