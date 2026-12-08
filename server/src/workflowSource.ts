import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { assertApiWorkflow, isUiWorkflow, uiToApiWorkflow } from '@latent/shared';
import type { ApiWorkflow, ObjectInfo, WorkflowReread } from '@latent/shared';

import type { Store } from './db.js';

/**
 * A workflow file as the graph Latent runs.
 *
 * An editor-format file is converted. That is where groups, App Mode and
 * subgraphs are read. An API-format export is checked and taken as it is.
 */
export function convertWorkflow(parsed: unknown, objectInfo: ObjectInfo): ApiWorkflow {
  return isUiWorkflow(parsed) ? uiToApiWorkflow(parsed, objectInfo) : assertApiWorkflow(parsed);
}

/**
 * The workflow read again from where it came from.
 *
 * A scanned workflow is read from its file in the ComfyUI folder, so a
 * change saved in ComfyUI arrives without a full scan. An uploaded one is
 * converted again from the copy kept at upload, so a fix to the converter
 * reaches it too. When neither exists (an upload from before copies were
 * kept) the graph comes back as `null` and the note says what to do.
 *
 * A file that has gone or no longer reads is reported, not thrown: the
 * refresh still rebuilds the form from the stored graph.
 */
export async function rereadWorkflow(
  store: Store,
  id: string,
  objectInfo: ObjectInfo,
): Promise<{ graph: ApiWorkflow | null; reread: WorkflowReread }> {
  const source = store.getWorkflowSource(id);
  if (source?.path) {
    try {
      const parsed: unknown = JSON.parse(await readFile(source.path, 'utf8'));
      return { graph: convertWorkflow(parsed, objectInfo), reread: { from: 'file' } };
    } catch (error) {
      return {
        graph: null,
        reread: {
          from: 'none',
          note: `Could not read ${basename(source.path)} again: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      };
    }
  }
  if (source?.json != null) {
    try {
      return { graph: convertWorkflow(source.json, objectInfo), reread: { from: 'upload' } };
    } catch (error) {
      return {
        graph: null,
        reread: {
          from: 'none',
          note: `Could not convert the uploaded file again: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      };
    }
  }
  return {
    graph: null,
    reread: {
      from: 'none',
      note: 'Uploaded before Latent kept a copy of the file. Upload it once more and Refresh will re-read it from then on.',
    },
  };
}
