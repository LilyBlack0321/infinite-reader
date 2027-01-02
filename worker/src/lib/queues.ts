/**
 * Route slow, multi-step jobs (podcast, slides, PDF OCR, booklist) to MEDIA_QUEUE
 * so they never block fast book-indexing or Douban lookups on INDEX_QUEUE.
 * Falls back to INDEX_QUEUE when MEDIA_QUEUE is unbound (e.g. legacy test mocks).
 */
export function mediaQueue(
  env: Pick<Env, "INDEX_QUEUE"> & Partial<Pick<Env, "MEDIA_QUEUE">>,
): Queue | undefined {
  return env.MEDIA_QUEUE ?? env.INDEX_QUEUE;
}
