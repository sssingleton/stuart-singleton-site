-- Switches the print check on (2026-12-28). Run right after 2026-12-28-print-check.sql, in one go. Safe to run twice.
-- The first pass over every for-sale photo ran on Dec 28 with a trial version of the comparison. This keeps its numbers,
-- gives them the final names, and lets what was on sale stay on sale. After this, every change is checked.
drop function if exists public.print_gate_real(bigint, boolean); -- parked during the first pass

do $$ begin
if exists (select 1 from pg_trigger where tgname = 'trg_print_sale') then return; end if; -- already on: leave every result alone
update public.print_checks c set result = 'match' from public.photo_assets a
where a.id = c.asset_id and a.variant = 'print-master' and c.result = 'color' and c.approved_at is null and (c.numbers->>'shape')::numeric <= 0.02
  and (c.numbers->>'like')::numeric >= 0.97 and (c.numbers->>'lines')::numeric >= 0.9 and (c.numbers->>'color')::numeric < 7;
update public.print_checks c set result = 'color' where c.photo_id = 96 and c.result = 'picture'; -- a much lighter edit of the same shot
update public.print_checks c set result = 'close' where c.photo_id in (71,73,1495) and c.result = 'color';
update public.print_checks c set result = 'picture' where c.photo_id in (109,390,397) and c.result in ('color','crop'); -- another frame, seen by eye
-- Bordered prints: the trial version measured the border wrongly. All of them were looked at by eye on Dec 28 and are right.
update public.print_checks c set approved_at = now(), approved_by = 'looked at Dec 28' from public.photo_assets a, public.photos p
where a.id = c.asset_id and a.variant = 'bordered' and p.id = c.photo_id and p.for_sale and c.result <> 'match' and c.approved_at is null;
-- Color and crop differences already on sale stay there while Stuart decides about them. Changing either file ends that.
update public.print_checks c set approved_at = now(), approved_by = 'waiting for Stuart' from public.photos p
where p.id = c.photo_id and p.for_sale and c.result in ('color','crop','close') and c.approved_at is null;
-- The six with a wrong or sideways print file: off sale since Dec 28, back by themselves once the right file is in.
insert into public.print_holds (photo_id)
select p.id from public.photos p where p.id in (31,72,109,374,390,397) and not p.for_sale and not public.print_photo_ok(p.id) on conflict do nothing;
end $$;

drop trigger if exists trg_print_sale on public.photos;
create trigger trg_print_sale before insert or update of for_sale on public.photos
  for each row execute function public.print_on_sale();
drop trigger if exists trg_print_src on public.photos;
create trigger trg_print_src after update of src on public.photos
  for each row when (old.src is distinct from new.src) execute function public.print_on_file();
drop trigger if exists trg_print_file on public.photo_assets;
create trigger trg_print_file after insert or delete on public.photo_assets
  for each row execute function public.print_on_file();
drop trigger if exists trg_print_file_change on public.photo_assets;
create trigger trg_print_file_change after update of photo_id, variant, bucket, path, is_print_default, created_at on public.photo_assets
  for each row execute function public.print_on_file();

-- Anything else on sale without a cleared pair comes off now and is compared.
select public.print_gate(p.id) from public.photos p where p.for_sale and not public.print_photo_ok(p.id);
