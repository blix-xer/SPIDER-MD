-- Mark the original tenant for one final import from the old global runtime settings and processed-message stores.
-- New tenants default to legacy_import_pending = false, so they never inherit another bot's settings.

alter table public.spider_bot_tenants
  add column if not exists legacy_import_pending boolean not null default false;

update public.spider_bot_tenants t
set legacy_import_pending = true,
    updated_at = now()
where t.id in (
  select id
  from public.whatsapp_sessions
  where status = 'connected' and session_id_delivered = true
);

-- Explicit deny policies add defense in depth. The bot accesses these tables
-- only through its server-side service_role credential.
create policy spider_bot_tenants_deny_client_access
  on public.spider_bot_tenants
  for all to anon, authenticated
  using (false) with check (false);

create policy spider_bot_settings_deny_client_access
  on public.spider_bot_settings
  for all to anon, authenticated
  using (false) with check (false);

create policy spider_bot_group_settings_deny_client_access
  on public.spider_bot_group_settings
  for all to anon, authenticated
  using (false) with check (false);

create policy spider_bot_plugins_deny_client_access
  on public.spider_bot_plugins
  for all to anon, authenticated
  using (false) with check (false);

create policy spider_bot_assets_deny_client_access
  on public.spider_bot_assets
  for all to anon, authenticated
  using (false) with check (false);

create policy spider_bot_processed_messages_deny_client_access
  on public.spider_bot_processed_messages
  for all to anon, authenticated
  using (false) with check (false);
