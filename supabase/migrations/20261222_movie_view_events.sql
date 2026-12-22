create table if not exists public.movie_view_events (
  id uuid primary key default gen_random_uuid(),
  movie_id text not null,
  movie_title text not null,
  viewed_at timestamptz not null default now()
);

create index if not exists movie_view_events_viewed_at_idx
  on public.movie_view_events (viewed_at);
create index if not exists movie_view_events_movie_id_viewed_at_idx
  on public.movie_view_events (movie_id, viewed_at);

alter table public.movie_view_events enable row level security;
revoke all on table public.movie_view_events from PUBLIC, anon, authenticated;
grant all on table public.movie_view_events to service_role;

create or replace function public.movie_view_stats_24h()
returns table(movie_id text, movie_title text, views bigint, last_viewed_at timestamptz)
language sql
security definer
set search_path = ''
as $function$
  select
    event.movie_id,
    event.movie_title,
    count(*)::bigint as views,
    max(event.viewed_at) as last_viewed_at
  from public.movie_view_events as event
  where event.viewed_at >= now() - interval '24 hours'
  group by event.movie_id, event.movie_title
  order by count(*) desc, max(event.viewed_at) desc, event.movie_title asc;
$function$;

revoke all on function public.movie_view_stats_24h() from PUBLIC, anon, authenticated;
grant execute on function public.movie_view_stats_24h() to service_role;
