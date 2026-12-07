-- Free packs in the Shop (2026-12-07). Paste into Supabase SQL editor.
-- 1) A pack can be free: shown as "Free", unlocked by email signup instead of checkout.
alter table public.packs add column if not exists is_free boolean not null default false;

-- 2) Who signed up for a free pack (and agreed to occasional emails).
create table if not exists public.subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  pack_id uuid references public.packs(id) on delete set null,
  code_id uuid references public.codes(id) on delete set null,
  source text not null default 'free_pack',
  consent_marketing boolean not null default true,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (email, pack_id)
);
alter table public.subscribers enable row level security;  -- no public policies: only the edge function (service role) reads/writes.

-- 3) The Heliograph Sun Pack, added HIDDEN (is_active = false) until Stuart says go.
insert into public.packs (slug, name, kind, is_free, is_active, sort_order, short_description, long_description, includes, compatibility, cover_image_url)
values (
  'heliograph-sun-pack', 'Heliograph Sun Pack', 'preset', true, false, -10,
  '11 white balance presets built from the sun. Free.',
  'Get the light right first, then the look. Eleven Lightroom white balance presets, one for each kind of daylight, from deep blue hour to high sun, open shade and overcast. Each one is built from a model of how the sun''s colour changes with its height in the sky. Pick the one that matches when you shot.',
  '11 presets: Blue Hour Deep, Blue Hour, Afterglow, Sunset Sliver, Golden Hour, Low Sun, Mid Morning, High Sun, Open Shade, Overcast Low Sun, Overcast',
  'Lightroom Classic, Lightroom desktop + mobile, Camera Raw',
  'https://stuartsingleton.com/labs/heliograph/icon.png'
)
on conflict do nothing;

-- 4) Its file (already uploaded to storage: preset-files/heliograph/Heliograph-Sun-Pack.zip, 11 .xmp).
insert into public.pack_files (pack_id, file_name, storage_path, file_size)
select id, 'Heliograph-Sun-Pack.zip', 'heliograph/Heliograph-Sun-Pack.zip', 11140 from public.packs where slug = 'heliograph-sun-pack'
and not exists (select 1 from public.pack_files f join public.packs p on p.id = f.pack_id where p.slug = 'heliograph-sun-pack');

-- LATER, on Stuart's go (puts it in the Shop):
-- update public.packs set is_active = true where slug = 'heliograph-sun-pack';
-- Example photos for the detail view:
-- update public.packs set sample_image_urls = array['https://…/1.jpg','https://…/2.jpg'] where slug = 'heliograph-sun-pack';
