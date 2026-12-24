import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { update } from './lib/store/update.svelte';

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(
    (r) => update.watch(r),
    (e) => console.warn('[GeneaTree] sin modo sin conexión', e),
  );
}

export default mount(App, { target: document.getElementById('app')! });
