import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

import {
  buildParamSchema,
  defaultValues,
  isUiWorkflow,
  poolFields,
  trimDefinitions,
  UiWorkflowError,
  WorkflowFormatError,
} from '@latent/shared';
import type {
  CreateWorkflowRequest,
  ObjectInfo,
  ParamSchema,
  UpdateWorkflowRequest,
  WorkflowDetail,
} from '@latent/shared';

import type { AppContext } from './context.js';
import { resolveSchema } from '../formSchema.js';
import { convertWorkflow, rereadWorkflow } from '../workflowSource.js';

export function registerWorkflowRoutes(app: FastifyInstance, ctx: AppContext): void {
  /** The schema as the form shows it: arranged generally, then per workflow. */
  const withOverrides = (detail: WorkflowDetail): WorkflowDetail => ({
    ...detail,
    schema: resolveSchema(ctx.store, detail.schema, detail.overrides),
  });

  app.get('/api/workflows', async () => ctx.store.listWorkflows());

  /**
   * Import every workflow saved in the ComfyUI installation.
   *
   * Imported hidden, so the generate picker stays short; Settings is where they
   * are switched on.
   */
  app.post('/api/workflows/scan', async () => ctx.workflowScanner.scan());

  /**
   * Every distinct field across the workflows in use, for the arrangement.
   *
   * Answered here rather than by the client fetching all of them: reading a
   * whole installation gives dozens of workflows, and a phone asking for each
   * one's graph to count its fields would move megabytes to produce a list of
   * names. The schemas are the derived ones — the pool is what *exists*, before
   * anything has an opinion about it.
   */
  app.get('/api/workflows/fields', async () => {
    const schemas = ctx.store
      .listWorkflows()
      .filter((workflow) => workflow.visible)
      .map((workflow) => ctx.store.getWorkflow(workflow.id)?.schema)
      .filter((schema): schema is ParamSchema => schema !== undefined);
    return poolFields(schemas);
  });

  app.get<{ Params: { id: string } }>('/api/workflows/:id', async (request, reply) => {
    const detail = ctx.store.getWorkflow(request.params.id);
    if (!detail) return reply.code(404).send({ error: 'Workflow not found' });
    return withOverrides(detail);
  });

  app.post<{ Body: CreateWorkflowRequest }>('/api/workflows', async (request, reply) => {
    const { name, graph } = request.body ?? {};

    if (typeof name !== 'string' || name.trim() === '') {
      return reply.code(400).send({ error: 'A workflow name is required' });
    }

    // Without object_info we can still build a usable schema (types inferred
    // from the literal values), so an offline ComfyUI doesn't block an import.
    let objectInfo: ObjectInfo = {};
    try {
      objectInfo = await ctx.orchestrator.objectInfo();
    } catch {
      /*
       * The editor's own format is the exception: only ComfyUI knows what its
       * values belong to. Converted against nothing, every node in it came back
       * as one "this ComfyUI does not have".
       */
      if (isUiWorkflow(graph)) {
        return reply.code(503).send({
          error:
            'ComfyUI is not answering, and Latent needs it to read this file. Nothing is ' +
            'wrong with the workflow. If ComfyUI is still starting, wait until it is ' +
            'ready and import again.',
        });
      }
      app.log.warn('Importing a workflow without /object_info — ComfyUI is unreachable');
    }

    let parsedGraph;
    try {
      /*
       * A file saved by the editor rather than exported through "Save (API)"
       * is a different shape entirely. Converting it here means the file the
       * user actually has on disk is the file they can import.
       */
      try {
        parsedGraph = convertWorkflow(graph, objectInfo);
      } catch (error) {
        if (!(error instanceof UiWorkflowError)) throw error;
        // The definitions are kept for a minute, and a node pack installed
        // since then is not in them: asked again before a node is called missing.
        objectInfo = await ctx.orchestrator.objectInfo(true);
        parsedGraph = convertWorkflow(graph, objectInfo);
      }
    } catch (error) {
      if (error instanceof WorkflowFormatError || error instanceof UiWorkflowError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }

    const schema = buildParamSchema(parsedGraph, objectInfo);
    const id = randomUUID();
    ctx.store.insertWorkflow({
      id,
      name: name.trim(),
      graph: parsedGraph,
      schema,
      lastValues: defaultValues(schema),
      sourceJson: graph,
    });

    // If a previous install arranged this workflow's form, take that back
    // rather than making the user rebuild it after a clean start.
    ctx.stateFiles.adopt(id, name.trim());

    const detail = ctx.store.getWorkflow(id);
    return reply.code(201).send(detail ? withOverrides(detail) : null);
  });

  app.patch<{ Params: { id: string }; Body: UpdateWorkflowRequest }>(
    '/api/workflows/:id',
    async (request, reply) => {
      const existing = ctx.store.getWorkflow(request.params.id);
      if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

      const { name, overrides, lastValues, visible } = request.body ?? {};
      if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
        return reply.code(400).send({ error: 'Workflow name cannot be empty' });
      }

      ctx.store.updateWorkflow(request.params.id, {
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(overrides !== undefined ? { overrides } : {}),
        ...(lastValues !== undefined ? { lastValues } : {}),
      });
      if (typeof visible === 'boolean') ctx.store.setWorkflowVisible(request.params.id, visible);

      const detail = ctx.store.getWorkflow(request.params.id);
      return detail ? withOverrides(detail) : reply.code(404).send({ error: 'Workflow not found' });
    },
  );

  /**
   * Re-derive the schema from the current `/object_info`.
   *
   * Needed after installing a model or a custom node: the stored combo option
   * lists are a snapshot of what existed at import time. User overrides are
   * stored separately and survive untouched.
   */
  app.post<{ Params: { id: string } }>('/api/workflows/:id/rescan', async (request, reply) => {
    const existing = ctx.store.getWorkflow(request.params.id);
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    const objectInfo = await ctx.orchestrator.objectInfo(true);
    // The workflow itself first, then the form from it: a change saved in
    // ComfyUI (App Mode, groups, a new node) is part of what "refresh" means.
    const { graph, reread } = await rereadWorkflow(ctx.store, request.params.id, objectInfo);
    const schema = buildParamSchema(graph ?? existing.graph, objectInfo);
    ctx.store.updateWorkflow(request.params.id, { ...(graph ? { graph } : {}), schema });

    const detail = ctx.store.getWorkflow(request.params.id);
    return detail
      ? { ...withOverrides(detail), reread }
      : reply.code(404).send({ error: 'Workflow not found' });
  });

  /**
   * What ComfyUI says about the nodes in one workflow, for drawing it.
   *
   * Only the node types in this graph, and without their option lists — a
   * checkpoint loader's lists every checkpoint on the machine, which the view
   * never shows. With ComfyUI unreachable and nothing cached the answer is
   * empty, and the view draws what the graph alone says.
   */
  app.get<{ Params: { id: string } }>('/api/workflows/:id/definitions', async (request, reply) => {
    const existing = ctx.store.getWorkflow(request.params.id);
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });
    let objectInfo: ObjectInfo = {};
    try {
      objectInfo = await ctx.orchestrator.objectInfo();
    } catch (error) {
      app.log.warn({ err: error }, 'No node definitions for the workflow view');
    }
    return trimDefinitions(existing.graph, objectInfo);
  });

  app.delete<{ Params: { id: string } }>('/api/workflows/:id', async (request, reply) => {
    if (!ctx.store.getWorkflow(request.params.id)) {
      return reply.code(404).send({ error: 'Workflow not found' });
    }
    ctx.store.deleteWorkflow(request.params.id);
    return reply.code(204).send();
  });
}
