-- 2026-12-07 Agent photo library (applied via Supabase MCP migration agent_library_flag)
alter table public.photos add column if not exists agent_library boolean not null default false;
comment on column public.photos.agent_library is 'Stuart hand-picks photos for the agent licensing library (photos.stuartsingleton.com). Only checked, visible photos are served.';
-- Token the photos Worker sends to the agent-photos edge function (x-agent-token).
insert into public.app_job_tokens (name, token)
select 'agent-photos', encode(extensions.gen_random_bytes(24), 'hex')
where not exists (select 1 from public.app_job_tokens where name = 'agent-photos');
