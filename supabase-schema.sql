-- ============================================================================
-- FREN PRO — SUPABASE DATABASE SCHEMA (INVOICES, INCOMES & NOTIFICATIONS)
-- Jalankan SQL ini 1 kali di Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. Tabel Invoices (Sinkron antar semua perangkat tim)
create table if not exists public.invoices (
    id text primary key,
    inv_no text not null,
    report_month text not null,
    event_title text default '',
    place_date text default '',
    receiver_label text default 'Diterima oleh,',
    sender_label text default 'Hormat Kami',
    signer_name text default 'Arman Effendy',
    show_ttd boolean default true,
    items jsonb not null default '[]'::jsonb,
    payments jsonb not null default '[]'::jsonb,
    grand_total numeric not null default 0,
    created_by uuid references auth.users(id) on delete set null,
    created_by_name text default '',
    saved_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- 2. Tabel Incomes (Input Pemasukan Manual)
create table if not exists public.incomes (
    id text primary key,
    title text not null,
    amount numeric not null default 0,
    date text not null,
    month_key text not null,
    category text default 'Lainnya',
    note text default '',
    created_by uuid references auth.users(id) on delete set null,
    created_by_name text default '',
    created_at timestamptz not null default now()
);

-- 3. Tabel Notifications (Riwayat Notifikasi In-App Realtime)
create table if not exists public.notifications (
    id text primary key,
    type text not null, -- 'invoice' | 'income'
    title text not null,
    message text not null,
    amount numeric not null default 0,
    actor_id uuid references auth.users(id) on delete set null,
    actor_name text default '',
    ref_id text default '',
    created_at timestamptz not null default now()
);

-- 4. Aktifkan Row Level Security (Hanya user yang sudah login bisa akses)
alter table public.invoices enable row level security;
alter table public.incomes enable row level security;
alter table public.notifications enable row level security;

drop policy if exists "Authenticated users full access invoices" on public.invoices;
create policy "Authenticated users full access invoices"
    on public.invoices for all
    to authenticated
    using (true)
    with check (true);

drop policy if exists "Authenticated users full access incomes" on public.incomes;
create policy "Authenticated users full access incomes"
    on public.incomes for all
    to authenticated
    using (true)
    with check (true);

drop policy if exists "Authenticated users full access notifications" on public.notifications;
create policy "Authenticated users full access notifications"
    on public.notifications for all
    to authenticated
    using (true)
    with check (true);

-- 5. Index untuk Foreign Key & Query Sort/Filter
create index if not exists idx_invoices_created_by on public.invoices (created_by);
create index if not exists idx_invoices_saved_at on public.invoices (saved_at desc);
create index if not exists idx_invoices_report_month on public.invoices (report_month);

create index if not exists idx_incomes_created_by on public.incomes (created_by);
create index if not exists idx_incomes_created_at on public.incomes (created_at desc);
create index if not exists idx_incomes_month_key on public.incomes (month_key);

create index if not exists idx_notifications_actor_id on public.notifications (actor_id);
create index if not exists idx_notifications_created_at on public.notifications (created_at desc);

-- 6. Hak Akses Role (Hanya authenticated, cabut akses anon)
revoke all on public.invoices from anon;
revoke all on public.incomes from anon;
revoke all on public.notifications from anon;

grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.incomes to authenticated;
grant select, insert, update, delete on public.notifications to authenticated;

-- 7. Aktifkan Supabase Realtime agar update langsung muncul di HP tim lainnya
alter publication supabase_realtime add table public.invoices;
alter publication supabase_realtime add table public.incomes;
alter publication supabase_realtime add table public.notifications;

-- ============================================================================
-- PHASE 1B FINAL MIGRATION v6 (HARDENED MULTI-USER SHARED WORKSPACE)
-- FREN PRO — 2-10 Pengguna | Zero Invitation Code | Atomic Payment-to-Cash
-- Strict Structural Gate (FK confrelid + pg_index validity) | Pure ISO Date
-- Fail-Fast Legacy Income Preflight | Cascade-Safe Audit Archive | UPSERT-Safe Lock
-- ============================================================================

-- 0. PEMERIKSAAN PRASYARAT & INTEGRITAS OWNER SEBELUM MIGRASI (FAIL-FAST)
do $$
declare
    v_owner_id uuid;
    v_existing_ws_owner uuid;
    v_existing_member_owner uuid;
    v_pg_num integer;
begin
    v_pg_num := current_setting('server_version_num')::integer;
    if v_pg_num < 150000 then
        raise exception 'Prasyarat gagal: PostgreSQL minimal versi 15 diperlukan (terdeteksi: %)', v_pg_num;
    end if;

    if to_regclass('public.invoices') is null
       or to_regclass('public.incomes') is null
       or to_regclass('public.notifications') is null then
        raise exception 'Prasyarat gagal: tabel lama (invoices, incomes, notifications) belum lengkap';
    end if;

    select u.id into v_owner_id
    from auth.users u
    where lower(u.email) = 'gustiprtm220598@gmail.com'
      and u.email_confirmed_at is not null
    limit 1;

    if v_owner_id is null then
        raise exception 'Prasyarat gagal: akun Owner (gustiprtm220598@gmail.com) tidak ditemukan atau belum terkonfirmasi di auth.users';
    end if;

    if to_regclass('public.workspaces') is not null then
        select w.owner_id into v_existing_ws_owner
        from public.workspaces w
        where w.id = 'ws_frenpro_main';

        if v_existing_ws_owner is not null and v_existing_ws_owner <> v_owner_id then
            raise exception 'Migrasi dihentikan: workspace ws_frenpro_main sudah dimiliki owner_id berbeda (%) vs target (%)',
                v_existing_ws_owner, v_owner_id;
        end if;
    end if;

    if to_regclass('public.workspace_members') is not null then
        select wm.user_id into v_existing_member_owner
        from public.workspace_members wm
        where wm.workspace_id = 'ws_frenpro_main'
          and wm.role = 'owner'
          and wm.status = 'active'
        limit 1;

        if v_existing_member_owner is not null and v_existing_member_owner <> v_owner_id then
            raise exception 'Migrasi dihentikan: ws_frenpro_main sudah memiliki owner aktif berbeda (%) vs target (%)',
                v_existing_member_owner, v_owner_id;
        end if;
    end if;
end $$;

-- 1. Tabel Core Workspace & Membership (Owner-Managed — Tanpa Invitation Code)
create table if not exists public.workspaces (
    id text primary key,
    name text not null,
    owner_id uuid not null references auth.users(id) on delete restrict,
    max_members integer not null default 10,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.workspaces
    add column if not exists name text not null default 'FREN PRODUCTION',
    add column if not exists max_members integer not null default 10,
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now();

create table if not exists public.workspace_members (
    id text primary key,
    workspace_id text not null references public.workspaces(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    email text not null default '',
    display_name text not null default '',
    role text not null default 'member',
    status text not null default 'active',
    invited_by uuid references auth.users(id) on delete set null,
    joined_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.workspace_members
    add column if not exists email text not null default '',
    add column if not exists display_name text not null default '',
    add column if not exists role text not null default 'member',
    add column if not exists status text not null default 'active',
    add column if not exists invited_by uuid references auth.users(id) on delete set null,
    add column if not exists joined_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now();

do $$
begin
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'workspaces' and c.conname = 'chk_workspaces_name_nonempty') then
        alter table public.workspaces add constraint chk_workspaces_name_nonempty check (btrim(name) <> '');
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'workspaces' and c.conname = 'chk_workspaces_max_members') then
        alter table public.workspaces add constraint chk_workspaces_max_members check (max_members between 1 and 10);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'workspace_members' and c.conname = 'chk_workspace_members_role') then
        alter table public.workspace_members add constraint chk_workspace_members_role check (role in ('owner', 'admin', 'member', 'viewer'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'workspace_members' and c.conname = 'chk_workspace_members_status') then
        alter table public.workspace_members add constraint chk_workspace_members_status check (status in ('active', 'revoked'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'workspace_members' and c.conname = 'uq_workspace_members_ws_user') then
        alter table public.workspace_members add constraint uq_workspace_members_ws_user unique (workspace_id, user_id);
    end if;
end $$;

create unique index if not exists idx_workspace_single_owner
    on public.workspace_members (workspace_id)
    where role = 'owner' and status = 'active';

create index if not exists idx_workspaces_owner_id on public.workspaces (owner_id);
create index if not exists idx_workspace_members_workspace_id on public.workspace_members (workspace_id);
create index if not exists idx_workspace_members_user_id on public.workspace_members (user_id);
create index if not exists idx_workspace_members_invited_by on public.workspace_members (invited_by);

-- 2. Trigger Perlindungan Workspace, Cascade Delete Context & Membership
create or replace function public.capture_workspace_delete_context()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    -- Simpan konteks Owner sebelum CASCADE DELETE menghapus baris anak sehingga seluruh audit anak tetap memiliki workspace_owner_id!
    perform set_config('frenpro.deleting_ws_id', old.id, true);
    perform set_config('frenpro.deleting_ws_owner_id', old.owner_id::text, true);
    return old;
end;
$$;

drop trigger if exists trg_10_workspaces_delete_ctx on public.workspaces;
create trigger trg_10_workspaces_delete_ctx
    before delete on public.workspaces
    for each row execute function public.capture_workspace_delete_context();

create or replace function public.enforce_workspace_guards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_active_count integer;
begin
    if new.owner_id <> old.owner_id then
        raise exception 'Owner utama workspace tidak dapat diubah secara langsung';
    end if;

    select count(*) into v_active_count
    from public.workspace_members wm
    where wm.workspace_id = new.id and wm.status = 'active';

    if new.max_members < v_active_count then
        raise exception 'Batas anggota (%) tidak boleh lebih kecil dari anggota aktif saat ini (%)', new.max_members, v_active_count;
    end if;

    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_enforce_workspace_guards on public.workspaces;
create trigger trg_enforce_workspace_guards
    before update on public.workspaces
    for each row execute function public.enforce_workspace_guards();

create or replace function public.enforce_workspace_member_guards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_max integer;
    v_ws_owner uuid;
    v_active_count integer;
begin
    new.email := lower(btrim(coalesce(new.email, '')));

    select w.max_members, w.owner_id into v_max, v_ws_owner
    from public.workspaces w
    where w.id = new.workspace_id
    for update;

    if v_max is null then
        raise exception 'Workspace tidak ditemukan';
    end if;

    if new.role = 'owner' then
        if new.user_id <> v_ws_owner then
            raise exception 'Role owner hanya boleh dimiliki oleh workspaces.owner_id (%)', v_ws_owner;
        end if;
        if new.status <> 'active' then
            raise exception 'Owner utama workspace harus selalu berstatus active';
        end if;
    end if;

    if tg_op = 'UPDATE' then
        if new.workspace_id <> old.workspace_id or new.user_id <> old.user_id then
            raise exception 'workspace_id dan user_id anggota bersifat immutable';
        end if;
        if old.role = 'owner' and old.status = 'active' and (new.role <> 'owner' or new.status <> 'active') then
            raise exception 'Owner utama workspace tidak dapat diturunkan role atau dicabut aksesnya';
        end if;
        if old.role <> 'owner' and new.role = 'owner' then
            raise exception 'Role owner tidak dapat diberikan melalui update anggota';
        end if;
        new.updated_at := now();
    end if;

    if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
        select count(*) into v_active_count
        from public.workspace_members wm
        where wm.workspace_id = new.workspace_id
          and wm.status = 'active'
          and wm.id <> coalesce(new.id, '');

        if v_active_count >= v_max then
            raise exception 'Workspace sudah mencapai batas maksimal % anggota aktif', v_max;
        end if;
    end if;

    return new;
end;
$$;

drop trigger if exists trg_enforce_workspace_member_limit on public.workspace_members;
drop trigger if exists trg_enforce_workspace_member_guards on public.workspace_members;
create trigger trg_enforce_workspace_member_guards
    before insert or update on public.workspace_members
    for each row execute function public.enforce_workspace_member_guards();

-- 3. Seed Workspace Utama & Validasi Invarian Owner (Fail-Fast jika Konflik)
do $$
declare
    v_owner_id uuid;
    v_owner_email text;
    v_owner_name text;
    v_ws_owner uuid;
    v_owner_member_count integer;
    v_matching_owner_count integer;
begin
    select u.id,
           lower(coalesce(u.email, '')),
           coalesce(u.raw_user_meta_data ->> 'display_name', u.raw_user_meta_data ->> 'full_name', split_part(coalesce(u.email, ''), '@', 1))
      into v_owner_id, v_owner_email, v_owner_name
    from auth.users u
    where lower(u.email) = 'gustiprtm220598@gmail.com'
      and u.email_confirmed_at is not null
    limit 1;

    if v_owner_id is null then
        raise exception 'Seed gagal: akun Owner tidak ditemukan';
    end if;

    select w.owner_id into v_ws_owner from public.workspaces w where w.id = 'ws_frenpro_main';
    if v_ws_owner is null then
        insert into public.workspaces (id, name, owner_id, max_members)
        values ('ws_frenpro_main', 'FREN PRODUCTION', v_owner_id, 10);
    elsif v_ws_owner <> v_owner_id then
        raise exception 'Seed gagal: ws_frenpro_main sudah memiliki owner_id berbeda (%) vs target (%)', v_ws_owner, v_owner_id;
    end if;

    insert into public.workspace_members (id, workspace_id, user_id, email, display_name, role, status)
    values (
        'wm_owner_' || replace(v_owner_id::text, '-', ''),
        'ws_frenpro_main',
        v_owner_id,
        v_owner_email,
        v_owner_name,
        'owner',
        'active'
    )
    on conflict (workspace_id, user_id) do nothing;

    select count(*), count(*) filter (where wm.user_id = w.owner_id)
      into v_owner_member_count, v_matching_owner_count
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.workspace_id = 'ws_frenpro_main'
      and wm.role = 'owner'
      and wm.status = 'active';

    if v_owner_member_count <> 1 or v_matching_owner_count <> 1 then
        raise exception 'Invarian Owner gagal pada ws_frenpro_main (owner aktif: %, cocok workspaces.owner_id: %)',
            v_owner_member_count, v_matching_owner_count;
    end if;
end $$;

-- 4. Fungsi Helper RBAC Workspace & Pure Strict ISO Date Parser (IMMUTABLE, Bebas DateStyle)
create or replace function public.get_workspace_role(p_workspace_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select wm.role
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = (select auth.uid())
      and wm.status = 'active'
    limit 1;
$$;

create or replace function public.is_workspace_member(p_workspace_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select public.get_workspace_role(p_workspace_id) is not null;
$$;

create or replace function public.can_write_workspace(p_workspace_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select public.get_workspace_role(p_workspace_id) in ('owner', 'admin', 'member');
$$;

create or replace function public.can_manage_workspace(p_workspace_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select public.get_workspace_role(p_workspace_id) in ('owner', 'admin');
$$;

create or replace function public.get_my_default_workspace_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select wm.workspace_id
    from public.workspace_members wm
    where wm.user_id = (select auth.uid())
      and wm.status = 'active'
    order by
        case wm.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end,
        wm.joined_at asc
    limit 1;
$$;

-- Murni IMMUTABLE: tanpa current_date, tanpa ::date (100% bebas DateStyle), mengembalikan NULL bila invalid tanpa mengubah histori!
drop function if exists public.safe_parse_iso_date(text, date);
create or replace function public.parse_strict_iso_date(p_raw text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_clean text := btrim(coalesce(p_raw, ''));
    v_y integer;
    v_m integer;
    v_d integer;
begin
    if v_clean !~ '^\d{4}-\d{2}-\d{2}$' then
        return null;
    end if;

    v_y := split_part(v_clean, '-', 1)::integer;
    v_m := split_part(v_clean, '-', 2)::integer;
    v_d := split_part(v_clean, '-', 3)::integer;

    return make_date(v_y, v_m, v_d);
exception
    when datetime_field_overflow or invalid_parameter_value then
        return null;
end;
$$;

-- 5. Perluas 3 Tabel Lama secara Aditif & Backward-Compatible (invoices.payments & notifications.actor_id Terjaga!)
alter table public.invoices
    add column if not exists workspace_id text default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists due_date date,
    add column if not exists workspace_scope text not null default 'business',
    add column if not exists payment_status text not null default 'unpaid',
    add column if not exists paid_total numeric(14,2) not null default 0,
    add column if not exists deleted_at timestamptz,
    add column if not exists deleted_by uuid references auth.users(id) on delete set null,
    add column if not exists void_reason text not null default '',
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

alter table public.incomes
    add column if not exists workspace_id text default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

alter table public.notifications
    add column if not exists workspace_id text default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    add column if not exists actor_id uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists actor_name text default '';

alter table public.notifications
    alter column actor_id set default auth.uid();

update public.invoices set workspace_id = 'ws_frenpro_main' where workspace_id is null;
update public.incomes set workspace_id = 'ws_frenpro_main' where workspace_id is null;
update public.notifications set workspace_id = 'ws_frenpro_main' where workspace_id is null;

alter table public.invoices alter column workspace_id set not null;
alter table public.incomes alter column workspace_id set not null;
alter table public.notifications alter column workspace_id set not null;

do $$
begin
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoices' and c.conname = 'chk_invoices_workspace_scope') then
        alter table public.invoices add constraint chk_invoices_workspace_scope check (workspace_scope in ('business', 'personal'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoices' and c.conname = 'chk_invoices_payment_status') then
        alter table public.invoices add constraint chk_invoices_payment_status check (payment_status in ('unpaid', 'partial', 'paid', 'overdue', 'void'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoices' and c.conname = 'chk_invoices_paid_total') then
        alter table public.invoices add constraint chk_invoices_paid_total check (paid_total >= 0);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoices' and c.conname = 'chk_invoices_version') then
        alter table public.invoices add constraint chk_invoices_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoices' and c.conname = 'uq_invoices_workspace_id') then
        alter table public.invoices add constraint uq_invoices_workspace_id unique (workspace_id, id);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'incomes' and c.conname = 'chk_incomes_version') then
        alter table public.incomes add constraint chk_incomes_version check (version >= 1);
    end if;
end $$;

create index if not exists idx_invoices_workspace_id on public.invoices (workspace_id);
create index if not exists idx_invoices_updated_by on public.invoices (updated_by);
create index if not exists idx_invoices_deleted_by on public.invoices (deleted_by);
create index if not exists idx_invoices_payment_status on public.invoices (payment_status);
create index if not exists idx_incomes_workspace_id on public.incomes (workspace_id);
create index if not exists idx_incomes_updated_by on public.incomes (updated_by);
create index if not exists idx_notifications_workspace_id on public.notifications (workspace_id);
create index if not exists idx_notifications_actor_id on public.notifications (actor_id);

-- 6. 7 Tabel Keuangan Baru + Pemulihan Kolom untuk Migrasi Parsial

-- 6a. accounts
create table if not exists public.accounts (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    name text not null,
    provider text not null default '',
    account_number text not null default '',
    account_type text not null default 'bank',
    workspace_scope text not null default 'business',
    initial_balance numeric(14,2) not null default 0,
    initial_balance_date date not null default current_date,
    note text not null default '',
    is_active boolean not null default true,
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    updated_by_name text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    version integer not null default 1,
    client_base_version integer
);

alter table public.accounts
    add column if not exists provider text not null default '',
    add column if not exists account_number text not null default '',
    add column if not exists account_type text not null default 'bank',
    add column if not exists workspace_scope text not null default 'business',
    add column if not exists initial_balance numeric(14,2) not null default 0,
    add column if not exists initial_balance_date date not null default current_date,
    add column if not exists note text not null default '',
    add column if not exists is_active boolean not null default true,
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

-- 6b. categories
create table if not exists public.categories (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    name text not null,
    type text not null,
    workspace_scope text not null default 'both',
    icon text not null default '',
    is_default boolean not null default false,
    is_active boolean not null default true,
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    updated_by_name text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    version integer not null default 1,
    client_base_version integer
);

alter table public.categories
    add column if not exists workspace_scope text not null default 'both',
    add column if not exists icon text not null default '',
    add column if not exists is_default boolean not null default false,
    add column if not exists is_active boolean not null default true,
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

-- 6c. invoice_payments
create table if not exists public.invoice_payments (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    invoice_id text not null,
    account_id text not null,
    amount numeric(14,2) not null,
    payment_date date not null default current_date,
    payment_type text not null default 'partial',
    payment_method text not null default 'Transfer Bank',
    note text not null default '',
    status text not null default 'posted',
    voided_at timestamptz,
    voided_by uuid references auth.users(id) on delete set null,
    void_reason text not null default '',
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    updated_by_name text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    version integer not null default 1,
    client_base_version integer
);

alter table public.invoice_payments
    add column if not exists payment_date date not null default current_date,
    add column if not exists payment_type text not null default 'partial',
    add column if not exists payment_method text not null default 'Transfer Bank',
    add column if not exists note text not null default '',
    add column if not exists status text not null default 'posted',
    add column if not exists voided_at timestamptz,
    add column if not exists voided_by uuid references auth.users(id) on delete set null,
    add column if not exists void_reason text not null default '',
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

-- 6d. transactions
create table if not exists public.transactions (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    title text not null,
    amount numeric(14,2) not null,
    type text not null,
    workspace_scope text not null default 'business',
    transfer_kind text,
    tx_date date not null default current_date,
    month_key text not null,
    category_id text,
    category_name text not null default 'Lainnya',
    account_id text,
    to_account_id text,
    payment_method text not null default '',
    note text not null default '',
    status text not null default 'completed',
    voided_at timestamptz,
    voided_by uuid references auth.users(id) on delete set null,
    void_reason text not null default '',
    invoice_payment_id text,
    legacy_income_id text,
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    updated_by_name text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    version integer not null default 1,
    client_base_version integer
);

alter table public.transactions
    add column if not exists workspace_scope text not null default 'business',
    add column if not exists transfer_kind text,
    add column if not exists category_id text,
    add column if not exists category_name text not null default 'Lainnya',
    add column if not exists account_id text,
    add column if not exists to_account_id text,
    add column if not exists payment_method text not null default '',
    add column if not exists note text not null default '',
    add column if not exists status text not null default 'completed',
    add column if not exists voided_at timestamptz,
    add column if not exists voided_by uuid references auth.users(id) on delete set null,
    add column if not exists void_reason text not null default '',
    add column if not exists invoice_payment_id text,
    add column if not exists legacy_income_id text,
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

-- 6e. budgets
create table if not exists public.budgets (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    month_key text not null,
    category_id text,
    category_name text not null default '',
    workspace_scope text not null default 'all',
    limit_amount numeric(14,2) not null,
    note text not null default '',
    is_active boolean not null default true,
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    updated_by_name text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    version integer not null default 1,
    client_base_version integer
);

alter table public.budgets
    add column if not exists category_id text,
    add column if not exists category_name text not null default '',
    add column if not exists workspace_scope text not null default 'all',
    add column if not exists note text not null default '',
    add column if not exists is_active boolean not null default true,
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists updated_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now(),
    add column if not exists version integer not null default 1,
    add column if not exists client_base_version integer;

-- 6f. attachments (Metadata Only — Fitur UI Dilarang Aktif Sebelum Bucket Private + Storage RLS Siap!)
create table if not exists public.attachments (
    id text primary key,
    workspace_id text not null default public.get_my_default_workspace_id() references public.workspaces(id) on delete cascade,
    entity_type text not null,
    entity_id text not null,
    file_name text not null,
    mime_type text not null,
    file_size bigint not null,
    storage_path text not null,
    created_by uuid default auth.uid() references auth.users(id) on delete set null,
    created_by_name text not null default '',
    created_at timestamptz not null default now()
);

alter table public.attachments
    add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
    add column if not exists created_by_name text not null default '',
    add column if not exists created_at timestamptz not null default now();

-- 6g. audit_logs (Server-Side Only — Tanpa ON DELETE CASCADE + Backfill workspace_owner_id)
create table if not exists public.audit_logs (
    id text primary key,
    workspace_id text not null,
    workspace_owner_id uuid references auth.users(id) on delete set null,
    actor_id uuid references auth.users(id) on delete set null,
    actor_name text not null default '',
    action text not null,
    entity_type text not null,
    entity_id text not null,
    summary text not null default '',
    before_data jsonb,
    after_data jsonb,
    created_at timestamptz not null default now()
);

alter table public.audit_logs
    add column if not exists workspace_owner_id uuid references auth.users(id) on delete set null,
    add column if not exists actor_id uuid references auth.users(id) on delete set null,
    add column if not exists actor_name text not null default '',
    add column if not exists summary text not null default '',
    add column if not exists before_data jsonb,
    add column if not exists after_data jsonb,
    add column if not exists created_at timestamptz not null default now();

-- Lepas FK ON DELETE CASCADE dari audit_logs -> workspaces bila pernah ada dari migrasi parsial
do $$
declare
    v_conname text;
begin
    for v_conname in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'audit_logs'
          and c.contype = 'f'
          and c.confrelid = 'public.workspaces'::regclass
    loop
        execute format('alter table public.audit_logs drop constraint if exists %I', v_conname);
    end loop;
end $$;

-- Backfill workspace_owner_id pada seluruh audit_logs lama yang masih dapat dipetakan ke workspaces (idempoten, non-destruktif)
update public.audit_logs al
   set workspace_owner_id = w.owner_id
  from public.workspaces w
 where al.workspace_id = w.id
   and al.workspace_owner_id is null;

-- 6h. Seluruh Constraint CHECK, UNIQUE & Composite FK (Terikat Schema & Tabel, 100% Idempoten)
do $$
begin
    -- accounts
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'accounts' and c.conname = 'chk_accounts_name') then
        alter table public.accounts add constraint chk_accounts_name check (btrim(name) <> '');
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'accounts' and c.conname = 'chk_accounts_type') then
        alter table public.accounts add constraint chk_accounts_type check (account_type in ('bank', 'cash', 'ewallet', 'custom'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'accounts' and c.conname = 'chk_accounts_scope') then
        alter table public.accounts add constraint chk_accounts_scope check (workspace_scope in ('personal', 'business'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'accounts' and c.conname = 'chk_accounts_version') then
        alter table public.accounts add constraint chk_accounts_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'accounts' and c.conname = 'uq_accounts_workspace_id') then
        alter table public.accounts add constraint uq_accounts_workspace_id unique (workspace_id, id);
    end if;

    -- categories
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'categories' and c.conname = 'chk_categories_name') then
        alter table public.categories add constraint chk_categories_name check (btrim(name) <> '');
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'categories' and c.conname = 'chk_categories_type') then
        alter table public.categories add constraint chk_categories_type check (type in ('income', 'expense'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'categories' and c.conname = 'chk_categories_scope') then
        alter table public.categories add constraint chk_categories_scope check (workspace_scope in ('personal', 'business', 'both'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'categories' and c.conname = 'chk_categories_version') then
        alter table public.categories add constraint chk_categories_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'categories' and c.conname = 'uq_categories_workspace_id') then
        alter table public.categories add constraint uq_categories_workspace_id unique (workspace_id, id);
    end if;

    -- invoice_payments
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'chk_invoice_payments_amount') then
        alter table public.invoice_payments add constraint chk_invoice_payments_amount check (amount > 0);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'chk_invoice_payments_type') then
        alter table public.invoice_payments add constraint chk_invoice_payments_type check (payment_type in ('dp', 'partial', 'full'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'chk_invoice_payments_status') then
        alter table public.invoice_payments add constraint chk_invoice_payments_status check (status in ('posted', 'void'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'chk_invoice_payments_version') then
        alter table public.invoice_payments add constraint chk_invoice_payments_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'uq_invoice_payments_workspace_id') then
        alter table public.invoice_payments add constraint uq_invoice_payments_workspace_id unique (workspace_id, id);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'fk_invoice_payments_invoice_ws') then
        alter table public.invoice_payments add constraint fk_invoice_payments_invoice_ws foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete restrict;
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'invoice_payments' and c.conname = 'fk_invoice_payments_account_ws') then
        alter table public.invoice_payments add constraint fk_invoice_payments_account_ws foreign key (workspace_id, account_id) references public.accounts (workspace_id, id) on delete restrict;
    end if;

    -- transactions
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_title') then
        alter table public.transactions add constraint chk_transactions_title check (btrim(title) <> '');
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_amount') then
        alter table public.transactions add constraint chk_transactions_amount check (amount >= 0);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_type') then
        alter table public.transactions add constraint chk_transactions_type check (type in ('income', 'expense', 'transfer', 'adjustment'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_scope') then
        alter table public.transactions add constraint chk_transactions_scope check (workspace_scope in ('personal', 'business'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_transfer_kind') then
        alter table public.transactions add constraint chk_transactions_transfer_kind check (transfer_kind is null or transfer_kind in ('internal', 'owner_draw', 'owner_deposit'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_status') then
        alter table public.transactions add constraint chk_transactions_status check (status in ('completed', 'pending', 'void'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_version') then
        alter table public.transactions add constraint chk_transactions_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'chk_transactions_transfer_accounts') then
        alter table public.transactions add constraint chk_transactions_transfer_accounts check ((type <> 'transfer') or (account_id is not null and to_account_id is not null and account_id <> to_account_id));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'fk_transactions_category_ws') then
        alter table public.transactions add constraint fk_transactions_category_ws foreign key (workspace_id, category_id) references public.categories (workspace_id, id) on delete set null (category_id);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'fk_transactions_account_ws') then
        alter table public.transactions add constraint fk_transactions_account_ws foreign key (workspace_id, account_id) references public.accounts (workspace_id, id) on delete restrict;
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'fk_transactions_to_account_ws') then
        alter table public.transactions add constraint fk_transactions_to_account_ws foreign key (workspace_id, to_account_id) references public.accounts (workspace_id, id) on delete restrict;
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'transactions' and c.conname = 'fk_transactions_invoice_payment_ws') then
        alter table public.transactions add constraint fk_transactions_invoice_payment_ws foreign key (workspace_id, invoice_payment_id) references public.invoice_payments (workspace_id, id) on delete restrict;
    end if;

    -- budgets
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'budgets' and c.conname = 'chk_budgets_scope') then
        alter table public.budgets add constraint chk_budgets_scope check (workspace_scope in ('personal', 'business', 'all'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'budgets' and c.conname = 'chk_budgets_limit') then
        alter table public.budgets add constraint chk_budgets_limit check (limit_amount > 0);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'budgets' and c.conname = 'chk_budgets_version') then
        alter table public.budgets add constraint chk_budgets_version check (version >= 1);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'budgets' and c.conname = 'fk_budgets_category_ws') then
        alter table public.budgets add constraint fk_budgets_category_ws foreign key (workspace_id, category_id) references public.categories (workspace_id, id) on delete set null (category_id);
    end if;

    -- attachments
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_entity_type') then
        alter table public.attachments add constraint chk_attachments_entity_type check (entity_type in ('transaction', 'invoice_payment', 'invoice'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_entity_id') then
        alter table public.attachments add constraint chk_attachments_entity_id check (btrim(entity_id) <> '');
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_filename') then
        alter table public.attachments add constraint chk_attachments_filename check (btrim(file_name) <> '' and length(file_name) <= 255);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_mime') then
        alter table public.attachments add constraint chk_attachments_mime check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'));
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_size') then
        alter table public.attachments add constraint chk_attachments_size check (file_size > 0 and file_size <= 10485760);
    end if;
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'attachments' and c.conname = 'chk_attachments_path') then
        alter table public.attachments add constraint chk_attachments_path check (storage_path like workspace_id || '/%' and position('..' in storage_path) = 0);
    end if;

    -- audit_logs
    if not exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'audit_logs' and c.conname = 'chk_audit_logs_action') then
        alter table public.audit_logs add constraint chk_audit_logs_action check (action in ('create', 'update', 'delete', 'void', 'role_change', 'revoke', 'reactivate'));
    end if;
end $$;

-- 7. Covering Indexes untuk Semua Foreign Key, Idempotensi & Query Filter
create index if not exists idx_accounts_workspace_id on public.accounts (workspace_id);
create index if not exists idx_accounts_created_by on public.accounts (created_by);
create index if not exists idx_accounts_updated_by on public.accounts (updated_by);

create index if not exists idx_categories_workspace_id on public.categories (workspace_id);
create index if not exists idx_categories_created_by on public.categories (created_by);
create index if not exists idx_categories_updated_by on public.categories (updated_by);

create index if not exists idx_invoice_payments_ws_invoice on public.invoice_payments (workspace_id, invoice_id);
create index if not exists idx_invoice_payments_ws_account on public.invoice_payments (workspace_id, account_id);
create index if not exists idx_invoice_payments_voided_by on public.invoice_payments (voided_by);
create index if not exists idx_invoice_payments_created_by on public.invoice_payments (created_by);
create index if not exists idx_invoice_payments_updated_by on public.invoice_payments (updated_by);
create index if not exists idx_invoice_payments_date on public.invoice_payments (payment_date desc);

create index if not exists idx_transactions_ws_category on public.transactions (workspace_id, category_id);
create index if not exists idx_transactions_ws_account on public.transactions (workspace_id, account_id);
create index if not exists idx_transactions_ws_to_account on public.transactions (workspace_id, to_account_id);
create index if not exists idx_transactions_ws_inv_payment on public.transactions (workspace_id, invoice_payment_id);
create index if not exists idx_transactions_voided_by on public.transactions (voided_by);
create index if not exists idx_transactions_created_by on public.transactions (created_by);
create index if not exists idx_transactions_updated_by on public.transactions (updated_by);
create index if not exists idx_transactions_tx_date on public.transactions (tx_date desc);
create index if not exists idx_transactions_month_key on public.transactions (month_key);
create unique index if not exists idx_transactions_active_inv_payment_uq
    on public.transactions (invoice_payment_id)
    where invoice_payment_id is not null and status <> 'void';
create unique index if not exists idx_transactions_legacy_income_uq
    on public.transactions (workspace_id, legacy_income_id)
    where legacy_income_id is not null;

create index if not exists idx_budgets_ws_category on public.budgets (workspace_id, category_id);
create index if not exists idx_budgets_created_by on public.budgets (created_by);
create index if not exists idx_budgets_updated_by on public.budgets (updated_by);
create index if not exists idx_budgets_month_key on public.budgets (month_key);

create index if not exists idx_attachments_workspace_id on public.attachments (workspace_id);
create index if not exists idx_attachments_created_by on public.attachments (created_by);
create index if not exists idx_attachments_entity on public.attachments (entity_type, entity_id);

create index if not exists idx_audit_logs_ws_created_at on public.audit_logs (workspace_id, created_at desc);
create index if not exists idx_audit_logs_ws_owner_id on public.audit_logs (workspace_owner_id);
create index if not exists idx_audit_logs_actor_id on public.audit_logs (actor_id);

-- 8. DEEP STRUCTURAL GATE v6 (ALL 12 TABLES: KOLOM + 10 WORKSPACE FKs + COMPOSITE FKs conrelid/confrelid/ON DELETE + pg_index indrelid/indisvalid/indisready)
do $$
declare
    v_missing text;
    v_bad_type text;
    v_bad_null text;
    v_bad_ws_fk text;
    v_bad_fk text;
    v_bad_uq text;
    v_bad_idx text;
    v_audit_fk integer;
begin
    -- 8a. Verifikasi seluruh kolom yang dipakai trigger, fungsi, backfill & RLS di 12 tabel
    with expected(tbl, col, dtype, req_not_null) as (
        values
            ('workspaces','id','text',true), ('workspaces','name','text',true), ('workspaces','owner_id','uuid',true),
            ('workspaces','max_members','integer',true), ('workspaces','updated_at','timestamp with time zone',true),

            ('workspace_members','id','text',true), ('workspace_members','workspace_id','text',true),
            ('workspace_members','user_id','uuid',true), ('workspace_members','email','text',true),
            ('workspace_members','display_name','text',true), ('workspace_members','role','text',true),
            ('workspace_members','status','text',true), ('workspace_members','invited_by','uuid',false),
            ('workspace_members','joined_at','timestamp with time zone',true), ('workspace_members','updated_at','timestamp with time zone',true),

            ('invoices','id','text',true), ('invoices','inv_no','text',true), ('invoices','workspace_id','text',true),
            ('invoices','payments','jsonb',true), ('invoices','grand_total','numeric',true),
            ('invoices','paid_total','numeric',true), ('invoices','payment_status','text',true),
            ('invoices','workspace_scope','text',true), ('invoices','due_date','date',false),
            ('invoices','deleted_at','timestamp with time zone',false), ('invoices','deleted_by','uuid',false),
            ('invoices','void_reason','text',true), ('invoices','created_by','uuid',false),
            ('invoices','updated_by','uuid',false), ('invoices','updated_at','timestamp with time zone',true),
            ('invoices','version','integer',true), ('invoices','client_base_version','integer',false),

            ('incomes','id','text',true), ('incomes','workspace_id','text',true), ('incomes','title','text',true),
            ('incomes','amount','numeric',true), ('incomes','date','text',true), ('incomes','month_key','text',true),
            ('incomes','category','text',false), ('incomes','note','text',false),
            ('incomes','created_by','uuid',false), ('incomes','created_by_name','text',false),
            ('incomes','updated_by','uuid',false), ('incomes','updated_by_name','text',true),
            ('incomes','created_at','timestamp with time zone',true), ('incomes','updated_at','timestamp with time zone',true),
            ('incomes','version','integer',true), ('incomes','client_base_version','integer',false),

            ('notifications','id','text',true), ('notifications','workspace_id','text',true),
            ('notifications','type','text',true), ('notifications','title','text',true),
            ('notifications','message','text',true), ('notifications','amount','numeric',true),
            ('notifications','actor_id','uuid',false), ('notifications','actor_name','text',false),
            ('notifications','created_at','timestamp with time zone',true),

            ('accounts','id','text',true), ('accounts','workspace_id','text',true), ('accounts','name','text',true),
            ('accounts','account_number','text',true), ('accounts','account_type','text',true),
            ('accounts','workspace_scope','text',true), ('accounts','initial_balance','numeric',true),
            ('accounts','is_active','boolean',true), ('accounts','created_by','uuid',false),
            ('accounts','updated_by','uuid',false), ('accounts','updated_at','timestamp with time zone',true),
            ('accounts','version','integer',true), ('accounts','client_base_version','integer',false),

            ('categories','id','text',true), ('categories','workspace_id','text',true), ('categories','name','text',true),
            ('categories','type','text',true), ('categories','workspace_scope','text',true), ('categories','is_active','boolean',true),
            ('categories','created_by','uuid',false), ('categories','updated_by','uuid',false),
            ('categories','updated_at','timestamp with time zone',true), ('categories','version','integer',true),
            ('categories','client_base_version','integer',false),

            ('invoice_payments','id','text',true), ('invoice_payments','workspace_id','text',true),
            ('invoice_payments','invoice_id','text',true), ('invoice_payments','account_id','text',true),
            ('invoice_payments','amount','numeric',true), ('invoice_payments','payment_date','date',true),
            ('invoice_payments','payment_type','text',true), ('invoice_payments','payment_method','text',true),
            ('invoice_payments','note','text',true), ('invoice_payments','status','text',true),
            ('invoice_payments','voided_at','timestamp with time zone',false), ('invoice_payments','voided_by','uuid',false),
            ('invoice_payments','void_reason','text',true), ('invoice_payments','created_by','uuid',false),
            ('invoice_payments','created_by_name','text',true), ('invoice_payments','updated_by','uuid',false),
            ('invoice_payments','updated_by_name','text',true), ('invoice_payments','updated_at','timestamp with time zone',true),
            ('invoice_payments','version','integer',true), ('invoice_payments','client_base_version','integer',false),

            ('transactions','id','text',true), ('transactions','workspace_id','text',true), ('transactions','title','text',true),
            ('transactions','amount','numeric',true), ('transactions','type','text',true), ('transactions','workspace_scope','text',true),
            ('transactions','transfer_kind','text',false), ('transactions','tx_date','date',true), ('transactions','month_key','text',true),
            ('transactions','category_id','text',false), ('transactions','category_name','text',true),
            ('transactions','account_id','text',false), ('transactions','to_account_id','text',false),
            ('transactions','payment_method','text',true), ('transactions','note','text',true), ('transactions','status','text',true),
            ('transactions','voided_at','timestamp with time zone',false), ('transactions','voided_by','uuid',false),
            ('transactions','void_reason','text',true), ('transactions','invoice_payment_id','text',false),
            ('transactions','legacy_income_id','text',false), ('transactions','created_by','uuid',false),
            ('transactions','created_by_name','text',true), ('transactions','updated_by','uuid',false),
            ('transactions','updated_by_name','text',true), ('transactions','created_at','timestamp with time zone',true),
            ('transactions','updated_at','timestamp with time zone',true), ('transactions','version','integer',true),
            ('transactions','client_base_version','integer',false),

            ('budgets','id','text',true), ('budgets','workspace_id','text',true), ('budgets','month_key','text',true),
            ('budgets','category_id','text',false), ('budgets','workspace_scope','text',true), ('budgets','limit_amount','numeric',true),
            ('budgets','is_active','boolean',true), ('budgets','created_by','uuid',false), ('budgets','updated_by','uuid',false),
            ('budgets','updated_at','timestamp with time zone',true), ('budgets','version','integer',true),
            ('budgets','client_base_version','integer',false),

            ('attachments','id','text',true), ('attachments','workspace_id','text',true), ('attachments','entity_type','text',true),
            ('attachments','entity_id','text',true), ('attachments','file_name','text',true), ('attachments','mime_type','text',true),
            ('attachments','file_size','bigint',true), ('attachments','storage_path','text',true), ('attachments','created_by','uuid',false),

            ('audit_logs','id','text',true), ('audit_logs','workspace_id','text',true), ('audit_logs','workspace_owner_id','uuid',false),
            ('audit_logs','actor_id','uuid',false), ('audit_logs','actor_name','text',true), ('audit_logs','action','text',true),
            ('audit_logs','entity_type','text',true), ('audit_logs','entity_id','text',true), ('audit_logs','summary','text',true),
            ('audit_logs','before_data','jsonb',false), ('audit_logs','after_data','jsonb',false),
            ('audit_logs','created_at','timestamp with time zone',true)
    )
    select
        string_agg(e.tbl || '.' || e.col, ', ') filter (where c.column_name is null),
        string_agg(e.tbl || '.' || e.col || ' (actual:' || c.data_type || ', expected:' || e.dtype || ')', ', ') filter (where c.column_name is not null and c.data_type <> e.dtype),
        string_agg(e.tbl || '.' || e.col, ', ') filter (where c.column_name is not null and e.req_not_null and c.is_nullable = 'YES')
    into v_missing, v_bad_type, v_bad_null
    from expected e
    left join information_schema.columns c
        on c.table_schema = 'public' and c.table_name = e.tbl and c.column_name = e.col;

    if v_missing is not null then
        raise exception 'Structural Gate gagal — kolom wajib hilang: %', v_missing;
    end if;
    if v_bad_type is not null then
        raise exception 'Structural Gate gagal — tipe data tidak sesuai (dibatalkan tanpa hapus data): %', v_bad_type;
    end if;
    if v_bad_null is not null then
        raise exception 'Structural Gate gagal — kolom wajib masih nullable: %', v_bad_null;
    end if;

    -- 8b-1. Verifikasi SELURUH 10 FK workspace_id -> public.workspaces(id) berdasarkan tabel pemilik + confrelid + definisi (bukan nama!)
    with ws_child(tbl) as (
        values
            ('workspace_members'), ('invoices'), ('incomes'), ('notifications'),
            ('accounts'), ('categories'), ('invoice_payments'), ('transactions'),
            ('budgets'), ('attachments')
    )
    select string_agg(wc.tbl, ', ')
    into v_bad_ws_fk
    from ws_child wc
    where not exists (
        select 1
        from pg_constraint c
        join pg_class src on src.oid = c.conrelid
        join pg_namespace ns on ns.oid = src.relnamespace
        join pg_class dst on dst.oid = c.confrelid
        join pg_namespace nd on nd.oid = dst.relnamespace
        where c.contype = 'f'
          and ns.nspname = 'public' and src.relname = wc.tbl
          and nd.nspname = 'public' and dst.relname = 'workspaces'
          and lower(pg_get_constraintdef(c.oid)) like 'foreign key (workspace_id) references %workspaces(id) on delete cascade%'
    );

    if v_bad_ws_fk is not null then
        raise exception 'Structural Gate gagal — FK workspace_id -> public.workspaces(id) ON DELETE CASCADE hilang/salah pada tabel: %', v_bad_ws_fk;
    end if;

    -- 8b-2. Verifikasi SELURUH 7 Composite FK berdasarkan tabel pemilik, tabel tujuan (confrelid), kolom referensi & ON DELETE (bukan nama!)
    with req_fk(src_tbl, dst_tbl, col_sig, on_del) as (
        values
            ('invoice_payments','invoices','foreign key (workspace_id, invoice_id) references ','on delete restrict'),
            ('invoice_payments','accounts','foreign key (workspace_id, account_id) references ','on delete restrict'),
            ('transactions','categories','foreign key (workspace_id, category_id) references ','on delete set null (category_id)'),
            ('transactions','accounts','foreign key (workspace_id, account_id) references ','on delete restrict'),
            ('transactions','accounts','foreign key (workspace_id, to_account_id) references ','on delete restrict'),
            ('transactions','invoice_payments','foreign key (workspace_id, invoice_payment_id) references ','on delete restrict'),
            ('budgets','categories','foreign key (workspace_id, category_id) references ','on delete set null (category_id)')
    )
    select string_agg(r.src_tbl || ' -> ' || r.dst_tbl || ' [' || r.col_sig || ' / ' || r.on_del || ']', '; ')
    into v_bad_fk
    from req_fk r
    where not exists (
        select 1
        from pg_constraint c
        join pg_class src on src.oid = c.conrelid
        join pg_namespace ns on ns.oid = src.relnamespace
        join pg_class dst on dst.oid = c.confrelid
        join pg_namespace nd on nd.oid = dst.relnamespace
        where c.contype = 'f'
          and ns.nspname = 'public' and src.relname = r.src_tbl
          and nd.nspname = 'public' and dst.relname = r.dst_tbl
          and strpos(lower(pg_get_constraintdef(c.oid)), r.col_sig) > 0
          and strpos(lower(pg_get_constraintdef(c.oid)), '(workspace_id, id)') > 0
          and strpos(lower(pg_get_constraintdef(c.oid)), r.on_del) > 0
    );

    if v_bad_fk is not null then
        raise exception 'Structural Gate gagal — definisi composite FK hilang/tidak sesuai: %', v_bad_fk;
    end if;

    -- 8b-3. Verifikasi 5 UNIQUE constraint kritis berdasarkan tabel pemilik & definisi kolom
    with req_uq(tbl, def_sig) as (
        values
            ('workspace_members','unique (workspace_id, user_id)'),
            ('invoices','unique (workspace_id, id)'),
            ('accounts','unique (workspace_id, id)'),
            ('categories','unique (workspace_id, id)'),
            ('invoice_payments','unique (workspace_id, id)')
    )
    select string_agg(r.tbl || ' [' || r.def_sig || ']', '; ')
    into v_bad_uq
    from req_uq r
    where not exists (
        select 1
        from pg_constraint c
        join pg_class src on src.oid = c.conrelid
        join pg_namespace ns on ns.oid = src.relnamespace
        where c.contype = 'u'
          and ns.nspname = 'public' and src.relname = r.tbl
          and lower(pg_get_constraintdef(c.oid)) = r.def_sig
    );

    if v_bad_uq is not null then
        raise exception 'Structural Gate gagal — UNIQUE constraint kritis hilang/tidak sesuai: %', v_bad_uq;
    end if;

    -- 8b-4. Pastikan audit_logs TIDAK memiliki FK ke workspaces (anti cascade delete histori!)
    select count(*) into v_audit_fk
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'audit_logs'
      and c.contype = 'f' and c.confrelid = 'public.workspaces'::regclass;

    if v_audit_fk > 0 then
        raise exception 'Structural Gate gagal — audit_logs masih memiliki FK ke public.workspaces';
    end if;

    -- 8c. Verifikasi Unique Index Kritis via pg_index (indrelid sesuai tabel pemilik + indisunique + indisvalid + indisready + definisi)
    with req_idx(owner_tbl, iname, col_part, pred1, pred2) as (
        values
            ('workspace_members','idx_workspace_single_owner','(workspace_id)','''owner''','''active'''),
            ('transactions','idx_transactions_active_inv_payment_uq','(invoice_payment_id)','invoice_payment_id is not null','''void'''),
            ('transactions','idx_transactions_legacy_income_uq','(workspace_id, legacy_income_id)','legacy_income_id is not null','legacy_income_id')
    )
    select string_agg(r.owner_tbl || '.' || r.iname, ', ')
    into v_bad_idx
    from req_idx r
    where not exists (
        select 1
        from pg_index ix
        join pg_class ic on ic.oid = ix.indexrelid
        join pg_class tbl on tbl.oid = ix.indrelid
        join pg_namespace nt on nt.oid = tbl.relnamespace
        where nt.nspname = 'public'
          and tbl.relname = r.owner_tbl
          and ic.relname = r.iname
          and ix.indisunique = true
          and ix.indisvalid = true
          and ix.indisready = true
          and strpos(lower(pg_get_indexdef(ic.oid)), r.col_part) > 0
          and strpos(lower(pg_get_indexdef(ic.oid)), r.pred1) > 0
          and strpos(lower(pg_get_indexdef(ic.oid)), r.pred2) > 0
    );

    if v_bad_idx is not null then
        raise exception 'Structural Gate gagal — unique index kritis hilang/invalid/salah tabel pemilik: %', v_bad_idx;
    end if;
end $$;

-- 9. Trigger Integritas, UPSERT-Safe Optimistic Locking, Atomik Payment-to-Cash, Legacy Income Sync & Sanitized Audit Archive

-- 9a. Sanitasi Data Sensitif untuk Audit Log (Masking 100% Email Semua Panjang, No. Rekening, Path)
create or replace function public.sanitize_audit_payload(p_table text, p_data jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_out jsonb := p_data;
    v_acc text;
    v_email text;
    v_at integer;
begin
    if v_out is null then
        return null;
    end if;

    v_out := v_out - 'client_base_version';

    if p_table = 'accounts' and (v_out ? 'account_number') then
        v_acc := btrim(coalesce(v_out ->> 'account_number', ''));
        if length(v_acc) > 4 then
            v_out := jsonb_set(v_out, '{account_number}', to_jsonb(repeat('*', length(v_acc) - 4) || right(v_acc, 4)));
        elsif v_acc <> '' then
            v_out := jsonb_set(v_out, '{account_number}', to_jsonb('****'));
        end if;
    elsif p_table = 'workspace_members' and (v_out ? 'email') then
        v_email := btrim(coalesce(v_out ->> 'email', ''));
        v_at := position('@' in v_email);
        if v_at > 1 then
            v_out := jsonb_set(
                v_out,
                '{email}',
                to_jsonb(
                    case
                        when v_at <= 2 then '***' || substring(v_email from v_at)
                        when v_at = 3 then left(v_email, 1) || '***' || substring(v_email from v_at)
                        else left(v_email, 2) || '***' || substring(v_email from v_at)
                    end
                )
            );
        elsif v_email <> '' then
            v_out := jsonb_set(v_out, '{email}', to_jsonb('***'));
        end if;
    elsif p_table = 'invoices' and (v_out ? 'payments') then
        v_out := jsonb_set(v_out, '{payments}', to_jsonb(jsonb_array_length(coalesce(v_out -> 'payments', '[]'::jsonb)) || ' rekening tujuan (masked)'));
    elsif p_table = 'attachments' and (v_out ? 'storage_path') then
        v_out := jsonb_set(v_out, '{storage_path}', to_jsonb('[workspace-storage]/' || coalesce(v_out ->> 'file_name', 'file')));
    end if;

    return v_out;
end;
$$;

-- 9b. Trigger Integritas & UPSERT-Safe Optimistic Locking
--     * Tabel baru v2+ (accounts, categories, invoice_payments, transactions, budgets): STRICT LOCKING (client_base_version WAJIB pada UPDATE/UPSERT conflict)
--     * Tabel lama (invoices, incomes):
--         - v1.0.0 (tidak kirim version & client_base_version): kompatibel last-write-wins (BUKAN optimistic locking)
--         - v2+ (kirim client_base_version atau version via UPDATE/UPSERT): strict check -> tolak 40001 CONFLICT bila basi!
create or replace function public.enforce_workspace_row_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_internal boolean := (current_setting('frenpro.internal_sync', true) = '1');
    v_strict_lock boolean := (tg_table_name in ('accounts', 'categories', 'invoice_payments', 'transactions', 'budgets'));
begin
    if tg_op = 'INSERT' then
        if v_uid is not null and not v_internal then
            new.created_by := v_uid;
            new.updated_by := v_uid;
        end if;
        -- Pertahankan new.version (bila dikirim v2+ via UPSERT) & new.client_base_version agar EXCLUDED.* tetap utuh bila terjadi ON CONFLICT DO UPDATE
        new.version := coalesce(new.version, 1);
        return new;
    end if;

    if new.workspace_id <> old.workspace_id then
        raise exception 'Pemindahan data lintas workspace tidak diizinkan';
    end if;

    if not v_internal then
        if v_strict_lock and new.client_base_version is null then
            raise exception using
                errcode = '22023',
                message = format('client_base_version wajib dikirim saat mengubah %s untuk proteksi konflik offline', tg_table_name);
        end if;

        if new.client_base_version is not null and new.client_base_version <> old.version then
            raise exception using
                errcode = '40001',
                message = format('CONFLICT: Data %s telah diperbarui anggota lain (server v%s, client v%s)', tg_table_name, old.version, new.client_base_version);
        end if;

        if new.version is distinct from old.version then
            raise exception using
                errcode = '40001',
                message = format('CONFLICT: Ketidaksesuaian version pada %s (server v%s, payload v%s)', tg_table_name, old.version, new.version);
        end if;
    end if;

    new.created_by := old.created_by;
    if v_uid is not null and not v_internal then
        new.updated_by := v_uid;
    end if;
    new.updated_at := now();
    new.version := old.version + 1;
    new.client_base_version := null;
    return new;
end;
$$;

-- 9c. Trigger Invoice: Soft-Delete / Void Guards & Proteksi paid_total
create or replace function public.enforce_invoice_guards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_internal boolean := (current_setting('frenpro.internal_sync', true) = '1');
    v_active_payments integer;
begin
    if tg_op = 'DELETE' then
        if exists (select 1 from public.invoice_payments ip where ip.invoice_id = old.id) then
            raise exception 'Invoice yang memiliki histori pembayaran tidak dapat dihapus permanen; gunakan pembatalan (void)';
        end if;
        return old;
    end if;

    if tg_op = 'INSERT' then
        new.paid_total := 0;
        if new.payment_status not in ('unpaid', 'overdue') then
            new.payment_status := 'unpaid';
        end if;
        new.deleted_at := null;
        new.deleted_by := null;
        return new;
    end if;

    if not v_internal then
        new.paid_total := old.paid_total;

        if old.deleted_at is not null or old.payment_status = 'void' then
            raise exception 'Invoice yang sudah dibatalkan (void) bersifat final dan tidak dapat diubah';
        end if;

        if new.deleted_at is not null or new.payment_status = 'void' then
            select count(*) into v_active_payments
            from public.invoice_payments ip
            where ip.invoice_id = old.id and ip.status = 'posted';

            if v_active_payments > 0 then
                raise exception 'Tidak dapat membatalkan invoice karena masih ada % pembayaran aktif; VOID seluruh pembayaran terlebih dahulu', v_active_payments;
            end if;

            if btrim(coalesce(new.void_reason, '')) = '' then
                raise exception 'Alasan pembatalan (void_reason) wajib diisi saat membatalkan invoice';
            end if;

            new.payment_status := 'void';
            new.deleted_at := coalesce(new.deleted_at, now());
            if v_uid is not null then
                new.deleted_by := v_uid;
            end if;
        else
            new.payment_status := old.payment_status;
            if new.grand_total < old.paid_total then
                raise exception 'Total invoice (%) tidak boleh lebih kecil dari pembayaran yang sudah diterima (%)', new.grand_total, old.paid_total;
            end if;
        end if;
    end if;

    return new;
end;
$$;

-- 9d. Trigger Invoice Payments: Validasi Rekening Aktif + Anti-Overpayment + Immutable Posted + Strict VOID
create or replace function public.enforce_invoice_payment_guards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_inv public.invoices%rowtype;
    v_current_paid numeric(14,2);
begin
    if tg_op = 'INSERT' then
        select * into v_inv
        from public.invoices i
        where i.workspace_id = new.workspace_id and i.id = new.invoice_id
        for update;

        if v_inv.id is null then
            raise exception 'Invoice tidak ditemukan pada workspace ini';
        end if;
        if v_inv.deleted_at is not null or v_inv.payment_status = 'void' then
            raise exception 'Tidak dapat mencatat pembayaran pada invoice yang sudah dibatalkan (void)';
        end if;

        if not exists (
            select 1 from public.accounts a
            where a.workspace_id = new.workspace_id and a.id = new.account_id and a.is_active = true
        ) then
            raise exception 'Rekening penerima tidak ditemukan atau nonaktif pada workspace ini';
        end if;

        select coalesce(sum(ip.amount), 0) into v_current_paid
        from public.invoice_payments ip
        where ip.invoice_id = new.invoice_id and ip.status = 'posted';

        if (v_current_paid + new.amount) > v_inv.grand_total then
            raise exception 'Pembayaran melebihi sisa piutang invoice (sisa: %, input: %)', (v_inv.grand_total - v_current_paid), new.amount;
        end if;

        new.status := 'posted';
        new.voided_at := null;
        new.voided_by := null;
        new.void_reason := '';
        return new;
    end if;

    if new.invoice_id <> old.invoice_id
       or new.account_id <> old.account_id
       or new.amount <> old.amount
       or new.payment_date <> old.payment_date
       or new.payment_type <> old.payment_type then
        raise exception 'Nominal, rekening, tanggal, jenis, dan invoice pada pembayaran tercatat bersifat immutable; gunakan mekanisme VOID';
    end if;

    if old.status = 'void' then
        raise exception 'Pembayaran yang sudah di-VOID bersifat final dan tidak dapat diubah atau diaktifkan kembali';
    end if;

    if new.status = 'void' and old.status = 'posted' then
        if btrim(coalesce(new.void_reason, '')) = '' then
            raise exception 'Alasan pembatalan (void_reason) wajib diisi saat melakukan VOID pembayaran';
        end if;
        new.voided_at := now();
        if v_uid is not null then
            new.voided_by := v_uid;
        end if;
    end if;

    return new;
end;
$$;

-- 9e. Trigger Atomik Payment-to-Cash: Auto-Create & Auto-VOID Transaksi Kas + Recalc Invoice
create or replace function public.sync_invoice_payment_effects()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_total_paid numeric(14,2);
    v_inv public.invoices%rowtype;
    v_new_status text;
    v_pay_label text;
begin
    perform set_config('frenpro.internal_sync', '1', true);

    select * into v_inv
    from public.invoices i
    where i.workspace_id = new.workspace_id and i.id = new.invoice_id
    for update;

    if tg_op = 'INSERT' and new.status = 'posted' then
        v_pay_label := case new.payment_type
            when 'dp' then 'DP'
            when 'full' then 'Pelunasan'
            else 'Pembayaran Sebagian'
        end;

        insert into public.transactions (
            id, workspace_id, title, amount, type, workspace_scope,
            tx_date, month_key, category_id, category_name,
            account_id, to_account_id, payment_method, note, status,
            invoice_payment_id, created_by, created_by_name, updated_by, updated_by_name
        ) values (
            'trx_invpay_' || new.id,
            new.workspace_id,
            v_pay_label || ' Invoice ' || coalesce(nullif(btrim(v_inv.inv_no), ''), new.invoice_id),
            new.amount,
            'income',
            coalesce(v_inv.workspace_scope, 'business'),
            new.payment_date,
            to_char(new.payment_date, 'YYYY-MM'),
            null,
            'Pembayaran Invoice',
            new.account_id,
            null,
            new.payment_method,
            coalesce(nullif(btrim(new.note), ''), 'Otomatis dari pembayaran invoice ' || coalesce(v_inv.inv_no, new.invoice_id)),
            'completed',
            new.id,
            new.created_by,
            new.created_by_name,
            new.updated_by,
            new.updated_by_name
        )
        on conflict (id) do nothing;
    end if;

    if tg_op = 'UPDATE' and old.status = 'posted' and new.status = 'void' then
        update public.transactions
           set status = 'void',
               voided_at = coalesce(new.voided_at, now()),
               voided_by = new.voided_by,
               void_reason = 'VOID pembayaran invoice: ' || new.void_reason,
               updated_by = new.updated_by,
               updated_by_name = new.updated_by_name
         where workspace_id = new.workspace_id
           and invoice_payment_id = new.id
           and status <> 'void';
    end if;

    if v_inv.id is not null and v_inv.deleted_at is null and v_inv.payment_status <> 'void' then
        select coalesce(sum(ip.amount), 0) into v_total_paid
        from public.invoice_payments ip
        where ip.invoice_id = new.invoice_id and ip.status = 'posted';

        if v_total_paid >= v_inv.grand_total and v_inv.grand_total > 0 then
            v_new_status := 'paid';
        elsif v_total_paid > 0 then
            v_new_status := 'partial';
        elsif v_inv.due_date is not null and v_inv.due_date < current_date then
            v_new_status := 'overdue';
        else
            v_new_status := 'unpaid';
        end if;

        update public.invoices
           set paid_total = v_total_paid,
               payment_status = v_new_status
         where id = v_inv.id;
    end if;

    perform set_config('frenpro.internal_sync', '0', true);
    return new;
exception
    when others then
        perform set_config('frenpro.internal_sync', '0', true);
        raise;
end;
$$;

-- 9f. Trigger Transactions: Validasi Rekening Aktif pada INSERT & UPDATE (Saat Berubah) + Anti Double-Count + One-Way VOID
create or replace function public.enforce_transaction_guards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_internal boolean := (current_setting('frenpro.internal_sync', true) = '1');
begin
    if tg_op = 'INSERT' then
        if new.invoice_payment_id is not null and not v_internal then
            raise exception 'Transaksi pembayaran invoice dibuat otomatis oleh database saat mencatat invoice_payments (anti double-counting)';
        end if;
        if new.legacy_income_id is not null and not v_internal then
            raise exception 'Relasi legacy_income_id dikelola otomatis oleh sistem migrasi/sinkronisasi';
        end if;
        if new.status = 'void' then
            raise exception 'Transaksi baru tidak boleh langsung berstatus void';
        end if;
        if new.account_id is not null and not v_internal then
            if not exists (
                select 1 from public.accounts a
                where a.workspace_id = new.workspace_id and a.id = new.account_id and a.is_active = true
            ) then
                raise exception 'Rekening sumber tidak ditemukan atau nonaktif pada workspace ini';
            end if;
        end if;
        if new.to_account_id is not null and not v_internal then
            if not exists (
                select 1 from public.accounts a
                where a.workspace_id = new.workspace_id and a.id = new.to_account_id and a.is_active = true
            ) then
                raise exception 'Rekening tujuan tidak ditemukan atau nonaktif pada workspace ini';
            end if;
        end if;
        return new;
    end if;

    if new.invoice_payment_id is distinct from old.invoice_payment_id
       or new.legacy_income_id is distinct from old.legacy_income_id then
        raise exception 'Relasi invoice_payment_id dan legacy_income_id bersifat immutable';
    end if;

    if old.status = 'void' then
        raise exception 'Transaksi yang sudah di-VOID bersifat final dan tidak dapat diubah';
    end if;

    if old.invoice_payment_id is not null and not v_internal then
        raise exception 'Transaksi tertaut pembayaran invoice hanya dapat diubah/dibatalkan melalui VOID pada invoice_payments';
    end if;

    if not v_internal then
        if new.account_id is distinct from old.account_id and new.account_id is not null then
            if not exists (
                select 1 from public.accounts a
                where a.workspace_id = new.workspace_id and a.id = new.account_id and a.is_active = true
            ) then
                raise exception 'Rekening sumber baru tidak ditemukan atau nonaktif pada workspace ini';
            end if;
        end if;

        if new.to_account_id is distinct from old.to_account_id and new.to_account_id is not null then
            if not exists (
                select 1 from public.accounts a
                where a.workspace_id = new.workspace_id and a.id = new.to_account_id and a.is_active = true
            ) then
                raise exception 'Rekening tujuan baru tidak ditemukan atau nonaktif pada workspace ini';
            end if;
        end if;
    end if;

    if new.status = 'void' and old.status <> 'void' and not v_internal then
        if btrim(coalesce(new.void_reason, '')) = '' then
            raise exception 'Alasan pembatalan (void_reason) wajib diisi saat melakukan VOID transaksi';
        end if;
        new.voided_at := now();
        if v_uid is not null then
            new.voided_by := v_uid;
        end if;
    end if;

    return new;
end;
$$;

-- 9g. Trigger Sinkronisasi Hidup Legacy Incomes (v1.0.0) -> Transactions (Tanpa Coercion Negatif / Tanggal Invalid!)
create or replace function public.sync_legacy_income_to_transaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_tx_date date;
    v_month_key text;
    v_uid uuid := (select auth.uid());
begin
    perform set_config('frenpro.internal_sync', '1', true);

    if tg_op in ('INSERT', 'UPDATE') then
        if new.amount is null or new.amount < 0 then
            raise exception 'Nominal pemasukan tidak valid (NULL atau negatif) pada incomes id=%', new.id;
        end if;

        v_tx_date := public.parse_strict_iso_date(new.date::text);
        if v_tx_date is null then
            raise exception 'Format tanggal pemasukan tidak valid (wajib YYYY-MM-DD, diterima: %) pada incomes id=%', coalesce(new.date::text, 'NULL'), new.id;
        end if;

        v_month_key := coalesce(nullif(btrim(new.month_key), ''), to_char(v_tx_date, 'YYYY-MM'));
    end if;

    if tg_op = 'INSERT' then
        insert into public.transactions (
            id, workspace_id, title, amount, type, workspace_scope,
            tx_date, month_key, category_id, category_name,
            account_id, to_account_id, payment_method, note, status,
            invoice_payment_id, legacy_income_id,
            created_by, created_by_name, updated_by, updated_by_name, created_at
        ) values (
            'trx_legacy_inc_' || new.id,
            new.workspace_id,
            coalesce(nullif(btrim(new.title), ''), 'Pemasukan Legacy'),
            new.amount,
            'income',
            'business',
            v_tx_date,
            v_month_key,
            null,
            coalesce(nullif(btrim(new.category), ''), 'Lainnya'),
            null, null, '',
            coalesce(new.note, ''),
            'completed',
            null,
            new.id,
            new.created_by,
            coalesce(new.created_by_name, ''),
            coalesce(new.updated_by, new.created_by),
            coalesce(new.updated_by_name, new.created_by_name, ''),
            coalesce(new.created_at, now())
        )
        on conflict (id) do nothing;

    elsif tg_op = 'UPDATE' then
        update public.transactions
           set title = coalesce(nullif(btrim(new.title), ''), 'Pemasukan Legacy'),
               amount = new.amount,
               tx_date = v_tx_date,
               month_key = v_month_key,
               category_name = coalesce(nullif(btrim(new.category), ''), 'Lainnya'),
               note = coalesce(new.note, ''),
               updated_by = coalesce(new.updated_by, v_uid),
               updated_by_name = coalesce(new.updated_by_name, '')
         where workspace_id = new.workspace_id
           and legacy_income_id = new.id
           and status <> 'void';

    elsif tg_op = 'DELETE' then
        update public.transactions
           set status = 'void',
               voided_at = now(),
               voided_by = v_uid,
               void_reason = 'Dihapus dari tabel legacy incomes (' || old.id || ')'
         where workspace_id = old.workspace_id
           and legacy_income_id = old.id
           and status <> 'void';
    end if;

    perform set_config('frenpro.internal_sync', '0', true);
    return coalesce(new, old);
exception
    when others then
        perform set_config('frenpro.internal_sync', '0', true);
        raise;
end;
$$;

-- 9h. Trigger Validasi Attachment & Notification Guard
create or replace function public.enforce_attachment_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_exists boolean := false;
begin
    if tg_op = 'UPDATE' then
        raise exception 'Metadata lampiran bersifat immutable; hapus dan unggah ulang bila perlu';
    end if;

    if v_uid is not null then
        new.created_by := v_uid;
    end if;

    if new.entity_type = 'transaction' then
        select exists (select 1 from public.transactions t where t.workspace_id = new.workspace_id and t.id = new.entity_id) into v_exists;
    elsif new.entity_type = 'invoice_payment' then
        select exists (select 1 from public.invoice_payments ip where ip.workspace_id = new.workspace_id and ip.id = new.entity_id) into v_exists;
    elsif new.entity_type = 'invoice' then
        select exists (select 1 from public.invoices i where i.workspace_id = new.workspace_id and i.id = new.entity_id) into v_exists;
    end if;

    if not v_exists then
        raise exception 'Target lampiran (% / %) tidak ditemukan dalam workspace ini', new.entity_type, new.entity_id;
    end if;

    return new;
end;
$$;

create or replace function public.enforce_notification_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
begin
    if tg_op = 'INSERT' and v_uid is not null then
        new.actor_id := v_uid;
    elsif tg_op = 'UPDATE' then
        raise exception 'Notifikasi bersifat immutable dan tidak dapat diubah';
    end if;
    return new;
end;
$$;

-- 9i. Trigger Audit Log Otomatis Server-Side (Cascade-Safe Owner Resolution + Sanitasi Data Sensitif)
create or replace function public.record_automatic_audit_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_ws_id text;
    v_ws_owner_id uuid;
    v_entity_id text;
    v_actor_name text := 'system';
    v_action text;
    v_before jsonb := null;
    v_after jsonb := null;
begin
    if current_setting('frenpro.internal_sync', true) = '1' and tg_table_name = 'invoices' then
        return coalesce(new, old);
    end if;

    if tg_op = 'INSERT' then
        v_after := public.sanitize_audit_payload(tg_table_name, to_jsonb(new));
        v_ws_id := case when tg_table_name = 'workspaces' then v_after ->> 'id' else v_after ->> 'workspace_id' end;
        v_entity_id := v_after ->> 'id';
        v_action := 'create';
    elsif tg_op = 'DELETE' then
        v_before := public.sanitize_audit_payload(tg_table_name, to_jsonb(old));
        v_ws_id := case when tg_table_name = 'workspaces' then v_before ->> 'id' else v_before ->> 'workspace_id' end;
        v_entity_id := v_before ->> 'id';
        v_action := 'delete';
    else
        v_before := public.sanitize_audit_payload(tg_table_name, to_jsonb(old));
        v_after := public.sanitize_audit_payload(tg_table_name, to_jsonb(new));
        v_ws_id := case when tg_table_name = 'workspaces' then v_after ->> 'id' else v_after ->> 'workspace_id' end;
        v_entity_id := v_after ->> 'id';

        if tg_table_name = 'workspace_members' and (v_before ->> 'status') = 'active' and (v_after ->> 'status') = 'revoked' then
            v_action := 'revoke';
        elsif tg_table_name = 'workspace_members' and (v_before ->> 'status') = 'revoked' and (v_after ->> 'status') = 'active' then
            v_action := 'reactivate';
        elsif tg_table_name = 'workspace_members' and (v_before ->> 'role') <> (v_after ->> 'role') then
            v_action := 'role_change';
        elsif (v_after ->> 'status') = 'void' or (v_after ->> 'payment_status') = 'void' then
            v_action := 'void';
        else
            v_action := 'update';
        end if;
    end if;

    if v_ws_id is null then
        return coalesce(new, old);
    end if;

    -- Resolusi workspace_owner_id yang kebal terhadap urutan CASCADE DELETE:
    -- 1) Langsung dari baris workspaces
    -- 2) Lookup workspaces aktif
    -- 3) Transaction-local GUC yang ditangkap trg_10_workspaces_delete_ctx (BEFORE DELETE)
    -- 4) Fallback histori audit_logs terakhir untuk workspace tersebut
    if tg_table_name = 'workspaces' then
        v_ws_owner_id := coalesce((v_after ->> 'owner_id')::uuid, (v_before ->> 'owner_id')::uuid);
    else
        select w.owner_id into v_ws_owner_id
        from public.workspaces w
        where w.id = v_ws_id
        limit 1;

        if v_ws_owner_id is null and current_setting('frenpro.deleting_ws_id', true) = v_ws_id then
            v_ws_owner_id := nullif(current_setting('frenpro.deleting_ws_owner_id', true), '')::uuid;
        end if;

        if v_ws_owner_id is null then
            select al.workspace_owner_id into v_ws_owner_id
            from public.audit_logs al
            where al.workspace_id = v_ws_id and al.workspace_owner_id is not null
            order by al.created_at desc
            limit 1;
        end if;
    end if;

    if v_uid is not null then
        select coalesce(wm.display_name, 'user') into v_actor_name
        from public.workspace_members wm
        where wm.workspace_id = v_ws_id and wm.user_id = v_uid
        limit 1;
    end if;

    insert into public.audit_logs (
        id, workspace_id, workspace_owner_id, actor_id, actor_name, action, entity_type, entity_id, summary, before_data, after_data
    ) values (
        'aud_' || replace(gen_random_uuid()::text, '-', ''),
        v_ws_id,
        v_ws_owner_id,
        v_uid,
        coalesce(v_actor_name, 'system'),
        v_action,
        tg_table_name,
        coalesce(v_entity_id, ''),
        v_action || ' ' || tg_table_name || ' (' || coalesce(v_entity_id, '-') || ')',
        v_before,
        v_after
    );

    return coalesce(new, old);
end;
$$;

-- 10. Pemasangan Seluruh Trigger (Pasca Structural Gate — Urutan Deterministik)
drop trigger if exists trg_invoices_row_integrity on public.invoices;
drop trigger if exists trg_10_invoices_row_integrity on public.invoices;
create trigger trg_10_invoices_row_integrity before insert or update on public.invoices
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_20_invoices_guards on public.invoices;
create trigger trg_20_invoices_guards before insert or update or delete on public.invoices
    for each row execute function public.enforce_invoice_guards();

drop trigger if exists trg_incomes_row_integrity on public.incomes;
drop trigger if exists trg_10_incomes_row_integrity on public.incomes;
create trigger trg_10_incomes_row_integrity before insert or update on public.incomes
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_30_incomes_sync_tx on public.incomes;
create trigger trg_30_incomes_sync_tx after insert or update or delete on public.incomes
    for each row execute function public.sync_legacy_income_to_transaction();

drop trigger if exists trg_accounts_row_integrity on public.accounts;
create trigger trg_accounts_row_integrity before insert or update on public.accounts
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_categories_row_integrity on public.categories;
create trigger trg_categories_row_integrity before insert or update on public.categories
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_invoice_payments_row_integrity on public.invoice_payments;
drop trigger if exists trg_10_invoice_payments_row_integrity on public.invoice_payments;
create trigger trg_10_invoice_payments_row_integrity before insert or update on public.invoice_payments
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_20_invoice_payments_guards on public.invoice_payments;
create trigger trg_20_invoice_payments_guards before insert or update on public.invoice_payments
    for each row execute function public.enforce_invoice_payment_guards();

drop trigger if exists trg_30_invoice_payments_sync on public.invoice_payments;
create trigger trg_30_invoice_payments_sync after insert or update on public.invoice_payments
    for each row execute function public.sync_invoice_payment_effects();

drop trigger if exists trg_transactions_row_integrity on public.transactions;
drop trigger if exists trg_10_transactions_row_integrity on public.transactions;
create trigger trg_10_transactions_row_integrity before insert or update on public.transactions
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_20_transactions_guards on public.transactions;
create trigger trg_20_transactions_guards before insert or update on public.transactions
    for each row execute function public.enforce_transaction_guards();

drop trigger if exists trg_budgets_row_integrity on public.budgets;
create trigger trg_budgets_row_integrity before insert or update on public.budgets
    for each row execute function public.enforce_workspace_row_integrity();

drop trigger if exists trg_attachments_actor_guard on public.attachments;
drop trigger if exists trg_attachments_integrity on public.attachments;
create trigger trg_attachments_integrity before insert or update on public.attachments
    for each row execute function public.enforce_attachment_integrity();

drop trigger if exists trg_notifications_actor_guard on public.notifications;
drop trigger if exists trg_notifications_guard on public.notifications;
create trigger trg_notifications_guard before insert or update on public.notifications
    for each row execute function public.enforce_notification_guard();

-- Audit Triggers Otomatis pada 10 Tabel Kritis
drop trigger if exists trg_99_audit_workspaces on public.workspaces;
create trigger trg_99_audit_workspaces after insert or update or delete on public.workspaces
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_workspace_members on public.workspace_members;
create trigger trg_99_audit_workspace_members after insert or update or delete on public.workspace_members
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_accounts on public.accounts;
create trigger trg_99_audit_accounts after insert or update or delete on public.accounts
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_categories on public.categories;
create trigger trg_99_audit_categories after insert or update or delete on public.categories
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_invoices on public.invoices;
create trigger trg_99_audit_invoices after insert or update or delete on public.invoices
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_invoice_payments on public.invoice_payments;
create trigger trg_99_audit_invoice_payments after insert or update or delete on public.invoice_payments
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_transactions on public.transactions;
create trigger trg_99_audit_transactions after insert or update or delete on public.transactions
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_budgets on public.budgets;
create trigger trg_99_audit_budgets after insert or update or delete on public.budgets
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_incomes on public.incomes;
create trigger trg_99_audit_incomes after insert or update or delete on public.incomes
    for each row execute function public.record_automatic_audit_log();

drop trigger if exists trg_99_audit_attachments on public.attachments;
create trigger trg_99_audit_attachments after insert or update or delete on public.attachments
    for each row execute function public.record_automatic_audit_log();

-- 11. Preflight Integritas & Backfill Idempoten Pemasukan Lama (Tanpa Coercion Negatif / Tanggal Invalid!)
do $$
declare
    v_bad_amount_ids text;
    v_bad_date_ids text;
begin
    -- Preflight: deteksi amount NULL/negatif atau tanggal non-ISO/invalid pada public.incomes
    select string_agg(inc.id, ', ' order by inc.id)
      into v_bad_amount_ids
    from public.incomes inc
    where inc.amount is null or inc.amount < 0;

    select string_agg(inc.id || ' (' || coalesce(inc.date::text, 'NULL') || ')', ', ' order by inc.id)
      into v_bad_date_ids
    from public.incomes inc
    where public.parse_strict_iso_date(inc.date::text) is null;

    if v_bad_amount_ids is not null or v_bad_date_ids is not null then
        raise exception 'Backfill incomes dihentikan — ditemukan data bermasalah yang perlu ditinjau Owner (tanpa mengubah data lama). Nominal NULL/negatif: [%]; Tanggal tidak valid: [%]',
            coalesce(v_bad_amount_ids, '-'), coalesce(v_bad_date_ids, '-');
    end if;

    perform set_config('frenpro.internal_sync', '1', true);

    insert into public.transactions (
        id, workspace_id, title, amount, type, workspace_scope,
        tx_date, month_key, category_id, category_name,
        account_id, to_account_id, payment_method, note, status,
        invoice_payment_id, legacy_income_id,
        created_by, created_by_name, updated_by, updated_by_name, created_at
    )
    select
        'trx_legacy_inc_' || inc.id,
        inc.workspace_id,
        coalesce(nullif(btrim(inc.title), ''), 'Pemasukan Legacy'),
        inc.amount,
        'income',
        'business',
        public.parse_strict_iso_date(inc.date::text),
        coalesce(nullif(btrim(inc.month_key), ''), to_char(public.parse_strict_iso_date(inc.date::text), 'YYYY-MM')),
        null,
        coalesce(nullif(btrim(inc.category), ''), 'Lainnya'),
        null, null, '',
        coalesce(inc.note, ''),
        'completed',
        null,
        inc.id,
        inc.created_by,
        coalesce(inc.created_by_name, ''),
        coalesce(inc.updated_by, inc.created_by),
        coalesce(inc.updated_by_name, inc.created_by_name, ''),
        coalesce(inc.created_at, now())
    from public.incomes inc
    where not exists (
        select 1 from public.transactions t
        where t.workspace_id = inc.workspace_id
          and t.legacy_income_id = inc.id
    )
    on conflict (id) do nothing;

    perform set_config('frenpro.internal_sync', '0', true);
exception
    when others then
        perform set_config('frenpro.internal_sync', '0', true);
        raise;
end $$;

-- 12. Hak Eksekusi Fungsi (Strict Least Privilege)
revoke all on function public.capture_workspace_delete_context() from public, anon, authenticated;
revoke all on function public.enforce_workspace_guards() from public, anon, authenticated;
revoke all on function public.enforce_workspace_member_guards() from public, anon, authenticated;
revoke all on function public.parse_strict_iso_date(text) from public, anon, authenticated;
revoke all on function public.sanitize_audit_payload(text, jsonb) from public, anon, authenticated;
revoke all on function public.enforce_workspace_row_integrity() from public, anon, authenticated;
revoke all on function public.enforce_invoice_guards() from public, anon, authenticated;
revoke all on function public.enforce_invoice_payment_guards() from public, anon, authenticated;
revoke all on function public.sync_invoice_payment_effects() from public, anon, authenticated;
revoke all on function public.enforce_transaction_guards() from public, anon, authenticated;
revoke all on function public.sync_legacy_income_to_transaction() from public, anon, authenticated;
revoke all on function public.enforce_attachment_integrity() from public, anon, authenticated;
revoke all on function public.enforce_notification_guard() from public, anon, authenticated;
revoke all on function public.record_automatic_audit_log() from public, anon, authenticated;

revoke all on function public.get_workspace_role(text) from public, anon;
revoke all on function public.is_workspace_member(text) from public, anon;
revoke all on function public.can_write_workspace(text) from public, anon;
revoke all on function public.can_manage_workspace(text) from public, anon;
revoke all on function public.get_my_default_workspace_id() from public, anon;

grant execute on function public.get_workspace_role(text) to authenticated;
grant execute on function public.is_workspace_member(text) to authenticated;
grant execute on function public.can_write_workspace(text) to authenticated;
grant execute on function public.can_manage_workspace(text) to authenticated;
grant execute on function public.get_my_default_workspace_id() to authenticated;

-- 13. Aktifkan RLS Eksplisit pada SELURUH 12 Tabel + Sapu Bersih SEMUA Policy Lama + Buat Ulang
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.invoices enable row level security;
alter table public.incomes enable row level security;
alter table public.notifications enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.invoice_payments enable row level security;
alter table public.transactions enable row level security;
alter table public.budgets enable row level security;
alter table public.attachments enable row level security;
alter table public.audit_logs enable row level security;

do $$
declare
    pol record;
begin
    for pol in
        select tablename, policyname
        from pg_policies
        where schemaname = 'public'
          and tablename in (
              'workspaces', 'workspace_members',
              'invoices', 'incomes', 'notifications',
              'accounts', 'categories', 'invoice_payments',
              'transactions', 'budgets', 'attachments', 'audit_logs'
          )
    loop
        execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    end loop;
end $$;

-- workspaces
create policy "Workspace members read workspace" on public.workspaces for select to authenticated
    using (public.is_workspace_member(id));
create policy "Workspace owner updates workspace" on public.workspaces for update to authenticated
    using (public.get_workspace_role(id) = 'owner')
    with check (public.get_workspace_role(id) = 'owner');

-- workspace_members
create policy "Workspace members list teammates" on public.workspace_members for select to authenticated
    using (public.is_workspace_member(workspace_id) or user_id = (select auth.uid()));
create policy "Workspace managers add members" on public.workspace_members for insert to authenticated
    with check (
        public.get_workspace_role(workspace_id) = 'owner'
        and role in ('admin', 'member', 'viewer')
    );
create policy "Workspace managers update member roles" on public.workspace_members for update to authenticated
    using (
        user_id <> (select auth.uid())
        and (
            (public.get_workspace_role(workspace_id) = 'owner' and role <> 'owner')
            or (public.get_workspace_role(workspace_id) = 'admin' and role in ('member', 'viewer'))
        )
    )
    with check (
        user_id <> (select auth.uid())
        and (
            (public.get_workspace_role(workspace_id) = 'owner' and role in ('admin', 'member', 'viewer'))
            or (public.get_workspace_role(workspace_id) = 'admin' and role in ('member', 'viewer'))
        )
    );

-- invoices
create policy "Workspace members read invoices" on public.invoices for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers create invoices" on public.invoices for insert to authenticated
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace writers update invoices" on public.invoices for update to authenticated
    using (public.can_write_workspace(workspace_id))
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace delete invoices by role" on public.invoices for delete to authenticated
    using (public.can_manage_workspace(workspace_id) and paid_total = 0);

-- incomes
create policy "Workspace members read incomes" on public.incomes for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers create incomes" on public.incomes for insert to authenticated
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace update incomes by role" on public.incomes for update to authenticated
    using (
        public.can_manage_workspace(workspace_id)
        or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
    )
    with check (
        public.can_manage_workspace(workspace_id)
        or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
    );
create policy "Workspace delete incomes by role" on public.incomes for delete to authenticated
    using (
        public.can_manage_workspace(workspace_id)
        or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
    );

-- notifications
create policy "Workspace members read notifications" on public.notifications for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers insert notifications" on public.notifications for insert to authenticated
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace managers delete notifications" on public.notifications for delete to authenticated
    using (public.can_manage_workspace(workspace_id));

-- accounts, categories, budgets
create policy "Workspace members read accounts" on public.accounts for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace managers insert accounts" on public.accounts for insert to authenticated
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers update accounts" on public.accounts for update to authenticated
    using (public.can_manage_workspace(workspace_id))
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers delete accounts" on public.accounts for delete to authenticated
    using (public.can_manage_workspace(workspace_id));

create policy "Workspace members read categories" on public.categories for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace managers insert categories" on public.categories for insert to authenticated
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers update categories" on public.categories for update to authenticated
    using (public.can_manage_workspace(workspace_id))
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers delete categories" on public.categories for delete to authenticated
    using (public.can_manage_workspace(workspace_id));

create policy "Workspace members read budgets" on public.budgets for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace managers insert budgets" on public.budgets for insert to authenticated
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers update budgets" on public.budgets for update to authenticated
    using (public.can_manage_workspace(workspace_id))
    with check (public.can_manage_workspace(workspace_id));
create policy "Workspace managers delete budgets" on public.budgets for delete to authenticated
    using (public.can_manage_workspace(workspace_id));

-- invoice_payments
create policy "Workspace members read invoice_payments" on public.invoice_payments for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers create invoice_payments" on public.invoice_payments for insert to authenticated
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace managers void invoice_payments" on public.invoice_payments for update to authenticated
    using (public.can_manage_workspace(workspace_id))
    with check (public.can_manage_workspace(workspace_id));

-- transactions
create policy "Workspace members read transactions" on public.transactions for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers create transactions" on public.transactions for insert to authenticated
    with check (public.can_write_workspace(workspace_id) and invoice_payment_id is null);
create policy "Workspace update transactions by role" on public.transactions for update to authenticated
    using (
        invoice_payment_id is null
        and (
            public.can_manage_workspace(workspace_id)
            or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
        )
    )
    with check (
        invoice_payment_id is null
        and (
            public.can_manage_workspace(workspace_id)
            or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
        )
    );
create policy "Workspace delete transactions by role" on public.transactions for delete to authenticated
    using (
        invoice_payment_id is null
        and (
            public.can_manage_workspace(workspace_id)
            or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
        )
    );

-- attachments (Metadata Only — jangan aktifkan fitur UI sebelum bucket private + storage.objects RLS siap!)
create policy "Workspace members read attachments" on public.attachments for select to authenticated
    using (public.is_workspace_member(workspace_id));
create policy "Workspace writers create attachments" on public.attachments for insert to authenticated
    with check (public.can_write_workspace(workspace_id));
create policy "Workspace delete attachments by role" on public.attachments for delete to authenticated
    using (
        public.can_manage_workspace(workspace_id)
        or (public.get_workspace_role(workspace_id) = 'member' and created_by = (select auth.uid()))
    );

-- audit_logs (Anggota aktif saat workspace ada; KHUSUS mantan Owner saat workspace telah dihapus!)
create policy "Workspace members or archived owner read audit_logs" on public.audit_logs for select to authenticated
    using (
        public.is_workspace_member(workspace_id)
        or (
            not exists (select 1 from public.workspaces w where w.id = audit_logs.workspace_id)
            and workspace_owner_id = (select auth.uid())
        )
    );

-- 14. Hak Akses Minimum PostgreSQL (REVOKE ALL Dulu, Baru GRANT Minimum)
revoke all privileges on
    public.workspaces, public.workspace_members,
    public.invoices, public.incomes, public.notifications,
    public.accounts, public.categories, public.invoice_payments,
    public.transactions, public.budgets, public.attachments, public.audit_logs
from public, anon, authenticated;

grant select, update on public.workspaces to authenticated;
grant select, insert, update on public.workspace_members to authenticated;
grant select, insert, update, delete on
    public.invoices, public.incomes,
    public.accounts, public.categories, public.transactions, public.budgets
to authenticated;
grant select, insert, update on public.invoice_payments to authenticated;
grant select, insert, delete on public.notifications, public.attachments to authenticated;
grant select on public.audit_logs to authenticated;

-- 15. REPLICA IDENTITY & Supabase Realtime (11 Tabel Realtime FULL; audit_logs On-Demand DEFAULT)
alter table public.workspaces replica identity full;
alter table public.workspace_members replica identity full;
alter table public.invoices replica identity full;
alter table public.incomes replica identity full;
alter table public.notifications replica identity full;
alter table public.accounts replica identity full;
alter table public.categories replica identity full;
alter table public.invoice_payments replica identity full;
alter table public.transactions replica identity full;
alter table public.budgets replica identity full;
alter table public.attachments replica identity full;
alter table public.audit_logs replica identity default;

do $$
declare
    tbl text;
begin
    foreach tbl in array array[
        'workspaces', 'workspace_members',
        'invoices', 'incomes', 'notifications',
        'accounts', 'categories', 'invoice_payments',
        'transactions', 'budgets', 'attachments'
    ]
    loop
        if not exists (
            select 1 from pg_publication_tables
            where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = tbl
        ) then
            execute format('alter publication supabase_realtime add table public.%I', tbl);
        end if;
    end loop;
end $$;
