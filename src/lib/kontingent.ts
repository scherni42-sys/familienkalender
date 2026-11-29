// KI-Guthaben für FamTO Pro: Stand des Monats (Datenbankfunktion ai_status) und die Meldung, wenn es aufgebraucht ist.
import { supabase } from './supabase';

export type AiStatus = { plan: string; month: string; budget: number; extra: number; used: number; left: number; members: { name: string; used: number }[] | null };

export async function aiStatus(fam: string): Promise<AiStatus | null> {
  if (!supabase) return { plan: 'pro', month: new Date().toISOString().slice(0, 7), budget: 3000000, extra: 0, used: 1080000, left: 1920000, members: [{ name: 'Beispiel', used: 1080000 }] };
  const { data, error } = await supabase.rpc('ai_status', { fam });
  return error || !data ? null : data as AiStatus;
}

// Antwort einer Edge Function mit Status 429 und leer: true → Text für die App; sonst null
export async function leerText(err: unknown): Promise<string | null> {
  const res = (err as { context?: Response } | null)?.context;
  if (res?.status !== 429 || typeof res.clone !== 'function') return null;
  try { const b = await res.clone().json(); return b?.leer ? String(b.error) : null; } catch { return null; }
}
