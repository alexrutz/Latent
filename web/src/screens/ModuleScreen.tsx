import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import type { ModuleInfo, ModuleLogLine } from '@latent/shared';

import { api } from '../api/client';
import { FolderImagePicker } from '../components/FolderImagePicker';
import { Button, Card, ErrorNote, Sheet, Spinner } from '../components/ui';
import { useModules } from '../state/modules';

/** Latent's colours, handed to a module so it can look like the rest of the app. */
const THEME_VARIABLES = [
  '--color-ink',
  '--color-surface',
  '--color-surface-2',
  '--color-surface-3',
  '--color-line',
  '--color-body',
  '--color-muted',
  '--color-accent',
  '--color-accent-hi',
  '--color-danger',
  '--color-success',
  '--color-warn',
];

interface BridgeRequest {
  latent: 1;
  id?: number;
  type?: string;
  method?: string;
  params?: Record<string, unknown>;
}

/**
 * One module, open: its page in a sealed frame, and the bridge to Latent.
 *
 * The frame is sandboxed without its own origin, so the page in it cannot
 * read Latent's sign-in, its storage or anything else on this page. It asks
 * for things by message (`latent-sdk.js` does the asking), and this answers
 * each one by calling `/api/v1` *as that module*: the server checks every
 * call against the permissions in the module's manifest. Choosing a file and
 * confirming something are drawn by Latent, not by the module, so a module
 * cannot dress up a question as Latent's own.
 *
 * While the module is open its files are watched (see `useModules`): change
 * one and the page reloads, which is the loop an AI writing a module needs.
 */
export function ModuleScreen() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const modules = useModules(true);
  const module = modules.data?.modules.find((candidate) => candidate.id === id) ?? null;

  if (modules.isPending) {
    return (
      <div className="grid place-items-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    );
  }
  if (!module || !module.ok || !module.enabled || !module.url) {
    return (
      <div className="readable safe-t space-y-3 px-4 pt-3 pb-6">
        <h1 className="text-xl font-semibold">{module?.manifest?.name ?? id}</h1>
        {!module && <ErrorNote>There is no module called “{id}” in your module folders.</ErrorNote>}
        {module && !module.enabled && (
          <ErrorNote>This module is switched off. Switch it on in Settings → Modules.</ErrorNote>
        )}
        {module && !module.ok && <Problems module={module} />}
        <Button variant="secondary" onClick={() => navigate('/settings?in=modules')}>
          Settings → Modules
        </Button>
      </div>
    );
  }
  return (
    <ModuleFrame
      key={`${module.id}-${module.version}`}
      module={module}
      action={params.get('action')}
      run={params.get('run')}
      file={params.get('file')}
    />
  );
}

function Problems({ module }: { module: ModuleInfo }) {
  return (
    <Card className="space-y-1.5" data-testid="module-problems">
      <p className="text-sm">It did not load:</p>
      <ul className="list-disc space-y-1 pl-5 text-xs">
        {module.problems.map((problem, index) => (
          <li key={index} className={problem.level === 'error' ? 'text-danger' : 'text-warn'}>
            {problem.message}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ModuleFrame({
  module,
  action,
  run,
  file,
}: {
  module: ModuleInfo;
  action: string | null;
  run: string | null;
  file: string | null;
}) {
  const navigate = useNavigate();
  const frame = useRef<HTMLIFrameElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    text: string;
    answer: (yes: boolean) => void;
  } | null>(null);
  const [picking, setPicking] = useState<{
    kind: 'image' | 'video' | 'audio';
    answer: (reference: string | null) => void;
  } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [errors, setErrors] = useState(0);
  const pendingLog = useRef<Omit<ModuleLogLine, 'at'>[]>([]);
  const id = module.id;

  // What the page wrote, sent on in batches for Settings and the developer's AI.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const lines = pendingLog.current.splice(0);
      if (lines.length > 0) void api.writeModuleLog(id, lines).catch(() => undefined);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [id]);

  const call = useCallback(
    <T,>(method: string, path: string, body?: unknown) => api.moduleCall<T>(id, method, path, body),
    [id],
  );

  const context = useCallback(async () => {
    const style = getComputedStyle(document.documentElement);
    const theme: Record<string, string> = {};
    for (const name of THEME_VARIABLES) {
      const value = style.getPropertyValue(name).trim();
      if (value) theme[name] = value;
    }
    theme['--font-sans'] = getComputedStyle(document.body).fontFamily;
    let opened: unknown = null;
    if (run) {
      // The file the viewer was showing, as the module's own API would describe it.
      const record = await call<{ files: { id?: number; name: string }[] }>(
        'GET',
        `/gallery/${encodeURIComponent(run)}`,
      ).catch(() => null);
      const files = record?.files ?? [];
      opened =
        files.find((candidate) => String(candidate.id) === file || candidate.name === file) ??
        files[0] ??
        null;
    }
    return {
      moduleId: id,
      version: module.manifest?.version,
      apiVersion: module.manifest?.apiVersion,
      action,
      run,
      file: opened,
      theme,
    };
  }, [action, call, file, id, module.manifest, run]);

  useEffect(() => {
    const send = (message: Record<string, unknown>) =>
      frame.current?.contentWindow?.postMessage({ latent: 1, ...message }, '*');

    const handle = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const q = (values: Record<string, unknown>) => {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(values)) {
          if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
        }
        const text = search.toString();
        return text ? `?${text}` : '';
      };
      const key = (value: unknown) => encodeURIComponent(String(value ?? ''));
      switch (method) {
        case 'gallery.list':
          return call(
            'GET',
            `/gallery${q({ limit: params.limit, cursor: params.cursor, kind: params.kind })}`,
          );
        case 'gallery.get':
          return call('GET', `/gallery/${key(params.id)}`);
        case 'gallery.rate':
          return call('PUT', `/gallery/${key(params.id)}/rating`, {
            rating: params.rating,
            ...(params.file !== undefined ? { file: params.file } : {}),
          });
        case 'workflows.list':
          return call('GET', '/workflows');
        case 'jobs.submit':
          return call('POST', '/jobs', params);
        case 'jobs.get':
          return call('GET', `/jobs/${key(params.id)}`);
        case 'files.sign':
          return call('POST', '/files/sign', { references: params.references });
        case 'media.pick': {
          const kind = params.kind === 'video' || params.kind === 'audio' ? params.kind : 'image';
          const reference = await new Promise<string | null>((answer) =>
            setPicking({ kind, answer }),
          );
          if (!reference) return null;
          const signed = await call<{ files: Record<string, unknown>[] }>('POST', '/files/sign', {
            references: [reference],
          });
          return signed.files[0] ?? null;
        }
        case 'storage.keys':
          return (await call<{ keys: string[] }>('GET', '/storage')).keys;
        case 'storage.get':
          return (await call<{ value: unknown }>('GET', `/storage/${key(params.key)}`)).value;
        case 'storage.set':
          await call('PUT', `/storage/${key(params.key)}`, { value: params.value });
          return true;
        case 'storage.remove':
          return (await call<{ removed: boolean }>('DELETE', `/storage/${key(params.key)}`))
            .removed;
        case 'llm.ask':
          return (
            await call<{ text: string }>('POST', '/llm', {
              prompt: params.prompt,
              ...(params.system !== undefined ? { system: params.system } : {}),
              ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
            })
          ).text;
        case 'ui.toast':
          setToast(String(params.text ?? '').slice(0, 300));
          return true;
        case 'ui.confirm':
          return new Promise<boolean>((answer) =>
            setConfirming({ text: String(params.text ?? '').slice(0, 1000), answer }),
          );
        case 'ui.open': {
          const path = String(params.path ?? '');
          if (!path.startsWith('/') || path.startsWith('//')) {
            throw new Error('ui.open takes a path inside Latent, like "/gallery".');
          }
          navigate(path);
          return true;
        }
        case 'log': {
          const level = params.level === 'error' || params.level === 'warn' ? params.level : 'info';
          pendingLog.current.push({ level, text: String(params.text ?? '').slice(0, 4000) });
          if (level === 'error') setErrors((count) => count + 1);
          return true;
        }
        default:
          throw new Error(`latent-sdk has no call "${method}". See the module guide for the list.`);
      }
    };

    const onMessage = (event: MessageEvent) => {
      // Only the module's own frame, and only messages shaped like the bridge's.
      if (event.source !== frame.current?.contentWindow) return;
      const message = event.data as BridgeRequest;
      if (!message || message.latent !== 1) return;
      if (message.type === 'hello') {
        void context().then((value) => send({ type: 'context', context: value }));
        return;
      }
      if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
      handle(message.method, message.params ?? {}).then(
        (result) => send({ id: message.id, result: result ?? null }),
        (error: unknown) =>
          send({ id: message.id, error: error instanceof Error ? error.message : String(error) }),
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [call, context, navigate]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <div className="safe-t flex h-[calc(100dvh-4.5rem)] flex-col gap-2 px-2 pt-2 desk:h-dvh desk:px-4 desk:pt-3">
      <div className="flex items-center gap-2 px-2">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">
          {module.manifest?.icon ? `${module.manifest.icon} ` : ''}
          {module.manifest?.name}
        </h1>
        {module.problems.length > 0 && (
          <span
            className="text-xs text-warn"
            title={module.problems.map((p) => p.message).join('\n')}
          >
            {module.problems.length} warning{module.problems.length === 1 ? '' : 's'}
          </span>
        )}
        <Button variant="ghost" size="sm" onClick={() => setShowLog(true)}>
          Log{errors > 0 ? ` · ${errors} error${errors === 1 ? '' : 's'}` : ''}
        </Button>
      </div>
      <iframe
        ref={frame}
        title={module.manifest?.name ?? module.id}
        src={module.url}
        data-testid="module-frame"
        // A frame of its own: scripts and forms, but no origin, so nothing of Latent's.
        sandbox="allow-scripts allow-forms allow-downloads allow-modals"
        allow="fullscreen; clipboard-write"
        className="min-h-0 w-full flex-1 rounded-xl border border-line bg-ink"
      />
      {toast && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-sm rounded-xl bg-surface-3 px-4 py-2.5 text-sm shadow-lg"
        >
          {toast}
        </div>
      )}
      <Sheet
        open={confirming !== null}
        onClose={() => {
          confirming?.answer(false);
          setConfirming(null);
        }}
        title={`${module.manifest?.name ?? 'The module'} asks`}
        closeLabel="Cancel"
      >
        <div className="space-y-3">
          <p className="text-sm whitespace-pre-wrap">{confirming?.text}</p>
          <Button
            variant="primary"
            onClick={() => {
              confirming?.answer(true);
              setConfirming(null);
            }}
          >
            OK
          </Button>
        </div>
      </Sheet>
      <FolderImagePicker
        open={picking !== null}
        kind={picking?.kind ?? 'image'}
        onClose={() => {
          picking?.answer(null);
          setPicking(null);
        }}
        onPicked={(reference) => {
          picking?.answer(reference);
          setPicking(null);
        }}
      />
      <ModuleLog moduleId={module.id} open={showLog} onClose={() => setShowLog(false)} />
    </div>
  );
}

export function ModuleLog({
  moduleId,
  open,
  onClose,
}: {
  moduleId: string;
  open: boolean;
  onClose: () => void;
}) {
  const [lines, setLines] = useState<ModuleLogLine[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = () =>
      void api.moduleLog(moduleId).then(
        (answer) => live && setLines(answer.lines),
        () => undefined,
      );
    load();
    const timer = window.setInterval(load, 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [moduleId, open]);
  return (
    <Sheet open={open} onClose={onClose} title="What the module wrote" full>
      {lines === null ? (
        <Spinner className="size-5 text-muted" />
      ) : lines.length === 0 ? (
        <p className="text-sm text-muted">
          Nothing yet. latent.log() and errors on its page land here.
        </p>
      ) : (
        <ul className="space-y-1 font-mono text-xs" data-testid="module-log">
          {lines.map((line, index) => (
            <li
              key={index}
              className={
                line.level === 'error' ? 'text-danger' : line.level === 'warn' ? 'text-warn' : ''
              }
            >
              {new Date(line.at).toLocaleTimeString()} {line.text}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
