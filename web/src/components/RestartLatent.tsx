import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { api } from '../api/client';
import { Button, Card, ErrorNote, Spinner } from './ui';

/** How often the page asks whether Latent is back. */
const POLL_MS = 1_500;
/** Long enough that a server still up after this was never going to go down. */
const GIVE_UP_WAITING_FOR_DOWN_MS = 20_000;

/**
 * Restarting Latent from the app.
 *
 * For when something is stuck, or a setting only read at start-up has changed.
 * The server stops cleanly and whatever runs it (Latent's launcher, pm2,
 * systemd, Docker) starts it again. The services it started under the
 * Supervisor stop with it and are started again once it is back, the ones that
 * were running included, not only the ones set to start with Latent.
 *
 * Where nothing would start it again, the button says what it really is:
 * Stop Latent.
 *
 * Afterwards the page waits for the server to go away and come back, then
 * reloads itself. Nothing else can say when it is back: the server it would
 * ask is the one restarting.
 */
export function RestartSection() {
  const info = useQuery({ queryKey: ['system', 'restart'], queryFn: () => api.restartInfo() });
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<'idle' | 'sending' | 'waiting' | 'stopped'>('idle');
  const [error, setError] = useState<string | null>(null);
  const sawDown = useRef(false);

  const restarts = info.data?.restarts ?? true;
  const services = info.data?.services ?? [];

  /*
   * Wait for it to go away, then for it to come back, then reload: the page
   * may be older than the server that answers now.
   */
  useEffect(() => {
    if (state !== 'waiting') return;
    sawDown.current = false;
    const started = Date.now();
    const timer = window.setInterval(async () => {
      let up = false;
      try {
        const response = await fetch('/api/status', { cache: 'no-store' });
        up = response.ok;
      } catch {
        up = false;
      }
      if (!up) {
        sawDown.current = true;
        return;
      }
      if (sawDown.current || Date.now() - started > GIVE_UP_WAITING_FOR_DOWN_MS) {
        window.clearInterval(timer);
        window.location.reload();
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [state]);

  const restart = async () => {
    setState('sending');
    setError(null);
    try {
      await api.restartLatent(!restarts);
      setState(restarts ? 'waiting' : 'stopped');
    } catch (cause) {
      setState('idle');
      setError(cause instanceof Error ? cause.message : 'Could not restart Latent.');
    } finally {
      setConfirming(false);
    }
  };

  return (
    <section className="space-y-2">
      <h2 className="text-xs font-medium tracking-wide text-muted uppercase">Restart</h2>
      <Card className="space-y-3">
        {state === 'waiting' || state === 'sending' ? (
          <div className="flex items-center gap-3" role="status">
            <Spinner className="size-5 text-muted" />
            <div>
              <p className="text-sm">Restarting Latent…</p>
              <p className="text-xs text-muted">This page reloads by itself once it is back.</p>
            </div>
          </div>
        ) : state === 'stopped' ? (
          <p className="text-sm" role="status">
            Latent has stopped. Start it again on the computer it runs on.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted">
              Stops the Latent server and starts it again, for when something is stuck or a setting
              read at start-up has changed.
              {services.length === 0 && ' Runs already queued in ComfyUI carry on.'}
            </p>
            {services.length > 0 && (
              <p className="text-xs text-muted" data-testid="restart-services">
                {joinNames(services)} {services.length === 1 ? 'stops' : 'stop'} with it and{' '}
                {services.length === 1 ? 'starts' : 'start'} again when Latent is back. A generation
                running in {services.length === 1 ? 'it' : 'them'} is lost.
              </p>
            )}
            {!restarts && info.data && <p className="text-xs text-warn">{info.data.note}</p>}

            {confirming ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant={restarts ? 'primary' : 'danger'} onClick={() => void restart()}>
                  {restarts ? 'Restart now' : 'Stop Latent'}
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button variant="secondary" onClick={() => setConfirming(true)}>
                {restarts ? 'Restart Latent' : 'Stop Latent…'}
              </Button>
            )}
          </>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </Card>
    </section>
  );
}

/** `ComfyUI`, `ComfyUI and llama-server`, `A, B and C`. */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
