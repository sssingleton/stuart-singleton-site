-- Casein mailing list: "tell me when a new CD goes on the wall" at /music/beats.
-- Separate from conversation_subscribers, because people sign up for one or the other.
create table if not exists public.casein_subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  token uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now(),
  confirm_sent_at timestamptz,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz
);
-- One row per release email. The function refuses to send until Stuart has said yes to that email (approved_at).
create table if not exists public.casein_notices (
  record_id bigint primary key,             -- the record's id in music/beats.js
  title text not null,
  artist text not null default 'Casein',
  slug text not null check (slug ~ '^[a-z0-9-]{1,80}$'),
  line text not null default '',            -- one plain sentence under the title, optional
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.casein_sends (
  record_id bigint not null references public.casein_notices(record_id) on delete cascade,
  subscriber_id uuid not null references public.casein_subscribers(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (record_id, subscriber_id)
);
alter table public.casein_subscribers enable row level security;
alter table public.casein_notices enable row level security;
alter table public.casein_sends enable row level security;
revoke all on public.casein_subscribers, public.casein_notices, public.casein_sends from anon, authenticated;

insert into public.app_job_tokens (name, token)
select 'casein-list', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
where not exists (select 1 from public.app_job_tokens where name = 'casein-list');
