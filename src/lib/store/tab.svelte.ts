// Una sola ventana a la vez: dos con el mismo árbol en memoria se pisarían los cambios.

const NAME = 'geneatree';

class TabState {
  /** true si otra ventana tiene el árbol abierto. */
  busy = $state(false);
  /** Otra ventana tomó el árbol y esta no se recargó (había algo escrito): ya no puede guardar. */
  lost = $state(false);
  private ready: (() => void) | undefined;

  /** Resuelve cuando esta ventana puede usar el árbol. */
  acquire(): Promise<void> {
    if (!navigator.locks) return Promise.resolve();
    const waiting = setTimeout(() => (this.busy = true), 1000);
    return new Promise((resolve) => {
      this.ready = () => {
        clearTimeout(waiting);
        this.busy = false;
        resolve();
      };
      this.request({});
    });
  }

  useHere() {
    this.request({ steal: true });
  }

  private request(options: LockOptions) {
    navigator.locks
      .request(NAME, options, () => {
        this.ready?.();
        return new Promise<never>(() => {}); // hasta cerrar la ventana
      })
      // Otra ventana lo tomó con "Usar en esta ventana": al recargar, esta queda en espera.
      .catch(() => {
        this.lost = true;
        location.reload();
      });
  }
}

export const tab = new TabState();
