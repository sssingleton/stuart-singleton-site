-- Hidden -> locked -> open. Keep listed = false and set list_from: the hourly job turns listed on
-- then, which shows the locked page with the email form. release_at still opens the post.
alter table public.conversations add column if not exists list_from timestamptz;
-- To hide a post again, clear list_from as well as listed, or the job turns it back on.
comment on column public.conversations.list_from is 'Hidden until then (keep listed = false); the conversations-list-from job turns listed on at the top of the hour, which shows the locked page.';

select cron.schedule('conversations-list-from', '0 * * * *',
  $c$update public.conversations set listed = true, updated_at = now() where approved and not listed and list_from <= now()$c$);

-- conversations_admin() also returns list_from; see 2026-12-23-conversations-admin.sql.
