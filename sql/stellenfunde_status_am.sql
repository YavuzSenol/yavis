-- 14.12.2026: wann ein Stellenfund gemerkt/verworfen/uebernommen wurde (Sortierung im Stellenradar)
begin;
alter table public.stellenfunde add column status_am timestamptz;
update public.stellenfunde set status_am = coalesce(geaendert_am, erstellt_am);
create or replace function public.stellenfunde_status_am() returns trigger language plpgsql set search_path = '' as $f$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then new.status_am := now(); end if;
  return new;
end $f$;
create trigger stellenfunde_status_am before insert or update on public.stellenfunde
  for each row execute function public.stellenfunde_status_am();
notify pgrst, 'reload schema';
commit;
