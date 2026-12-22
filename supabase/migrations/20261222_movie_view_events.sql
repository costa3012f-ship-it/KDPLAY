create table if not exists public.movie_view_events (
  id bigint generated always as identity primary key,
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
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  delete from public.movie_view_events
  where viewed_at < now() - interval '24 hours';

  select jsonb_build_object(
    'totalViews', coalesce(sum(stats.views), 0),
    'movies', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'movieId', stats.movie_id,
          'title', stats.movie_title,
          'views', stats.views
        )
        order by stats.views desc, stats.movie_title
      ),
      '[]'::jsonb
    )
  )
  into result
  from (
    select movie_id, max(movie_title) as movie_title, count(*)::integer as views
    from public.movie_view_events
    where viewed_at >= now() - interval '24 hours'
    group by movie_id
  ) as stats;

  return result;
end;
$function$;

revoke all on function public.movie_view_stats_24h() from PUBLIC, anon, authenticated;
grant execute on function public.movie_view_stats_24h() to service_role;
