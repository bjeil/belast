import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Supabase-klient. Anon-nøkkelen er offentlig BY DESIGN — sikkerheten ligger i
 * Row Level Security (RLS), som kun slipper inn autentiserte brukere med egne rader.
 */

const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://afhwprvvkmsdqhlhppkj.supabase.co';
const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_FSiz0YPwRVRQdqhQkfrsMw_ET6lO6u1';

export const supabase: SupabaseClient<any, 'belast', 'belast'> = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  db: {
    // Alle tabeller/funksjoner for appen ligger i eget skjema (ikke public),
    // slik at flere apper kan dele samme Supabase-prosjekt. Public beholdes som backup.
    schema: 'belast'
  },
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    storage: typeof window !== 'undefined' ? window.localStorage : undefined
  }
});

/** Konverterer brukernavn til intern e-postadresse brukt i Supabase Auth (vises aldri i UI). */
export function usernameToEmail(username: string): string {
  return `${username.trim().toLowerCase()}@belast.app`;
}
