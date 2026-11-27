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
