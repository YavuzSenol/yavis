-- Auftragsdaten je Projekt und Ausgangsrechnungen (Version 373). Keine personenbezogenen Daten.
create table if not exists public.auftraege (
  id uuid primary key default gen_random_uuid(),
  stelle_id text not null unique references public.stellen(id),
  rechnung_firma text, rechnung_strasse text, rechnung_plz_ort text,
  rechnung_anrede text default 'Sehr geehrte Damen und Herren,',
  leistung text,
  zahlweise text not null default 'raten' check (zahlweise in ('raten','einmal')),
  zielgehalt numeric(12,2), tatsaechliches_gehalt numeric(12,2),
  honorar_prozent numeric(5,2), mindesthonorar numeric(12,2), anzahlung numeric(12,2),
  zahlungsziel_tage int not null default 30,
  garantie_monate int,
  vertrag_datum date,
  erstellt_am timestamptz not null default now(), geaendert_am timestamptz not null default now()
);
create table if not exists public.rechnungen (
  id uuid primary key default gen_random_uuid(),
  nummer text not null unique,
  lfd int not null unique,
  auftrag_id uuid references public.auftraege(id),
  rate text not null,
  storno_zu uuid unique references public.rechnungen(id),
  datum date not null, leistungsdatum date not null, faellig date not null,
  daten jsonb not null,
  netto numeric(12,2) not null, ust numeric(12,2) not null, brutto numeric(12,2) not null,
  pdf_pfad text,
  bezahlt_am date,
  erstellt_am timestamptz not null default now()
);
alter table public.auftraege enable row level security;
alter table public.rechnungen enable row level security;
drop policy if exists app_access on public.auftraege;
create policy app_access on public.auftraege for all to authenticated using (true) with check (true);
drop policy if exists re_lesen on public.rechnungen;
drop policy if exists re_neu on public.rechnungen;
drop policy if exists re_aendern on public.rechnungen;
create policy re_lesen on public.rechnungen for select to authenticated using (true);
create policy re_neu on public.rechnungen for insert to authenticated with check (true);
create policy re_aendern on public.rechnungen for update to authenticated using (true) with check (true);

-- Festgeschrieben: nie loeschen; aendern nur Zahlungseingang und (einmalig) PDF-Pfad
create or replace function public.rechnung_schutz() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Rechnungen werden nicht geloescht, nur storniert.'; end if;
  if (to_jsonb(new) - 'bezahlt_am' - 'pdf_pfad') is distinct from (to_jsonb(old) - 'bezahlt_am' - 'pdf_pfad')
     or (old.pdf_pfad is not null and new.pdf_pfad is distinct from old.pdf_pfad)
  then raise exception 'Eine angelegte Rechnung kann nicht geaendert werden.'; end if;
  return new;
end $$;
drop trigger if exists rechnung_schutz on public.rechnungen;
create trigger rechnung_schutz before update or delete on public.rechnungen for each row execute function public.rechnung_schutz();

-- Vergibt die naechste Nummer lueckenlos und legt die Rechnung an
create or replace function public.rechnung_anlegen(p jsonb) returns public.rechnungen
language plpgsql security invoker set search_path = '' as $$
declare n int; r public.rechnungen;
begin
  perform pg_advisory_xact_lock(884422);
  if p->>'storno_zu' is null and p->>'auftrag_id' is not null and exists (
       select 1 from public.rechnungen a where a.auftrag_id = (p->>'auftrag_id')::uuid and a.rate = p->>'rate'
         and a.storno_zu is null and not exists (select 1 from public.rechnungen s where s.storno_zu = a.id))
  then raise exception 'Diese Rate ist schon berechnet.'; end if;
  select coalesce(max(lfd), 0) + 1 into n from public.rechnungen;
  insert into public.rechnungen (nummer, lfd, auftrag_id, rate, storno_zu, datum, leistungsdatum, faellig, daten, netto, ust, brutto)
  values (to_char((p->>'datum')::date, 'YYYY') || '-' || n, n, (p->>'auftrag_id')::uuid, p->>'rate', (p->>'storno_zu')::uuid,
          (p->>'datum')::date, (p->>'leistungsdatum')::date, (p->>'faellig')::date, p->'daten',
          (p->>'netto')::numeric, (p->>'ust')::numeric, (p->>'brutto')::numeric)
  returning * into r;
  return r;
end $$;

-- Abgelegte Rechnungs-PDFs koennen nicht ueberschrieben oder geloescht werden
drop policy if exists re_pdf_kein_loeschen on storage.objects;
create policy re_pdf_kein_loeschen on storage.objects as restrictive for delete to authenticated using (bucket_id <> 'dokumente' or name not like 'rechnungen/%');
drop policy if exists re_pdf_kein_aendern on storage.objects;
create policy re_pdf_kein_aendern on storage.objects as restrictive for update to authenticated using (bucket_id <> 'dokumente' or name not like 'rechnungen/%');

alter table public.auftraege add column if not exists gesucht text, add column if not exists rate2_wann text, add column if not exists profil_fehlt boolean not null default true;
