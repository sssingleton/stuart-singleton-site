-- Applied 2026-12-16 (Stuart: do live photos first). Live (visible) photos get smart tags first;
-- Cloudflare free-allowance failures (4006) don't count toward the 3-try skip.
CREATE OR REPLACE FUNCTION public.photos_needing_smart_tags(lim integer DEFAULT 10)
 RETURNS TABLE(id bigint, src text, tags text, title text, description text, img_w integer, img_h integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  select p.id, p.src, p.tags, p.title, p.description, p.img_w, p.img_h from public.photos p
  where not exists (select 1 from public.photo_smart_tags s where s.photo_id = p.id)
    and not exists (select 1 from public.smart_tag_failures f where f.photo_id = p.id and f.tries >= 3
                    and coalesce(f.last_error,'') not like '%daily free allocation%')
  order by p.hidden asc, p.id desc limit lim;
$function$;
