import { useQuery } from '@tanstack/react-query';

import type { ModuleInfo } from '@latent/shared';

import { api } from '../api/client';

/**
 * The modules Latent found, refreshed now and then — often while one is
 * open, so a module being written reloads as its files change.
 */
export function useModules(watching = false) {
  return useQuery({
    queryKey: ['modules'],
    queryFn: api.modules,
    refetchInterval: watching ? 2500 : 30_000,
    staleTime: 1000,
    retry: false,
  });
}

/** Loaded, switched on, and not opted out of the More list. */
export function listedModules(modules: ModuleInfo[] | undefined): ModuleInfo[] {
  return (modules ?? []).filter(
    (module) => module.ok && module.enabled && module.manifest?.contributes?.more !== false,
  );
}

/** Entries for the More list, after Latent's own. */
export function useModuleTabs(): { to: string; label: string; icon: string }[] {
  const modules = useModules();
  return listedModules(modules.data?.modules).map((module) => ({
    to: `/m/${module.id}`,
    label: module.manifest!.name,
    icon: module.manifest!.icon ?? '◇',
  }));
}

/** Buttons modules add to the viewer, for the kind of file on screen. */
export function useModuleViewerActions(kind: 'image' | 'video' | 'audio' | null) {
  const modules = useModules();
  if (!kind) return [];
  return (modules.data?.modules ?? [])
    .filter((module) => module.ok && module.enabled)
    .flatMap((module) =>
      (module.manifest?.contributes?.viewerActions ?? [])
        .filter((action) => !action.kinds || action.kinds.includes(kind))
        .map((action) => ({
          moduleId: module.id,
          id: action.id,
          label: action.label,
          icon: module.manifest?.icon ?? '◇',
        })),
    );
}
