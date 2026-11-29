// KI-Kontingent für FamTO Pro: vor jeder KI-Anfrage prüfen, danach die Kosten buchen (Datenbank 0046_ki_kontingent.sql).
// Ohne die neue Datenbank laufen die Funktionen wie bisher (nur Pro-Prüfung, keine Buchung).
// deno-lint-ignore-file no-explicit-any
type Sb = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: any; error: any }> };
export type Who = { p_widget?: string; p_display?: string };

const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export function leerText() {
  const m = Number(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', month: 'numeric' }).format(new Date()));
  return `Euer KI-Guthaben für ${MONATE[m - 1]} ist aufgebraucht. Am 1. ${MONATE[m % 12]} ist es wieder voll. Der Admin kann in den Einstellungen unter „KI-Guthaben“ nachkaufen.`;
}

// 'ok' | 'basis' (kein FamTO Pro) | 'leer' (Monatsguthaben aufgebraucht)
export async function gate(sb: Sb, who: Who = {}): Promise<'ok' | 'basis' | 'leer'> {
  const { data, error } = await sb.rpc('ai_gate', who);
  if (!error && (data === 'ok' || data === 'basis' || data === 'leer')) return data;
  const { data: pro } = await sb.rpc('ai_allowed', who);
  return pro === true ? 'ok' : 'basis';
}

// Fertige Antwort für die App, wenn die KI nicht darf; null = weitermachen
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
export async function gateResponse(sb: Sb, who: Who = {}): Promise<Response | null> {
  const g = await gate(sb, who);
  if (g === 'ok') return null;
  const body = g === 'leer' ? { error: leerText(), leer: true } : { error: 'Die KI-Funktionen gibt es in FamTO Pro.', pro: true };
  return new Response(JSON.stringify(body), { status: g === 'leer' ? 429 : 402, headers: { ...cors, 'Content-Type': 'application/json' } });
}

function usageArgs(fn: string, msg: any) {
  const u = msg?.usage ?? {};
  return {
    p_fn: fn, p_model: String(msg?.model ?? ''),
    p_in: u.input_tokens ?? 0, p_out: u.output_tokens ?? 0,
    p_cache_read: u.cache_read_input_tokens ?? 0, p_cache_write: u.cache_creation_input_tokens ?? 0,
    p_searches: u.server_tool_use?.web_search_requests ?? 0
  };
}

// Kosten einer Claude-Antwort buchen (Fehler beim Buchen stören die Antwort nicht)
export async function book(sb: Sb, fn: string, msg: unknown, who: Who = {}) {
  try {
    const { error } = await sb.rpc('ai_book', { ...usageArgs(fn, msg), ...who });
    if (error && !/ai_book/.test(String(error.message))) console.log('ai_book', error.message);
  } catch (e) { console.log('ai_book', e); }
}

// Für Funktionen mit Service-Schlüssel (Rechnungen aus E-Mails): bucht direkt auf die Familie
export async function bookFamily(admin: Sb, fam: string, fn: string, msg: unknown, member: string | null = null) {
  try {
    const { error } = await admin.rpc('ai_book_family', { fam, p_member: member, ...usageArgs(fn, msg) });
    if (error && !/ai_book/.test(String(error.message))) console.log('ai_book_family', error.message);
  } catch (e) { console.log('ai_book_family', e); }
}

// Für Funktionen mit Service-Schlüssel: Guthaben der Familie noch nicht aufgebraucht?
export async function familyOk(admin: Sb, fam: string): Promise<boolean> {
  const { data, error } = await admin.rpc('ai_month_sums', { fam });
  if (error || !data) return true;
  const s = Array.isArray(data) ? data[0] : data;
  return !s || Number(s.used) < Number(s.budget) + Number(s.extra);
}
