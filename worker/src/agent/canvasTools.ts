import { Type } from "@earendil-works/pi-ai";
import { defineTool, type Extension } from "@earendil-works/pi-durable";
import {
  CANVAS_TONES,
  compileCanvasSpec,
  compileCustomSceneWithDiagnostics,
  stripInlineCitationMarkers,
  type CanvasPrimitive,
  type CanvasSceneData,
  type CanvasSpec,
  type CanvasTone,
} from "../../../shared/canvas";
import type { Operation } from "./protocol";

export const CANVAS_TOOL_NAMES = [
  "canvas_draw_table",
  "canvas_draw_timeline",
  "canvas_draw_diagram",
  "canvas_draw_note",
  "canvas_draw_matrix",
  "canvas_draw_cycle",
  "canvas_draw_bar_chart",
  "canvas_draw_venn",
  "canvas_draw_mermaid",
  "canvas_draw_scene",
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

function clipText(value: unknown, max: number): string {
  return stripInlineCitationMarkers(String(value ?? "")).slice(0, max);
}

const toneNames = Object.keys(CANVAS_TONES) as CanvasTone[];
const toneSchema = Type.Optional(Type.Union(toneNames.map((t) => Type.Literal(t))));
const strokeStyleSchema = Type.Optional(Type.Union([Type.Literal("solid"), Type.Literal("dashed"), Type.Literal("dotted")]));
const fillStyleSchema = Type.Optional(Type.Union([Type.Literal("solid"), Type.Literal("hachure"), Type.Literal("cross-hatch")]));
const alignSchema = Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right")]));
const pointTupleSchema = Type.Array(Type.Number(), { minItems: 2, maxItems: 2 });

function safeTone(value: unknown): CanvasTone | undefined {
  return typeof value === "string" && Object.hasOwn(CANVAS_TONES, value) ? (value as CanvasTone) : undefined;
}

function stripMermaidFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:mermaid)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  return (match ? match[1] : trimmed).trim();
}

function cleanPointList(raw: unknown, max: number): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const out: [number, number][] = [];
  for (const pt of raw) {
    if (out.length >= max) break;
    if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      out.push([Number(pt[0]), Number(pt[1])]);
    }
  }
  return out;
}

/** Keep only unique citation numbers that were genuinely returned by retrieval tools in this operation. */
function filterCitations(ids: number[] | undefined, validIds: Set<number>): number[] {
  if (!Array.isArray(ids) || !validIds.size) return [];
  return [...new Set(ids.filter((n) => Number.isInteger(n) && validIds.has(n)))].sort((a, b) => a - b).slice(0, 12);
}

export function canvasTools(host: CanvasToolsHost): Extension {
  const commit = async (op: Operation, spec: CanvasSpec) => {
    const seed = op.request.canvasItemId ?? op.id;
    if (spec.kind === "scene") {
      const { scene, warnings } = compileCustomSceneWithDiagnostics(spec, seed);
      await host.saveCanvasCard(spec, scene);
      return {
        ok: true,
        kind: spec.kind,
        title: spec.title,
        width: scene.width,
        height: scene.height,
        elementCount: scene.elements.length,
        ...(warnings.length ? { warnings } : {}),
      };
    }
    const scene = compileCanvasSpec(spec, seed);
    await host.saveCanvasCard(spec, scene);
    return {
      ok: true,
      kind: spec.kind,
      title: spec.title,
      width: scene.width,
      height: scene.height,
      elementCount: scene.elements.length,
      ...(spec.kind === "mermaid"
        ? { note: "Saved Mermaid spec. The browser upgrades it to native editable Excalidraw elements automatically." }
        : {}),
    };
  };

  return {
    name: "reader.canvas_tools",
    tools: [
      defineTool({
        name: "canvas_draw_table",
        description:
          "Compile and draw a structured handwritten table onto the Excalidraw paper card beside the reader's highlight. Do NOT type [n] citation tags inside cell text; pass verified retrieved source numbers in rowCitations only when book retrieval tools were used.",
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
          const validIds = new Set(op.citationIds);
          const cols = columns.map((c) => clipText(c, 60)).filter(Boolean).slice(0, 8);
          if (cols.length < 2) {
            return { ...ok({ error: "Provide at least 2 non-empty column headers." }), isError: true };
          }
          const cleanRows = rows
            .slice(0, 40)
            .map((row) => cols.map((_, idx) => clipText(row[idx], 300)));
          if (!cleanRows.length) {
            return { ...ok({ error: "Provide at least 1 row." }), isError: true };
          }
          const cleanCites = rowCitations?.slice(0, cleanRows.length).map((ids) => filterCitations(ids, validIds));
          const spec: CanvasSpec = {
            kind: "table",
            title: clipText(title, 120) || clip(title, 120),
            columns: cols,
            rows: cleanRows,
            ...(cleanCites?.some((c) => c.length) ? { rowCitations: cleanCites } : {}),
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_timeline",
        description:
          "Compile and draw a vertical handwritten timeline onto the Excalidraw paper card. Do NOT type [n] citation tags inside event text; pass verified retrieved source numbers in citationIds only.",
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
          const validIds = new Set(op.citationIds);
          const cleanEvents = events
            .slice(0, 32)
            .map((ev) => ({
              time: clipText(ev.time, 60),
              label: clipText(ev.label, 140),
              ...(clipText(ev.detail, 260) ? { detail: clipText(ev.detail, 260) } : {}),
              ...(filterCitations(ev.citationIds, validIds).length ? { citationIds: filterCitations(ev.citationIds, validIds) } : {}),
            }))
            .filter((ev) => ev.time && ev.label);
          if (!cleanEvents.length) {
            return { ...ok({ error: "Provide at least 1 timeline event." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "timeline",
            title: clipText(title, 120) || clip(title, 120),
            events: cleanEvents,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_diagram",
        description:
          "Compile and draw a directed concept/relationship/flow diagram onto the Excalidraw paper card. Do NOT type [n] citation tags inside node text; pass verified source numbers in citationIds only.",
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
          const validIds = new Set(op.citationIds);
          const cleanNodes = nodes.slice(0, 20).map((n) => ({
            id: clip(n.id, 40),
            label: clipText(n.label, 100),
            ...(clipText(n.group, 40) ? { group: clipText(n.group, 40) } : {}),
            ...(filterCitations(n.citationIds, validIds).length ? { citationIds: filterCitations(n.citationIds, validIds) } : {}),
          })).filter((n) => n.id && n.label);
          if (cleanNodes.length < 2) {
            return { ...ok({ error: "Provide at least 2 valid diagram nodes." }), isError: true };
          }
          const nodeIds = new Set(cleanNodes.map((n) => n.id));
          const cleanEdges = edges
            .slice(0, 40)
            .map((e) => ({
              from: clip(e.from, 40),
              to: clip(e.to, 40),
              ...(clipText(e.label, 40) ? { label: clipText(e.label, 40) } : {}),
            }))
            .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to);
          const spec: CanvasSpec = {
            kind: "diagram",
            title: clipText(title, 120) || clip(title, 120),
            direction: direction === "LR" ? "LR" : "TB",
            nodes: cleanNodes,
            edges: cleanEdges,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_note",
        description:
          "Compile and draw a structured study card with titled sections onto the Excalidraw paper card. Do NOT type [n] citation tags inside body text; pass verified source numbers in citationIds only.",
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
          const validIds = new Set(op.citationIds);
          const cleanBlocks = blocks
            .slice(0, 20)
            .map((b) => ({
              ...(clipText(b.heading, 80) ? { heading: clipText(b.heading, 80) } : {}),
              body: clipText(b.body, 500),
              ...(filterCitations(b.citationIds, validIds).length ? { citationIds: filterCitations(b.citationIds, validIds) } : {}),
            }))
            .filter((b) => b.body);
          if (!cleanBlocks.length) {
            return { ...ok({ error: "Provide at least 1 content block." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "freeform",
            title: clipText(title, 120) || clip(title, 120),
            blocks: cleanBlocks,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_matrix",
        description:
          "Compile and draw a 2x2 quadrant matrix (quadrants order: [top-left, top-right, bottom-left, bottom-right]) onto the handwritten Excalidraw card. Do NOT type [n] citation tags inside labels/items; pass verified source numbers in citationIds only.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          xAxis: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { minItems: 2, maxItems: 2 })),
          yAxis: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { minItems: 2, maxItems: 2 })),
          quadrants: Type.Array(
            Type.Object({
              label: Type.String({ minLength: 1, maxLength: 60 }),
              items: Type.Array(Type.String({ maxLength: 140 }), { maxItems: 8 }),
              tone: toneSchema,
              citationIds: citationIdsSchema,
            }),
            { minItems: 2, maxItems: 4 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, xAxis, yAxis, quadrants, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_matrix");
          context.abortSignal?.throwIfAborted();
          const validIds = new Set(op.citationIds);
          const cleanQuads = quadrants.slice(0, 4).map((q) => {
            const cites = filterCitations(q.citationIds, validIds);
            return {
              label: clipText(q.label, 60),
              items: q.items.slice(0, 8).map((it) => clipText(it, 140)).filter(Boolean),
              ...(safeTone(q.tone) ? { tone: safeTone(q.tone) } : {}),
              ...(cites.length ? { citationIds: cites } : {}),
            };
          }).filter((q) => q.label);
          if (cleanQuads.length < 2) {
            return { ...ok({ error: "Provide at least 2 quadrants." }), isError: true };
          }
          const cleanX = xAxis?.length === 2 ? ([clipText(xAxis[0], 40), clipText(xAxis[1], 40)] as [string, string]) : undefined;
          const cleanY = yAxis?.length === 2 ? ([clipText(yAxis[0], 40), clipText(yAxis[1], 40)] as [string, string]) : undefined;
          const spec: CanvasSpec = {
            kind: "matrix",
            title: clipText(title, 120) || clip(title, 120),
            ...(cleanX && (cleanX[0] || cleanX[1]) ? { xAxis: cleanX } : {}),
            ...(cleanY && (cleanY[0] || cleanY[1]) ? { yAxis: cleanY } : {}),
            quadrants: cleanQuads,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_cycle",
        description:
          "Compile and draw a radial flywheel / feedback loop diagram (3-8 ordered steps connected clockwise by border-snapped arrows). Do NOT type [n] citation tags inside step text; pass verified source numbers in citationIds only.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          steps: Type.Array(
            Type.Object({
              label: Type.String({ minLength: 1, maxLength: 80 }),
              detail: Type.Optional(Type.String({ maxLength: 140 })),
              citationIds: citationIdsSchema,
            }),
            { minItems: 3, maxItems: 8 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, steps, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_cycle");
          context.abortSignal?.throwIfAborted();
          const validIds = new Set(op.citationIds);
          const cleanSteps = steps.slice(0, 8).map((st) => {
            const cites = filterCitations(st.citationIds, validIds);
            const detail = clipText(st.detail, 140);
            return {
              label: clipText(st.label, 80),
              ...(detail ? { detail } : {}),
              ...(cites.length ? { citationIds: cites } : {}),
            };
          }).filter((st) => st.label);
          if (cleanSteps.length < 3) {
            return { ...ok({ error: "Provide at least 3 cycle steps." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "cycle",
            title: clipText(title, 120) || clip(title, 120),
            steps: cleanSteps,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_bar_chart",
        description:
          "Compile and draw a horizontal bar chart comparing quantitative values from the text. Do NOT invent numbers or type [n] citation tags inside labels/notes.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          unit: Type.Optional(Type.String({ maxLength: 24 })),
          bars: Type.Array(
            Type.Object({
              label: Type.String({ minLength: 1, maxLength: 80 }),
              value: Type.Number(),
              note: Type.Optional(Type.String({ maxLength: 140 })),
              tone: toneSchema,
              citationIds: citationIdsSchema,
            }),
            { minItems: 2, maxItems: 18 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, unit, bars, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_bar_chart");
          context.abortSignal?.throwIfAborted();
          const validIds = new Set(op.citationIds);
          const cleanBars = bars.slice(0, 18)
            .filter((b) => Number.isFinite(b.value))
            .map((b) => {
              const cites = filterCitations(b.citationIds, validIds);
              const note = clipText(b.note, 140);
              return {
                label: clipText(b.label, 80),
                value: Number(b.value),
                ...(note ? { note } : {}),
                ...(safeTone(b.tone) ? { tone: safeTone(b.tone) } : {}),
                ...(cites.length ? { citationIds: cites } : {}),
              };
            })
            .filter((b) => b.label);
          if (cleanBars.length < 2) {
            return { ...ok({ error: "Provide at least 2 valid numeric bars." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "bar_chart",
            title: clipText(title, 120) || clip(title, 120),
            ...(clipText(unit, 24) ? { unit: clipText(unit, 24) } : {}),
            bars: cleanBars,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_venn",
        description:
          "Compile and draw a 2- or 3-circle Venn diagram comparing overlapping concepts, groups, or forces. Do NOT type [n] citation tags inside labels/items.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          sets: Type.Array(
            Type.Object({
              label: Type.String({ minLength: 1, maxLength: 60 }),
              items: Type.Optional(Type.Array(Type.String({ maxLength: 80 }), { maxItems: 5 })),
              tone: toneSchema,
              citationIds: citationIdsSchema,
            }),
            { minItems: 2, maxItems: 3 },
          ),
          overlap: Type.Optional(Type.String({ maxLength: 120 })),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, sets, overlap, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_venn");
          context.abortSignal?.throwIfAborted();
          const validIds = new Set(op.citationIds);
          const cleanSets = sets.slice(0, 3).map((s) => {
            const cites = filterCitations(s.citationIds, validIds);
            const items = (s.items ?? []).slice(0, 5).map((it) => clipText(it, 80)).filter(Boolean);
            return {
              label: clipText(s.label, 60),
              ...(items.length ? { items } : {}),
              ...(safeTone(s.tone) ? { tone: safeTone(s.tone) } : {}),
              ...(cites.length ? { citationIds: cites } : {}),
            };
          }).filter((s) => s.label);
          if (cleanSets.length < 2) {
            return { ...ok({ error: "Provide 2 or 3 Venn sets." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "venn",
            title: clipText(title, 120) || clip(title, 120),
            sets: cleanSets,
            ...(clipText(overlap, 120) ? { overlap: clipText(overlap, 120) } : {}),
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_mermaid",
        description:
          "Render any Mermaid diagram (flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram) which the browser automatically upgrades into native editable handwritten Excalidraw shapes. Pass valid Mermaid syntax without markdown fences or [n] citation tags.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          source: Type.String({ minLength: 6, maxLength: 12000 }),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, source, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_mermaid");
          context.abortSignal?.throwIfAborted();
          const cleaned = stripMermaidFence(source).slice(0, 12000);
          if (cleaned.length < 6) {
            return { ...ok({ error: "Provide valid Mermaid diagram syntax." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "mermaid",
            title: clipText(title, 120) || clip(title, 120),
            source: cleaned,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
      defineTool({
        name: "canvas_draw_scene",
        description:
          "Open-ended primitive composer for ANY bespoke visual layout (mind maps, concentric rings, layered architecture, battle formations, pyramids, swimlanes, sketches, annotations). Supports rect/ellipse/diamond/text/line/arrow/path with named warm tones (paper, cream, header, ochre, amber, sage, slate, rust, plum, ink, muted). Arrows/lines accept `from` and `to` shape IDs for automatic border-snapping. Returns spatial `warnings` (shape_overlap, missing_binding, invalid_path, extreme_aspect); if warnings appear, fix coordinates and call canvas_draw_scene once more.",
        parameters: Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          subtitle: Type.Optional(Type.String({ maxLength: 160 })),
          primitives: Type.Array(
            Type.Object({
              type: Type.Union([
                Type.Literal("rect"),
                Type.Literal("ellipse"),
                Type.Literal("diamond"),
                Type.Literal("text"),
                Type.Literal("line"),
                Type.Literal("arrow"),
                Type.Literal("path"),
              ]),
              id: Type.Optional(Type.String({ maxLength: 40 })),
              x: Type.Optional(Type.Number()),
              y: Type.Optional(Type.Number()),
              w: Type.Optional(Type.Number()),
              h: Type.Optional(Type.Number()),
              x1: Type.Optional(Type.Number()),
              y1: Type.Optional(Type.Number()),
              x2: Type.Optional(Type.Number()),
              y2: Type.Optional(Type.Number()),
              from: Type.Optional(Type.String({ maxLength: 40 })),
              to: Type.Optional(Type.String({ maxLength: 40 })),
              points: Type.Optional(Type.Array(pointTupleSchema, { maxItems: 120 })),
              label: Type.Optional(Type.String({ maxLength: 160 })),
              sublabel: Type.Optional(Type.String({ maxLength: 200 })),
              text: Type.Optional(Type.String({ maxLength: 400 })),
              tone: toneSchema,
              fill: Type.Optional(Type.String({ maxLength: 20 })),
              stroke: Type.Optional(Type.String({ maxLength: 20 })),
              color: Type.Optional(Type.String({ maxLength: 20 })),
              strokeWidth: Type.Optional(Type.Number({ minimum: 0.5, maximum: 8 })),
              fillStyle: fillStyleSchema,
              strokeStyle: strokeStyleSchema,
              round: Type.Optional(Type.Boolean()),
              startArrow: Type.Optional(Type.Boolean()),
              endArrow: Type.Optional(Type.Boolean()),
              closed: Type.Optional(Type.Boolean()),
              roughness: Type.Optional(Type.Number({ minimum: 0, maximum: 3 })),
              opacity: Type.Optional(Type.Number({ minimum: 10, maximum: 100 })),
              fontSize: Type.Optional(Type.Number({ minimum: 10, maximum: 34 })),
              align: alignSchema,
              citationIds: citationIdsSchema,
            }),
            { minItems: 1, maxItems: 160 },
          ),
          footer: Type.Optional(Type.String({ maxLength: 160 })),
        }),
        replay: "safe",
        execute: async ({ title, subtitle, primitives, footer }, _api, context) => {
          const op = await host.beforeTool("canvas_draw_scene");
          context.abortSignal?.throwIfAborted();
          const validIds = new Set(op.citationIds);
          const cleanPrimitives: CanvasPrimitive[] = [];
          for (const p of primitives.slice(0, 160)) {
            const cites = filterCitations(p.citationIds, validIds);
            const id = p.id ? clip(p.id, 40) : undefined;
            const tone = safeTone(p.tone);
            if (p.type === "rect" || p.type === "ellipse" || p.type === "diamond") {
              cleanPrimitives.push({
                type: p.type,
                ...(id ? { id } : {}),
                x: Number.isFinite(p.x) ? Number(p.x) : 0,
                y: Number.isFinite(p.y) ? Number(p.y) : 0,
                w: Number.isFinite(p.w) ? Number(p.w) : 140,
                h: Number.isFinite(p.h) ? Number(p.h) : 64,
                ...(p.label ? { label: clipText(p.label, 160) } : {}),
                ...(p.sublabel ? { sublabel: clipText(p.sublabel, 200) } : {}),
                ...(tone ? { tone } : {}),
                ...(p.fill ? { fill: clip(p.fill, 20) } : {}),
                ...(p.stroke ? { stroke: clip(p.stroke, 20) } : {}),
                ...(p.strokeWidth !== undefined ? { strokeWidth: p.strokeWidth } : {}),
                ...(p.fillStyle ? { fillStyle: p.fillStyle } : {}),
                ...(p.strokeStyle ? { strokeStyle: p.strokeStyle } : {}),
                ...(p.round !== undefined ? { round: p.round } : {}),
                ...(p.roughness !== undefined ? { roughness: p.roughness } : {}),
                ...(p.opacity !== undefined ? { opacity: p.opacity } : {}),
                ...(p.fontSize !== undefined ? { fontSize: p.fontSize } : {}),
                ...(p.align ? { align: p.align } : {}),
                ...(cites.length ? { citationIds: cites } : {}),
              });
            } else if (p.type === "text") {
              const txt = clipText(p.text ?? p.label, 400);
              if (!txt) continue;
              cleanPrimitives.push({
                type: "text",
                ...(id ? { id } : {}),
                x: Number.isFinite(p.x) ? Number(p.x) : 0,
                y: Number.isFinite(p.y) ? Number(p.y) : 0,
                ...(Number.isFinite(p.w) ? { w: Number(p.w) } : {}),
                text: txt,
                ...(p.fontSize !== undefined ? { fontSize: p.fontSize } : {}),
                ...(tone ? { tone } : {}),
                ...(p.color ? { color: clip(p.color, 20) } : {}),
                ...(p.align ? { align: p.align } : {}),
                ...(cites.length ? { citationIds: cites } : {}),
              });
            } else if (p.type === "line" || p.type === "arrow") {
              const pts = cleanPointList(p.points, 64);
              cleanPrimitives.push({
                type: p.type,
                ...(id ? { id } : {}),
                ...(p.from ? { from: clip(p.from, 40) } : {}),
                ...(p.to ? { to: clip(p.to, 40) } : {}),
                ...(Number.isFinite(p.x1) ? { x1: Number(p.x1) } : {}),
                ...(Number.isFinite(p.y1) ? { y1: Number(p.y1) } : {}),
                ...(Number.isFinite(p.x2) ? { x2: Number(p.x2) } : {}),
                ...(Number.isFinite(p.y2) ? { y2: Number(p.y2) } : {}),
                ...(pts.length >= 2 ? { points: pts } : {}),
                ...(p.label ? { label: clipText(p.label, 160) } : {}),
                ...(tone ? { tone } : {}),
                ...(p.stroke ? { stroke: clip(p.stroke, 20) } : {}),
                ...(p.strokeWidth !== undefined ? { strokeWidth: p.strokeWidth } : {}),
                ...(p.strokeStyle ? { strokeStyle: p.strokeStyle } : {}),
                ...(p.startArrow !== undefined ? { startArrow: p.startArrow } : {}),
                ...(p.endArrow !== undefined ? { endArrow: p.endArrow } : {}),
                ...(p.roughness !== undefined ? { roughness: p.roughness } : {}),
                ...(p.opacity !== undefined ? { opacity: p.opacity } : {}),
              });
            } else if (p.type === "path") {
              const pts = cleanPointList(p.points, 120);
              cleanPrimitives.push({
                type: "path",
                ...(id ? { id } : {}),
                points: pts,
                ...(p.closed !== undefined ? { closed: p.closed } : {}),
                ...(p.label ? { label: clipText(p.label, 160) } : {}),
                ...(tone ? { tone } : {}),
                ...(p.fill ? { fill: clip(p.fill, 20) } : {}),
                ...(p.stroke ? { stroke: clip(p.stroke, 20) } : {}),
                ...(p.strokeWidth !== undefined ? { strokeWidth: p.strokeWidth } : {}),
                ...(p.strokeStyle ? { strokeStyle: p.strokeStyle } : {}),
                ...(p.roughness !== undefined ? { roughness: p.roughness } : {}),
                ...(p.opacity !== undefined ? { opacity: p.opacity } : {}),
              });
            }
          }
          if (!cleanPrimitives.length) {
            return { ...ok({ error: "Provide at least 1 valid primitive." }), isError: true };
          }
          const spec: CanvasSpec = {
            kind: "scene",
            title: clipText(title, 120) || clip(title, 120),
            ...(clipText(subtitle, 160) ? { subtitle: clipText(subtitle, 160) } : {}),
            primitives: cleanPrimitives,
            footer: clipText(footer, 160) || undefined,
          };
          return ok(await commit(op, spec));
        },
      }),
    ],
  };
}
