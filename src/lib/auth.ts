import { supabase, usernameToEmail } from './supabase';

/**
 * Innlogging via Supabase Auth. Brukernavnet (`<brukernavn>`) oversettes til en intern
 * e-post (`<brukernavn>@belast.app`) — brukeren ser aldri e-postadressen. Økten lagres
 * av Supabase (localStorage) og overlever lukking av appen.
 */

export async function login(username: string, password: string): Promise<boolean> {
  const { error } = await supabase.auth.signInWithPassword({
    email: usernameToEmail(username),
    password
  });
  return !error;
}

export async function logout(): Promise<void> {
  await supabase.auth.signOut();
}

export async function isLoggedIn(): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  return !!data.session;
}

/** Hent bruker-id fra lokal lagret sesjon (uten nettverkskall — fungerer offline). */
export async function getCachedUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
}

/** Hent innlogget bruker-id (faller tilbake til lokal sesjon ved offline/nettverksfeil). */
export async function getUserId(): Promise<string | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return getCachedUserId();
  }
  try {
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user?.id) return data.user.id;
  } catch {
    // Nettverksfeil — fall tilbake til lokal sesjon
  }
  return getCachedUserId();
}

/**
 * Visningsnavn for spilleren — hentes fra Supabase user_metadata
 * (feltet `player_name`, kan settes i Dashboard → Auth → bruker eller i Innstillinger).
 * Returnerer tom streng hvis ikke satt.
 */
export async function getPlayerName(): Promise<string> {
  try {
    const { data } = await supabase.auth.getSession();
    const sessionMeta = data.session?.user?.user_metadata as Record<string, unknown> | undefined;
    const sessionName = sessionMeta?.player_name;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return typeof sessionName === 'string' ? sessionName : '';
    }
    const userRes = await supabase.auth.getUser();
    const meta = (userRes.data.user?.user_metadata ?? sessionMeta) as Record<string, unknown> | undefined;
    const name = meta?.player_name;
    return typeof name === 'string' ? name : '';
  } catch {
    return '';
  }
}

/** Oppdater visningsnavn (`user_metadata.player_name`) direkte i Supabase Auth. */
export async function updatePlayerName(name: string): Promise<void> {
  const trimmed = name.trim();
  const { error } = await supabase.auth.updateUser({
    data: { player_name: trimmed }
  });
  if (error) throw new Error(error.message);
}

/** Endre passord for innlogget konto direkte i Supabase Auth. */
export async function updatePassword(password: string): Promise<void> {
  if (password.length < 8) {
    throw new Error('Passordet må være minst 8 tegn.');
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw new Error(error.message);
}

/** Abonner på endringer i innloggingsstatus (login/logout/session refresh). */
export function onAuthChange(callback: (loggedIn: boolean) => void): () => void {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(!!session);
  });
  return () => data.subscription.unsubscribe();
}
