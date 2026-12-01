-- 2026-12-01: stop background jobs from draining the Disk IO budget.
-- The database froze for ~14.5 hours (Nov 30 6:20 PM to Dec 1 9:02 AM Central) after the
-- Disk IO budget ran out. The photo jobs ran every 5-10 minutes around the clock even when
-- there was nothing to do (0 untitled photos, 0 needing tags, 0 drops in review).
--
-- Now: photo jobs every 30 minutes, and each one only calls its function when there is work.
-- Bulk Upload in /mr.manager still calls auto-title right away, so new uploads aren't delayed.
-- Run once in the SQL editor. Safe to re-run: jobs already wrapped are skipped.

-- Smart tags (job 5): every 30 min, only when a photo still needs tags
select cron.alter_job(jobid, schedule := '*/30 * * * *',
  command := 'do $g$ begin if public.photos_needing_smart_tags_count() > 0 then '
    || regexp_replace(replace(command, 'select net.http_post', 'perform net.http_post'), ';\s*$', '')
    || '; end if; end $g$')
from cron.job where jobid = 5 and command not like 'do $g$%';

-- Auto-title (job 1): every 30 min, only when a photo has no title
select cron.alter_job(jobid, schedule := '*/30 * * * *',
  command := 'do $g$ begin if exists (select 1 from public.photos where title is null) then '
    || regexp_replace(replace(command, 'select net.http_post', 'perform net.http_post'), ';\s*$', '')
    || '; end if; end $g$')
from cron.job where jobid = 1 and command not like 'do $g$%';

-- Publish titled drops (job 7): every 30 min, only when a drop is waiting in review
select cron.alter_job(7, schedule := '*/30 * * * *',
  command := $c$do $g$ begin if exists (select 1 from public.photo_drops where status = 'review') then perform public.publish_titled_drops(); end if; end $g$$c$);

-- Jarvis alerts (job 3): hourly instead of every 10 minutes (the weekly job 4 is unchanged)
select cron.alter_job(3, schedule := '5 * * * *');

-- Cron history: clear old rows now and keep only 3 days from here on
delete from cron.job_run_details where end_time < now() - interval '3 days';
select cron.schedule('purge-cron-history', '23 9 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '3 days'$$);

-- Check: should list the new schedules
select jobid, jobname, schedule, left(command, 90) as command from cron.job order by jobid;
