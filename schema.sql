-- 1. User profiles table ('user' or 'admin')
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

-- Auto-create profile when a user registers
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), 'user');
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Helper function to check admin role without RLS recursion
create or replace function public.is_admin()
returns boolean as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$ language sql security definer stable;

-- 2. Saved detection runs
create table if not exists public.detections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  model_id text not null,
  model_title text not null,
  input_mode text not null check (input_mode in ('single', 'batch', 'camera')),
  image_name text not null,
  confidence_threshold numeric not null,
  inference_ms numeric not null,
  total_objects integer not null,
  class_counts jsonb not null default '{}'::jsonb,
  boxes jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- 3. Incorrect detection feedback linked to a detection record
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  detection_id uuid not null references public.detections(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  issue_type text not null check (issue_type in ('wrong_label', 'false_positive', 'missed_object')),
  notes text not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);

-- Enable Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.detections enable row level security;
alter table public.feedback enable row level security;

-- Policies
create policy "Read own profile or admin reads all" on public.profiles
  for select using (auth.uid() = id or public.is_admin());

create policy "Admins update user roles" on public.profiles
  for update using (public.is_admin());

create policy "Insert own detections" on public.detections
  for insert with check (auth.uid() = user_id);

create policy "Read own detections or admin reads all" on public.detections
  for select using (auth.uid() = user_id or public.is_admin());

create policy "Insert own feedback" on public.feedback
  for insert with check (auth.uid() = user_id);

create policy "Read own feedback or admin reads all" on public.feedback
  for select using (auth.uid() = user_id or public.is_admin());