import { Type } from "@earendil-works/pi-ai";
import { defineTool, type Extension } from "@earendil-works/pi-durable";
import {
  compileCanvasSpec,
  type CanvasSceneData,
  type CanvasSpec,
} from "../../../shared/canvas";
import type { Operation } from "./protocol";

export const CANVAS_TOOL_NAMES = [
  "canvas_draw_table",
  "canvas_draw_timeline",
  "canvas_draw_diagram",
  "canvas_draw_note",
] as const;

export interface CanvasToolsHost {
  beforeTool(toolName?: string): Promise<Operation>;
  saveCanvasCard(spec: CanvasSpec, scene: CanvasSceneData): Promise<void>;
}

const ok = (data: unknown) => ({
  output: [{ type: "text" as const, text: JSON.stringify(data) }],
});

const citationIdsSchema = Type.Optional(
  Type.Array(Type.Integer({ minimum: 1, maximum: 999 }), { maxItems: 12 }),
);

function clip(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function cleanIds(ids?: number[]): number[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0 && n < 1000))].slice(0, 12);
}

export function canvasTools(host: CanvasToolsHost): Extension {
  const commit = async (op: Operation, spec: CanvasSpec) => {
    const seed = op.request.canvasItemId ?? op.id;
    const scene = compileCanvasSpec(spec, seed);
    await host.saveCanvasCard(spec, scene);
    return {
      ok: true,
      kind: spec.kind,
      title: spec.title,
      width: scene.width,
      height: scene.height,
      elementCount: scene.elements.length,
    };
  };

  return {
    name: "reader.canvas_tools",
    tools: [
      defineTool({
        name: "canvas_draw_table",
        description:
          "Compile and draw a structured handwritten table onto the Excalidraw paper card beside the reader's highlight. Use for timetables, comparisons, entity lists, chronologies, and structured summaries. Include exact tool citation numbers [n] in rowCitations when facts came from retrieved book passages.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          columns: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { minItems: 2, maxItems: 8 }),
          rows: Type.Array(
            Type.Array(Type.String({ maxLength: 300 }), { minItems: 1, maxItems: 8 }),
            { minItems: 1, maxItems: 40 },
          ),
          rowCitations: Type.Optional(
            Type.Array(Type.Array(Type.Integer({ minimum: 1, maximum: 999 }), { maxItems: 8 }), { maxItems: 40 }),
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, columns, rows, rowCitations, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_table");
          context.abortSignal?.throwIfAborted();
          const cols = columns.map((c) => clip(c, 60)).filter(Boolean).slice(0, 8);
          if (cols.length < 2) {
            return { ...ok({ error: "Provide at least 2 non-empty column headers." }), isError: true };
          }
          const cleanRows = rows
            .slice(0, 40)
            .map((row) => cols.map((_, idx) => clip(row[idx], 300)));
          if (!cleanRows.length) {
            return { ...ok({ error: "Provide at least 1 row." }), isError: true };
          }
          const cleanCites = rowCitations?.slice(0, cleanRows.length).map(cleanIds);
          const spec: CanvasSpec = {
            kind: "table",
            title: clip(title, 120),
            columns: cols,
            rows: cleanRows,
            ...(cleanCites?.some((c) => c.length) ? { rowCitations: cleanCites } : {}),
            footer: clip(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_timeline",
        description:
          "Compile and draw a vertical handwritten timeline onto the Excalidraw paper card. Best for chronological events, historical developments, plot arcs, and biographies. Pass citationIds from retrieved passages.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          events: Type.Array(
            Type.Object({
              time: Type.String({ minLength: 1, maxLength: 60 }),
              label: Type.String({ minLength: 1, maxLength: 140 }),
              detail: Type.Optional(Type.String({ maxLength: 260 })),
              citationIds: citationIdsSchema,
            }),
            { minItems: 1, maxItems: 32 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, events, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_timeline");
          context.abortSignal?.throwIfAborted();
          const cleanEvents = events
            .slice(0, 32)
            .map((ev) => ({
              time: clip(ev.time, 60),
              label: clip(ev.label, 140),
              ...(clip(ev.detail, 260) ? { detail: clip(ev.detail, 260) } : {}),
              ...(cleanIds(ev.citationIds).length ? { citationIds: cleanIds(ev.citationIds) } : {}),
            }))
            .filter((ev) => ev.time && ev.label);
          if (!cleanEvents.length) {
            return { ...ok({ error: "Provide at least 1 timeline event." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "timeline",
            title: clip(title, 120),
            events: cleanEvents,
            footer: clip(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_diagram",
        description:
          "Compile and draw a directed concept/relationship/flow diagram onto the Excalidraw paper card. Best for causal chains, institutional structures, faction relationships, and logical arguments.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          direction: Type.Optional(Type.Union([Type.Literal("TB"), Type.Literal("LR")])),
          nodes: Type.Array(
            Type.Object({
              id: Type.String({ minLength: 1, maxLength: 40 }),
              label: Type.String({ minLength: 1, maxLength: 100 }),
              group: Type.Optional(Type.String({ maxLength: 40 })),
              citationIds: citationIdsSchema,
            }),
            { minItems: 2, maxItems: 20 },
          ),
          edges: Type.Array(
            Type.Object({
              from: Type.String({ minLength: 1, maxLength: 40 }),
              to: Type.String({ minLength: 1, maxLength: 40 }),
              label: Type.Optional(Type.String({ maxLength: 40 })),
            }),
            { maxItems: 40 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, direction, nodes, edges, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_diagram");
          context.abortSignal?.throwIfAborted();
          const cleanNodes = nodes.slice(0, 20).map((n) => ({
            id: clip(n.id, 40),
            label: clip(n.label, 100),
            ...(clip(n.group, 40) ? { group: clip(n.group, 40) } : {}),
            ...(cleanIds(n.citationIds).length ? { citationIds: cleanIds(n.citationIds) } : {}),
          })).filter((n) => n.id && n.label);
          if (cleanNodes.length < 2) {
            return { ...ok({ error: "Provide at least 2 valid diagram nodes." }), isError: true };
          }
          const validIds = new Set(cleanNodes.map((n) => n.id));
          const cleanEdges = edges
            .slice(0, 40)
            .map((e) => ({
              from: clip(e.from, 40),
              to: clip(e.to, 40),
              ...(clip(e.label, 40) ? { label: clip(e.label, 40) } : {}),
            }))
            .filter((e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to);
          const spec: CanvasSpec = {
            kind: "diagram",
            title: clip(title, 120),
            direction: direction === "LR" ? "LR" : "TB",
            nodes: cleanNodes,
            edges: cleanEdges,
            footer: clip(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_note",
        description:
          "Compile and draw a structured study card with titled sections onto the Excalidraw paper card. Use for conceptual breakdowns, argument outlines, or multi-point takeaways when a table/timeline/diagram is not the best fit.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          blocks: Type.Array(
            Type.Object({
              heading: Type.Optional(Type.String({ maxLength: 80 })),
              body: Type.String({ minLength: 1, maxLength: 500 }),
              citationIds: citationIdsSchema,
            }),
            { minItems: 1, maxItems: 20 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, blocks, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_note");
          context.abortSignal?.throwIfAborted();
          const cleanBlocks = blocks
            .slice(0, 20)
            .map((b) => ({
              ...(clip(b.heading, 80) ? { heading: clip(b.heading, 80) } : {}),
              body: clip(b.body, 500),
              ...(cleanIds(b.citationIds).length ? { citationIds: cleanIds(b.citationIds) } : {}),
            }))
            .filter((b) => b.body);
          if (!cleanBlocks.length) {
            return { ...ok({ error: "Provide at least 1 content block." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "freeform",
            title: clip(title, 120),
            blocks: cleanBlocks,
            footer: clip(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
    ],
  };
}
