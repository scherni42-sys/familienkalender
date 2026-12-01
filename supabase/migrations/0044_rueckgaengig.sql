/* Rückgängig zu 0044 (Outlook-Zusagen) */
drop function if exists public.widget_rsvp(uuid, jsonb);
alter table public.events drop constraint if exists events_ext_rsvp_want_check;
alter table public.events drop column if exists ext_rsvp_want;
alter table public.events drop column if exists ext_rsvp;
