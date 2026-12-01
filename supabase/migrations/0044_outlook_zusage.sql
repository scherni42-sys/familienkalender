/* 0044 Einladungen aus Outlook (über den Handy-Kalender übernommen): golden, bis man geantwortet hat, und aus FamTO beantworten.
   ext_rsvp      = Stand im Handy-Kalender: open (noch keine Antwort), yes, no, maybe; leer bei eigenen Terminen
   ext_rsvp_want = in FamTO gegebene Antwort, die das Handy beim nächsten Abgleich in seinen Kalender einträgt
   Ohne Zeilenkommentare, damit es sich auch am Handy in den SQL Editor kopieren lässt. */

alter table public.events add column if not exists ext_rsvp text;
alter table public.events add column if not exists ext_rsvp_want text;
alter table public.events drop constraint if exists events_ext_rsvp_want_check;
alter table public.events add constraint events_ext_rsvp_want_check check (ext_rsvp_want in ('yes', 'no', 'maybe'));

/* Das Handy meldet den Antwortstatus seiner Einladungen (p_states = [{ext_id, rsvp}]) und
   bekommt die in FamTO gegebenen Antworten zurück, um sie in seinen Kalender einzutragen. */
create or replace function public.widget_rsvp(p_token uuid, p_states jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w record; todo jsonb;
begin
  select * into w from public.widget_member(p_token);
  if w.member_id is null then raise exception 'Kein persönlicher Code'; end if;
  if jsonb_array_length(coalesce(p_states, '[]')) > 3000 then raise exception 'Zu viele Einträge'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('ext_id', e.ext_id, 'answer', e.ext_rsvp_want)), '[]') into todo
  from events e where e.owner = w.member_id and e.ext_id is not null and e.ext_rsvp_want is not null;

  update events e set ext_rsvp = coalesce(e.ext_rsvp_want, s.rsvp), ext_rsvp_want = null
  from (select distinct on (left(x->>'ext_id', 200)) left(x->>'ext_id', 200) ext,
               case when x->>'rsvp' in ('open', 'yes', 'no', 'maybe') then x->>'rsvp' end rsvp
        from jsonb_array_elements(coalesce(p_states, '[]')) x where coalesce(x->>'ext_id', '') <> '') s
  where e.owner = w.member_id and e.ext_id = s.ext
    and (e.ext_rsvp is distinct from coalesce(e.ext_rsvp_want, s.rsvp) or e.ext_rsvp_want is not null);

  update events e set ext_rsvp = null
  where e.owner = w.member_id and e.ext_id is not null and e.ext_rsvp is not null and e.ext_rsvp_want is null
    and not exists (select 1 from jsonb_array_elements(coalesce(p_states, '[]')) x where left(x->>'ext_id', 200) = e.ext_id);

  update events set ext_rsvp_want = null where owner = w.member_id and ext_rsvp_want is not null;

  return todo;
end $$;
revoke all on function public.widget_rsvp(uuid, jsonb) from public;
grant execute on function public.widget_rsvp(uuid, jsonb) to anon, authenticated;
