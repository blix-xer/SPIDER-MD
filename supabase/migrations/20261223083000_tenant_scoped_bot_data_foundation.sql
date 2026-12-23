-- SPIDER-MD tenant-scoped data foundation.
-- Each tenant is tied to the UUID of its verified WhatsApp session.
-- Existing global runtime data is copied; legacy tables are retained.

create table if not exists public.spider_bot_tenants (
  id uuid primary key references public.whatsapp_sessions(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active', 'suspended', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.spider_bot_settings (
  tenant_id uuid not null references public.spider_bot_tenants(id) on delete cascade,
  setting_key text not null check (length(setting_key) between 1 and 160),
  setting_value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, setting_key)
);
create index if not exists spider_bot_settings_updated_idx
  on public.spider_bot_settings (tenant_id, updated_at desc);

create table if not exists public.spider_bot_group_settings (
  tenant_id uuid not null references public.spider_bot_tenants(id) on delete cascade,
  group_jid text not null,
  setting_key text not null check (length(setting_key) between 1 and 120),
  setting_value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, group_jid, setting_key)
);
create index if not exists spider_bot_group_settings_group_idx
  on public.spider_bot_group_settings (tenant_id, group_jid);

create table if not exists public.spider_bot_plugins (
  tenant_id uuid not null references public.spider_bot_tenants(id) on delete cascade,
  plugin_name text not null check (plugin_name ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  source_url text,
  enabled boolean not null default false,
  review_status text not null default 'pending'
    check (review_status in ('pending', 'approved', 'rejected')),
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, plugin_name)
);

create table if not exists public.spider_bot_assets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.spider_bot_tenants(id) on delete cascade,
  asset_key text not null check (length(asset_key) between 1 and 120),
  object_path text not null unique,
  mime_type text not null,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes between 0 and 26214400),
  created_at timestamptz not null default now(),
  unique (tenant_id, asset_key),
  check (split_part(object_path, '/', 1) = tenant_id::text)
);
create index if not exists spider_bot_assets_tenant_idx
  on public.spider_bot_assets (tenant_id);

create table if not exists public.spider_bot_processed_messages (
  tenant_id uuid not null references public.spider_bot_tenants(id) on delete cascade,
  message_key text not null,
  processed_at timestamptz not null,
  primary key (tenant_id, message_key)
);
create index if not exists spider_bot_processed_messages_time_idx
  on public.spider_bot_processed_messages (tenant_id, processed_at desc);

do $$
declare
  active_count integer;
begin
  select count(*) into active_count
  from public.whatsapp_sessions
  where status = 'connected' and session_id_delivered = true;

  if active_count <> 1 then
    raise exception 'Expected exactly one delivered connected session for initial tenant migration; found %', active_count;
  end if;
end
$$;

insert into public.spider_bot_tenants (id, status)
select id, 'active'
from public.whatsapp_sessions
where status = 'connected' and session_id_delivered = true
on conflict (id) do nothing;

insert into public.spider_bot_settings (tenant_id, setting_key, setting_value)
select t.id, 'runtime.' || r.store_key, r.store_value
from public.spider_bot_tenants t
cross join public.spider_runtime_store r
where t.id in (
  select id from public.whatsapp_sessions
  where status = 'connected' and session_id_delivered = true
)
on conflict (tenant_id, setting_key) do nothing;

insert into public.spider_bot_processed_messages (tenant_id, message_key, processed_at)
select t.id, p.message_key, p.processed_at
from public.spider_bot_tenants t
cross join public.spider_processed_messages p
where t.id in (
  select id from public.whatsapp_sessions
  where status = 'connected' and session_id_delivered = true
)
on conflict (tenant_id, message_key) do nothing;

alter table public.spider_bot_tenants enable row level security;
alter table public.spider_bot_settings enable row level security;
alter table public.spider_bot_group_settings enable row level security;
alter table public.spider_bot_plugins enable row level security;
alter table public.spider_bot_assets enable row level security;
alter table public.spider_bot_processed_messages enable row level security;

revoke all on table public.spider_bot_tenants from anon, authenticated;
revoke all on table public.spider_bot_settings from anon, authenticated;
revoke all on table public.spider_bot_group_settings from anon, authenticated;
revoke all on table public.spider_bot_plugins from anon, authenticated;
revoke all on table public.spider_bot_assets from anon, authenticated;
revoke all on table public.spider_bot_processed_messages from anon, authenticated;

grant all on table public.spider_bot_tenants to service_role;
grant all on table public.spider_bot_settings to service_role;
grant all on table public.spider_bot_group_settings to service_role;
grant all on table public.spider_bot_plugins to service_role;
grant all on table public.spider_bot_assets to service_role;
grant all on table public.spider_bot_processed_messages to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'spider-user-assets-private',
  'spider-user-assets-private',
  false,
  26214400,
  array['image/jpeg','image/png','image/webp','image/gif','video/mp4','audio/mpeg','audio/ogg','audio/mp4']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
