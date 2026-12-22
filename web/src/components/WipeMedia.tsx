import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { WipeResult, WipeSummary } from '@latent/shared';

import { api } from '../api/client';
import { Toggle } from './ParamControl';
import { Button, ErrorNote, Sheet } from './ui';

/**
 * Deleting everything in the gallery, in one go: what Latent has generated and,
 * when asked, what was imported from folders.
 *
 * Behind its own sheet and the password, because it cannot be undone: it says
 * how much it is about to take before it takes it, and what it leaves alone.
 * Favourites are kept unless switched off — they are the pictures somebody
 * already chose to keep. ComfyUI's own files are offered only where Latent can
 * reach them; otherwise the sheet says where they still are.
 */
export function WipeMedia() {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<WipeResult | null>(null);

  return (
    <>
      <Button
        variant="danger"
        size="sm"
        onClick={() => {
          setDone(null);
          setOpen(true);
        }}
      >
        Delete all media…
      </Button>
      {done && <p className="text-xs text-muted">{describe(done)}</p>}
      <Sheet open={open} onClose={() => setOpen(false)} title="Delete all media">
        {open && (
          <WipeForm
            onDone={(result) => {
              setDone(result);
              setOpen(false);
            }}
          />
        )}
      </Sheet>
    </>
  );
}

function WipeForm({ onDone }: { onDone: (result: WipeResult) => void }) {
  const client = useQueryClient();
  const summary = useQuery({ queryKey: ['wipe-summary'], queryFn: api.wipeSummary });
  const [keepFavorites, setKeepFavorites] = useState(true);
  const [comfyFiles, setComfyFiles] = useState(true);
  // Off: the folder a picture was imported from may be gone, and the copy all there is.
  const [imported, setImported] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reachable = Boolean(summary.data?.comfyOutput);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.wipeMedia({
        password,
        keepFavorites,
        comfyFiles: reachable && comfyFiles,
        imported,
      });
      // Everything that lists a picture has to look again.
      for (const key of [['gallery'], ['favorites'], ['failed-generations'], ['archive-stats']]) {
        void client.invalidateQueries({ queryKey: key });
      }
      void client.invalidateQueries({ queryKey: ['wipe-summary'] });
      onDone(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work');
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  const data = summary.data;
  const nothing = !data || (data.runs + data.empty === 0 && !(imported && data.imported > 0));
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm">{data ? sentence(data) : 'Counting…'}</p>
      <p className="text-xs text-muted">Anything still queued or rendering stays.</p>

      <div className="space-y-2 rounded-xl border border-line bg-surface px-3 py-1">
        <label className="flex items-center justify-between gap-3 py-2">
          <span className="text-sm">
            Keep favourites
            {data && data.favorites > 0 && (
              <span className="block text-xs text-muted">
                {data.favorites} {data.favorites === 1 ? 'favourite' : 'favourites'}, and the
                pictures they are of
              </span>
            )}
          </span>
          <Toggle checked={keepFavorites} onChange={setKeepFavorites} label="Keep favourites" />
        </label>
        {data && data.imported > 0 && (
          <label className="flex items-center justify-between gap-3 border-t border-line py-2">
            <span className="text-sm">
              Also delete imported pictures
              <span className="block text-xs text-muted">
                {data.imported} from {data.imported === 1 ? 'a folder' : 'your folders'}. Only
                Latent’s copies go; the files in the folders stay.
              </span>
            </span>
            <Toggle
              checked={imported}
              onChange={setImported}
              label="Also delete imported pictures"
            />
          </label>
        )}
        <label className="flex items-center justify-between gap-3 border-t border-line py-2">
          <span className="text-sm">
            Also delete ComfyUI’s files
            <span className="block text-xs break-all text-muted">
              {reachable
                ? `The pictures themselves, in ${data!.comfyOutput}`
                : 'Not reachable from here: ComfyUI is not on this machine, or its folder is not set under Settings → Servers. Its output folder keeps its copies.'}
            </span>
          </span>
          {reachable && (
            <Toggle
              checked={comfyFiles}
              onChange={setComfyFiles}
              label="Also delete ComfyUI’s files"
            />
          )}
        </label>
      </div>

      <input
        type="password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder="Password"
        autoComplete="current-password"
        aria-label="Password"
        className="w-full rounded-2xl border border-line bg-surface px-4 py-3.5 text-center focus:border-accent focus:outline-none"
      />
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" variant="danger" size="lg" busy={busy} disabled={!password || nothing}>
        {data && nothing ? 'Nothing to delete' : 'Delete everything'}
      </Button>
    </form>
  );
}

function sentence(data: WipeSummary): string {
  if (data.runs + data.empty === 0) return 'Nothing that was generated here is left.';
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  const media = `${plural(data.pictures, 'picture', 'pictures, videos and sounds')} from ${plural(data.runs, 'run', 'runs')}`;
  const empty =
    data.empty > 0
      ? `, and ${plural(data.empty, 'failed or stopped run', 'failed or stopped runs')} with nothing in ${data.empty === 1 ? 'it' : 'them'}`
      : '';
  return `${media}${empty}. This cannot be undone.`;
}

function describe(result: WipeResult): string {
  const parts: string[] = [];
  if (result.pictures > 0 || result.imported === 0) {
    parts.push(
      `${result.pictures} ${result.pictures === 1 ? 'picture' : 'pictures'} from ${result.runs} ${result.runs === 1 ? 'run' : 'runs'}`,
    );
  }
  if (result.imported > 0) {
    parts.push(`${result.imported} imported ${result.imported === 1 ? 'picture' : 'pictures'}`);
  }
  if (result.empty > 0) {
    parts.push(`${result.empty} empty ${result.empty === 1 ? 'run' : 'runs'}`);
  }
  if (result.comfyFiles > 0) parts.push(`${result.comfyFiles} of ComfyUI’s files`);
  if (result.favorites > 0) {
    parts.push(`${result.favorites} ${result.favorites === 1 ? 'favourite' : 'favourites'}`);
  }
  return `Deleted ${parts.join(', ')}.`;
}
