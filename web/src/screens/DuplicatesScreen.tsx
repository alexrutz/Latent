import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import {
  chooseKeeper,
  DUPLICATE_KINDS,
  fileKey,
  formatBytes,
  isLatentCopy,
  removalPlan,
  spareBytes,
  spareCopies,
  type DuplicateFile,
  type DuplicateGroup,
  type DuplicateKind,
  type DuplicateScanStatus,
  type RemoveCopiesResult,
} from '@latent/shared';

import { api, browseThumbUrl } from '../api/client';
import { Button, Card, cn, EmptyState, ErrorNote, Sheet, Spinner } from '../components/ui';

/** How many groups are drawn before "Show more". */
const PAGE = 40;

/**
 * Identical pictures, videos and sounds, and removing the spare copies.
 *
 * The files are on ComfyUI's machine, so comfyllama finds them there, by
 * content: a scan runs in the background and this polls it. Each group keeps
 * one copy — chosen for you (the one the gallery shows, then the original
 * over Latent's own copies, then the oldest), changeable with a tap — and the
 * rest go in one go, after saying how many and how much. A copy only goes if
 * the one kept is still there and still identical, checked again at that
 * moment, so nothing that exists once can be removed from here.
 */
export function DuplicatesScreen() {
  const queryClient = useQueryClient();
  const roots = useQuery({ queryKey: ['browse-roots'], queryFn: api.browseRoots });
  const [chosenRoots, setChosenRoots] = useState<string[] | null>(null);
  const [kinds, setKinds] = useState<DuplicateKind[]>(['image', 'video', 'audio']);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every folder but ComfyUI's scratch folder, until chosen otherwise.
  const available = roots.data?.roots.map((root) => root.key) ?? [];
  const selectedRoots = chosenRoots ?? available.filter((key) => key !== 'temp');

  const status = useQuery({
    queryKey: ['duplicates'],
    queryFn: api.duplicates,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 1000 : false),
    retry: false,
  });
  const scan: DuplicateScanStatus | undefined = status.data;
  const running = scan?.state === 'running';
  const result = scan?.result;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const next = await api.scanDuplicates({ roots: selectedRoots, kinds });
      queryClient.setQueryData(['duplicates'], next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The scan did not start.');
    } finally {
      setStarting(false);
    }
  };

  const toggle = <T,>(list: T[], item: T) =>
    list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];

  return (
    <div className="readable safe-t space-y-3 px-4 pt-3 pb-28">
      <h1 className="text-xl font-semibold">Duplicates</h1>

      <Card className="space-y-2.5">
        <div className="space-y-1.5">
          <p className="text-xs tracking-wide text-muted uppercase">Folders</p>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Folders">
            {roots.isPending && <Spinner className="size-4 text-muted" />}
            {available.map((key) => (
              <Chip
                key={key}
                on={selectedRoots.includes(key)}
                onClick={() => setChosenRoots(toggle(selectedRoots, key))}
              >
                {key}
              </Chip>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <p className="text-xs tracking-wide text-muted uppercase">What</p>
          <div className="flex flex-wrap gap-1" role="group" aria-label="What">
            {DUPLICATE_KINDS.map((kind) => (
              <Chip
                key={kind.value}
                on={kinds.includes(kind.value)}
                onClick={() => setKinds(toggle(kinds, kind.value))}
              >
                {kind.label}
              </Chip>
            ))}
          </div>
        </div>
        {running ? (
          <ScanProgress scan={scan} onCancel={() => void api.cancelDuplicates()} />
        ) : (
          <Button
            variant="primary"
            busy={starting}
            disabled={selectedRoots.length === 0 || kinds.length === 0}
            onClick={() => void start()}
          >
            {result ? 'Look again' : 'Find duplicates'}
          </Button>
        )}
        <p className="text-[11px] text-muted">
          Byte-for-byte copies only: the same file twice, under any name, in any of these folders.
          Hidden folders are left out.
        </p>
      </Card>

      {(error || status.error) && (
        <ErrorNote>
          {error ?? (status.error instanceof Error ? status.error.message : '')}
        </ErrorNote>
      )}
      {scan?.state === 'failed' && <ErrorNote>The scan stopped: {scan.error}</ErrorNote>}

      {result && !running && (
        <Results
          key={`${result.scanned}-${result.seconds}`}
          groups={result.groups}
          scanned={result.scanned}
          seconds={result.seconds}
          truncated={result.truncated}
          stopped={result.stopped || scan?.state === 'cancelled'}
          onRemoved={() => {
            void queryClient.invalidateQueries({ queryKey: ['duplicates'] });
            void queryClient.invalidateQueries({ queryKey: ['gallery'] });
          }}
        />
      )}
    </div>
  );
}

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        'h-8 rounded-lg px-3 text-xs',
        on ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
      )}
    >
      {children}
    </button>
  );
}

function ScanProgress({ scan, onCancel }: { scan: DuplicateScanStatus; onCancel: () => void }) {
  const comparing = scan.stage === 'compare';
  const fraction = comparing && scan.total ? Math.min(1, (scan.done ?? 0) / scan.total) : null;
  return (
    <div className="space-y-1.5" role="status" data-testid="duplicates-progress">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-2 text-muted">
          <Spinner className="size-3.5" />
          {comparing
            ? `Comparing files of the same size… ${formatBytes(scan.done ?? 0)} of ${formatBytes(scan.total ?? 0)}`
            : `Looking through the folders… ${scan.done ?? 0} files`}
        </span>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Stop
        </Button>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div
          className={cn('h-full bg-accent', fraction === null && 'w-1/3 animate-pulse')}
          style={fraction === null ? undefined : { width: `${fraction * 100}%` }}
        />
      </div>
    </div>
  );
}

function Results({
  groups,
  scanned,
  seconds,
  truncated,
  stopped,
  onRemoved,
}: {
  groups: DuplicateGroup[];
  scanned: number;
  seconds: number;
  truncated: boolean;
  stopped: boolean;
  onRemoved: () => void;
}) {
  /** The copy kept per group, by group hash, where it differs from the default. */
  const [keepers, setKeepers] = useState<Record<string, string>>({});
  /** Groups left as they are. */
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [outcome, setOutcome] = useState<RemoveCopiesResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setShown(PAGE), [groups]);

  const active = useMemo(
    () => groups.filter((group) => !skipped.has(group.hash)),
    [groups, skipped],
  );
  const plan = useMemo(() => removalPlan(groups, keepers, skipped), [groups, keepers, skipped]);

  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      const result = await api.removeCopies(plan);
      setOutcome(result);
      setConfirming(false);
      setKeepers({});
      setSkipped(new Set());
      onRemoved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Nothing was removed.');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted" data-testid="duplicates-summary">
        {groups.length === 0
          ? `No duplicates among ${scanned} files.`
          : `${groups.length} file${groups.length === 1 ? '' : 's'} with copies · ${spareCopies(groups)} spare cop${spareCopies(groups) === 1 ? 'y' : 'ies'} · ${formatBytes(spareBytes(groups))} · ${scanned} files looked at in ${seconds} s`}
      </p>
      {truncated && (
        <ErrorNote>
          There were more files than one scan looks at, so some were not compared. Choose fewer
          folders and look again.
        </ErrorNote>
      )}
      {stopped && (
        <p className="text-xs text-muted">Stopped early: these are the copies found so far.</p>
      )}

      {outcome && (
        <Card className="space-y-1 text-xs" data-testid="duplicates-outcome">
          <p>
            Removed {outcome.removed.length} cop{outcome.removed.length === 1 ? 'y' : 'ies'}.
            {outcome.galleryMoved > 0 &&
              ` ${outcome.galleryMoved} gallery picture${outcome.galleryMoved === 1 ? ' now shows' : 's now show'} the copy that stayed.`}
          </p>
          {outcome.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted">
                {outcome.skipped.length} left as they were
              </summary>
              <ul className="mt-1 space-y-0.5">
                {outcome.skipped.map((item) => (
                  <li key={fileKey(item)} className="break-words">
                    <span className="font-mono">{fileKey(item)}</span> — {item.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>
      )}

      {groups.length === 0 && !outcome && (
        <EmptyState
          title="Nothing doubled"
          hint="Every file in these folders is the only one of its kind."
        />
      )}

      <ul className="space-y-2">
        {groups.slice(0, shown).map((group) => (
          <GroupCard
            key={group.hash}
            group={group}
            keeper={
              group.files.find((file) => fileKey(file) === keepers[group.hash]) ??
              chooseKeeper(group.files)!
            }
            skipped={skipped.has(group.hash)}
            onKeep={(file) => setKeepers({ ...keepers, [group.hash]: fileKey(file) })}
            onSkip={(skip) => {
              const next = new Set(skipped);
              if (skip) next.add(group.hash);
              else next.delete(group.hash);
              setSkipped(next);
            }}
          />
        ))}
      </ul>
      {groups.length > shown && (
        <Button variant="secondary" onClick={() => setShown(shown + PAGE)}>
          Show more ({groups.length - shown} left)
        </Button>
      )}

      {plan.length > 0 && (
        <div className="safe-b fixed inset-x-0 bottom-16 z-20 px-4 pb-2">
          <div className="readable">
            <Button variant="danger" className="w-full" onClick={() => setConfirming(true)}>
              Remove {plan.length} spare cop{plan.length === 1 ? 'y' : 'ies'} ·{' '}
              {formatBytes(spareBytes(active))}
            </Button>
          </div>
        </div>
      )}

      <Sheet
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Remove the spare copies?"
        closeLabel="Cancel"
      >
        <div className="space-y-3 text-sm">
          <p>
            {plan.length} file{plan.length === 1 ? '' : 's'} ({formatBytes(spareBytes(active))})
            will be deleted from the ComfyUI machine. One copy of each stays, the one marked{' '}
            <strong>Keep</strong>.
          </p>
          <p className="text-xs text-muted">
            Each file is compared with the copy kept once more before it goes; one that changed
            since the scan is left alone. Gallery runs that showed a removed copy show the kept one
            instead. This cannot be undone.
          </p>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button variant="danger" busy={removing} onClick={() => void remove()}>
            Remove {plan.length} cop{plan.length === 1 ? 'y' : 'ies'}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

function GroupCard({
  group,
  keeper,
  skipped,
  onKeep,
  onSkip,
}: {
  group: DuplicateGroup;
  keeper: DuplicateFile;
  skipped: boolean;
  onKeep: (file: DuplicateFile) => void;
  onSkip: (skip: boolean) => void;
}) {
  const first = group.files[0]!;
  const sound = /\.(wav|mp3|flac|ogg|opus|m4a|aac|oga|aif|aiff|wma|caf|amr|weba)$/i.test(
    first.name,
  );
  return (
    <li>
      <Card className={cn('space-y-2', skipped && 'opacity-60')} data-testid="duplicate-group">
        <div className="flex items-center gap-3">
          <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-2">
            {sound ? (
              <span className="text-xl text-muted">♪</span>
            ) : (
              <img
                src={browseThumbUrl(fileKey(first))}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
            )}
          </div>
          <div className="min-w-0 flex-1 text-xs">
            <p className="truncate font-medium">{first.name}</p>
            <p className="text-muted">
              {group.files.length} copies · {formatBytes(group.size)} each
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSkip(!skipped)}
            className="shrink-0 text-xs text-accent"
          >
            {skipped ? 'Clean up' : 'Leave as is'}
          </button>
        </div>
        <ul className="space-y-1">
          {group.files.map((file) => {
            const kept = file === keeper;
            return (
              <li key={fileKey(file)}>
                <label
                  className={cn(
                    'flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs',
                    kept ? 'bg-accent/10' : 'bg-surface-2',
                  )}
                >
                  <input
                    type="radio"
                    name={`keep-${group.hash}`}
                    checked={kept}
                    disabled={skipped}
                    onChange={() => onKeep(file)}
                    aria-label={`Keep ${fileKey(file)}`}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono break-all">{fileKey(file)}</span>
                    <span className="flex flex-wrap gap-x-2 text-[11px] text-muted">
                      <span>{new Date(file.mtime * 1000).toLocaleDateString()}</span>
                      {file.gallery?.map((use) => (
                        <span key={use.generationId} className="text-accent">
                          in the gallery: {use.title || 'untitled'}
                        </span>
                      ))}
                      {isLatentCopy(file) && <span>a copy Latent made</span>}
                      {file.root === 'temp' && <span>scratch folder</span>}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-[11px]',
                      skipped ? 'text-muted' : kept ? 'text-accent' : 'text-danger',
                    )}
                  >
                    {skipped ? 'stays' : kept ? 'Keep' : 'Remove'}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </Card>
    </li>
  );
}
