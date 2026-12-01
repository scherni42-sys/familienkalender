/* 0045 Zusagen-Fenster zeigt, von wem eine Outlook-Einladung kommt (Organisator aus dem Handy-Kalender).
   Baut auf 0044 auf. Ohne Zeilenkommentare, damit es sich auch am Handy in den SQL Editor kopieren lässt. */

alter table public.events add column if not exists ext_org text;

create or replace function public.widget_rsvp(p_token uuid, p_states jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w record; todo jsonb;
begin
  select * into w from public.widget_member(p_token);
  if w.member_id is null then raise exception 'Kein persönlicher Code'; end if;
  if jsonb_array_length(coalesce(p_states, '[]')) > 3000 then raise exception 'Zu viele Einträge'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('ext_id', e.ext_id, 'answer', e.ext_rsvp_want)), '[]') into todo
  from events e where e.owner = w.member_id and e.ext_id is not null and e.ext_rsvp_want is not null;

  update events e set ext_rsvp = coalesce(e.ext_rsvp_want, s.rsvp), ext_rsvp_want = null, ext_org = s.org
  from (select distinct on (left(x->>'ext_id', 200)) left(x->>'ext_id', 200) ext,
               case when x->>'rsvp' in ('open', 'yes', 'no', 'maybe') then x->>'rsvp' end rsvp,
               nullif(left(trim(coalesce(x->>'org', '')), 200), '') org
        from jsonb_array_elements(coalesce(p_states, '[]')) x where coalesce(x->>'ext_id', '') <> '') s
  where e.owner = w.member_id and e.ext_id = s.ext
    and (e.ext_rsvp is distinct from coalesce(e.ext_rsvp_want, s.rsvp) or e.ext_rsvp_want is not null or e.ext_org is distinct from s.org);

  update events e set ext_rsvp = null, ext_org = null
  where e.owner = w.member_id and e.ext_id is not null and (e.ext_rsvp is not null or e.ext_org is not null) and e.ext_rsvp_want is null
    and not exists (select 1 from jsonb_array_elements(coalesce(p_states, '[]')) x where left(x->>'ext_id', 200) = e.ext_id);

  update events set ext_rsvp_want = null where owner = w.member_id and ext_rsvp_want is not null;

  return todo;
end $$;
revoke all on function public.widget_rsvp(uuid, jsonb) from public;
grant execute on function public.widget_rsvp(uuid, jsonb) to anon, authenticated;
