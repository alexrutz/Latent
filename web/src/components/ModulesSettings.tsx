import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';

import {
  API_SCOPES,
  MODULE_PERMISSIONS,
  type ApiScope,
  type CreatedApiKey,
  type ModuleInfo,
  type ModulesResponse,
} from '@latent/shared';

import { api } from '../api/client';
import { copyText } from '../lib/clipboard';
import { ModuleLog } from '../screens/ModuleScreen';
import { useModules } from '../state/modules';
import { Toggle } from './ParamControl';
import { Button, Card, cn, ErrorNote, Spinner } from './ui';

/** What a key made for an AI that writes modules may do, unless told otherwise. */
const DEVELOPER_SCOPES: ApiScope[] = ['modules', 'gallery:read', 'generate', 'media:read', 'llm'];

/**
 * Settings → Modules: where modules are loaded from, which are on, and the
 * keys outside programs use.
 *
 * Folders are on the machine Latent runs on, outside Latent itself, so a
 * clean reinstall keeps them; Latent's own folder sits next to its data and
 * is always there. A module that did not load is listed with the reason, in
 * the words the checker gives an AI to fix it.
 */
export function ModulesSettings() {
  const queryClient = useQueryClient();
  const modules = useModules(true);
  const [error, setError] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [logFor, setLogFor] = useState<string | null>(null);

  const settle = (next: ModulesResponse) => queryClient.setQueryData(['modules'], next);
  const run = async (work: () => Promise<ModulesResponse>) => {
    setBusy(true);
    setError(null);
    try {
      settle(await work());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const data = modules.data;
  return (
    <>
      <section className="space-y-2">
        <h2 className="text-xs font-medium tracking-wide text-muted uppercase">Module folders</h2>
        <Card className="space-y-3">
          <p className="text-sm text-muted">
            Every subfolder with a <span className="font-mono">latent-module.json</span>, and every{' '}
            <span className="font-mono">.zip</span> of one, in these folders is loaded — again
            whenever something in them changes. Keep them outside Latent, so a clean reinstall
            leaves them alone.
          </p>
          {modules.isPending && <Spinner className="size-4 text-muted" />}
          <ul className="space-y-1.5" data-testid="module-folders">
            {data?.folders.map((folder) => (
              <li key={folder.path} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 font-mono break-all">{folder.path}</span>
                {folder.builtIn && <span className="shrink-0 text-muted">Latent’s own</span>}
                {!folder.exists && <span className="shrink-0 text-warn">not there</span>}
                {!folder.builtIn && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(() => api.removeModuleFolder(folder.path))}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <input
              value={newFolder}
              onChange={(event) => setNewFolder(event.target.value)}
              aria-label="Module folder to add"
              placeholder="D:\AI\latent-modules"
              className="min-w-0 flex-1 rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm focus:outline-none"
            />
            <Button
              variant="secondary"
              disabled={busy || newFolder.trim() === ''}
              onClick={() =>
                void run(async () => {
                  const next = await api.addModuleFolder(newFolder.trim());
                  setNewFolder('');
                  return next;
                })
              }
            >
              Add
            </Button>
          </div>
        </Card>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium tracking-wide text-muted uppercase">Modules</h2>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run(api.reloadModules)}
          >
            Look again
          </Button>
        </div>
        <Card className="space-y-2">
          {data && data.modules.length === 0 && (
            <p className="text-sm text-muted">
              None yet. Put a module folder or zip into one of the folders above.
            </p>
          )}
          <ul className="divide-y divide-line" data-testid="module-list">
            {data?.modules.map((module) => (
              <ModuleRow
                key={`${module.source}-${module.id}`}
                module={module}
                busy={busy}
                onToggle={(enabled) => void run(() => api.setModuleEnabled(module.id, enabled))}
                onLog={() => setLogFor(module.id)}
              />
            ))}
          </ul>
        </Card>
        {error && <ErrorNote>{error}</ErrorNote>}
      </section>

      <ApiKeys folders={data?.folders.map((folder) => folder.path) ?? []} />

      {logFor && <ModuleLog moduleId={logFor} open onClose={() => setLogFor(null)} />}
    </>
  );
}

function ModuleRow({
  module,
  busy,
  onToggle,
  onLog,
}: {
  module: ModuleInfo;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onLog: () => void;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(!module.ok);
  const errors = module.problems.filter((problem) => problem.level === 'error').length;
  const warnings = module.problems.length - errors;
  const permissions = module.manifest?.permissions ?? [];
  return (
    <li className="space-y-1.5 py-2" data-testid="module-row" data-module={module.id}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="w-5 text-center">
          {module.manifest?.icon ?? '◇'}
        </span>
        <button type="button" onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left">
          <p className="truncate text-sm">
            {module.manifest?.name ?? module.id}
            {module.manifest && (
              <span className="ml-1.5 text-xs text-muted">{module.manifest.version}</span>
            )}
          </p>
          <p
            className={cn(
              'text-[11px]',
              errors ? 'text-danger' : warnings ? 'text-warn' : 'text-muted',
            )}
          >
            {errors
              ? `Did not load: ${errors} problem${errors === 1 ? '' : 's'}`
              : warnings
                ? `${warnings} warning${warnings === 1 ? '' : 's'}`
                : module.sourceKind === 'zip'
                  ? 'From a zip'
                  : 'From a folder'}
          </p>
        </button>
        {module.ok && (
          <Toggle
            checked={module.enabled}
            onChange={() => !busy && onToggle(!module.enabled)}
            label={`${module.manifest?.name ?? module.id} on`}
          />
        )}
      </div>
      {open && (
        <div className="space-y-1.5 pl-7 text-xs">
          <p className="font-mono break-all text-muted">{module.source}</p>
          {module.manifest?.description && <p>{module.manifest.description}</p>}
          {permissions.length > 0 && (
            <p className="text-muted">
              May:{' '}
              {permissions
                .map(
                  (permission) =>
                    MODULE_PERMISSIONS.find((entry) => entry.value === permission)?.label,
                )
                .join(', ')}
            </p>
          )}
          {module.problems.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4">
              {module.problems.map((problem, index) => (
                <li key={index} className={problem.level === 'error' ? 'text-danger' : 'text-warn'}>
                  {problem.message}
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            {module.ok && module.enabled && (
              <Button variant="secondary" size="sm" onClick={() => navigate(`/m/${module.id}`)}>
                Open
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onLog}>
              Log
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Keys for programs outside Latent — above all the AI that writes modules.
 *
 * Shown once, stored only as a hash; each may do only what was ticked, and
 * only on `/api/v1`. The setup text hands an agent such as OpenClaw what it
 * needs in one paste: the address, the key, the folders, where the guide is.
 */
function ApiKeys({ folders }: { folders: string[] }) {
  const queryClient = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys });
  const [name, setName] = useState('OpenClaw');
  const [scopes, setScopes] = useState<ApiScope[]>(DEVELOPER_SCOPES);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [copied, setCopied] = useState<'key' | 'setup' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setError(null);
    try {
      const key = await api.createApiKey(name.trim(), scopes);
      setCreated(key);
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The key was not made.');
    }
  };

  const setup = (key: string) =>
    [
      'Latent module development',
      `Latent: ${window.location.origin}`,
      `API key (send as "Authorization: Bearer <key>"): ${key}`,
      `Write modules into: ${folders[0] ?? '(add a module folder in Settings → Modules)'}`,
      ...folders.slice(1).map((folder) => `Also loaded from: ${folder}`),
      `Guide: GET ${window.location.origin}/api/v1/kit/MODULES.md (GET /api/v1/kit lists the SDK types and examples)`,
      'Check a module: POST /api/v1/modules/check {"path": "<module folder>"}; read its page log: GET /api/v1/modules/<id>/log',
    ].join('\n');

  return (
    <section className="space-y-2">
      <h2 className="text-xs font-medium tracking-wide text-muted uppercase">API keys</h2>
      <Card className="space-y-3">
        <p className="text-sm text-muted">
          For programs outside Latent, such as an AI agent that writes modules. A key works only on
          Latent’s module API, and only for what is ticked.
        </p>
        <ul className="space-y-1.5" data-testid="api-keys">
          {keys.data?.keys.map((key) => (
            <li key={key.id} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1">
                <span className="text-sm">{key.name}</span>{' '}
                <span className="font-mono text-muted">{key.prefix}…</span>
                <span className="block text-[11px] text-muted">
                  {key.scopes.join(', ')} ·{' '}
                  {key.lastUsedAt
                    ? `used ${new Date(key.lastUsedAt).toLocaleString()}`
                    : 'never used'}
                </span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void api
                    .deleteApiKey(key.id)
                    .then(() => queryClient.invalidateQueries({ queryKey: ['api-keys'] }))
                }
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>

        {created ? (
          <div className="space-y-2 rounded-lg bg-surface-2 p-3" data-testid="new-key">
            <p className="text-sm">The key, shown this once:</p>
            <p className="font-mono text-xs break-all">{created.key}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyText(created.key).then(() => setCopied('key'))}
              >
                {copied === 'key' ? 'Copied' : 'Copy the key'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyText(setup(created.key)).then(() => setCopied('setup'))}
              >
                {copied === 'setup' ? 'Copied' : 'Copy the setup for an AI'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCreated(null)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Name of the new key"
              className="w-full rounded-lg bg-surface-2 px-3 py-2 text-sm focus:outline-none"
            />
            <div className="flex flex-wrap gap-1" role="group" aria-label="The key may">
              {API_SCOPES.map((scope) => {
                const on = scopes.includes(scope.value);
                return (
                  <button
                    key={scope.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setScopes(
                        on
                          ? scopes.filter((item) => item !== scope.value)
                          : [...scopes, scope.value],
                      )
                    }
                    className={cn(
                      'rounded-lg px-2.5 py-1.5 text-xs',
                      on ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
                    )}
                  >
                    {scope.label}
                  </button>
                );
              })}
            </div>
            <Button
              variant="secondary"
              disabled={!name.trim() || scopes.length === 0}
              onClick={() => void create()}
            >
              Make a key
            </Button>
          </div>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </Card>
    </section>
  );
}
