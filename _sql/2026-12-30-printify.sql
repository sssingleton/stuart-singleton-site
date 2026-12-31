-- Room for a second printer (Printify) next to Prodigi. Adds empty columns only: nothing changes for buyers.
-- Run before create-checkout-session v43, stripe-webhook v35 and printify-shipping v1.
alter table public.print_products add column if not exists printify jsonb;
alter table public.print_orders add column if not exists printify_order_id text, add column if not exists printify_tracking jsonb;
create unique index if not exists print_orders_printify_order_id on public.print_orders (printify_order_id) where printify_order_id is not null;
comment on column public.print_products.printify is 'Set = Printify makes it. {blueprint, provider, tall:{variant,w,h}, wide?, trim?, ship:{country:[first item, each extra]}} in cents and pixels. Null = Prodigi.';
