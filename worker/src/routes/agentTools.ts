import { Hono } from "hono";
import { type AppEnv, requireAuth } from "../auth";
import {
  getBookOutline,
  getReadingNotes,
  listShelfBooks,
  notesQuerySchema,
  readBookPassage,
  searchBookPassages,
  searchBookSchema,
  searchShelfPassages,
  searchShelfSchema,
} from "../lib/libraryQueries";
import { HttpError, parseBody } from "../lib/util";

export const agentTools = new Hono<AppEnv>();
agentTools.use("*", requireAuth);

agentTools.get("/books", async (c) => {
  const user = c.get("user");
  return c.json(await listShelfBooks(c.env, user.id, c.req.query("query")));
});

agentTools.get("/books/:id/outline", async (c) => {
  const user = c.get("user");
  const rawFrom = Number(c.req.query("fromChapter") ?? 0);
  if (!Number.isInteger(rawFrom) || rawFrom < 0) {
    throw new HttpError(400, "invalid_request", "fromChapter must be a non-negative integer");
  }
  return c.json(await getBookOutline(c.env, user.id, c.req.param("id"), rawFrom));
});

agentTools.get("/books/:id/passage", async (c) => {
  const user = c.get("user");
  const chapterHref = c.req.query("chapterHref");
  const chapterRaw = c.req.query("chapter");
  const startRaw = c.req.query("start") ?? "0";
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) {
    throw new HttpError(400, "invalid_request", "start must be a non-negative integer");
  }
  let chapter: number | undefined;
  if (!chapterHref?.trim() && chapterRaw !== undefined) {
    const parsed = Number(chapterRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new HttpError(400, "invalid_request", "chapter must be a non-negative integer");
    }
    chapter = parsed;
  }
  return c.json(await readBookPassage(c.env, user.id, { bookId: c.req.param("id"), chapter, chapterHref, start }));
});

agentTools.post("/books/:id/search", async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, searchBookSchema);
  return c.json(
    await searchBookPassages(
      c.env,
      user,
      { bookId: c.req.param("id"), query: body.query, topK: body.topK },
      (bookId) => c.set("costBookId", bookId),
    ),
  );
});

agentTools.post("/shelf/search", async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, searchShelfSchema);
  return c.json(await searchShelfPassages(c.env, user, c.executionCtx, body));
});

agentTools.post("/notes", async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, notesQuerySchema);
  return c.json(await getReadingNotes(c.env, user.id, body));
});
