import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { store, useSnapshot } from '../lib/store';
import { askPerson, colorOf, nameOf, personAnswer, whenText } from '../lib/model';
import type { CalEvent, Member } from '../lib/types';
import { fail, toast } from './toast';
import { native } from '../lib/native';
import { supabase } from '../lib/supabase';
import './invite.css';

// Familientermine anderer bei mir:
//  'ask'  = ich bin eingeladen und habe noch nicht geantwortet: Balken in der Farbe des Erstellers pulsiert, Uhrzeit golden
//  'pale' = ich bin nicht eingeladen (oder habe abgesagt): bleibt blass
//  'no'   = ich habe aktiv abgesagt (FamTO oder Outlook): blass und durchgestrichen
//  null   = normal (eigene Termine, zugesagt, ältere Termine ohne Anfrage, Kinder-Bereich)
type Ev = Pick<CalEvent, 'owner' | 'persons' | 'vis' | 'persons_by' | 'persons_ok'> & { area?: unknown; color?: string };
// Einladung aus Outlook (oder Google), über den Handy-Kalender übernommen:
//  ext_rsvp = Stand im Handy (open = noch nicht geantwortet, yes, no, maybe), ext_rsvp_want = in FamTO gegeben, Handy trägt sie noch ein
type Ext = { ext_id?: string | null; ext_rsvp?: string | null; ext_rsvp_want?: string | null };
const extAnswer = (e: object) => { const x = e as Ext; return x.ext_id ? (x.ext_rsvp_want || x.ext_rsvp || null) : null; };
export function inviteState(e: Ev, me: string | null | undefined, past = false): 'ask' | 'pale' | 'no' | null {
  const ext = extAnswer(e);
  if (me && ext && e.owner === me) return ext === 'open' ? (past ? null : 'ask') : ext === 'no' ? 'no' : null;
  if (!me || e.area || e.color || e.vis !== 'family') return null;
  if (askPerson(e as CalEvent, me)) return past ? 'pale' : 'ask';
  if (e.owner === me) return null;
  if (!e.persons.includes(me)) return 'pale';
  return personAnswer(e as CalEvent, me) === false ? 'no' : null;
}
export const inviteCls = (st: 'ask' | 'pale' | 'no' | null) => (st === 'ask' ? ' pale asking' : st === 'no' ? ' pale declined' : st === 'pale' ? ' pale' : '');
// Offene Einladung: Balken in der Farbe dessen, der mich eingetragen hat
export const askColor = (members: Member[], e: Pick<CalEvent, 'owner' | 'persons_by'>) => colorOf(members, e.persons_by ?? e.owner);

// Zusagen-Fenster: öffnet sich beim Tippen auf eine offene Einladung (App, Widget-Ansicht, Android-Widget), auch Tage nach der Benachrichtigung
let openId: string | null = null;
const subs = new Set<() => void>();
export function askInvite(id: string | null) { openId = id; subs.forEach(f => f()); }
const useOpen = () => useSyncExternalStore(cb => { subs.add(cb); return () => { subs.delete(cb); }; }, () => openId);

export function InviteAsk({ open }: { open?: (id: string) => void } = {}) {
  const snap = useSnapshot();
  const id = useOpen();
  const e = id ? snap.events.find(x => x.id === id) : undefined;
  if (!id) return null;
  const close = () => askInvite(null);
  if (!e) return null; // beim Start aus dem Widget: erscheint, sobald die Termine geladen sind
  // „Alle Details“: Zusagen-Fenster schließen und die normale Termin-Ansicht öffnen
  const details = open ? () => { close(); open(e.id); } : undefined;
  if (extAnswer(e)) return <ExtAsk e={e} close={close} details={details} />;
  const by = nameOf(snap.members, e.persons_by ?? e.owner);
  const mine = snap.me ? personAnswer(e, snap.me) : undefined;
  const answer = (ok: boolean) => { close(); store.personAnswer(e.id, ok).then(() => toast(`${ok ? 'Zugesagt' : 'Abgesagt'}. ${by} bekommt Bescheid.`), fail); };
  return createPortal(
    <div className="inv-ov" onClick={x => { if (x.target === x.currentTarget) close(); }}>
      <div className="inv-card" role="dialog" aria-label="Einladung beantworten">
        <span className="inv-head">Einladung</span>
        <b>{e.title}</b>
        <div>{whenText(e)}{e.place ? ` · ${e.place}` : ''}</div>
        {e.notes.trim() && <div className="inv-notes">{links(e.notes.trim())}</div>}
        {details && <button type="button" className="inv-more" onClick={details}>Alle Details</button>}
        <div className="inv-by">{by} hat dich eingetragen.{mine === true ? ' Du hast zugesagt.' : mine === false ? ' Du hast abgesagt.' : ''}</div>
        <div className="inv-btns">
          <button type="button" className="btn" onClick={() => answer(true)}>Zusagen</button>
          <button type="button" className="btn ghost" onClick={() => answer(false)}>Absagen</button>
        </div>
        <button type="button" className="inv-later" onClick={close}>Später</button>
      </div>
    </div>, document.body);
}

// Einladung aus Outlook beantworten. Am eigenen Android-Handy trägt die App die Antwort sofort in den Handy-Kalender ein,
// Outlook schickt sie von dort an den Absender. Sonst (Board, PC, iPhone) merkt FamTO sie sich, und das Handy trägt sie beim
// nächsten Abgleich ein (spätestens nach 10 Minuten, wenn das Widget sich aktualisiert).
function ExtAsk({ e, close, details }: { e: CalEvent; close: () => void; details?: () => void }) {
  const x = e as CalEvent & Ext & { ext_org?: string | null };
  const from = x.ext_id?.startsWith('w:') ? 'Outlook' : 'deinem Kalender';
  const now = x.ext_rsvp_want || x.ext_rsvp;
  const answer = async (a: 'yes' | 'no') => {
    close();
    const word = a === 'yes' ? 'Zugesagt' : 'Abgesagt';
    const n = native() as (ReturnType<typeof native> & { outlookAnswer?(extId: string, answer: string): string }) | null;
    const r = n?.outlookAnswer && x.ext_id ? n.outlookAnswer(x.ext_id, a) : '';
    if (r === 'perm') { toast('Bitte erlauben, dass FamTO deinen Kalender ändern darf. Dann noch einmal antippen.'); return; }
    if (r === 'none') { toast(`Dein Handy-Kalender nimmt die Antwort nicht an. Bitte diesmal direkt in ${from === 'Outlook' ? 'Outlook' : 'deinem Kalender'} antworten.`); return; }
    try {
      if (supabase) { const { error } = await supabase.from('events').update({ ext_rsvp_want: a }).eq('id', e.id); if (error) throw error; }
      try { native()?.changed?.(); } catch { /* ältere App */ } // Widget gleich neu laden, damit die goldene Uhrzeit verschwindet
      toast(r === 'ok' ? `${word}. Die Antwort geht über den Handy-Kalender an ${from}.` : `${word}. Dein Handy gibt die Antwort an ${from} weiter, sobald es abgleicht.`);
    } catch (err) {
      if (r === 'ok') toast(`${word}. Die Antwort geht über den Handy-Kalender an ${from}.`); else fail(err);
    }
  };
  return createPortal(
    <div className="inv-ov" onClick={y => { if (y.target === y.currentTarget) close(); }}>
      <div className="inv-card" role="dialog" aria-label="Einladung beantworten">
        <span className="inv-head">Einladung aus {from}</span>
        <b>{e.title}</b>
        <div>{whenText(e)}{e.place ? ` · ${e.place}` : ''}</div>
        {x.ext_org && <div className="inv-by">Von {x.ext_org}</div>}
        {e.notes.trim() && <div className="inv-notes">{links(e.notes.trim())}</div>}
        {details && <button type="button" className="inv-more" onClick={details}>Alle Details</button>}
        <div className="inv-by">{now === 'yes' ? 'Du hast zugesagt.' : now === 'no' ? 'Du hast abgesagt.' : now === 'maybe' ? 'Du hast mit Vorbehalt zugesagt.' : 'Du hast noch nicht geantwortet.'}</div>
        <div className="inv-btns">
          <button type="button" className="btn" onClick={() => answer('yes')}>Zusagen</button>
          <button type="button" className="btn ghost" onClick={() => answer('no')}>Absagen</button>
        </div>
        <button type="button" className="inv-later" onClick={close}>Später</button>
      </div>
    </div>, document.body);
}

// Links in der Notiz anklickbar (Teams-Einladung: „Teams-Besprechung öffnen“)
const links = (t: string) => t.split(/(https?:\/\/[^\s<>"]+)/g).map((p, i) =>
  i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" onClick={x => x.stopPropagation()}>{/teams\.(microsoft|live)\.com/.test(p) ? 'Teams-Besprechung öffnen' : p}</a> : p);
