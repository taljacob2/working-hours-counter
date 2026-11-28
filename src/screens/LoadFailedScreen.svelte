<script>
  import { getSupabase } from '../lib/supabase.js'
  import { screen, user, showToast } from '../stores/appStore.js'

  // Shown in place of the app when the page opened with a session but the
  // account's logs or settings could not be read. The app stays closed on
  // purpose: with no logs and every setting at its default, the next save
  // would write those defaults over what the account has stored.
  //
  //   reason    why the last attempt failed
  //   onRetry   from App.svelte: loads the account again and opens the app.
  //             It throws when the data still cannot be read.
  export let reason = ''
  export let onRetry

  let busy = false

  async function retry() {
    busy = true
    try {
      await onRetry(getSupabase())
    } catch (e) {
      console.error('loadAll error', e)
      reason = e?.message || String(e)
    } finally {
      busy = false
    }
  }

  // The way out when trying again does not help, such as a session for the
  // wrong account. Supabase keeps the session when it cannot reach the server
  // to end it, so that case is shown instead of going to the sign-in screen.
  async function signOut() {
    busy = true
    const { error } = await getSupabase().auth.signOut()
    busy = false
    if (error) { reason = 'Could not sign out: ' + error.message; return }
    user.set(null)
    screen.set('signin')
    showToast('Signed out', 'info')
  }
</script>

<div class="auth-page">
  <div class="auth-card" role="alert">
    <div class="auth-logo">⚠️</div>
    <h1>Your data could not be loaded</h1>
    <p class="auth-subtitle">
      The app stays closed until your logs and settings load, so that nothing is saved over them.
      Check your connection and try again.
    </p>

    {#if reason}<p class="reason">{reason}</p>{/if}

    <button type="button" class="btn btn-primary btn-full" disabled={busy} on:click={retry}>
      {#if busy}<span class="spin"></span> Trying again…{:else}Try again{/if}
    </button>

    <p class="sign-out-hint">
      Not your account?
      <button type="button" class="link-btn" disabled={busy} on:click={signOut}>Sign out</button>
    </p>
  </div>
</div>

<style>
  .auth-page {
    min-height: 100dvh;
    display: flex; align-items: center; justify-content: center;
    padding: 2rem 1rem;
    background: var(--color-bg);
  }
  .auth-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    padding: 2.5rem 2rem;
    width: 100%; max-width: 420px;
    box-shadow: var(--shadow-lg);
  }
  .auth-logo { font-size: 2.5rem; text-align: center; margin-bottom: 0.75rem; }
  h1 { text-align: center; font-size: 1.5rem; font-weight: 700; margin-bottom: 0.375rem; }
  .auth-subtitle { text-align: center; color: var(--color-text-muted); font-size: 0.9rem; margin-bottom: 1.25rem; }
  .reason {
    color: var(--color-ot-neg); font-size: 0.875rem; margin-bottom: 1.25rem;
    text-align: center; overflow-wrap: anywhere;
  }
  .sign-out-hint { text-align: center; font-size: 0.8rem; color: var(--color-text-muted); margin-top: 1.25rem; }
  .link-btn { background: none; border: none; color: var(--color-primary); cursor: pointer; font-size: 0.8rem; text-decoration: underline; }
  .link-btn:disabled { cursor: default; opacity: 0.6; }
  .spin {
    display: inline-block; width: 14px; height: 14px;
    border: 2px solid rgba(255,255,255,0.3);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
