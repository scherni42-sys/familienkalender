import { useEffect, useState } from 'react';
import { store } from '../lib/store';
import { supabase } from '../lib/supabase';

// Zahl neu gefundener Rechnungen am €-Knopf (wie die Zahl am B für Geburtstage):
// Rechnungen aus den Postfächern (Eingang), die seit dem letzten Öffnen des Kassenbuchs dazugekommen sind.
// Der Zeitpunkt des letzten Öffnens liegt je Familie und Mitglied auf diesem Gerät.
const key = () => { const s = store.get(); return `fk-cash-seen:${s.family?.id ?? ''}:${s.me ?? ''}`; };
const lastSeen = () => { try { return localStorage.getItem(key()); } catch { return null; } };
const mark = () => { try { localStorage.setItem(key(), new Date().toISOString()); } catch { /* ohne Speicher zählt alles im Eingang */ } };

async function countNew(): Promise<number> {
  const s = store.get();
  if (store.demo || !supabase || !s.family || !s.me) return 0;
  let q = supabase.from('receipts').select('id', { count: 'exact', head: true }).eq('family_id', s.family.id).eq('owner', s.me).eq('inbox', true);
  const since = lastSeen();
  if (since) q = q.gt('created_at', since);
  const r = await q;
  return r.error ? 0 : r.count ?? 0;
}

// open: Kassenbuch ist gerade offen. Beim Öffnen geht der Zähler auf 0, beim Schließen wird der Zeitpunkt noch einmal gesetzt.
// Die Zahl kommt als data-new an den €-Knopf, die CSS zeigt sie als orangen Kreis oben rechts.
export function useNewInvoices(open: boolean, off: boolean, fam?: string) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (off) { setN(0); return; }
    if (open) { mark(); setN(0); return mark; }
    let live = true;
    const load = () => { void countNew().then(c => { if (live) setN(c); }).catch(() => { /* kein Netz: alte Zahl bleibt */ }); };
    load();
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    const t = window.setInterval(load, 5 * 60000);
    return () => { live = false; document.removeEventListener('visibilitychange', onShow); window.clearInterval(t); };
  }, [open, off, fam]);
  // Nach jedem Zeichnen: der Knopf kann neu entstanden sein (Wechsel zwischen Heute, Kalender, Board …)
  useEffect(() => {
    const b = document.querySelector<HTMLButtonElement>('button.cash.fab');
    if (!b) return;
    if (n > 0) { b.dataset.new = n > 99 ? '99+' : String(n); b.setAttribute('aria-label', `Kassenbuch, ${n} neue Rechnung${n > 1 ? 'en' : ''}`); }
    else { delete b.dataset.new; b.setAttribute('aria-label', 'Kassenbuch'); }
  });
  return n;
}
