-- MCP photo licensing tiers. Prices stay NULL until Stuart sets them in /mr.manager
-- (MCP License filter -> tier panel). The agent-photos function refuses any tier
-- whose price is NULL, so nothing can be bought until he fills them in.
create table if not exists public.license_tiers (
  tier text primary key,
  label text not null,
  summary text not null,
  terms text not null,
  price_cents integer check (price_cents is null or price_cents > 0),
  active boolean not null default true,
  sort smallint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.license_tiers enable row level security;
drop policy if exists "license tiers public read" on public.license_tiers;
create policy "license tiers public read" on public.license_tiers for select using (active);
drop policy if exists "license tiers admin all" on public.license_tiers;
create policy "license tiers admin all" on public.license_tiers for all
  using (is_site_admin()) with check (is_site_admin());

insert into public.license_tiers (tier, label, summary, terms, price_cents, sort) values
('single_use', 'Single use',
 'One project or one campaign. Digital, plus print up to 500 copies.',
 'Use in one project or one campaign for as long as that project or campaign runs. Web, social, ads, presentations and print up to 500 copies. Not allowed: merchandise or products for resale, logos or trademarks, AI or machine learning training, reselling, sharing or redistributing the file itself. Credit appreciated: "Photo: Stuart Singleton".',
 null, 1),
('standard', 'Standard',
 'Unlimited projects for one business or creator. Print up to 5,000 copies.',
 'Unlimited projects for one business or creator, no time limit. Web, social, ads, presentations and print up to 5,000 copies. Not allowed: merchandise or products for resale, logos or trademarks, AI or machine learning training, reselling, sharing or redistributing the file itself. Credit appreciated: "Photo: Stuart Singleton".',
 null, 2),
('extended', 'Extended',
 'Standard plus merch, products for resale, broadcast, any ad spend, unlimited print.',
 'Everything in Standard, plus merchandise and products for resale, broadcast and film, any ad spend and unlimited print runs. Not allowed: logos or trademarks, AI or machine learning training, reselling, sharing or redistributing the file itself.',
 null, 3)
on conflict (tier) do nothing;
