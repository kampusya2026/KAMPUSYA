-- ============================================================
-- KAMPUSYA — delta 8 : notifications sur téléphone + relances automatiques
-- À exécuter une seule fois dans Supabase → SQL Editor → Run
-- ============================================================

-- Abonnements aux notifications (un par téléphone / navigateur)
create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id uuid references schools(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  user_agent text default '',
  created_at timestamptz default now()
);
create index if not exists push_subscriptions_user_idx on push_subscriptions(user_id);
create index if not exists push_subscriptions_school_idx on push_subscriptions(school_id);
alter table push_subscriptions enable row level security;

drop policy if exists "push_own_select" on push_subscriptions;
create policy "push_own_select" on push_subscriptions for select
  using (user_id = auth.uid() or (my_role() = 'admin' and school_id = my_school_id()) or my_role() = 'super_admin');
drop policy if exists "push_own_insert" on push_subscriptions;
create policy "push_own_insert" on push_subscriptions for insert
  with check (user_id = auth.uid() and school_id = my_school_id());
drop policy if exists "push_own_update" on push_subscriptions;
create policy "push_own_update" on push_subscriptions for update
  using (user_id = auth.uid()) with check (user_id = auth.uid() and school_id = my_school_id());
drop policy if exists "push_own_delete" on push_subscriptions;
create policy "push_own_delete" on push_subscriptions for delete
  using (user_id = auth.uid());

-- Journal des relances automatiques (évite d'envoyer deux fois la même)
create table if not exists relance_log (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references schools(id) on delete cascade,
  student_id text not null,
  student_name text default '',
  tranche_key text not null,
  step text not null,              -- 'avant', 'r1', 'r2', 'r3', 'r4'
  montant numeric default 0,
  recipients int default 0,        -- téléphones atteints
  sent_at timestamptz default now(),
  unique (school_id, student_id, tranche_key, step)
);
create index if not exists relance_log_school_idx on relance_log(school_id, sent_at desc);
alter table relance_log enable row level security;
drop policy if exists "relance_log_admin_read" on relance_log;
create policy "relance_log_admin_read" on relance_log for select
  using ((my_role() = 'admin' and school_id = my_school_id()) or my_role() = 'super_admin');
-- Écriture : uniquement par les fonctions serveur (clé secrète), aucune policy d'écriture.
