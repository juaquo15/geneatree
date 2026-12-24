// Estado de sesión. No hay registro: las cuentas las crea el dueño en Supabase.

import { AUTH_REQUIRED, forgetSession, setRemember, storedUser, supabase } from './client';

class AuthState {
  status = $state<'checking' | 'out' | 'in'>(AUTH_REQUIRED ? 'checking' : 'in');
  userId = $state('');
  email = $state('');
  error = $state('');
  busy = $state(false);

  async init() {
    if (!AUTH_REQUIRED) return;
    // Con una sesión guardada se entra de inmediato: sin red, renovar el token tarda y falla,
    // y los datos de este equipo deben poder abrirse igual. Si la sesión ya no vale,
    // supabase-js la borra y avisa con SIGNED_OUT.
    this.apply(storedUser() ?? null, 'checking');
    supabase.auth.onAuthStateChange((event, session) => {
      if (session) this.apply({ id: session.user.id, email: session.user.email ?? '' });
      else if (event === 'SIGNED_OUT') this.apply(null);
    });
    await supabase.auth.getSession();
    this.apply(storedUser() ?? null);
  }

  private apply(user: { id: string; email: string } | null, otherwise: 'checking' | 'out' = 'out') {
    this.userId = user?.id ?? '';
    this.email = user?.email ?? '';
    this.status = user ? 'in' : otherwise;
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
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    // Sin red, supabase-js conserva la sesión: aquí "Salir" siempre sale.
    if (error) forgetSession();
    // Recargar deja la memoria limpia para la próxima persona que entre.
    location.reload();
  }
}

export const auth = new AuthState();
