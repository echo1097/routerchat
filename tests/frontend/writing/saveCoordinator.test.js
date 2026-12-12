import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSaveCoordinator } from "../../../frontend/src/writing/saveCoordinator.js";
import { deferred } from "./deferred.js";

function chapter(content, revision, storyId = "story", chapterId = "chapter") {
  return {
    id: chapterId,
    story_id: storyId,
    content,
    revision,
  };
}

function setupCoordinator() {
  const calls = [];
  const coordinator = createSaveCoordinator({
    saveChapter: (request) => {
      const nextCall = deferred();
      calls.push({ request, ...nextCall });
      return nextCall.promise;
    },
  });
  return { calls, coordinator };
}

describe("save coordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces edits during the debounce window", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "first", 0);
    coordinator.queueDraft("story", "chapter", "newest", 0);

    await vi.advanceTimersByTimeAsync(599);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].request.content).toBe("newest");

    const flushPromise = coordinator.flush("story", "chapter");
    calls[0].resolve(chapter("newest", 1));
    await expect(flushPromise).resolves.toMatchObject({ content: "newest", revision: 1 });
  });

  it("serializes a newer draft behind an in-flight request", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "first", 0);
    const flushPromise = coordinator.flush("story", "chapter");
    expect(calls).toHaveLength(1);

    coordinator.queueDraft("story", "chapter", "second", 0);
    calls[0].resolve(chapter("first", 1));
    await vi.runAllTicks();
    expect(calls).toHaveLength(2);
    expect(calls[1].request.content).toBe("second");
    expect(calls[1].request.revision).toBe(1);

    calls[1].resolve(chapter("second", 2));
    await expect(flushPromise).resolves.toMatchObject({ content: "second", revision: 2 });
    expect(coordinator.getDraft("story", "chapter")).toBeNull();
  });

  it("does not let an older save response clear a newer local draft", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "first", 0);
    const flushPromise = coordinator.flush("story", "chapter");
    coordinator.queueDraft("story", "chapter", "second", 0);

    calls[0].resolve(chapter("first", 1));
    await vi.runAllTicks();

    expect(coordinator.getDraft("story", "chapter")).toBe("second");
    expect(coordinator.getState("story", "chapter").inFlight).toMatchObject({
      content: "second",
      baseRevision: 1,
    });

    calls[1].resolve(chapter("second", 2));
    await flushPromise;
  });

  it("keeps independent chapter queues separate", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "one", "one draft", 0);
    coordinator.queueDraft("story", "two", "two draft", 0);

    const firstFlush = coordinator.flush("story", "one");
    expect(calls).toHaveLength(1);
    expect(calls[0].request.chapterId).toBe("one");
    calls[0].resolve(chapter("one draft", 1, "story", "one"));
    await firstFlush;

    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(calls).toHaveLength(2);
    expect(calls[1].request.chapterId).toBe("two");
    calls[1].resolve(chapter("two draft", 1, "story", "two"));
    await coordinator.flush("story", "two");
  });

  it("loops the flush barrier when typing happens during a save", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "first", 0);
    const flushPromise = coordinator.flush("story", "chapter");
    coordinator.queueDraft("story", "chapter", "second", 0);
    calls[0].resolve(chapter("first", 1));
    await vi.runAllTicks();
    calls[1].resolve(chapter("second", 2));

    await expect(flushPromise).resolves.toMatchObject({ content: "second", revision: 2 });
  });

  it("retires the draft and takes the server snapshot on conflict", async () => {
    //the old behaviour pinned the draft here forever, which is how a committed generation edit ended up invisible until a reload
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "local draft", 0);
    const flushPromise = coordinator.flush("story", "chapter");
    calls[0].reject({
      status: 409,
      code: "chapter_revision_conflict",
      chapter: chapter("server draft", 1),
    });

    await expect(flushPromise).rejects.toMatchObject({ code: "chapter_revision_conflict" });
    expect(coordinator.getDraft("story", "chapter")).toBeNull();
    expect(coordinator.getConfirmedChapter("story", "chapter")).toMatchObject({
      content: "server draft",
      revision: 1,
    });
    expect(coordinator.getState("story", "chapter").state).toBe("saved");
    await coordinator.flush("story", "chapter");
    expect(calls).toHaveLength(1);
  });

  it("keeps saving after a conflict instead of 409ing forever", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "local draft", 0);
    const flushPromise = coordinator.flush("story", "chapter");
    calls[0].reject({
      status: 409,
      code: "chapter_revision_conflict",
      chapter: chapter("server draft", 1),
    });
    await expect(flushPromise).rejects.toMatchObject({ code: "chapter_revision_conflict" });

    coordinator.queueDraft("story", "chapter", "typed after the conflict", 1);
    const retryFlush = coordinator.flush("story", "chapter");
    expect(calls).toHaveLength(2);
    expect(calls[1].request.revision).toBe(1);
    calls[1].resolve(chapter("typed after the conflict", 2));
    await expect(retryFlush).resolves.toMatchObject({ revision: 2 });
  });

  it("lets the server win once it has moved past the draft", async () => {
    const { coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "typed against revision one", 1);
    expect(coordinator.getDraft("story", "chapter")).toBe("typed against revision one");

    //a generation committing on top of the same base is exactly this
    coordinator.rememberServerChapter(chapter("edited by the model", 2));

    expect(coordinator.getDraft("story", "chapter")).toBeNull();
    expect(coordinator.getState("story", "chapter").draft).toBeNull();
    expect(coordinator.getPendingDrafts()).toEqual([]);
  });

  it("keeps a draft that is still level with the server", async () => {
    const { coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "mid sentence", 2);
    coordinator.rememberServerChapter(chapter("same revision", 2));

    expect(coordinator.getDraft("story", "chapter")).toBe("mid sentence");
  });

  it("does not retire a draft out from under an in-flight save", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "still typing", 1);
    const flushPromise = coordinator.flush("story", "chapter");
    expect(calls).toHaveLength(1);

    //the save that is already on the wire is what moves the revision, it must not eat its own draft
    coordinator.rememberServerChapter(chapter("landed elsewhere", 2));
    expect(coordinator.getDraft("story", "chapter")).toBe("still typing");

    calls[0].resolve(chapter("still typing", 3));
    await flushPromise;
  });

  it("never rolls back a newer server revision when a late save returns", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "old edit", 0);
    const saving = coordinator.flush("story", "chapter");
    coordinator.rememberServerChapter(chapter("newer edit", 2));
    calls[0].resolve(chapter("old edit", 1));

    await expect(saving).resolves.toEqual(chapter("newer edit", 2));
    expect(coordinator.getPendingDrafts()).toEqual([]);
  });

  it("does not save the same content twice when an in-flight edit is undone", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "original", 0);
    const saving = coordinator.flush("story", "chapter");
    coordinator.queueDraft("story", "chapter", "changed", 0);
    coordinator.queueDraft("story", "chapter", "original", 0);
    calls[0].resolve(chapter("original", 1));
    await vi.advanceTimersByTimeAsync(600);

    expect(calls).toHaveLength(1);
    await expect(saving).resolves.toEqual(chapter("original", 1));
    expect(coordinator.getPendingDrafts()).toEqual([]);
  });

  it("keeps transient failures retryable", async () => {
    const { calls, coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "retry me", 0);
    const firstFlush = coordinator.flush("story", "chapter");
    calls[0].reject(new Error("temporary outage"));
    await expect(firstFlush).rejects.toThrow("temporary outage");
    expect(coordinator.getDraft("story", "chapter")).toBe("retry me");
    expect(coordinator.getState("story", "chapter").state).toBe("failed");

    const retryPromise = coordinator.flush("story", "chapter");
    expect(calls).toHaveLength(2);
    calls[1].resolve(chapter("retry me", 1));
    await expect(retryPromise).resolves.toMatchObject({ revision: 1 });
  });

  it("does not discard queued work when disposed without abandonment", () => {
    const { coordinator } = setupCoordinator();
    coordinator.queueDraft("story", "chapter", "keep me", 0);

    expect(coordinator.dispose()).toBe(false);
    expect(coordinator.getPendingDrafts()).toEqual([
      {
        storyId: "story",
        chapterId: "chapter",
        content: "keep me",
        baseRevision: 0,
      },
    ]);

    expect(coordinator.dispose({ abandon: true })).toBe(true);
    expect(coordinator.getPendingDrafts()).toEqual([]);
  });
});
