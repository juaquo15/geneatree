// Versión nueva de la app: el service worker la descarga y espera. Recargar no la activa
// (la ventana sigue con la anterior), así que se avisa y se cambia cuando el usuario lo pide.

import { app } from './app.svelte';

const CHECK = 6 * 3600_000;

class UpdateState {
  available = $state(false);
  private registration: ServiceWorkerRegistration | undefined;

  watch(registration: ServiceWorkerRegistration) {
    this.registration = registration;
    // Sin `controller` es la primera instalación: no hay nada que reemplazar.
    const check = () => (this.available = !!registration.waiting && !!navigator.serviceWorker.controller);
    check();
    registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', check));
    // Una ventana que queda abierta varios días no vuelve a pedir sw.js por su cuenta.
    setInterval(() => void registration.update().catch(() => {}), CHECK);
  }

  async apply() {
    await app.persist(async () => {}); // termina de guardar lo que esté en fila
    // Otra ventana ya la activó: aquí solo falta recargar.
    if (!this.registration?.waiting) return location.reload();
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    this.registration.waiting.postMessage('activar');
  }
}

export const update = new UpdateState();
