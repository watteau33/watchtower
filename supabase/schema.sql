-- DRAFT for milestone 2. Not applied anywhere yet.
create table public.follows (
  user_id uuid not null references auth.users on delete cascade,
  phrase text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, phrase)
);

create table public.topic_votes (
  user_id uuid not null references auth.users on delete cascade,
  topic text not null,
  score smallint not null check (score between -5 and 5),
  primary key (user_id, topic)
);

create table public.story_votes (
  user_id uuid not null references auth.users on delete cascade,
  story_id text not null,
  vote smallint not null check (vote in (-1, 1)),
  primary key (user_id, story_id)
);

create table public.bookmarks (
  user_id uuid not null references auth.users on delete cascade,
  story_id text not null,
  source text not null,
  title text not null,
  url text not null,
  published_at timestamptz,
  saved_at timestamptz not null default now(),
  primary key (user_id, story_id)
);

alter table public.follows enable row level security;
alter table public.topic_votes enable row level security;
alter table public.story_votes enable row level security;
alter table public.bookmarks enable row level security;

create policy "own rows" on public.follows for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on public.topic_votes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on public.story_votes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on public.bookmarks for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
