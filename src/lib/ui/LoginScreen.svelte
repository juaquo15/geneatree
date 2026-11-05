<script lang="ts">
  import { auth } from '../auth/auth.svelte';

  let email = $state('');
  let password = $state('');
  let remember = $state(true);

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!auth.busy) void auth.signIn(email, password, remember);
  }
</script>

<main class="login">
  <h1>GeneaTree</h1>
  {#if auth.status === 'checking'}
    <p>Comprobando sesión…</p>
  {:else}
    <form onsubmit={submit}>
      <label>
        Correo
        <input type="email" autocomplete="username" required bind:value={email} />
      </label>
      <label>
        Contraseña
        <input type="password" autocomplete="current-password" required bind:value={password} />
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={remember} />
        Recordarme en este equipo
      </label>
      {#if auth.error}<p class="error" role="alert">{auth.error}</p>{/if}
      <button class="big" type="submit" disabled={auth.busy}>{auth.busy ? 'Entrando…' : 'Entrar'}</button>
      <p class="hint">El acceso es solo por invitación. Si necesita una cuenta, pídala a quien administra el árbol.</p>
    </form>
  {/if}
</main>

<style>
  .login { max-width: 22em; margin: 0 auto; padding: 3em 1em; }
  h1 { font-size: 1.5em; }
  form { display: flex; flex-direction: column; gap: 0.8em; }
  label { display: flex; flex-direction: column; gap: 0.2em; font-weight: 600; }
  label.check { flex-direction: row; align-items: center; gap: 0.5em; font-weight: normal; }
  input[type='email'], input[type='password'] { font: inherit; padding: 0.3em 0.5em; border: 1px solid var(--line); background: var(--box); color: var(--ink); }
  .big { font: inherit; font-size: 1.1em; padding: 0.5em 1.4em; cursor: pointer; border: 1px solid var(--line); background: var(--btn); color: var(--ink); }
  .big:disabled { opacity: 0.6; cursor: default; }
  .error { margin: 0; padding: 0.4em 0.7em; background: var(--warn-bg); color: var(--warn-ink); }
  .hint { margin: 0; color: var(--muted); font-size: 0.8em; }
</style>
