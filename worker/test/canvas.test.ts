import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CANVAS_SCENE_BYTES, compileCanvasSpec } from "../../shared/canvas";
import { Client, makeEnv, mockFetch, parseSse, resetDb, setupReaderAgent, sseStream, toolStream } from "./helpers";
import { canvasR2Key } from "../src/routes/canvas";

beforeEach(resetDb);
let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; vi.restoreAllMocks(); });

const baseAnchor = { chapter: 0, start: 10, end: 40, quote: "1875 年日本吞并千岛群岛" };

describe("Canvas API and Agent", () => {
  it("enforces authentication and ownership across CRUD, status, stream, run, and cancel", async () => {
    const { te, client, bookId } = await setupReaderAgent();
    const anon = new Client(makeEnv());
    expect((await anon.fetch(`/api/books/${bookId}/canvas`)).status).toBe(401);

    const created = await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "扩张时间表", cardKind: "table", status: "running" },
    });
    expect(created.status).toBe(201);
    const { item } = await created.json<{ item: { id: string } }>();

    const other = new Client(te);
    await other.login("other-canvas@example.com");
    expect((await other.fetch(`/api/books/${bookId}/canvas`)).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}`, { method: "PATCH", json: { pinned: true } })).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}/status`)).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}/stream?operationId=op1`)).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, { method: "POST", json: { instruction: "hi" } })).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}/cancel`, { method: "POST", json: { operationId: "op1" } })).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/canvas/${item.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("supports CRUD, width/pin/collapse updates, oversized R2 spill & shrink cleanup", async () => {
    const { te, client, scope, bookId } = await setupReaderAgent();
    const res = await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "初始", cardKind: "table", status: "ready" },
    });
    expect(res.status).toBe(201);
    const { item } = await res.json<{ item: { id: string } }>();

    // Patch position, pin, width, collapse
    const patched = await client.fetch(`/api/books/${bookId}/canvas/${item.id}`, {
      method: "PATCH",
      json: { side: "left", offsetX: 1.4, offsetY: -0.8, width: 9.2, pinned: true, collapsed: true },
    });
    expect(patched.status).toBe(200);
    expect((await patched.json<{ item: any } >()).item).toMatchObject({
      side: "left", offsetX: 1.4, offsetY: -0.8, width: 9.2, pinned: true, collapsed: true,
    });

    // Spill large scene to R2
    const bigScene = {
      elements: Array.from({ length: 420 }, (_, i) => ({
        id: `el_${i}`, type: "text", x: i, y: i, width: 80, height: 24,
        text: "历史事件详情".repeat(60),
      })),
      appState: { viewBackgroundColor: "#fbf6ec", currentItemFontFamily: 5, currentItemRoughness: 1 },
      width: 800,
      height: 600,
    };
    expect(JSON.stringify(bigScene).length).toBeGreaterThan(MAX_CANVAS_SCENE_BYTES);
    const spillRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}`, {
      method: "PATCH",
      json: { scene: bigScene, userEdited: true },
    });
    expect(spillRes.status).toBe(200);
    const rowAfterSpill = await env.DB.prepare("SELECT scene_json, scene_r2_key, user_edited FROM canvas_items WHERE id = ?").bind(item.id).first<any>();
    expect(rowAfterSpill.scene_json).toBeNull();
    expect(rowAfterSpill.scene_r2_key).toBe(canvasR2Key(scope.userId, bookId, item.id));
    expect(rowAfterSpill.user_edited).toBe(1);

    // List hydrates scene seamlessly from R2
    const listRes = await client.fetch(`/api/books/${bookId}/canvas`);
    const listed = await listRes.json<{ items: any[] }>();
    expect(listed.items[0].scene.elements).toHaveLength(420);

    // Shrink back under threshold removes R2 object and stores inline
    const smallScene = compileCanvasSpec({ kind: "freeform", title: "精简版", blocks: [{ body: "内容" }] }, item.id);
    const shrinkRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}`, {
      method: "PATCH",
      json: { scene: smallScene, userEdited: true },
    });
    expect(shrinkRes.status).toBe(200);
    const rowAfterShrink = await env.DB.prepare("SELECT scene_json, scene_r2_key FROM canvas_items WHERE id = ?").bind(item.id).first<any>();
    expect(rowAfterShrink.scene_json).not.toBeNull();
    expect(rowAfterShrink.scene_r2_key).toBeNull();
    expect(await te.env.BOOKS.get(canvasR2Key(scope.userId, bookId, item.id))).toBeNull();

    // Delete item cleans up DB row
    expect((await client.fetch(`/api/books/${bookId}/canvas/${item.id}`, { method: "DELETE" })).status).toBe(200);
    const emptyList = await (await client.fetch(`/api/books/${bookId}/canvas`)).json<{ items: any[] }>();
    expect(emptyList.items).toHaveLength(0);
  });

  it("runs canvas agent with search_book + canvas_draw_table, streams canvas_card, meters canvas_agent, and keeps chat_messages clean", async () => {
    const { client, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待生成", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    let callCount = 0;
    const seenTools: string[][] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { tools?: Array<{ function: { name: string } }> };
        seenTools.push((body.tools ?? []).map((t) => t.function.name));
        callCount += 1;
        if (callCount === 1) return toolStream("search_book", { query: "volcanoes" }, "tc-search");
        if (callCount === 2) {
          return toolStream("canvas_draw_table", {
            title: "火山知识表",
            columns: ["阶段", "要点"],
            rows: [["形成", "地壳运动喷发 [1]"]],
            rowCitations: [[1]],
            footer: "来自全书检索",
          }, "tc-draw");
        }
        return sseStream(["已检索全书并在书桌右侧绘制了表格。"]);
      },
    }).restore;

    const runRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-op-1", instruction: "整理一下火山形成的完整过程", preferredKind: "table" },
    });
    const events = parseSse(await runRes.text());
    expect(events.at(-1)?.event).toBe("done");
    expect(seenTools[0]).toContain("canvas_draw_table");
    expect(seenTools[0]).toContain("search_book");
    const cardEvent = events.find((e) => e.event === "canvas_card");
    expect(cardEvent).toBeTruthy();
    expect(cardEvent?.data.spec.title).toBe("火山知识表");
    // Inline "[1]" inside cell text is stripped, leaving only validated deduplicated rowCitations.
    expect(cardEvent?.data.spec.rows[0][1]).toBe("地壳运动喷发");
    expect(cardEvent?.data.scene.elements.length).toBeGreaterThan(3);

    // Persisted in D1 as ready, never polluting chat_messages
    const listed = await (await client.fetch(`/api/books/${bookId}/canvas`)).json<{ items: any[] }>();
    expect(listed.items[0]).toMatchObject({ id: item.id, title: "火山知识表", cardKind: "table", status: "ready", userEdited: false });
    expect(listed.items[0].citations.length).toBeGreaterThan(0);
    const chats = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE book_id = ?").bind(bookId).first<{ n: number }>();
    expect(chats?.n).toBe(0);

    // Metered separately under canvas_agent
    const usage = await env.DB.prepare("SELECT feature, status FROM ai_usage WHERE operation_id = 'canvas-op-1'").all<{ feature: string; status: string }>();
    expect(usage.results.some((r) => r.feature === "canvas_agent" && r.status === "succeeded")).toBe(true);
  });

  it("does not trigger ask_summary compaction mid-turn during multi-round 35K-token canvas retrieval", async () => {
    const { client, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待生成", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    const toolSseWithUsage = (name: string, args: unknown, id: string, promptTokens: number) =>
      new Response(new TextEncoder().encode(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: promptTokens, completion_tokens: 120, total_tokens: promptTokens + 120 } })}\n\n` +
        `data: [DONE]\n\n`,
      ), { status: 200, headers: { "content-type": "text/event-stream" } });

    let call = 0;
    restore = mockFetch({
      "https://llm.test/chat/completions": async () => {
        call += 1;
        if (call === 1) return toolSseWithUsage("search_book", { query: "campaign 1" }, "tc-s1", 26_000);
        if (call === 2) return toolSseWithUsage("search_book", { query: "campaign 2" }, "tc-s2", 34_000);
        if (call === 3) {
          return toolSseWithUsage("canvas_draw_table", {
            title: "五次战役总结",
            columns: ["战役", "时间"],
            rows: [["第一次战役", "1950.10"]],
          }, "tc-draw-big", 42_000);
        }
        return sseStream(["已绘制五次战役表格。"], { prompt_tokens: 44_000, completion_tokens: 30 });
      },
    }).restore;

    const runRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-no-compact", instruction: "请使用表格形式总结五次战役", preferredKind: "table" },
    });
    const events = parseSse(await runRes.text());
    expect(events.at(-1)?.event).toBe("done");
    expect(events.some((e) => e.event === "canvas_card")).toBe(true);
    const usage = await env.DB.prepare("SELECT feature FROM ai_usage WHERE operation_id = 'canvas-no-compact'").all<{ feature: string }>();
    expect(usage.results.some((r) => r.feature === "ask_summary")).toBe(false);
    expect(usage.results.filter((r) => r.feature === "canvas_agent")).toHaveLength(4);
  });

  it("exposes book/chapter retrieval tools for NLU scope decisions while stripping hallucinated/duplicate citations when no retrieval tool was called", async () => {
    const { client, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待生成", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    let callCount = 0;
    let firstTools: string[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { tools?: Array<{ function: { name: string } }> };
        if (callCount === 0) firstTools = (body.tools ?? []).map((t) => t.function.name);
        callCount += 1;
        if (callCount === 1) {
          return toolStream("canvas_draw_table", {
            title: "划线时间表",
            columns: ["年份", "事件"],
            rows: [["1875", "吞并千岛群岛 [9] [489]"]],
            rowCitations: [[9, 9, 489]],
          }, "tc-sel-draw");
        }
        return sseStream(["已严格基于划线内容绘制表格。"]);
      },
    }).restore;

    const runRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-sel-only", instruction: "严格基于划线内容整理成时间表", preferredKind: "table" },
    });
    const events = parseSse(await runRes.text());
    expect(events.at(-1)?.event).toBe("done");
    expect(firstTools).toContain("canvas_draw_table");
    expect(firstTools).toContain("read_book_passage");
    expect(firstTools).toContain("search_book");
    expect(firstTools).toContain("get_book_outline");
    expect(firstTools).not.toContain("search_web");
    const cardEvent = events.find((e) => e.event === "canvas_card");
    expect(cardEvent?.data.spec.rows[0][1]).toBe("吞并千岛群岛");
    expect(cardEvent?.data.spec.rowCitations).toBeUndefined();
    const allTexts = (cardEvent?.data.scene.elements ?? []).filter((e: any) => e.type === "text").map((e: any) => e.text).join(" ");
    expect(allTexts).not.toContain("[9]");
    expect(allTexts).not.toContain("[489]");
  });

  it("supports L1/L2/L3 tools (matrix, mermaid, scene with warning self-correction) and hides all canvas_* tools on /api/ask", async () => {
    const { client, bookId } = await setupReaderAgent();
    // All new card kinds are accepted by POST /canvas
    const matrixItem = await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "四象限", cardKind: "matrix", status: "running" },
    });
    expect(matrixItem.status).toBe(201);

    const mmdItem = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "流程图", cardKind: "mermaid", status: "running" },
    })).json<{ item: { id: string } }>();

    let call = 0;
    let canvasToolList: string[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { tools?: Array<{ function: { name: string } }> };
        if (call === 0) canvasToolList = (body.tools ?? []).map((t) => t.function.name);
        call += 1;
        if (call === 1) {
          return toolStream("canvas_draw_mermaid", {
            title: "扩张流程",
            source: "```mermaid\nflowchart LR\n  A[起始] --> B[结果]\n```",
          }, "tc-mmd");
        }
        return sseStream(["已生成 Mermaid 流程图。"]);
      },
    }).restore;

    const mmdRes = await client.fetch(`/api/books/${bookId}/canvas/${mmdItem.item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-mmd-1", instruction: "画成流程图", preferredKind: "mermaid" },
    });
    const mmdEvents = parseSse(await mmdRes.text());
    expect(mmdEvents.at(-1)?.event).toBe("done");
    for (const expected of ["canvas_draw_matrix", "canvas_draw_cycle", "canvas_draw_bar_chart", "canvas_draw_venn", "canvas_draw_mermaid", "canvas_draw_scene"]) {
      expect(canvasToolList).toContain(expected);
    }
    const mmdCard = mmdEvents.find((e) => e.event === "canvas_card");
    expect(mmdCard?.data.spec.kind).toBe("mermaid");
    // Fences stripped cleanly before persistence
    expect(mmdCard?.data.spec.source).toBe("flowchart LR\n  A[起始] --> B[结果]");
    restore();

    // L3 canvas_draw_scene returns warnings back to the LLM so it can self-correct in 1 follow-up call
    const sceneItem = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "自由图解", cardKind: "scene", status: "running" },
    })).json<{ item: { id: string } }>();

    let sceneCall = 0;
    let seenWarningInToolResult = false;
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { messages?: Array<{ role: string; content: unknown }> };
        sceneCall += 1;
        if (sceneCall === 1) {
          return toolStream("canvas_draw_scene", {
            title: "双层结构",
            primitives: [
              { type: "rect", id: "a", x: 0, y: 0, w: 140, h: 60, label: "层一" },
              { type: "rect", id: "b", x: 20, y: 10, w: 140, h: 60, label: "层二" },
              { type: "arrow", from: "a", to: "missing" },
            ],
          }, "tc-scene-1");
        }
        if (sceneCall === 2) {
          seenWarningInToolResult = JSON.stringify(body.messages ?? []).includes("shape_overlap");
          return toolStream("canvas_draw_scene", {
            title: "双层结构",
            primitives: [
              { type: "rect", id: "a", x: 0, y: 0, w: 140, h: 60, label: "层一" },
              { type: "rect", id: "b", x: 220, y: 0, w: 140, h: 60, label: "层二" },
              { type: "arrow", from: "a", to: "b" },
            ],
          }, "tc-scene-fix");
        }
        return sseStream(["已自动修正重叠并完成绘制。"]);
      },
    }).restore;

    const sceneRes = await client.fetch(`/api/books/${bookId}/canvas/${sceneItem.item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-scene-1", instruction: "自由画出双层结构", preferredKind: "scene" },
    });
    const sceneEvents = parseSse(await sceneRes.text());
    expect(sceneEvents.at(-1)?.event).toBe("done");
    expect(seenWarningInToolResult).toBe(true);
    const finalCard = sceneEvents.filter((e) => e.event === "canvas_card").at(-1);
    expect(finalCard?.data.spec.kind).toBe("scene");
    expect(finalCard?.data.scene.elements.filter((e: any) => e.type === "arrow").length).toBe(1);
    restore();

    // Ordinary /api/ask still hides all canvas_* tools
    let askToolNames: string[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { tools?: Array<{ function: { name: string } }> };
        askToolNames = (body.tools ?? []).map((t) => t.function.name);
        return sseStream(["普通问答回复"]);
      },
    }).restore;
    const res = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "这本书讲什么？" } });
    expect(parseSse(await res.text()).at(-1)?.event).toBe("done");
    expect(askToolNames.some((n) => n.startsWith("canvas_"))).toBe(false);
  });

  it("hides canvas_* tools during ordinary /api/ask turns", async () => {
    const { client, bookId } = await setupReaderAgent();
    let toolNames: string[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as { tools?: Array<{ function: { name: string } }> };
        toolNames = (body.tools ?? []).map((t) => t.function.name);
        return sseStream(["普通问答回复"]);
      },
    }).restore;
    const res = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "这本书讲什么？" } });
    expect(parseSse(await res.text()).at(-1)?.event).toBe("done");
    expect(toolNames.some((n) => n.startsWith("canvas_"))).toBe(false);
  });

  it("auto-heals stale running rows on GET /status and preserves prior ready card on failed re-run", async () => {
    const { client, bookId } = await setupReaderAgent();
    // Stale running row with no scene
    const stale = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "中断任务", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();
    const stRes = await client.fetch(`/api/books/${bookId}/canvas/${stale.item.id}/status`);
    expect(stRes.status).toBe(200);
    expect(await stRes.json()).toMatchObject({ pending: null, item: { status: "failed" } });

    // Ready card survives failed re-run
    const ready = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "原卡片", cardKind: "freeform", status: "ready" },
    })).json<{ item: { id: string } }>();
    const origScene = compileCanvasSpec({ kind: "freeform", title: "原卡片", blocks: [{ body: "保留内容" }] }, ready.item.id);
    await client.fetch(`/api/books/${bookId}/canvas/${ready.item.id}`, {
      method: "PATCH",
      json: { scene: origScene, userEdited: true },
    });
    restore = mockFetch({
      "https://llm.test/chat/completions": () => new Response("boom", { status: 500 }),
    }).restore;
    const failRun = await client.fetch(`/api/books/${bookId}/canvas/${ready.item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-fail-preserve", instruction: "尝试修改" },
    });
    expect(parseSse(await failRun.text()).at(-1)?.event).toBe("error");
    const after = await (await client.fetch(`/api/books/${bookId}/canvas`)).json<{ items: any[] }>();
    const preserved = after.items.find((x) => x.id === ready.item.id);
    expect(preserved.status).toBe("ready");
    expect(preserved.scene.elements.length).toBe(origScene.elements.length);
  });

  it("enforces canvas_agent credit admission when BILLING_MODE is enforce", async () => {
    const { te, client, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待扣费", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();
    const enforced = new Client({ ...te, env: { ...te.env, BILLING_MODE: "enforce" } as Env });
    enforced.cookie = client.cookie;
    const denied = await enforced.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "canvas-no-credit", instruction: "画表格" },
    });
    expect(denied.status).toBe(402);
  });

  it("supports DSH prepare/import without charging cloud LLM credits, validates specs & citations, and preserves ready cards on failed import", async () => {
    const { te, client, bookId } = await setupReaderAgent();
    const enforced = new Client({ ...te, env: { ...te.env, BILLING_MODE: "enforce" } as Env });
    enforced.cookie = client.cookie;

    const { item } = await (await enforced.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "DSH 卡片", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    // Prepare succeeds with 0 credits under enforce mode
    const prepRes = await enforced.fetch(`/api/books/${bookId}/canvas/${item.id}/prepare`, { method: "POST", json: {} });
    expect(prepRes.status).toBe(200);
    expect(await prepRes.json()).toMatchObject({ hasScene: false, item: { id: item.id, status: "running" } });

    // Invalid spec returns 400 invalid_canvas_spec for DSH [SPEC REPAIR] retry
    const badImport = await enforced.fetch(`/api/books/${bookId}/canvas/${item.id}/import`, {
      method: "POST",
      json: { status: "ready", spec: { kind: "table", title: "坏表", columns: ["仅一列"], rows: [] } },
    });
    expect(badImport.status).toBe(400);

    // Valid import sanitizes inline [n], filters unowned bookId citations, compiles scene, and returns L3 warnings
    const goodImport = await enforced.fetch(`/api/books/${bookId}/canvas/${item.id}/import`, {
      method: "POST",
      json: {
        status: "ready",
        model: "dsh:deepseek/deepseek-chat",
        citations: [
          { n: 1, kind: "book", bookId, chapterIndex: 2, chapterTitle: "第三章", chapterHref: "OEBPS/ch3.xhtml", charStart: 0, charEnd: 30, snippet: "霞浦航空队训练原文" },
          { n: 2, kind: "book", bookId: "unowned-foreign-book", chapterIndex: 0, charStart: 0, charEnd: 10, snippet: "越权引用" },
        ],
        spec: {
          kind: "scene",
          title: "DSH 自由图解 [1]",
          primitives: [
            { type: "rect", id: "a", x: 0, y: 0, w: 140, h: 60, label: "阶段一 [1] [2]", citationIds: [1, 2, 99] },
            { type: "rect", id: "b", x: 15, y: 10, w: 140, h: 60, label: "阶段二" },
          ],
        },
      },
    });
    expect(goodImport.status).toBe(200);
    const imported = await goodImport.json<{ status: string; spec: any; scene: any; citations: any[]; warnings: string[] }>();
    expect(imported.status).toBe("ready");
    expect(imported.citations).toHaveLength(1);
    expect(imported.citations[0]).toMatchObject({ n: 1, bookId, chapterHref: "OEBPS/ch3.xhtml" });
    expect(imported.spec.title).toBe("DSH 自由图解");
    expect(imported.spec.primitives[0].label).toBe("阶段一");
    expect(imported.spec.primitives[0].citationIds).toEqual([1]);
    expect(imported.warnings.some((w) => w.startsWith("shape_overlap:"))).toBe(true);
    expect(imported.scene.elements.length).toBeGreaterThan(3);

    // Failed import on an already-ready card preserves the existing ready card
    const failOnReady = await enforced.fetch(`/api/books/${bookId}/canvas/${item.id}/import`, {
      method: "POST",
      json: { status: "failed", error: "DSH LLM interrupted" },
    });
    expect(failOnReady.status).toBe(200);
    expect((await failOnReady.json<{ status: string }>()).status).toBe("ready");
  });

  it("preserves byte-identical system prompt, tools, and prefix across multi-round canvas budget warnings", async () => {
    const { client, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待生成", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    const requests: any[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        const step = requests.length;
        // Emit 6 tool calls across steps 1..3 (remainingTools = 4 -> no reminder on step 4),
        // then 2 tool calls on step 4 (remainingTools = 2 -> soft reminder on step 5),
        // then 1 tool call on step 5 (remainingTools = 1, remainingRounds = 0 -> urgent canvas_draw_* reminder on step 6).
        if (step === 1) return toolStream("get_book_outline", {}, "cv-r1");
        if (step === 2) {
          return new Response(new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
              { index: 0, id: "cv-r2a", type: "function", function: { name: "read_book_passage", arguments: JSON.stringify({ chapter: 0, start: 0 }) } },
              { index: 1, id: "cv-r2b", type: "function", function: { name: "read_book_passage", arguments: JSON.stringify({ chapter: 1, start: 0 }) } },
              { index: 2, id: "cv-r2c", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "volcanoes" }) } },
            ] }, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n` +
            `data: [DONE]\n\n`,
          ), { status: 200, headers: { "content-type": "text/event-stream" } });
        }
        if (step === 3) {
          return new Response(new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
              { index: 0, id: "cv-r3a", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "islands" }) } },
              { index: 1, id: "cv-r3b", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "ocean" }) } },
            ] }, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 } })}\n\n` +
            `data: [DONE]\n\n`,
          ), { status: 200, headers: { "content-type": "text/event-stream" } });
        }
        if (step === 4) {
          return new Response(new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
              { index: 0, id: "cv-r4a", type: "function", function: { name: "read_book_passage", arguments: JSON.stringify({ chapter: 0, start: 0 }) } },
              { index: 1, id: "cv-r4b", type: "function", function: { name: "read_book_passage", arguments: JSON.stringify({ chapter: 1, start: 0 }) } },
            ] }, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 140, completion_tokens: 20, total_tokens: 160 } })}\n\n` +
            `data: [DONE]\n\n`,
          ), { status: 200, headers: { "content-type": "text/event-stream" } });
        }
        if (step === 5) return toolStream("read_book_passage", { chapter: 0, start: 0 }, "cv-r5");
        if (step === 6) {
          return toolStream("canvas_draw_table", {
            title: "前缀缓存稳定测试表",
            columns: ["项目", "说明"],
            rows: [["结果", "全程命中前缀缓存"]],
            rowCitations: [[1]],
          }, "cv-draw");
        }
        return sseStream(["已在书桌右侧绘制完成。"]);
      },
    }).restore;

    const runRes = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: {
        operationId: "canvas-prefix-cache-test",
        instruction: "请结合全书整理表格",
        preferredKind: "table",
      },
    });
    const events = parseSse(await runRes.text());
    expect(events.at(-1)?.event).toBe("done");
    expect(events.some((e) => e.event === "canvas_card")).toBe(true);
    expect(requests).toHaveLength(7);

    // Every tool-enabled step (1..6, including remainingTools=2 on step 5 and remainingRounds=0 / remainingTools=1 on step 6)
    // must send byte-identical messages[0], tools, and prefix messages so DeepSeek's KV prefix cache never busts.
    const baseSystem = requests[0].messages[0].content;
    const baseTools = JSON.stringify(requests[0].tools);
    const baseUser = requests[0].messages[1].content;
    for (let i = 1; i < 6; i++) {
      expect(requests[i].messages[0].content, `step ${i + 1} system prompt mutated`).toBe(baseSystem);
      expect(JSON.stringify(requests[i].tools), `step ${i + 1} tools mutated`).toBe(baseTools);
      expect(requests[i].messages[1].content, `step ${i + 1} user prompt mutated`).toBe(baseUser);
    }

    // Steps 1..4 have > 3 tools and > 1 rounds remaining => no trailing budget reminder.
    expect(requests[3].messages.at(-1).role).toBe("tool");
    expect(requests[3].messages.at(-1).content).not.toContain("Tool budget status");

    // Step 5 (remainingTools = 2) and Step 6 (remainingRounds = 0, remainingTools = 1) place the reminder strictly at the tail
    // as an ephemeral user message, leaving all preceding messages (including the prior tool results) byte-identical.
    expect(requests[4].messages.at(-1)).toMatchObject({ role: "user" });
    expect(requests[4].messages.at(-1).content).toContain("2 tool call(s) left");
    const step5PrefixLen = requests[4].messages.length - 1;
    expect(requests[5].messages.slice(0, step5PrefixLen)).toEqual(requests[4].messages.slice(0, step5PrefixLen));

    expect(requests[5].messages.at(-1)).toMatchObject({ role: "user" });
    expect(requests[5].messages.at(-1).content).toContain("0 tool round(s)");
    expect(requests[5].messages.at(-1).content).toContain("call the canvas_draw_* tool now!");

    // Step 7 reaches the hard tool cap (10/10) and cleanly enters tool-free synthesis.
    expect(requests[6].tools).toBeUndefined();
    expect(requests[6].messages.at(-1).content).toContain("[Final Answer Instruction]");
  });

  it("cleans up canvas R2 assets when deleting a book", async () => {
    const { te, client, scope, bookId } = await setupReaderAgent();
    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待清理", cardKind: "table", status: "ready" },
    })).json<{ item: { id: string } }>();
    const key = canvasR2Key(scope.userId, bookId, item.id);
    await te.env.BOOKS.put(key, "{}");
    expect(await te.env.BOOKS.get(key)).not.toBeNull();
    expect((await client.fetch(`/api/books/${bookId}`, { method: "DELETE" })).status).toBe(200);
    expect(await te.env.BOOKS.get(key)).toBeNull();
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM canvas_items WHERE book_id = ?").bind(bookId).first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("uses compact JSON Schema enums, defaults canvas search_book topK to 4 (honoring overrides), and slims stale retrieval dumps on >=25m cold card re-runs", async () => {
    const { te, client, bookId } = await setupReaderAgent();
    te.vectorize.queries.length = 0;
    let clock = 1_798_800_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);

    const { item } = await (await client.fetch(`/api/books/${bookId}/canvas`, {
      method: "POST",
      json: { anchor: baseAnchor, title: "待生成", cardKind: "table", status: "running" },
    })).json<{ item: { id: string } }>();

    const requests: any[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        const step = requests.length;
        // Run 1 (t = 0): default search_book (topK -> 4) + explicit search_book (topK -> 7) + draw table + summary
        if (step === 1) return toolStream("search_book", { query: "volcanoes" }, "cv-opt-s1");
        if (step === 2) return toolStream("search_book", { query: "whales", topK: 7 }, "cv-opt-s2");
        if (step === 3) {
          return toolStream("canvas_draw_table", {
            title: "海洋与火山对比",
            columns: ["主题", "要点"],
            rows: [["火山", "形成海岛"], ["鲸鱼", "远洋迁徙"]],
            rowCitations: [[1], [2]],
          }, "cv-opt-draw1");
        }
        if (step === 4) return sseStream(["已完成首次制表。"]);
        // Run 2 (t = +60s, hot edit): keeps Run 1 prefix 100% byte-identical!
        if (step === 5) {
          return toolStream("canvas_draw_table", {
            title: "海洋与火山对比（精修版）",
            columns: ["主题", "核心要点"],
            rows: [["火山", "地质运动造岛"], ["鲸鱼", "跨洋季节迁徙"]],
            rowCitations: [[1], [2]],
          }, "cv-opt-draw2");
        }
        if (step === 6) return sseStream(["已完成热缓存微调。"]);
        // Run 3 (t = +45m, cold re-run!): prior raw search_book chunks compact into [n] stubs!
        if (step === 7) {
          return toolStream("canvas_draw_note", {
            title: "海洋与火山要点卡",
            blocks: [{ heading: "结论", body: "地质与生态呼应", citationIds: [1, 2] }],
          }, "cv-opt-draw3");
        }
        return sseStream(["已切换为冷启动要点卡。"]);
      },
    }).restore;

    const bigCtx = { before: "前文背景铺垫。".repeat(80), after: "后文延伸论述。".repeat(80), chapterTitle: "Chapter 1" };

    // Run 1 at t = 0
    const r1 = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "cv-opt-1", instruction: "对比火山与鲸鱼", preferredKind: "table", context: bigCtx },
    });
    expect(parseSse(await r1.text()).at(-1)?.event).toBe("done");
    // Canvas default topK=4 over-fetches max(4*3, 16)=16 candidates for reranking; explicit topK=7 over-fetches min(20, 7*3)=20.
    expect(te.vectorize.queries.map((q) => q.topK)).toEqual([16, 20]);

    // Verify compact JSON Schema enums (no bloated anyOf literal arrays in canvas_draw_* schemas)
    const serializedTools = JSON.stringify(requests[0].tools);
    expect(serializedTools).not.toContain("\"anyOf\"");
    expect(serializedTools).toContain("\"enum\":[\"rect\",\"ellipse\",\"diamond\",\"text\",\"line\",\"arrow\",\"path\"]");
    expect(serializedTools.length).toBeLessThan(12_500);

    // Run 2 at t = +60s (hot edit -> KV prefix cache 100% preserved)
    clock += 60_000;
    const r2 = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "cv-opt-2", instruction: "把表头改得更精炼", preferredKind: "table", context: bigCtx },
    });
    expect(parseSse(await r2.text()).at(-1)?.event).toBe("done");
    const run1EndLen = requests[3].messages.length;
    expect(requests[4].messages.slice(0, run1EndLen)).toEqual(requests[3].messages);

    // Run 3 at t = +45m (cold re-run -> prior search_book raw chunks are compacted!)
    clock += 45 * 60_000;
    const r3 = await client.fetch(`/api/books/${bookId}/canvas/${item.id}/run`, {
      method: "POST",
      json: { operationId: "cv-opt-3", instruction: "改成要点卡", preferredKind: "freeform", context: bigCtx },
    });
    expect(parseSse(await r3.text()).at(-1)?.event).toBe("done");
    const run3SearchTools = (requests[6].messages as any[]).filter(
      (m) => m.role === "tool" && m.content.includes("compactedFromEarlierTurn"),
    );
    expect(run3SearchTools).toHaveLength(2);
  });
});
