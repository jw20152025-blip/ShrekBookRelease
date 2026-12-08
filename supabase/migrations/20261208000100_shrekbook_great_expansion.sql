-- ShrekBook Great Expansion
-- This migration intentionally does NOT change RLS settings.
-- Apply only after reviewing the feature branch and taking the normal DB backup.

create table if not exists public.user_follows (
  follower_id uuid not null references public.profiles(id) on delete cascade,
  followed_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followed_id),
  check (follower_id <> followed_id)
);

create table if not exists public.shrek_stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  media_url text,
  caption text not null default '',
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now()
);

create table if not exists public.shrek_groups (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  description text not null default '',
  visibility text not null default 'public' check (visibility in ('public','private')),
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_group_members (
  group_id uuid not null references public.shrek_groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','moderator','member')),
  status text not null default 'pending' check (status in ('pending','active')),
  created_at timestamptz not null default now(),
  primary key (group_id,user_id)
);
create table if not exists public.shrek_group_posts (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.shrek_groups(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 5000),
  created_at timestamptz not null default now()
);

create table if not exists public.shrek_polls (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  question text not null check (char_length(question) between 5 and 240),
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 6),
  closes_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_poll_votes (
  poll_id uuid not null references public.shrek_polls(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  option_index int not null check (option_index between 0 and 5),
  created_at timestamptz not null default now(),
  primary key (poll_id,user_id)
);

create table if not exists public.shrek_events (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 100),
  description text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz,
  location_label text not null default '',
  visibility text not null default 'public' check (visibility in ('public','private')),
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_event_rsvps (
  event_id uuid not null references public.shrek_events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  response text not null default 'going' check (response in ('going','interested','not_going')),
  created_at timestamptz not null default now(),
  primary key (event_id,user_id)
);

create table if not exists public.shrek_dm_threads (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','blocked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (user_a <> user_b),
  unique(user_a,user_b)
);
create table if not exists public.shrek_dm_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.shrek_dm_threads(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_user_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id,blocked_id),
  check (blocker_id <> blocked_id)
);
create table if not exists public.shrek_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  target_type text not null check (target_type in ('user','post','message','group','event')),
  target_id text not null,
  reason text not null check (char_length(reason) between 5 and 1000),
  status text not null default 'open' check (status in ('open','reviewing','resolved','dismissed')),
  created_at timestamptz not null default now()
);

create table if not exists public.shrek_collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '',
  visibility text not null default 'private' check (visibility in ('private','public')),
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_collection_items (
  collection_id uuid not null references public.shrek_collections(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (collection_id,post_id)
);

create table if not exists public.shrek_referrals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references public.profiles(id) on delete cascade,
  code text not null unique,
  uses int not null default 0 check (uses >= 0),
  created_at timestamptz not null default now()
);
create table if not exists public.shrek_referral_uses (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.shrek_referrals(id) on delete cascade,
  referred_user_id uuid not null unique references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.shrek_profile_customization (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  banner_url text not null default '',
  profile_theme text not null default 'default',
  featured_post_id uuid references public.posts(id) on delete set null,
  updated_at timestamptz not null default now()
);
create table if not exists public.shrek_challenges (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 100),
  description text not null default '',
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  active boolean not null default true
);
create table if not exists public.shrek_challenge_entries (
  challenge_id uuid not null references public.shrek_challenges(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  entry_text text not null check (char_length(entry_text) between 1 and 2000),
  created_at timestamptz not null default now(),
  primary key (challenge_id,user_id)
);
create table if not exists public.shrek_post_hashtags (
  post_id uuid not null references public.posts(id) on delete cascade,
  tag text not null check (char_length(tag) between 1 and 40),
  created_at timestamptz not null default now(),
  primary key (post_id,tag)
);

create index if not exists shrek_stories_expiry_idx on public.shrek_stories(expires_at);
create index if not exists shrek_group_posts_feed_idx on public.shrek_group_posts(group_id,created_at desc);
create index if not exists shrek_polls_created_idx on public.shrek_polls(created_at desc);
create index if not exists shrek_events_start_idx on public.shrek_events(starts_at);
create index if not exists shrek_dm_messages_thread_idx on public.shrek_dm_messages(thread_id,created_at desc);
create index if not exists shrek_reports_status_idx on public.shrek_reports(status,created_at desc);
create index if not exists shrek_hashtags_tag_idx on public.shrek_post_hashtags(tag,created_at desc);
