import { env } from "cloudflare:workers";
import { abortAllDurableObjects, createExecutionContext, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { type Operation } from "../src/agent/protocol";
import { mockFetch, parseSse, resetDb, sseStream, setupReaderAgent as setup, toolStream } from "./helpers";

beforeEach(resetDb);
let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; vi.restoreAllMocks(); });

async function longDiscussion() {
  const reader = await setup();
  for (let i = 0; i < 8; i++) {
    await env.DB.prepare("INSERT INTO chat_messages (id, book_id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'default', ?, ?, ?)")
      .bind(`legacy-${i}`, reader.bookId, reader.scope.userId, i % 2 ? "assistant" : "user", `Chapter ${i}. ` + "Earlier discussion of the book. ".repeat(80), i).run();
  }
  const ask = (operationId: string) => reader.client.fetch("/api/ask", { method: "POST", json: { bookId: reader.bookId, question: "Continue the discussion", operationId } });
  return { ...reader, ask };
}

// Report a high context measurement (above 128K - 8192 reserve) and keep enough recent text for Pi to select only the old prefix.
const recentAnswer = () => sseStream(["Recent answer. ".repeat(1200)], { prompt_tokens: 125_000, completion_tokens: 4000 });
const cappedSummary = () => sseStream(["INCOMPLETE OUTPUT"], { prompt_tokens: 4010, completion_tokens: 8192 }, "length");

describe("Pi reader harness", () => {
  it("runs two book searches from a spaced double-bar envelope and restores a readable conversation", async () => {
    const { client, scope, bookId } = await setup();
    const queries = ["林遥 早年", "林遥 晚年"];
    const invoke = (q: string) => `<｜｜DSML｜｜ invoke name="search_book"><｜｜DSML｜｜ parameter name="query" string="true">${q}</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>`;
    const raw = "<｜｜DSML｜｜ calls>" + queries.map(invoke).join("\n") + "</｜｜DSML｜｜ calls>";
    await env.DB.prepare("INSERT INTO chat_messages (id, book_id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'default', 'assistant', ?, 1)")
      .bind("legacy-protocol", bookId, scope.userId, raw).run();
    const answer = "这本测试书写的是火山，没有足够材料介绍人物生平。[1]";
    const requests: any[] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      requests.push(await req.json());
      return requests.length === 1 ? sseStream([...raw]) : sseStream([answer]);
    } }).restore;
    const op = "double-bar-search";
    const stream = await (await client.fetch("/api/ask", { method: "POST", json: { bookId, operationId: op, question: "书中如何介绍林遥的生平？" } })).text();
    const events = parseSse(stream);
    expect(stream).not.toContain("DSML");
    expect(events.at(-1)?.event).toBe("done");
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe(answer);
    expect(requests).toHaveLength(2);
    for (const body of requests) {
      expect(JSON.stringify(body.messages)).not.toContain("｜｜DSML");
      expect(body.tools.map((tool: any) => tool.function.name)).toContain("search_web");
      const userJson = body.messages.find((m: any) => m.role === "user" && typeof m.content === "string" && m.content.startsWith("{"));
      expect(JSON.parse(userJson.content).webSearchPermission).toBe("disabled");
    }
    const followUp = requests[1].messages;
    const toolCalls = followUp.find((m: any) => m.tool_calls)?.tool_calls;
    expect(toolCalls.map((c: any) => [c.function.name, JSON.parse(c.function.arguments).query])).toEqual(queries.map(q => ["search_book", q]));
    const results = followUp.filter((m: any) => m.role === "tool");
    expect(results.map((r: any) => r.tool_call_id)).toEqual(toolCalls.map((c: any) => c.id));
    expect(JSON.parse(results[0].content).passages).toEqual(expect.arrayContaining([expect.objectContaining({ source: 1, text: expect.any(String) })]));
    expect(JSON.parse(results[1].content).passages).toEqual(expect.arrayContaining([expect.objectContaining({ source: 1, alreadyReturnedInThisTurn: true })]));
    const history = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(history.messages[0]).toMatchObject({ content: "", interrupted: true });
    expect(history.messages.at(-1).content).toBe(answer);
    expect(JSON.stringify(history)).not.toContain("DSML");
    const usage = await env.DB.prepare("SELECT feature, status FROM ai_usage WHERE operation_id = ? ORDER BY started_at, rowid").bind(op).all();
    expect(usage.results.map(r => r.feature)).toEqual(["ask", "retrieval_embedding", "retrieval_rerank", "retrieval_embedding", "retrieval_rerank", "ask"]);
    expect(usage.results.every(r => r.status === "succeeded")).toBe(true);
  });

  it("executes DSML-text calls through Pi and persists only the final answer", async () => {
    const { client, bookId } = await setup();
    const raw = '<｜DSML｜calls><｜DSML｜invoke name="read_book_passage"><｜DSML｜parameter name="chapter" string="false">1</｜DSML｜parameter><｜DSML｜parameter name="start" string="false">0</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜calls>';
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      if (++calls === 1) return sseStream([...( "I will read it.\n" + raw)]);
      expect(body.messages.find((m: any) => m.tool_calls).tool_calls[0].function).toMatchObject({ name: "read_book_passage", arguments: '{"chapter":1,"start":0}' });
      expect(JSON.stringify(body.messages.filter((m: any) => m.role === "assistant"))).not.toContain("DSML");
      expect(JSON.parse(body.messages.at(-1).content).passages[0].text).toContain("volcanoes");
      return sseStream(["The passage describes volcanoes [1]."]);
    } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Read this passage", operationId: "dsml-call" } });
    const rawEvents = await response.text(), events = parseSse(rawEvents);
    expect(rawEvents).not.toContain("DSML");
    expect(events.at(-1)?.event).toBe("done");
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("The passage describes volcanoes [1].");
    expect(calls).toBe(2);
    const history = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(history.messages.at(-1).content).toBe("The passage describes volcanoes [1].");
    const usage = await env.DB.prepare("SELECT status FROM ai_usage WHERE operation_id = 'dsml-call'").all<any>();
    expect(usage.results).toEqual([{ status: "succeeded" }, { status: "succeeded" }]);
  });

  it("resolves a selected section by EPUB path when the reader index differs", async () => {
    const { client, bookId } = await setup();
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      if (++calls === 1) {
        expect(JSON.stringify(body.messages)).toContain("OEBPS/text/ch2.xhtml");
        return toolStream("read_book_passage", { chapter: 900, chapterHref: "OEBPS/text/ch2.xhtml", start: 0 });
      }
      const passage = JSON.parse(body.messages.at(-1).content).passages[0];
      expect(passage.chapter).toBe(1);
      expect(passage.text).toContain("volcanoes");
      return sseStream(["The selected section concerns volcanoes [1]."]);
    } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Explain this", readingPosition: { chapter: 900, start: 0, chapterHref: "OEBPS/text/ch2.xhtml", chapterTitle: "Section 901" } } });
    expect(parseSse(await response.text()).at(-1)?.event).toBe("done");
    expect(calls).toBe(2);
  });

  it("reports invalid tool markup as a failed response instead of a successful answer", async () => {
    const { client, bookId } = await setup();
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": () => { calls++; return sseStream(['Checking. <｜DSML｜calls><｜DSML｜invoke name="unknown">']); } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Read", operationId: "bad-protocol" } });
    const text = await response.text();
    expect(text).not.toContain("DSML");
    expect(parseSse(text).at(-1)).toMatchObject({ event: "error", data: { code: "llm_tool_protocol" } });
    expect(calls).toBe(1);
    expect(await env.DB.prepare("SELECT status, error_code FROM ai_usage WHERE operation_id = 'bad-protocol'").first()).toMatchObject({ status: "failed", error_code: "llm_tool_protocol" });
  });

  it("splits a capped history summary, meters each attempt and answers the question in the same turn", async () => {
    const { ask, bookId, client } = await longDiscussion();
    const requests: any[] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      requests.push(await req.json());
      if (requests.length === 1) return recentAnswer();
      if (requests.length === 2) return cappedSummary();
      if (requests.length === 5) return toolStream("get_book_outline", {});
      return sseStream([requests.length === 3 ? "First half summary" : requests.length === 4 ? "Combined history" : "Final answer"]);
    } }).restore;
    await ask("before-compaction");
    const response = await (await ask("with-compaction")).text();
    expect(parseSse(response).at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(response).not.toMatch(/INCOMPLETE OUTPUT|First half summary|Combined history/);
    expect(requests.map(r => r.max_tokens ?? r.max_completion_tokens)).toEqual([4096, 8192, 8192, 8192, 4096, 4096]);
    const summaries = requests.slice(1, 4);
    expect(summaries.every(r => !r.tools && !r.tool_choice)).toBe(true);
    const [whole, left, right] = summaries.map(r => JSON.parse(r.messages.at(-1).content));
    expect(left.excerpt + right.excerpt).toBe(whole.excerpt);
    expect(left.previousSummary).toBe("");
    expect(right.previousSummary).toBe("First half summary");
    expect(JSON.stringify(requests[4].messages)).toContain("Combined history");
    expect(JSON.stringify(requests[4].messages)).toContain("Recent answer.");
    expect(requests[4].tool_choice).not.toBe("none");
    expect(requests[5].messages[0].content).toBe(requests[4].messages[0].content);
    const outlineToolMsg = requests[5].messages.filter((m: any) => m.role === "tool").at(-1);
    expect(JSON.parse(outlineToolMsg.content).chapters).toHaveLength(2);
    expect(requests[5].messages.at(-1)).toMatchObject({ role: "user" });
    expect(requests[5].messages.at(-1).content).toContain("0 tool round(s)");
    const history = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(history.messages.at(-1).content).toBe("Final answer");
    const usage = await env.DB.prepare("SELECT feature, status, finish_reason, error_code, output_tokens FROM ai_usage WHERE operation_id = 'with-compaction' ORDER BY started_at, rowid").all<any>();
    expect(usage.results.map(r => [r.feature, r.status, r.output_tokens])).toEqual([
      ["ask_summary", "failed", 8192], ["ask_summary", "succeeded", 5], ["ask_summary", "succeeded", 5], ["ask", "succeeded", 5], ["ask", "succeeded", 5],
    ]);
    expect(usage.results[0]).toMatchObject({ finish_reason: "length", error_code: "summary_output_limit" });
  });

  it("resumes only the unfinished segment after a provider retry, a failed turn and a Durable Object restart", async () => {
    const { ask, inject } = await longDiscussion();
    const parts: { previousSummary: string; excerpt: string }[] = [];
    let answers = 0, recovered = false;
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      if (body.tools) return ++answers === 1 ? recentAnswer() : sseStream(["Recovered answer"]);
      parts.push(JSON.parse(body.messages.at(-1).content));
      if (parts.length === 1) return cappedSummary();
      if (parts.length === 2) return sseStream(["Saved first half"]);
      if (!recovered) return new Response("Service unavailable", { status: 503 });
      return sseStream(["Both halves"]);
    } }).restore;
    await ask("prepare-resume");
    const failed = parseSse(await (await ask("failed-summary")).text());
    expect(failed.at(-1)).toMatchObject({ event: "error", data: { code: "history_summary_incomplete" } });
    expect(parts).toHaveLength(4);
    expect(parts[2]).toEqual(parts[3]);
    await abortAllDurableObjects();
    await inject();
    recovered = true;
    const events = parseSse(await (await ask("resumed-summary")).text());
    expect(events.at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("Recovered answer");
    expect(parts).toHaveLength(5);
    expect(parts[4]).toEqual(parts[2]);
    expect(parts[4].previousSummary).toBe("Saved first half");
    expect(answers).toBe(2);
    const usage = await env.DB.prepare("SELECT feature FROM ai_usage WHERE operation_id = 'resumed-summary' ORDER BY started_at, rowid").all();
    expect(usage.results).toEqual([{ feature: "ask_summary" }, { feature: "ask" }]);
  });

  it("bounds repeated truncation and continues from the saved split on the next turn", async () => {
    const { ask } = await longDiscussion();
    const excerpts: string[] = [];
    let answers = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      if (body.tools) return ++answers === 1 ? recentAnswer() : sseStream(["Answer"]);
      excerpts.push(JSON.parse(body.messages.at(-1).content).excerpt);
      // Two nested splits, then a successful prefix, then repeated truncation of its sibling.
      return [1, 2, 4, 5].includes(excerpts.length) ? cappedSummary() : sseStream(["Complete segment"]);
    } }).restore;
    await ask("prepare-budget");
    const first = parseSse(await (await ask("summary-budget")).text());
    expect(first.at(-1)).toMatchObject({ event: "error", data: { code: "history_summary_incomplete" } });
    expect(excerpts).toHaveLength(5);
    expect(answers).toBe(1);
    const next = parseSse(await (await ask("summary-budget-resume")).text());
    expect(next.at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(excerpts[5].length).toBeLessThan(excerpts[4].length);
    expect([excerpts[2], ...excerpts.slice(5)].join("")).toBe(excerpts[0]);
    expect(answers).toBe(2);
  });

  it("keeps an ordinary capped answer on the answer path", async () => {
    const { client, bookId } = await setup();
    const requests: any[] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      requests.push(await req.json());
      return sseStream(["Visible answer"], { prompt_tokens: 100, completion_tokens: 4096 }, "length");
    } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Explain the tag <conversation>", operationId: "capped-answer" } });
    const events = parseSse(await response.text());
    expect(events.at(-1)?.data.status).toBe("done");
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("Visible answer");
    expect(requests.map(r => r.max_tokens ?? r.max_completion_tokens)).toEqual([4096]);
    expect(await env.DB.prepare("SELECT feature, status, finish_reason FROM ai_usage WHERE operation_id = 'capped-answer'").first())
      .toEqual({ feature: "ask", status: "succeeded", finish_reason: "length" });
  });

  it("caps repeated model/tool rounds even if the provider ignores tool_choice none", async () => {
    const { client, bookId } = await setup();
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": () => toolStream("get_book_outline", {}, `repeat-${++calls}`) }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "loop", operationId: "bounded" } });
    expect(parseSse(await response.text()).at(-1)?.data.code).toBe("agent_budget_exhausted");
    expect(calls).toBe(6);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE operation_id = 'bounded'").first<{ n: number }>())?.n).toBe(6);
  });

  it("does not start a request if Stop arrived before admission", async () => {
    const { client, bookId } = await setup();
    const mock = mockFetch({ "https://llm.test/chat/completions": () => sseStream(["not expected"]) }); restore = mock.restore;
    await client.fetch("/api/ask/cancel", { method: "POST", json: { bookId, operationId: "cancel-first" } });
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "hello", operationId: "cancel-first" } });
    expect(response.status).toBe(409);
    expect(mock.calls).toHaveLength(0);
  });
  it("runs repeated search tools with stable citations and records every model and embedding call", async () => {
    const { client, bookId } = await setup();
    let turn = 0;
    const references: number[][] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      if (turn++ < 2) {
        if (turn === 2) {
          const assistant = body.messages.find((m: any) => m.tool_calls);
          expect(assistant.reasoning_content).toBe("Consult the book.");
          const passages = JSON.parse(body.messages.at(-1).content).passages;
          expect(passages[0].text).toContain("volcanoes");
          references.push(passages.map((p: any) => p.source));
        }
        return toolStream("search_book", { query: "volcanoes" }, `search-${turn}`);
      }
      references.push(JSON.parse(body.messages.at(-1).content).passages.map((p: any) => p.source));
      return sseStream(["The book describes volcanoes [1]."]);
    } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Describe the volcanoes", operationId: "search-twice" } });
    const events = parseSse(await response.text());
    expect(events.at(-1)?.event).toBe("done");
    expect(references[0]).toEqual(references[1]);
    const final = events.filter(e => e.event === "meta").at(-1)!.data;
    expect(final.citations).toHaveLength(1);
    expect(final.citations[0]).toMatchObject({ n: 1, chapterIndex: 1 });
    const calls = await env.DB.prepare("SELECT * FROM ai_usage WHERE operation_id = 'search-twice' ORDER BY started_at, rowid").all<any>();
    expect(calls.results.map(c => c.feature)).toEqual(["ask", "retrieval_embedding", "retrieval_rerank", "ask", "retrieval_embedding", "retrieval_rerank", "ask"]);
    expect(calls.results.filter(c => c.feature === "ask").every(c => c.input_tokens === 10 && c.output_tokens === 5)).toBe(true);
  });

  it("reads the outline and original passages without embeddings, retaining protocol history for follow-ups", async () => {
    const { client, bookId } = await setup();
    let turn = 0, followUp: any;
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      turn++;
      if (turn === 1) return toolStream("get_book_outline", {}, "outline");
      if (turn === 2) {
        expect(JSON.parse(body.messages.at(-1).content).chapters.map((c: any) => c.chapter)).toEqual([0, 1]);
        expect(JSON.parse(body.messages.at(-1).content).chapters[1].href).toContain("ch2.xhtml");
        return toolStream("read_book_passage", { chapter: 1, start: 0 }, "passage");
      }
      if (turn === 3) {
        expect(JSON.parse(body.messages.at(-1).content).passages[0].text).toContain("volcanoes");
        return sseStream(["Chapter Two discusses volcanoes [1]."]);
      }
      followUp = body.messages;
      return sseStream(["Yes, volcanoes [1]."]);
    } }).restore;
    await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Read chapter two" } });
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "And what is its subject again?" } });
    expect(followUp.filter((m: any) => m.role === "tool")).toHaveLength(2);
    expect(followUp.filter((m: any) => m.tool_calls)).toHaveLength(2);
    expect(parseSse(await response.text()).filter(e => e.event === "meta").at(-1)?.data.citations[0].n).toBe(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE feature = 'retrieval_embedding'").first<{ n: number }>())?.n).toBe(0);
  });

  it("replays completed operations after an instance restart without model calls or duplicate messages", async () => {
    const { client, bookId, inject } = await setup();
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": () => sseStream([`Answer ${++calls}`]) }).restore;
    const json = { bookId, question: "hello", operationId: "once" };
    await client.fetch("/api/ask", { method: "POST", json });
    await abortAllDurableObjects(); await inject();
    await client.fetch("/api/ask", { method: "POST", json: { ...json, question: "next", operationId: "next" } });
    const duplicate = await client.fetch("/api/ask", { method: "POST", json });
    expect(parseSse(await duplicate.text()).filter(e => e.event === "answer").at(-1)?.data.text).toBe("Answer 1");
    expect(calls).toBe(2);
    const history = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(history.messages).toHaveLength(4);
    expect((await client.fetch("/api/ask", { method: "POST", json: { ...json, question: "different" } })).status).toBe(409);
  });

  it("clears Pi context with chat history and starts a clean conversation", async () => {
    const { client, bookId, inject } = await setup();
    let seen: any[] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => { seen = (await req.json() as any).messages; return sseStream(["answer"]); } }).restore;
    await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "old private question" } });
    expect((await client.fetch(`/api/books/${bookId}/chat`, { method: "DELETE" })).status).toBe(200);
    const history = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(history.messages).toEqual([]);
    await inject();
    await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "new question" } });
    expect(JSON.stringify(seen)).not.toContain("old private question");
  });

  it("keeps a disconnected run resumable and cancels only through the explicit stop endpoint", async () => {
    const { client, te, bookId } = await setup();
    let signal: AbortSignal | undefined;
    restore = mockFetch({ "https://llm.test/chat/completions": req => {
      signal = req.signal;
      return new Response(new ReadableStream({ start(controller) {
        req.signal.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
      } }), { headers: { "content-type": "text/event-stream" } });
    } }).restore;
    const op = { bookId, operationId: "slow", threadId: "default" };
    const response = await app.fetch(new Request("https://reader.test/api/ask", { method: "POST", headers: { cookie: client.cookie, "content-type": "application/json" }, body: JSON.stringify({ ...op, question: "hello" }) }), te.env, createExecutionContext());
    const reader = response.body!.getReader();
    await reader.read();
    await expect.poll(() => !!signal).toBe(true);
    await reader.cancel();
    expect(signal!.aborted).toBe(false);
    expect((await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any).pending.operationId).toBe("slow");
    expect((await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "busy" } })).status).toBe(409);
    expect((await client.fetch("/api/ask/cancel", { method: "POST", json: op })).status).toBe(200);
    expect(signal!.aborted).toBe(true);
    expect(await env.DB.prepare("SELECT * FROM ai_usage WHERE operation_id = 'slow'").first()).toMatchObject({ status: "aborted", input_tokens: null, error_code: "agent_cancelled" });
    const resumed = await client.fetch(`/api/ask/stream?bookId=${bookId}&operationId=slow`);
    expect(parseSse(await resumed.text()).at(-1)?.data.status).toBe("aborted");
  });

  it("does not call a provider for a recovered operation whose deadline has expired", async () => {
    const { client, bookId, stub, scope } = await setup();
    const mock = mockFetch({ "https://llm.test/chat/completions": () => sseStream(["should not run"]) }); restore = mock.restore;
    await runInDurableObject(stub, async (_instance, state) => {
      const op: Operation = { ...scope, id: "expired", userMessageId: "expired-u", messageId: "expired-a", request: { bookId, question: "late", operationId: "expired", threadId: "default", topK: 6 }, model: "deepseek-chat", startedAt: 1, deadline: 2, modelCalls: 0, toolCalls: 0, citationIds: [], retrieval: "skipped", status: "running", text: "" };
      await state.storage.put({ scope, active: "expired", "op:expired": op });
    });
    const response = await client.fetch(`/api/ask/stream?bookId=${bookId}&operationId=expired`);
    expect(parseSse(await response.text()).at(-1)?.data.code).toBe("agent_budget_exhausted");
    expect(mock.calls).toHaveLength(0);
  });
  it("replays only the visible prefix and an interruption for a legacy completed operation", async () => {
    const { client, bookId, stub, scope } = await setup();
    const id = "legacy-stream";
    const op: Operation = {
      ...scope, id, userMessageId: "legacy-user", messageId: "legacy-answer", model: "deepseek-chat",
      request: { bookId, question: "Continue", operationId: id, threadId: "default", topK: 6 },
      status: "done", startedAt: 1, deadline: 2, modelCalls: 1, toolCalls: 0, retrieval: "skipped",
      citationIds: [], submitted: true, projected: true, text: "一段可读的正文。\n<｜｜DSML｜｜ calls>",
    };
    await runInDurableObject(stub, async (_instance, state) => { await state.storage.put({ scope, active: id, [`op:${id}`]: op }); });
    const replay = await (await client.fetch(`/api/ask/stream?bookId=${bookId}&operationId=${id}`)).text();
    expect(replay).not.toContain("DSML");
    const events = parseSse(replay);
    expect(events.find(e => e.event === "answer")?.data.text).toBe("一段可读的正文。");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "llm_tool_protocol" } });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE operation_id = ?").bind(id).first("n")).toBe(0);
  });
  it("answers directly without embedding, meters the actual request, and projects history", async () => {
    const { client, bookId } = await setup();
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      expect(body.tools.map((t: any) => t.function.name)).toEqual(["list_shelf_books", "search_shelf", "get_reading_notes", "get_book_outline", "search_book", "read_book_passage", "search_web"]);
      expect(body.stream_options.include_usage).toBe(true);
      const parsedUser = JSON.parse(body.messages.at(-1).content);
      expect(parsedUser.webSearchPermission).toBe("disabled");
      expect(parsedUser.surroundingText).toBeUndefined();
      expect(parsedUser.readingPosition).toEqual({ epubSectionIndex: 3, characterOffset: 0, chapterTitle: "Chapter Two", chapterHref: "OEBPS/text/ch2.xhtml" });
      return sseStream(["Hello! ", "How can I help?"]);
    } }).restore;
    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Hello", operationId: "direct", readingPosition: { chapter: 3, start: 0, chapterTitle: "Chapter Two", chapterHref: "OEBPS/text/ch2.xhtml" } } });
    expect(response.status).toBe(200);
    const events = parseSse(await response.text());
    expect(events.at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("Hello! How can I help?");
    expect(events.filter(e => e.event === "meta").at(-1)?.data.citations).toEqual([]);
    const { messages, pending } = await (await client.fetch(`/api/books/${bookId}/chat`)).json() as any;
    expect(pending).toBeNull();
    expect(messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[1].content).toBe("Hello! How can I help?");
    const { results } = await env.DB.prepare("SELECT * FROM ai_usage WHERE operation_id = 'direct' ORDER BY started_at").all<any>();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ feature: "ask", input_tokens: 10, output_tokens: 5, status: "succeeded", usage_status: "reported" });
  });

  it("allows four tool rounds and switches to tool-free synthesis without emitting DSML errors", async () => {
    const { client, bookId } = await setup();
    const requests: any[] = [];
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      requests.push(body);
      const turn = requests.length;
      if (turn === 1) return toolStream("get_book_outline", {}, "round-1");
      if (turn === 2) return toolStream("read_book_passage", { chapter: 0, start: 0 }, "round-2");
      if (turn === 3) return toolStream("read_book_passage", { chapter: 1, start: 0 }, "round-3");
      if (turn === 4) return toolStream("search_book", { query: "volcanoes" }, "round-4");
      return sseStream(["Combined answer across all four rounds [1][2]."]);
    } }).restore;

    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Summarize every campaign", operationId: "four-rounds" } });
    const events = parseSse(await response.text());
    expect(events.at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("Combined answer across all four rounds [1][2].");
    expect(requests).toHaveLength(5);

    // Calls 1..4 must keep messages[0] (system prompt) and tools byte-identical for DeepSeek KV prefix caching.
    expect(requests[1].messages[0].content).toBe(requests[0].messages[0].content);
    expect(requests[2].messages[0].content).toBe(requests[0].messages[0].content);
    expect(requests[3].messages[0].content).toBe(requests[0].messages[0].content);
    expect(JSON.stringify(requests[3].tools)).toBe(JSON.stringify(requests[0].tools));

    // Call 4 must still keep tools enabled and deliver the final-round warning as a trailing user note without mutating system/tool messages.
    expect(requests[3].tools.map((t: any) => t.function.name)).toContain("read_book_passage");
    expect(requests[3].tool_choice).not.toBe("none");
    expect(requests[3].messages[0].content).not.toContain("0 tool round(s)");
    expect(requests[3].messages.at(-1)).toMatchObject({ role: "user" });
    expect(requests[3].messages.at(-1).content).toContain("0 tool round(s)");

    // Call 5 enters clean tool-free final synthesis: no tools, no tool_choice, no tool_calls/tool role history, trailing instruction present.
    expect(requests[4].tools).toBeUndefined();
    expect(requests[4].tool_choice).toBeUndefined();
    expect(requests[4].messages.some((m: any) => m.role === "tool" || m.tool_calls)).toBe(false);
    const lastUser = requests[4].messages.at(-1);
    expect(lastUser.role).toBe("user");
    expect(lastUser.content).toContain("[Retrieved evidence from read_book_passage]");
    expect(lastUser.content).toContain("[Retrieved evidence from search_book]");
    expect(lastUser.content).toContain("[Final Answer Instruction]");
  });

  it("switches to tool-free synthesis once LIMITS.tools (8) calls have been reached", async () => {
    const { client, bookId } = await setup();
    const requests: any[] = [];
    const eightCalls = '<｜DSML｜calls>' + Array.from({ length: 8 }, () =>
      '<｜DSML｜invoke name="get_book_outline"></｜DSML｜invoke>'
    ).join('') + '</｜DSML｜calls>';
    restore = mockFetch({ "https://llm.test/chat/completions": async req => {
      const body = await req.json() as any;
      requests.push(body);
      if (requests.length === 1) return sseStream([eightCalls]);
      return sseStream(["Synthesized after hitting the 8-tool cap."]);
    } }).restore;

    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Outline everything", operationId: "eight-tools-cap" } });
    const events = parseSse(await response.text());
    expect(events.at(-1)).toMatchObject({ event: "done", data: { status: "done" } });
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text).toBe("Synthesized after hitting the 8-tool cap.");
    expect(requests).toHaveLength(2);
    expect(requests[1].tools).toBeUndefined();
    expect(requests[1].tool_choice).toBeUndefined();
    expect(requests[1].messages.at(-1).content).toContain("[Final Answer Instruction]");
  });

  it("still fails closed with llm_tool_protocol if the provider emits DSML when tools are disabled", async () => {
    const { client, bookId } = await setup();
    const eightCalls = '<｜DSML｜calls>' + Array.from({ length: 8 }, () =>
      '<｜DSML｜invoke name="get_book_outline"></｜DSML｜invoke>'
    ).join('') + '</｜DSML｜calls>';
    let calls = 0;
    restore = mockFetch({ "https://llm.test/chat/completions": () => {
      if (++calls === 1) return sseStream([eightCalls]);
      return sseStream(['Trying another read.\n<｜DSML｜calls><｜DSML｜invoke name="get_book_outline"></｜DSML｜invoke></｜DSML｜calls>']);
    } }).restore;

    const response = await client.fetch("/api/ask", { method: "POST", json: { bookId, question: "Outline again", operationId: "disabled-dsml" } });
    const text = await response.text();
    expect(text).not.toContain("DSML");
    const events = parseSse(text);
    expect(events.filter(e => e.event === "answer").at(-1)?.data.text.trimEnd()).toBe("Trying another read.");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "llm_tool_protocol" } });
    expect(calls).toBe(2);
    const { results } = await env.DB.prepare("SELECT status, error_code FROM ai_usage WHERE operation_id = 'disabled-dsml' ORDER BY started_at").all<any>();
    expect(results).toEqual([
      { status: "succeeded", error_code: null },
      { status: "failed", error_code: "llm_tool_protocol" },
    ]);
  });

  it("keeps cross-turn prefix 100% immutable across web-search toggles and deduplicates repeated passage surroundingText", async () => {
    const { client, bookId } = await setup();
    const requests: any[] = [];
    restore = mockFetch({
      "https://llm.test/v1/tools/search": () => Response.json({
        results: [{ url: "https://example.com/wangwei", title: "王维辋川考", summary: "辋川庄在蓝田县南。" }],
      }),
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        const step = requests.length;
        // Turn 1 (disabled): Call 1 -> search_book -> Call 2 answer
        if (step === 1) return toolStream("search_book", { query: "volcanoes", topK: 3 }, "t1-s1");
        if (step === 2) return sseStream(["第一轮回答 [1]。"]);
        // Turn 2 (enabled): Call 3 -> search_web -> Call 4 answer
        if (step === 3) return toolStream("search_web", { query: "王维 辋川" }, "t2-w1");
        if (step === 4) return sseStream(["第二轮联网补充 [2]。"]);
        // Turn 3 (disabled again): Call 5 direct answer
        return sseStream(["第三轮追问回答 [1][2]。"]);
      },
    }).restore;

    const sharedSelection = {
      text: "“漠漠水田飞白鹭，阴阴夏木啭黄鹂”的积雨辋川。" + "甲".repeat(120),
      chapterTitle: "第一章",
      anchor: { chapter: 1, start: 10, end: 152 },
    };
    const sharedContext = {
      before: "前文背景铺垫。".repeat(100),
      after: "后文延伸论述。".repeat(100),
      chapterTitle: "第一章",
    };

    const r1 = await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "这段诗句在书中想表达什么？", selection: sharedSelection, context: sharedContext, operationId: "ctx-t1" },
    });
    expect(parseSse(await r1.text()).at(-1)?.event).toBe("done");

    const r2 = await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "请联网搜索王维辋川庄的地理位置核对这段", selection: sharedSelection, context: sharedContext, operationId: "ctx-t2" },
    });
    expect(parseSse(await r2.text()).at(-1)?.event).toBe("done");

    const r3 = await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "为什么？", selection: sharedSelection, context: sharedContext, operationId: "ctx-t3" },
    });
    expect(parseSse(await r3.text()).at(-1)?.event).toBe("done");

    expect(requests).toHaveLength(5);
    const baseSystem = requests[0].messages[0].content;
    const baseTools = JSON.stringify(requests[0].tools);
    for (let i = 1; i < requests.length; i++) {
      expect(requests[i].messages[0].content).toBe(baseSystem);
      expect(JSON.stringify(requests[i].tools)).toBe(baseTools);
    }

    // Every prior message committed in Turn 1 (Calls 1..2) must remain 100% deep-equal in Turn 2 and Turn 3.
    const turn1PrefixLen = requests[1].messages.length; // [system, user1, assistant_tool, tool]
    expect(requests[2].messages.slice(0, turn1PrefixLen)).toEqual(requests[1].messages);
    expect(requests[4].messages.slice(0, turn1PrefixLen)).toEqual(requests[1].messages);

    // Every prior message committed through Turn 2 (Call 4) must remain 100% deep-equal in Turn 3 (Call 5).
    const turn2PrefixLen = requests[3].messages.length;
    expect(requests[4].messages.slice(0, turn2PrefixLen)).toEqual(requests[3].messages);

    // Compact single-book search_book output omits redundant per-chunk bookId/bookTitle/chunkId while keeping top-level metadata.
    const searchToolOutput = JSON.parse(requests[1].messages.at(-1).content);
    expect(searchToolOutput.bookId).toBe(bookId);
    expect(searchToolOutput.passages[0].chunkId).toBeUndefined();
    expect(searchToolOutput.passages[0].bookId).toBeUndefined();

    // Turn 1 carries full selection + surroundingText; Turns 2 and 3 deduplicate them via sameSelectionAsPreviousTurn.
    const u1 = JSON.parse(requests[0].messages.at(-1).content);
    const u2 = JSON.parse(requests[2].messages.at(-1).content);
    const u3 = JSON.parse(requests[4].messages.at(-1).content);
    expect(u1.selection).toBe(sharedSelection.text);
    expect(u1.surroundingText.before.length).toBeGreaterThan(500);
    expect(u1.webSearchPermission).toBe("disabled");

    expect(u2.sameSelectionAsPreviousTurn).toBe(true);
    expect(u2.surroundingText).toBeUndefined();
    expect(u2.selection).toBeUndefined();
    expect(u2.selectionPreview.length).toBeLessThanOrEqual(121);
    expect(u2.webSearchPermission).toMatch(/^enabled/);

    expect(u3.sameSelectionAsPreviousTurn).toBe(true);
    expect(u3.surroundingText).toBeUndefined();
    expect(u3.webSearchPermission).toBe("disabled");
    expect(requests[4].messages.at(-1).content.length).toBeLessThan(requests[0].messages.at(-1).content.length / 3);
  });

  it("slims historical tool dumps after >=25m idle cold resume (and on legacy bloated threads), then locks the slimmed prefix for hot follow-ups", async () => {
    const { client, bookId, stub } = await setup();
    let clock = 1_798_600_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);

    const requests: any[] = [];
    restore = mockFetch({
      "https://llm.test/v1/tools/search": () => Response.json({
        results: Array.from({ length: 5 }, (_, i) => ({
          url: `https://example.com/ref-${i}`,
          title: `王维辋川考据资料 ${i}`,
          summary: "辋川庄文献考证详述。".repeat(110),
        })),
      }),
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        const step = requests.length;
        // Turn 1 (t=0): web search + book passage -> ~7,000+ chars of raw tool output + 2,800 chars surroundingText
        if (step === 1) return toolStream("search_web", { query: "王维 辋川 文献" }, "cold-w1");
        if (step === 2) return sseStream(["第一轮：综合辋川考据回答 [1][2]。"]);
        // Turn 2 (t=+1m, hot!): another web search -> must NOT slim Turn 1 (hot KV cache!)
        if (step === 3) return toolStream("search_web", { query: "裴迪 山中 书信" }, "cold-w2");
        if (step === 4) return sseStream(["第二轮：热缓存下补充裴迪考据 [6]。"]);
        // Turn 3 (t=+73m, 72m idle cold resume!): executes a search_book tool call then answers ->
        // MUST slim Turns 1 & 2, keep Call 1 -> Call 2 prefix byte-identical, and keep Turn 3's tool result un-slimmed!
        if (step === 5) return toolStream("search_book", { query: "volcanoes" }, "cold-t3-s1");
        if (step === 6) return sseStream(["第三轮：隔了72分钟后冷启动并检索回答 [11]。"]);
        // Turn 4 (t=+74m, 1m later hot follow-up!): direct answer -> MUST keep Turn 3's slimmed prefix 100% byte-identical!
        return sseStream(["第四轮：新会话内热缓存追问回答。"]);
      },
    }).restore;

    const bigContext = {
      before: "前文长段历史背景铺垫与诗句笺注。".repeat(90),
      after: "后文长段山水意象与考据延伸。".repeat(90),
      chapterTitle: "第一章",
    };
    const sel = {
      text: "“漠漠水田飞白鹭，阴阴夏木啭黄鹂”的积雨辋川。",
      chapterTitle: "第一章",
      anchor: { chapter: 1, start: 20, end: 60 },
    };

    // Turn 1 at t = 0
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "请联网搜索王维辋川文献", selection: sel, context: bigContext, operationId: "slim-t1" },
    })).text()).at(-1)?.event).toBe("done");

    // Turn 2 at t = +60s (hot session: Turn 1's raw 5,500-char web tool output MUST stay 100% untouched for KV cache hit!)
    clock += 60_000;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "请联网搜索裴迪相关书信", selection: sel, context: bigContext, operationId: "slim-t2" },
    })).text()).at(-1)?.event).toBe("done");

    const turn1EndLen = requests[1].messages.length;
    expect(requests[2].messages.slice(0, turn1EndLen)).toEqual(requests[1].messages);
    const hotHistoryBytes = JSON.stringify(requests[3].messages.slice(1)).length;
    expect(hotHistoryBytes).toBeGreaterThan(12_000);

    // Turn 3 at t = +73m (72 minutes idle, mirroring 22:05 -> 23:17 in production!):
    // Cold resume slims Turns 1 & 2 raw tool dumps + old surroundingText, while preserving all questions, answers & citation numbers.
    clock += 72 * 60_000;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "这句话什么意思？", selection: sel, context: bigContext, operationId: "slim-t3" },
    })).text()).at(-1)?.event).toBe("done");

    const turn3Call1Msgs = requests[4].messages;
    const turn3Call2Msgs = requests[5].messages;
    const coldHistoryBytes = JSON.stringify(turn3Call1Msgs.slice(1, -1)).length;
    // Historical turns (Turns 1 & 2) shrink by >75% (from ~17KB to ~3KB) while messages[0] and Turn 3 stay full.
    expect(coldHistoryBytes).toBeLessThan(hotHistoryBytes * 0.25);

    const slimmedToolMsgs = turn3Call1Msgs.filter((m: any) => m.role === "tool");
    expect(slimmedToolMsgs).toHaveLength(2);
    for (const tm of slimmedToolMsgs) {
      const parsed = JSON.parse(tm.content);
      expect(parsed.compactedFromEarlierTurn).toBe(true);
      expect(parsed.sources[0]).toMatchObject({ source: expect.any(Number), url: expect.stringContaining("https://example.com/") });
    }
    // Past user questions & past assistant answers remain verbatim
    expect(JSON.stringify(turn3Call1Msgs)).toContain("第一轮：综合辋川考据回答 [1][2]。");
    expect(JSON.stringify(turn3Call1Msgs)).toContain("第二轮：热缓存下补充裴迪考据 [6]。");
    // And Turn 3 re-emitted full current selection + surroundingText fresh after the 72m idle gap
    const turn3User = JSON.parse(turn3Call1Msgs.at(-1).content);
    expect(turn3User.sameSelectionAsPreviousTurn).toBeUndefined();
    expect(turn3User.surroundingText.before.length).toBeGreaterThan(500);

    // Intra-turn stability on cold-resumed Turn 3: Call 1 -> Call 2 keeps prefix byte-identical & current tool output un-slimmed.
    expect(turn3Call2Msgs.slice(0, turn3Call1Msgs.length)).toEqual(turn3Call1Msgs);
    const turn3ToolOutput = JSON.parse(turn3Call2Msgs.at(-1).content);
    expect(turn3ToolOutput.compactedFromEarlierTurn).toBeUndefined();
    expect(turn3ToolOutput.passages[0].text).toContain("volcanoes");

    // Turn 4 at t = +74m (1 minute after cold resume -> HOT session!):
    // Checkpoint MUST stay locked so Turn 4's prefix slice is 100% deep-equal to Turn 3 Call 2!
    clock += 60_000;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "再展开讲两句", selection: sel, context: bigContext, operationId: "slim-t4" },
    })).text()).at(-1)?.event).toBe("done");

    const turn3EndLen = turn3Call2Msgs.length;
    expect(requests[6].messages.slice(0, turn3EndLen)).toEqual(turn3Call2Msgs);
    expect(JSON.parse(requests[6].messages.at(-1).content).sameSelectionAsPreviousTurn).toBe(true);

    // Also verify one-time legacy bloated thread migration (when last_model_call_at & slim_anchor are absent on a pre-deploy DO):
    // Even if the user asks on the same selection again, isLegacyUnanchored refreshes full context and slims prior turns cleanly.
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.delete(["slim_anchor", "last_model_call_at"]);
    });
    requests.length = 0;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "存量旧会话首问测试", selection: sel, context: bigContext, operationId: "legacy-migrate" },
    })).text()).at(-1)?.event).toBe("done");
    const migratedTools = requests[0].messages.filter((m: any) => m.role === "tool");
    expect(migratedTools.every((m: any) => JSON.parse(m.content).compactedFromEarlierTurn === true)).toBe(true);
    const migratedUser = JSON.parse(requests[0].messages.at(-1).content);
    expect(migratedUser.sameSelectionAsPreviousTurn).toBeUndefined();
    expect(migratedUser.surroundingText.before.length).toBeGreaterThan(500);
  });

  it("folds older turns (>4 turns ago) into tool-free Q&A digests on cold resume while keeping the last 4 warm turns full and locking the prefix for hot follow-ups", async () => {
    const { client, bookId } = await setup();
    let clock = 1_798_700_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);

    const requests: any[] = [];
    let turnCounter = 0;
    let awaitingToolFollowup = false;
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        // Turns 1..6 each perform 1 search_book tool call + 1 long 600+ char prose answer.
        if (turnCounter <= 6 && !awaitingToolFollowup) {
          awaitingToolFollowup = true;
          return toolStream("search_book", { query: "volcanoes" }, `arch-tc-${turnCounter}`);
        }
        awaitingToolFollowup = false;
        return sseStream([`第${turnCounter}轮详尽回答：` + "结合书中火山与地质章节的深度解析与论证。".repeat(32)]);
      },
    }).restore;

    const sel = {
      text: "Volcanoes shape islands and coastlines over geological time.",
      chapterTitle: "Chapter 1",
      anchor: { chapter: 1, start: 0, end: 60 },
    };

    // Run 6 turns during an active session (1 minute apart -> hot KV cache preserved throughout Turns 1..6)
    for (let t = 1; t <= 6; t++) {
      turnCounter = t;
      clock += 60_000;
      const res = await client.fetch("/api/ask", {
        method: "POST",
        json: { bookId, question: `连续深读第${t}问`, selection: sel, operationId: `arch-t${t}` },
      });
      expect(parseSse(await res.text()).at(-1)?.event).toBe("done");
    }

    // Now simulate returning 3 days later (cold KV cache, mirroring book 9361c5b7!) for Turn 7:
    clock += 3 * 24 * 3600_000;
    turnCounter = 7;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "三天后回来追问第7问", selection: sel, operationId: "arch-t7" },
    })).text()).at(-1)?.event).toBe("done");

    const turn7Msgs = requests.at(-1)!.messages as any[];
    // Out of 6 prior turns:
    // - Turns 1 & 2 (>4 turns ago) must be folded into Archive Digest Zone: NO tool calls/results, assistant replies clipped <=220 chars
    // - Turns 3..6 (last 4 turns = Warm Zone) must keep tool results (compactedFromEarlierTurn: true) and full >600-char assistant replies
    const toolMsgsOnTurn7 = turn7Msgs.filter((m) => m.role === "tool");
    expect(toolMsgsOnTurn7).toHaveLength(4);
    expect(toolMsgsOnTurn7.every((m) => JSON.parse(m.content).compactedFromEarlierTurn === true)).toBe(true);

    const turn1Reply = turn7Msgs.find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.startsWith("第1轮详尽回答："));
    const turn2Reply = turn7Msgs.find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.startsWith("第2轮详尽回答："));
    const turn3Reply = turn7Msgs.find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.startsWith("第3轮详尽回答："));
    const turn6Reply = turn7Msgs.find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.startsWith("第6轮详尽回答："));
    expect(turn1Reply.content.length).toBeLessThanOrEqual(220);
    expect(turn2Reply.content.length).toBeLessThanOrEqual(220);
    expect(turn3Reply.content.length).toBeGreaterThan(600);
    expect(turn6Reply.content.length).toBeGreaterThan(600);

    // Hot follow-up Turn 8 (+45s later): entire Turn 7 message prefix must remain 100% byte-identical!
    clock += 45_000;
    turnCounter = 8;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "紧接着第8问热缓存验证", selection: sel, operationId: "arch-t8" },
    })).text()).at(-1)?.event).toBe("done");

    const turn8Msgs = requests.at(-1)!.messages as any[];
    expect(turn8Msgs.slice(0, turn7Msgs.length)).toEqual(turn7Msgs);
  });

  it("caps /api/ask search_book at default 2 (max 3), deduplicates overlaps, enforces a 4-passage turn budget without extra embeddings, and paginates read_book_passage by 2", async () => {
    const { te, client, bookId } = await setup();
    // Seed 6 additional searchable chunks in chapter 1 (so total chapter 1 has 7+ chunks)
    const extraTexts = [
      "nader shah shia sunni mugan treaty 1736 policy",
      "nader shah jafari fifth school reform negotiation",
      "ottoman baghdad battle siege campaign tactics",
      "safavid dynasty decline religious leaders ulama",
      "afghan campaign herat kandahar conquest victory",
      "karbala imam husayn succession historical split",
    ];
    for (let i = 0; i < extraTexts.length; i++) {
      const id = `${bookId}:extra-${i}`;
      const text = `${extraTexts[i]} `.repeat(12).trim();
      await env.DB.prepare(
        "INSERT INTO chunks (id, book_id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text) VALUES (?, ?, ?, 1, 'Chapter Two', 'OEBPS/text/ch2.xhtml', ?, ?, ?)",
      ).bind(id, bookId, 100 + i, 5000 + i * 1000, 5000 + i * 1000 + text.length, text).run();
      await te.vectorize.upsert([{ id, namespace: bookId, values: (await te.env.AI.run("@cf/baai/bge-m3" as any, { text: [text] }) as any).data[0] }]);
    }

    te.vectorize.queries.length = 0;
    const requests: any[] = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        const step = requests.length;
        // Call 1: emit 2 parallel search_book calls (first omits topK -> default 2; second greedily asks for topK=8 -> clamped to remaining 2!)
        if (step === 1) {
          return new Response(
            [
              { choices: [{ delta: { tool_calls: [
                { index: 0, id: "b-s1", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "nader shah mugan jafari" }) } },
                { index: 1, id: "b-s2", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "safavid ottoman baghdad siege", topK: 8 }) } },
              ] }, finish_reason: "tool_calls" }] },
              { choices: [], usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } },
            ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        // Call 2: try a 3rd search_book AND a read_book_passage -> both must honor the 4-passage turn budget cleanly!
        if (step === 2) {
          return new Response(
            [
              { choices: [{ delta: { tool_calls: [
                { index: 0, id: "b-s3", type: "function", function: { name: "search_book", arguments: JSON.stringify({ query: "karbala imam husayn", topK: 8 }) } },
                { index: 1, id: "b-r1", type: "function", function: { name: "read_book_passage", arguments: JSON.stringify({ chapter: 1, start: 0 }) } },
              ] }, finish_reason: "tool_calls" }] },
              { choices: [], usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 } },
            ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sseStream(["已基于前四段原文精炼作答 [1][2][3][4]。"]);
      },
    }).restore;

    const res = await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "全面分析纳迪尔沙政策", operationId: "budget-cap-1" },
    });
    expect(parseSse(await res.text()).at(-1)?.event).toBe("done");

    // Vectorize + embedding + reranker called only TWICE (3rd search short-circuited BEFORE embedding/Vectorize/rerank!)
    expect(te.vectorize.queries).toHaveLength(2);
    const embedCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE operation_id = 'budget-cap-1' AND feature = 'retrieval_embedding'")
      .first<{ n: number }>();
    expect(embedCount?.n).toBe(2);
    const rerankCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE operation_id = 'budget-cap-1' AND feature = 'retrieval_rerank'")
      .first<{ n: number }>();
    expect(rerankCount?.n).toBe(2);

    const step2Tools = requests[1].messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.parse(m.content));
    expect(step2Tools.map((t: any) => t.passages.length)).toEqual([2, 2]);
    const freshReturned = step2Tools.flatMap((t: any) => t.passages.filter((p: any) => typeof p.text === "string"));
    expect(freshReturned).toHaveLength(4);
    expect(new Set(freshReturned.map((p: any) => `${p.chapter}:${p.start}`)).size).toBe(4);

    const step3Tools = requests[2].messages.filter((m: any) => m.role === "tool").slice(-2).map((m: any) => JSON.parse(m.content));
    expect(step3Tools[0]).toMatchObject({ budgetExhausted: true, passages: [] });
    expect(step3Tools[1]).toMatchObject({ budgetExhausted: true, passages: [], nextStart: null });

    // Prefix cache byte-identity intact & concise guidance present
    expect(requests[0].messages[0].content).toContain("Default to concise, high-density answers");
    expect(requests[1].messages[0].content).toBe(requests[0].messages[0].content);
    expect(requests[2].messages[0].content).toBe(requests[0].messages[0].content);

    // Also verify a fresh turn paginates read_book_passage by 2 chunks (not 4) with accurate nextStart
    requests.length = 0;
    restore();
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        if (requests.length === 1) return toolStream("read_book_passage", { chapter: 1, start: 5000 }, "pg-1");
        if (requests.length === 2) {
          const prevTool = JSON.parse(body.messages.findLast((m: any) => m.role === "tool").content);
          return toolStream("read_book_passage", { chapter: 1, start: prevTool.nextStart }, "pg-2");
        }
        return sseStream(["分页精读完成。"]);
      },
    }).restore;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "逐段阅读第一章", operationId: "budget-page-1" },
    })).text()).at(-1)?.event).toBe("done");
    const pg1 = JSON.parse(requests[1].messages.findLast((m: any) => m.role === "tool").content);
    const pg2 = JSON.parse(requests[2].messages.findLast((m: any) => m.role === "tool").content);
    expect(pg1.passages).toHaveLength(2);
    expect(pg1.nextStart).toBe(pg1.passages[1].end);
    expect(pg2.passages).toHaveLength(2);
    expect(pg2.passages[0].start).toBeGreaterThanOrEqual(pg1.nextStart);
    expect(pg2.budgetExhausted).toBeUndefined();
    expect(pg2.nextStart).toBeNull();

    // Verify per-call explicit topK=7 on a fresh single-call turn is clamped to 3 (not 7)
    te.vectorize.queries.length = 0;
    requests.length = 0;
    restore();
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        const body = await req.json() as any;
        requests.push(body);
        if (requests.length === 1) return toolStream("search_book", { query: "persia", topK: 7 }, "clamp-7");
        return sseStream(["单次检索已封顶为 3。"]);
      },
    }).restore;
    expect(parseSse(await (await client.fetch("/api/ask", {
      method: "POST",
      json: { bookId, question: "单次大 topK 钳制测试", operationId: "budget-clamp-7" },
    })).text()).at(-1)?.event).toBe("done");
    expect(te.vectorize.queries).toHaveLength(1);
    const clamped = JSON.parse(requests[1].messages.findLast((m: any) => m.role === "tool").content);
    expect(clamped.passages).toHaveLength(3);
  });
});
