import { describe, expect, it, vi } from "vitest";
import { readEventStream } from "../../frontend/src/api.js";
import { repairLorebook, repairTimeline } from "../../frontend/src/lorebook/lorebookApi.js";

describe("streaming responses", () => {
  it("decodes split UTF-8, blank lines and the final record without a newline", async () => {
    const bytes = new TextEncoder().encode('{"type":"content","value":"🌵"}\r\n \n{"type":"done"}');
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const events = [];
    await readEventStream(new Response(stream), (event) => events.push(event));
    expect(events).toEqual([{ type: "content", value: "🌵" }, { type: "done" }]);
    expect(stream.locked).toBe(false);
  });

  it("accepts plain text only for chat and never retries a failed callback", async () => {
    const onEvent = vi.fn();
    await expect(readEventStream(new Response("hello"), onEvent)).rejects.toThrow(SyntaxError);
    await readEventStream(new Response("hello"), onEvent, { allowText: true });
    expect(onEvent).toHaveBeenCalledWith({ type: "content", value: "hello" });
    const fail = vi.fn(() => { throw new Error("callback failed"); });
    await expect(readEventStream(new Response("{}"), fail, { allowText: true })).rejects.toThrow("callback failed");
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it("cancels the body when an unfinished stream is malformed", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("invalid\n")); },
      cancel,
    });
    await expect(readEventStream(new Response(stream), vi.fn())).rejects.toThrow(SyntaxError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it("retains structured HTTP errors", async () => {
    const detail = { code: "chapter_revision_conflict", chapter: { id: "one" }, message: "Conflict" };
    const response = Response.json({ detail }, { status: 409 });
    await expect(readEventStream(response, vi.fn())).rejects.toMatchObject({ ...detail, status: 409 });
  });

  it("preserves lorebook error codes and checks the endpoint's completion shape", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response('{"type":"error","value":{"code":"stale","message":"Retry"}}'))
      .mockResolvedValueOnce(new Response('{"type":"complete","value":{"entries":[]}}'));
    try {
      const args = { storyId: "story", onEvent: vi.fn() };
      await expect(repairLorebook(args)).rejects.toMatchObject({ code: "stale", message: "Retry" });
      await expect(repairTimeline(args)).rejects.toThrow("rebuilt timeline");
    } finally {
      fetch.mockRestore();
    }
  });
});
