create table if not exists islands (
  wallet text primary key,
  name text not null default 'Unnamed Island',
  coins double precision not null default 0,
  owned jsonb not null default '{}',
  prestige integer not null default 0,
  total_earned double precision not null default 0,
  updated_at timestamptz not null default now()
);

alter table islands enable row level security;

-- anyone can view every island (for the Visit tab)
drop policy if exists "Islands are publicly viewable" on islands;
create policy "Islands are publicly viewable"
  on islands for select
  using (true);

-- ---------------------------------------------------------------------------
-- IMPORTANT: writes go ONLY through the save_island() function below, never
-- through a direct insert/update with the anon key. This is what guarantees a
-- player's progress can never be reset or reduced, no matter what a buggy or
-- stale client sends.
--
-- We therefore drop the old permissive insert/update policies and revoke
-- direct write access. Because no write policy remains, RLS blocks all direct
-- writes from the anon key; only the SECURITY DEFINER function can write.
-- ---------------------------------------------------------------------------
drop policy if exists "Anyone can upsert an island" on islands;
drop policy if exists "Anyone can update an island" on islands;
drop policy if exists "Anyone can insert an island" on islands;

revoke insert, update, delete on islands from anon;
revoke insert, update, delete on islands from authenticated;

-- ---------------------------------------------------------------------------
-- Monotonic save. Progress can only ever move FORWARD:
--   * a higher prestige is always accepted (covers rebirth, which resets
--     coins/total_earned to 0 but increments prestige), OR
--   * at the same prestige, the save is accepted only if total_earned has not
--     decreased.
-- A brand new wallet is inserted. A stale/empty/zero state from an old tab can
-- never clobber a better saved state. This makes resets impossible.
-- ---------------------------------------------------------------------------
create or replace function save_island(
  p_wallet       text,
  p_name         text,
  p_coins        double precision,
  p_owned        jsonb,
  p_prestige     integer,
  p_total_earned double precision
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- reject obviously invalid payloads
  if p_wallet is null or length(p_wallet) < 32 then
    return;
  end if;
  if p_coins is null or p_total_earned is null
     or p_coins < 0 or p_total_earned < 0
     or p_coins = 'NaN'::double precision
     or p_total_earned = 'NaN'::double precision
     or p_coins = 'Infinity'::double precision
     or p_total_earned = 'Infinity'::double precision then
    return;
  end if;

  insert into islands (wallet, name, coins, owned, prestige, total_earned, updated_at)
  values (p_wallet, coalesce(p_name, 'Unnamed Island'), p_coins,
          coalesce(p_owned, '{}'::jsonb), coalesce(p_prestige, 0), p_total_earned, now())
  on conflict (wallet) do update
    set name         = excluded.name,
        coins        = excluded.coins,
        owned        = excluded.owned,
        prestige     = excluded.prestige,
        total_earned = excluded.total_earned,
        updated_at   = now()
    where excluded.prestige > islands.prestige
       or (excluded.prestige = islands.prestige
           and excluded.total_earned >= islands.total_earned);
end;
$$;

-- allow clients (anon key) to call the save function; nothing else may write
grant execute on function save_island(
  text, text, double precision, jsonb, integer, double precision
) to anon, authenticated;
