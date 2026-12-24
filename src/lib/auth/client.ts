// Cliente de Supabase. La URL y la clave publicable son públicas por diseño: la
// seguridad la dan RLS y el login, no el secreto de estas dos cadenas.

import { createClient } from '@supabase/supabase-js';
import { safe } from '../store/safe';

const SUPABASE_URL = 'https://adskigywzhhissutvgqj.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_5JiBdhO9KnJBQDrEZznW7A_MeglCQXp';

/** Las pruebas de la edición local construyen con VITE_AUTH=off. */
export const AUTH_REQUIRED = import.meta.env.VITE_AUTH !== 'off';

/** La clave que usa supabase-js por defecto; explícita para poder leer la sesión sin conexión. */
const SESSION_KEY = 'sb-adskigywzhhissutvgqj-auth-token';
const REMEMBER_KEY = 'geneatree.remember';

const remembered = () => safe(() => localStorage.getItem(REMEMBER_KEY) !== 'no', true);

/**
 * "Recordarme" decide dónde vive la sesión: localStorage (sigue al cerrar el
 * navegador) o sessionStorage (se pierde al cerrar la pestaña).
 */
const storage = {
  getItem: (key: string) => safe(() => (remembered() ? localStorage : sessionStorage).getItem(key), null),
  setItem: (key: string, value: string) =>
    safe(() => {
      const [keep, drop] = remembered() ? [localStorage, sessionStorage] : [sessionStorage, localStorage];
      drop.removeItem(key);
      keep.setItem(key, value);
    }, undefined),
  removeItem: (key: string) =>
    safe(() => {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }, undefined),
};

export function setRemember(remember: boolean) {
  safe(() => localStorage.setItem(REMEMBER_KEY, remember ? 'yes' : 'no'), undefined);
}

/** Usuario de la sesión guardada, aunque el token haya vencido y no haya red para renovarlo. */
export function storedUser(): { id: string; email: string } | undefined {
  const user = safe(() => JSON.parse(storage.getItem(SESSION_KEY) ?? 'null')?.user, undefined);
  return user?.id ? { id: user.id, email: user.email ?? '' } : undefined;
}

export const forgetSession = () => storage.removeItem(SESSION_KEY);

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { storage, storageKey: SESSION_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});
