/* KI-Kontingent für FamTO Pro: jede Familie hat ein monatliches KI-Guthaben.
   Jede KI-Anfrage (Zaubertaste, Termin vom Text/Foto, Beleg, Einkaufszettel, Websuche, Fahrzeit, Rechnungen aus E-Mails)
   wird mit ihren echten Kosten bei Anthropic gebucht. Gerechnet wird in Mikro-Dollar (1 000 000 = 1 $), damit
   teure und günstige Modelle fair zählen. Die App zeigt nur einen Balken in Prozent.
   Am Monatsersten (deutsche Zeit) ist das Guthaben wieder voll. Nachgekauftes Guthaben gilt für den Monat, in dem es gebucht wurde.
   Nur Block-Kommentare. */

/* Monatsguthaben je Familie: Vorgabe 3 $ (etwa 80 bis 150 KI-Anfragen) */
alter table public.family_plans add column if not exists ai_budget bigint not null default 3000000;

/* Preise je Modell in Dollar pro 1 Million Token (= Mikro-Dollar pro Token) */
create table if not exists public.ai_prices (
  model text primary key,
  input numeric not null, output numeric not null, cache_read numeric not null, cache_write numeric not null
);
alter table public.ai_prices enable row level security;
insert into public.ai_prices (model, input, output, cache_read, cache_write) values
  ('claude-opus-5-5', 4, 20, 0.20, 5),
  ('claude-opus-5', 5, 25, 0.50, 6.25),
  ('claude-opus-4-8', 5, 25, 0.50, 6.25),
  ('claude-sonnet-5-5', 2, 10, 0.10, 2.50),
  ('claude-sonnet-5', 2, 10, 0.20, 2.50),
  ('claude-haiku-5-5', 0.10, 0.50, 0.01, 0.125),
  ('websuche', 10000, 0, 0, 0)  /* eine Websuche kostet 1 Cent (10 $ je 1000), hier als „input“ je Suche */
on conflict (model) do update set input = excluded.input, output = excluded.output, cache_read = excluded.cache_read, cache_write = excluded.cache_write;

/* Jede KI-Anfrage */
create table if not exists public.ai_usage (
  id bigint generated always as identity primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  member_id uuid references public.members(id) on delete set null,
  fn text not null,
  model text not null,
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  searches integer not null default 0,
  cost bigint not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_family_time on public.ai_usage (family_id, created_at);
alter table public.ai_usage enable row level security;
drop policy if exists ai_usage_read on public.ai_usage;
create policy ai_usage_read on public.ai_usage for select using (public.is_admin(family_id));

/* Nachgekauftes Guthaben, gilt für den Monat month (erster Tag des Monats) */
create table if not exists public.ai_topups (
  id bigint generated always as identity primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  month date not null,
  amount bigint not null,
  note text not null default '',
  source text not null default 'manuell',  /* 'manuell' (SQL Editor) oder später 'google' / 'apple' */
  order_id text unique,                    /* Bestellnummer aus dem Store, damit kein Kauf doppelt gebucht wird */
  created_at timestamptz not null default now()
);
alter table public.ai_topups enable row level security;
drop policy if exists ai_topups_read on public.ai_topups;
create policy ai_topups_read on public.ai_topups for select using (public.is_member(family_id));

/* Monatsbeginn in deutscher Zeit */
create or replace function public.ai_month() returns date language sql stable as $$
  select date_trunc('month', now() at time zone 'Europe/Berlin')::date
$$;

/* Welche Familie fragt? Wie ai_allowed: Display-Code, Widget-Code oder Anmeldung */
create or replace function public.ai_family(p_widget uuid default null, p_display uuid default null) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare fam uuid;
begin
  if p_display is not null then
    select family_id into fam from displays where token = p_display;
  elsif p_widget is not null then
    select family_id into fam from widget_tokens where token = p_widget;
  else
    select m.family_id into fam from members m where m.id = public.my_current_member();
  end if;
  return fam;
end $$;

/* Guthaben dieses Monats: Vorgabe, nachgekauft, verbraucht (in Mikro-Dollar) */
create or replace function public.ai_month_sums(fam uuid, out budget bigint, out extra bigint, out used bigint)
language sql stable security definer set search_path = public as $$
  select coalesce((select ai_budget from family_plans where family_id = fam), 3000000),
         coalesce((select sum(amount) from ai_topups where family_id = fam and month = ai_month()), 0)::bigint,
         coalesce((select sum(cost) from ai_usage where family_id = fam
                   and created_at >= (ai_month()::timestamp at time zone 'Europe/Berlin')), 0)::bigint
$$;

/* Für die Edge Functions vor jeder KI-Anfrage: 'ok', 'basis' (kein Pro) oder 'leer' (Guthaben aufgebraucht) */
create or replace function public.ai_gate(p_widget uuid default null, p_display uuid default null) returns text
language plpgsql stable security definer set search_path = public as $$
declare fam uuid := ai_family(p_widget, p_display); s record;
begin
  if fam is null or plan_of(fam) <> 'pro' then return 'basis'; end if;
  select * into s from ai_month_sums(fam);
  return case when s.used >= s.budget + s.extra then 'leer' else 'ok' end;
end $$;

/* Eine Anfrage buchen (Kosten aus den Preisen; unbekanntes Modell wird wie das teuerste Opus gerechnet) */
create or replace function public.ai_book_family(fam uuid, p_member uuid, p_fn text, p_model text,
  p_in integer, p_out integer, p_cache_read integer default 0, p_cache_write integer default 0, p_searches integer default 0) returns void
language plpgsql security definer set search_path = public as $$
declare pr ai_prices; ws numeric := (select input from ai_prices where model = 'websuche'); c numeric;
begin
  if fam is null then return; end if;
  p_in := least(greatest(coalesce(p_in, 0), 0), 2000000); p_out := least(greatest(coalesce(p_out, 0), 0), 200000);
  p_cache_read := least(greatest(coalesce(p_cache_read, 0), 0), 2000000); p_cache_write := least(greatest(coalesce(p_cache_write, 0), 0), 2000000);
  p_searches := least(greatest(coalesce(p_searches, 0), 0), 20);
  select * into pr from ai_prices where model = p_model;
  if pr.model is null then select * into pr from ai_prices where model = 'claude-opus-4-8'; end if;
  c := p_in * pr.input + p_out * pr.output + p_cache_read * pr.cache_read + p_cache_write * pr.cache_write + p_searches * coalesce(ws, 10000);
  insert into ai_usage (family_id, member_id, fn, model, tokens_in, tokens_out, searches, cost)
  values (fam, p_member, left(coalesce(p_fn, ''), 40), left(coalesce(p_model, ''), 60), p_in + p_cache_read + p_cache_write, p_out, p_searches, ceil(c)::bigint);
end $$;

/* Für die Edge Functions mit Anmeldung, Widget- oder Display-Code: bucht auf die eigene Familie */
create or replace function public.ai_book(p_fn text, p_model text, p_in integer, p_out integer,
  p_cache_read integer default 0, p_cache_write integer default 0, p_searches integer default 0,
  p_widget uuid default null, p_display uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare fam uuid := ai_family(p_widget, p_display);
begin
  perform ai_book_family(fam, case when p_widget is null and p_display is null then my_current_member() end,
    p_fn, p_model, p_in, p_out, p_cache_read, p_cache_write, p_searches);
end $$;

/* Für die App: Stand dieses Monats. Admins sehen zusätzlich, wer wie viel verbraucht hat. */
create or replace function public.ai_status(fam uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare s record; per json;
begin
  if not is_member(fam) then raise exception 'Kein Zugriff'; end if;
  select * into s from ai_month_sums(fam);
  if is_admin(fam) then
    select coalesce(json_agg(json_build_object('name', x.name, 'used', x.used) order by x.used desc), '[]'::json) into per from (
      select coalesce(m.name, 'Widget und Display') as name, sum(u.cost)::bigint as used
      from ai_usage u left join members m on m.id = u.member_id
      where u.family_id = fam and u.created_at >= (ai_month()::timestamp at time zone 'Europe/Berlin')
      group by 1) x;
  end if;
  return json_build_object('plan', plan_of(fam), 'month', to_char(ai_month(), 'YYYY-MM'),
    'budget', s.budget, 'extra', s.extra, 'used', s.used, 'left', greatest(s.budget + s.extra - s.used, 0), 'members', per);
end $$;

/* Für dich im SQL Editor: Guthaben nachbuchen, z. B. select public.ai_nachbuchen('Schernikau', 3, 'Paket bezahlt per Überweisung');
   Betrag in Dollar KI-Kosten. Gilt für den laufenden Monat. Nur im SQL Editor aufrufbar, nicht aus der App. */
create or replace function public.ai_nachbuchen(familie text, dollar numeric, notiz text default '') returns text
language plpgsql security definer set search_path = public as $$
declare fam uuid; n integer;
begin
  select count(*) into n from families where name ilike '%' || familie || '%';
  if n <> 1 then raise exception 'Familie „%“ nicht eindeutig gefunden (% Treffer)', familie, n; end if;
  select id into fam from families where name ilike '%' || familie || '%';
  insert into ai_topups (family_id, month, amount, note) values (fam, ai_month(), round(dollar * 1000000), notiz);
  return (select name from families where id = fam) || ': ' || dollar || ' $ für ' || to_char(ai_month(), 'MM/YYYY') || ' nachgebucht';
end $$;

revoke all on function public.ai_family(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ai_month_sums(uuid) from public, anon, authenticated;
revoke all on function public.ai_book_family(uuid, uuid, text, text, integer, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.ai_nachbuchen(text, numeric, text) from public, anon, authenticated;
grant execute on function public.ai_book_family(uuid, uuid, text, text, integer, integer, integer, integer, integer) to service_role;
grant execute on function public.ai_month_sums(uuid) to service_role;
grant execute on function public.ai_gate(uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.ai_book(text, text, integer, integer, integer, integer, integer, uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.ai_status(uuid) to authenticated;

select f.name, p.plan, p.ai_budget / 1000000.0 as guthaben_dollar from public.family_plans p join public.families f on f.id = p.family_id where p.plan = 'pro';
