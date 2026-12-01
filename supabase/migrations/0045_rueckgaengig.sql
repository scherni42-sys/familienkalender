/* Rückgängig zu 0045: Absender wieder weg, widget_rsvp wie in 0044 (bitte danach 0044_outlook_zusage.sql noch einmal ausführen) */
alter table public.events drop column if exists ext_org;
