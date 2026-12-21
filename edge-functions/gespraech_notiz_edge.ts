// Y.A.V.I.S. — Edge Function: Gesprächsnotiz aus diktiertem Text (Slug "gespraech-notiz")
// Deployment: via Management-API (multipart), wie suchprofil / cv-auslesen. Umgebungsvariable: ANTHROPIC_API_KEY.
// Eingabe:  { text, person:{typ,name,arbeitgeber,position_original,werte:{...}}, zusatzfelder:[{id,label,type}],
//             wiedervorlagen:[{id,betreff,faelligkeitsdatum}], heute:"YYYY-MM-DD", wochentag:"Dienstag" }
// Ausgabe:  { ok:true, notiz, felder:[{feld,wert}], zusatzfelder:[{id,wert}], neue_wiedervorlagen:[{betreff,datum,beschreibung}],
//             erledigte_wiedervorlagen:[{id,grund}] }
// Es wird NICHTS geschrieben. Die App zeigt eine Vorschau, geschrieben wird erst nach Klick auf "Übernehmen".

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const J = { ...CORS, "Content-Type": "application/json" };
const FELDER = ["gehalt_aktuell", "gehalt_erwartet", "kuendigungsfrist", "wunschregion", "wechselmotivation", "positionswunsch", "umzugsbereitschaft", "arbeitgeber", "position_original"];

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  // Nur angemeldete Nutzer: der oeffentliche Schluessel aus der App reicht NICHT (verify_jwt laesst ihn durch).
  const wer = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
    headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, Authorization: req.headers.get("Authorization") || "" },
  });
  if (!wer.ok) return new Response(JSON.stringify({ ok: false, error: "Bitte neu anmelden." }), { status: 401, headers: { ...CORS, "Content-Type": "application/json" } });
  try {
    const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!anthropicKey) return new Response(JSON.stringify({ ok: false, error: "ANTHROPIC_API_KEY nicht gesetzt." }), { status: 500, headers: J });
    const b = await req.json();
    const text = String(b.text || "").trim();
    if (text.length < 10) return new Response(JSON.stringify({ ok: false, error: "Der Text ist zu kurz." }), { status: 400, headers: J });
    const p = b.person || {};
    const zf = Array.isArray(b.zusatzfelder) ? b.zusatzfelder : [];
    const wv = Array.isArray(b.wiedervorlagen) ? b.wiedervorlagen : [];
    const werte = Object.entries(p.werte || {}).filter(([, v]) => v != null && v !== "").map(([k, v]) => `${k}: ${v}`).join("\n") || "(noch nichts eingetragen)";

    const prompt = `Du hilfst einem Personalberater für Technische Gebäudeausrüstung (TGA) und Bau. Er hat nach einem Telefonat folgenden Text diktiert. Du machst daraus einen VORSCHLAG. Es wird nichts automatisch gespeichert, er prüft alles.

HEUTE: ${b.heute || ""} (${b.wochentag || ""})
PERSON: ${p.name || "?"} (${p.typ || "Kandidat"}), aktueller Arbeitgeber: ${p.arbeitgeber || "?"}, aktuelle Position: ${p.position_original || "?"}
BEREITS EINGETRAGEN:
${werte}

OFFENE WIEDERVORLAGEN DIESER PERSON:
${wv.length ? wv.map((w: any) => `- id=${w.id} | ${w.betreff} | fällig ${w.faelligkeitsdatum || "ohne Datum"}`).join("\n") : "(keine)"}

EIGENE ZUSATZFELDER:
${zf.length ? zf.map((f: any) => `- id=${f.id} | ${f.label} (${f.type})`).join("\n") : "(keine)"}

DIKTAT:
"""
${text.slice(0, 6000)}
"""

Aufgabe, als JSON:
1. notiz: saubere Gesprächsnotiz in ganzen Sätzen, Reihenfolge wie besprochen, höchstens 12 Zeilen. Nichts erfinden, nur was im Diktat steht. Hier (und nur hier) dürfen auch Gesundheits- oder Familienangaben stehen, weil die Notiz intern bleibt.
2. felder: nur Werte, die im Diktat eindeutig genannt wurden. Erlaubte Feldnamen: ${FELDER.join(", ")}.
   gehalt_aktuell und gehalt_erwartet als Jahresbrutto in Euro, nur Zahl und Währung (z. B. "95.000 €"). Hat jemand nur die Spanne genannt, die Spanne ("90.000 bis 100.000 €").
   kuendigungsfrist z. B. "3 Monate zum Quartalsende". wunschregion, wechselmotivation, positionswunsch, umzugsbereitschaft kurz in Stichworten. umzugsbereitschaft NUR, wenn ausdrücklich von Umzug oder Wohnortwechsel die Rede ist (Reisebereitschaft ist etwas anderes und gehört in die Notiz).
   JOBWECHSEL: sagt er, die Person hat den Arbeitgeber gewechselt (neue Firma), dann arbeitgeber (neue Firma) und position_original (neue Position) setzen. Die alte Firma behandelt die App selbst, nicht als eigenes Feld ausgeben.
   NIE Gesundheitsdaten, Krankheiten, Schwangerschaft, Familienstand, Religion oder Ähnliches in felder oder zusatzfelder.
3. zusatzfelder: nur wenn ein eigenes Zusatzfeld eindeutig passt (id exakt übernehmen).
4. neue_wiedervorlagen: alles, was er nachfassen, zusenden, anrufen oder abwarten will. betreff kurz und konkret ("Rückruf wegen Gehaltsvorstellung"), datum als YYYY-MM-DD (aus "nächste Woche", "in zwei Wochen", "nach dem Urlaub" ableiten, rechne ab HEUTE; "nächste Woche" = Montag der nächsten Woche; bei Urlaub ohne Datum eine Wiedervorlage ohne Datum: datum leer lassen), beschreibung: ein Satz Kontext.
5. erledigte_wiedervorlagen: offene Wiedervorlagen aus der Liste oben, die durch dieses Telefonat erledigt sind (id exakt übernehmen), mit kurzem grund.

Regeln: Keine Gedankenstriche (– oder —) in deinen Texten, Doppelpunkt oder Komma nehmen. Das Wort "vermitteln" nie benutzen. Fehlt etwas im Diktat, lass es weg, statt zu raten.

Antworte NUR mit diesem JSON:
{"notiz":"…","felder":[{"feld":"…","wert":"…"}],"zusatzfelder":[{"id":"…","wert":"…"}],"neue_wiedervorlagen":[{"betreff":"…","datum":"YYYY-MM-DD oder leer","beschreibung":"…"}],"erledigte_wiedervorlagen":[{"id":"…","grund":"…"}]}`;

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 2000, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }] }),
    });
    if (!res.ok) throw new Error(`Claude API Fehler ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const raw: string = data.content?.[0]?.text ?? "";
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Kein gültiges JSON geliefert: " + raw.slice(0, 200));
    const o = JSON.parse(m[0]);
    const strip = (s: unknown) => String(s ?? "").replace(/\s*[–—]\s*/g, ", ").trim();
    const wvIds = new Set(wv.map((w: any) => String(w.id)));
    const zfIds = new Set(zf.map((f: any) => String(f.id)));
    return new Response(JSON.stringify({
      ok: true,
      notiz: strip(o.notiz).slice(0, 4000),
      felder: (Array.isArray(o.felder) ? o.felder : []).filter((f: any) => FELDER.includes(f?.feld) && String(f?.wert ?? "").trim()).map((f: any) => ({ feld: f.feld, wert: strip(f.wert).slice(0, 300) })),
      zusatzfelder: (Array.isArray(o.zusatzfelder) ? o.zusatzfelder : []).filter((f: any) => zfIds.has(String(f?.id)) && String(f?.wert ?? "").trim()).map((f: any) => ({ id: String(f.id), wert: strip(f.wert).slice(0, 300) })),
      neue_wiedervorlagen: (Array.isArray(o.neue_wiedervorlagen) ? o.neue_wiedervorlagen : []).filter((w: any) => String(w?.betreff ?? "").trim()).slice(0, 8).map((w: any) => ({ betreff: strip(w.betreff).slice(0, 200), datum: /^\d{4}-\d{2}-\d{2}$/.test(String(w.datum || "")) ? w.datum : "", beschreibung: strip(w.beschreibung).slice(0, 500) })),
      erledigte_wiedervorlagen: (Array.isArray(o.erledigte_wiedervorlagen) ? o.erledigte_wiedervorlagen : []).filter((w: any) => wvIds.has(String(w?.id))).map((w: any) => ({ id: String(w.id), grund: strip(w.grund).slice(0, 200) })),
      usage: data.usage || null,
    }), { headers: J });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String((e as Error).message || e) }), { status: 500, headers: J });
  }
});
