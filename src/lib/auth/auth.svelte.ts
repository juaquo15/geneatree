// Estado de sesión. No hay registro: las cuentas las crea el dueño en Supabase.

import type { Session } from '@supabase/supabase-js';
import { AUTH_REQUIRED, setRemember, supabase } from './client';

class AuthState {
  status = $state<'checking' | 'out' | 'in'>(AUTH_REQUIRED ? 'checking' : 'in');
  email = $state('');
  error = $state('');
  busy = $state(false);

  async init() {
    if (!AUTH_REQUIRED) return;
    supabase.auth.onAuthStateChange((_event, session) => this.apply(session));
    const { data } = await supabase.auth.getSession();
    this.apply(data.session);
  }

  private apply(session: Session | null) {
    this.email = session?.user.email ?? '';
    this.status = session ? 'in' : 'out';
  }

  async signIn(email: string, password: string, remember: boolean) {
    this.busy = true;
    this.error = '';
    setRemember(remember);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        this.error =
          error.code === 'invalid_credentials'
            ? 'Correo o contraseña incorrectos.'
            : error.status === 429
              ? 'Demasiados intentos. Espere unos minutos.'
              : error.name === 'AuthRetryableFetchError'
                ? 'No hay conexión con el servidor. Revise su internet.'
                : 'No se pudo entrar. Intente de nuevo.';
      }
    } finally {
      this.busy = false;
    }
  }

  async signOut() {
    await supabase.auth.signOut();
  }
}

export const auth = new AuthState();
