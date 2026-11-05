/** Ejecuta `fn`; si el almacenamiento está bloqueado (modo privado) devuelve `fallback`. */
export function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
