-- Run in Supabase SQL Editor to enable or update shared album and track ratings.
begin;

create table if not exists public.pharmacy_ratings (
  id uuid primary key default gen_random_uuid(),
  album_id text not null check (album_id in ('pharmacy-1', 'pharmacy-2', 'pharmacy-3')),
  voter_id uuid not null,
  edit_secret text not null check (char_length(edit_secret) >= 64),
  nickname text not null check (char_length(trim(nickname)) between 1 and 32),
  album_scores jsonb not null check (jsonb_typeof(album_scores) = 'object'),
  track_scores jsonb not null check (jsonb_typeof(track_scores) = 'object'),
  top_tracks text[] not null check (cardinality(top_tracks) in (0, 5)),
  best_track text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (album_id, voter_id)
);

-- Existing installations can apply this file again; reviews remain intact.
alter table public.pharmacy_ratings drop constraint if exists pharmacy_ratings_top_tracks_check;
alter table public.pharmacy_ratings add constraint pharmacy_ratings_top_tracks_check
  check (cardinality(top_tracks) in (0, 5));

create or replace function public.validate_pharmacy_rating()
returns trigger
language plpgsql
as $$
declare
  album_prefix text;
  track_count integer;
  track_id text;
  valid_track_ids text[];
  score_key text;
  score_value jsonb;
  track_value jsonb;
  part_value jsonb;
  track_only boolean;
  required_album_scores constant text[] := array['overall', 'visual', 'titles'];
  required_track_scores constant text[] := array['text', 'meaning', 'beat', 'mix', 'sound'];
  allowed_track_scores constant text[] := array['text', 'meaning', 'beat', 'mix', 'sound', 'parts'];
begin
  album_prefix := case new.album_id
    when 'pharmacy-1' then 'p1-'
    when 'pharmacy-2' then 'p2-'
    when 'pharmacy-3' then 'p3-'
  end;
  track_count := case new.album_id
    when 'pharmacy-1' then 20
    when 'pharmacy-2' then 30
    when 'pharmacy-3' then 25
  end;
  valid_track_ids := array(
    select album_prefix || lpad(number::text, 2, '0')
    from generate_series(1, track_count) as number
  );

  if jsonb_typeof(new.album_scores) <> 'object' or jsonb_typeof(new.track_scores) <> 'object' then
    raise exception 'Scores must be objects';
  end if;
  track_only := new.album_scores = '{}'::jsonb;
  if not track_only and not (new.album_scores ?& required_album_scores) then
    raise exception 'All album score criteria are required';
  end if;
  for score_key, score_value in select key, value from jsonb_each(new.album_scores) loop
    if not (score_key = any(required_album_scores)) or jsonb_typeof(score_value) <> 'number'
       or (score_value #>> '{}')::numeric not between 0 and 10 then
      raise exception 'Invalid album score';
    end if;
  end loop;

  if new.track_scores = '{}'::jsonb then
    raise exception 'At least one track score is required';
  end if;
  if not track_only and (select count(*) from jsonb_object_keys(new.track_scores)) <> track_count then
    raise exception 'Scores are required for every album track';
  end if;
  for track_id, track_value in select key, value from jsonb_each(new.track_scores) loop
    if not (track_id = any(valid_track_ids)) then
      raise exception 'Track must belong to the selected album';
    end if;
    if jsonb_typeof(track_value) <> 'object' or not (track_value ?& required_track_scores) then
      raise exception 'All track score criteria are required for %', track_id;
    end if;
    for score_key, score_value in select key, value from jsonb_each(track_value) loop
      if not (score_key = any(allowed_track_scores)) then
        raise exception 'Invalid track score criterion';
      elsif score_key = 'parts' then
        if jsonb_typeof(score_value) <> 'array' or jsonb_array_length(score_value) > 8 then
          raise exception 'Invalid performer scores';
        end if;
        for part_value in select value from jsonb_array_elements(score_value) loop
          if jsonb_typeof(part_value) <> 'number' or (part_value #>> '{}')::numeric not between 0 and 10 then
            raise exception 'Performer scores must be between 0 and 10';
          end if;
        end loop;
      elsif jsonb_typeof(score_value) <> 'number' or (score_value #>> '{}')::numeric not between 0 and 10 then
        raise exception 'Track scores must be between 0 and 10';
      end if;
    end loop;
  end loop;

  if track_only then
    if cardinality(new.top_tracks) <> 0 or new.best_track <> '' then
      raise exception 'Track-only ratings cannot include album selections';
    end if;
  else
    if cardinality(new.top_tracks) <> 5
       or array_position(new.top_tracks, null) is not null
       or (select count(distinct item) from unnest(new.top_tracks) as item) <> 5
       or not (new.top_tracks <@ valid_track_ids) then
      raise exception 'Choose five different tracks from this album for the top five';
    end if;
    if not (new.best_track = any(valid_track_ids)) then
      raise exception 'The main track must belong to the selected album';
    end if;
  end if;

  new.nickname := trim(new.nickname);
  return new;
end;
$$;

drop trigger if exists pharmacy_ratings_validate on public.pharmacy_ratings;
create trigger pharmacy_ratings_validate
  before insert or update on public.pharmacy_ratings
  for each row execute function public.validate_pharmacy_rating();

create or replace function public.touch_pharmacy_rating_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists pharmacy_ratings_updated_at on public.pharmacy_ratings;
create trigger pharmacy_ratings_updated_at
  before update on public.pharmacy_ratings
  for each row execute function public.touch_pharmacy_rating_updated_at();

alter table public.pharmacy_ratings enable row level security;
revoke all on public.pharmacy_ratings from anon;
grant select (album_id, voter_id, nickname, album_scores, track_scores, top_tracks, best_track, created_at, updated_at)
  on public.pharmacy_ratings to anon;

drop policy if exists "Public can read Pharmacy ratings" on public.pharmacy_ratings;
create policy "Public can read Pharmacy ratings"
  on public.pharmacy_ratings for select to anon using (true);

drop policy if exists "Public can submit Pharmacy ratings" on public.pharmacy_ratings;
drop policy if exists "Public can update Pharmacy ratings" on public.pharmacy_ratings;

create or replace function public.submit_pharmacy_rating(p_rating jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  request_secret text := coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info', '');
  track_only boolean := p_rating -> 'album_scores' = '{}'::jsonb;
begin
  if request_secret = '' or request_secret is distinct from (p_rating ->> 'edit_secret') then
    raise exception 'Invalid rating edit key';
  end if;

  insert into public.pharmacy_ratings as stored (
    album_id, voter_id, edit_secret, nickname, album_scores, track_scores, top_tracks, best_track
  ) values (
    p_rating ->> 'album_id',
    (p_rating ->> 'voter_id')::uuid,
    p_rating ->> 'edit_secret',
    p_rating ->> 'nickname',
    p_rating -> 'album_scores',
    p_rating -> 'track_scores',
    array(select jsonb_array_elements_text(p_rating -> 'top_tracks')),
    p_rating ->> 'best_track'
  )
  on conflict (album_id, voter_id) do update set
    edit_secret = excluded.edit_secret,
    nickname = excluded.nickname,
    album_scores = case when track_only then stored.album_scores else excluded.album_scores end,
    track_scores = case when track_only then stored.track_scores || excluded.track_scores else excluded.track_scores end,
    top_tracks = case when track_only then stored.top_tracks else excluded.top_tracks end,
    best_track = case when track_only then stored.best_track else excluded.best_track end
  where stored.edit_secret = request_secret;

  if not found then
    raise exception 'Rating cannot be edited with this key';
  end if;
end;
$$;

revoke all on function public.submit_pharmacy_rating(jsonb) from public;
grant execute on function public.submit_pharmacy_rating(jsonb) to anon;

commit;
