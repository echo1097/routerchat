const DEFAULT_DEBOUNCE_MS = 600;

function makeKey(storyId, chapterId) {
  return `${storyId}/${chapterId}`;
}

function isConflictError(error) {
  return error?.code === "chapter_revision_conflict"
    || error?.payload?.detail?.code === "chapter_revision_conflict"
    || error?.payload?.code === "chapter_revision_conflict"
    || error?.status === 409;
}

function conflictError(error) {
  if (error instanceof Error) return error;

  const nextError = new Error("Chapter changed on the server.");
  nextError.code = "chapter_revision_conflict";
  nextError.payload = error;
  return nextError;
}

// Keep one editable draft per chapter. A save holds the draft it started with,
// so an edit made while it runs can be saved against the returned revision.
function snapshot(entry) {
  const { storyId, chapterId, draft, inFlight, confirmedChapter, error } = entry;
  let state = "saved";
  if (draft) state = inFlight?.request === draft ? "saving" : "queued";
  if (error) state = "failed";
  return {
    storyId, chapterId, state, confirmedChapter, error,
    draft: draft && { ...draft },
    inFlight: inFlight && { ...inFlight.request },
  };
}

function clearTimer(entry) {
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = null;
}

function remember(entry, chapter) {
  if (chapter && (!entry.confirmedChapter || chapter.revision >= entry.confirmedChapter.revision)) {
    entry.confirmedChapter = chapter;
  }
  // The in-flight request may itself be responsible for a higher server revision.
  if (!entry.inFlight && entry.draft && entry.draft.baseRevision < entry.confirmedChapter?.revision) {
    clearTimer(entry);
    entry.draft = null;
    entry.error = null;
  }
}

export function createSaveCoordinator({
  saveChapter,
  onStateChange = () => {},
  debounceMs = DEFAULT_DEBOUNCE_MS,
} = {}) {
  if (typeof saveChapter !== "function") throw new TypeError("saveChapter must be a function");

  const entries = new Map();
  let disposed = false;

  function assertUsable() {
    if (disposed) throw new Error("Save coordinator is disposed.");
  }

  function ensureEntry(storyId, chapterId) {
    const key = makeKey(storyId, chapterId);
    if (!entries.has(key)) {
      entries.set(key, {
        storyId, chapterId, draft: null, confirmedChapter: null,
        inFlight: null, timer: null, error: null,
      });
    }
    return entries.get(key);
  }

  function emit(entry) {
    if (!disposed) onStateChange(snapshot(entry));
  }

  async function saveDrafts(entry, flight) {
    try {
      while (entry.draft) {
        assertUsable();
        const request = entry.draft;
        flight.request = request;
        emit(entry);
        const chapter = await saveChapter({
          storyId: entry.storyId,
          chapterId: entry.chapterId,
          content: request.content,
          revision: request.baseRevision,
        });
        remember(entry, chapter);
        const superseded = chapter.revision < entry.confirmedChapter.revision;
        entry.draft = superseded || entry.draft.content === request.content
          ? null
          : { ...entry.draft, baseRevision: chapter.revision };
      }
      return entry.confirmedChapter;
    } catch (error) {
      if (isConflictError(error)) {
        // A stale retry would overwrite someone else's edit.
        entry.draft = null;
        remember(entry, error.chapter || error.payload?.detail?.chapter || error.payload?.chapter);
        throw conflictError(error);
      }
      entry.error = error;
      throw error;
    } finally {
      entry.inFlight = null;
      emit(entry);
    }
  }

  async function flushEntry(entry) {
    clearTimer(entry);
    if (!entry.draft) return entry.confirmedChapter;
    if (entry.inFlight) return entry.inFlight.promise;
    // An explicit flush also retries a transient failure. Conflicts clear the
    // stale draft, so they can never be resubmitted by a second click.
    entry.error = null;
    const flight = {};
    entry.inFlight = flight;
    flight.promise = saveDrafts(entry, flight);
    return flight.promise;
  }

  return {
    queueDraft(storyId, chapterId, content, baseRevision = 0) {
      assertUsable();
      const entry = ensureEntry(storyId, chapterId);
      entry.draft = { content, baseRevision };
      entry.error = null;
      clearTimer(entry);
      if (!entry.inFlight) {
        entry.timer = setTimeout(() => {
          void flushEntry(entry).catch(() => {});
        }, debounceMs);
      }
      emit(entry);
    },

    async flush(storyId, chapterId) {
      assertUsable();
      if (storyId && chapterId) {
        const entry = entries.get(makeKey(storyId, chapterId));
        return entry ? flushEntry(entry) : null;
      }
      const results = [];
      for (const entry of entries.values()) {
        if (!storyId || entry.storyId === storyId) results.push(await flushEntry(entry));
      }
      return results;
    },

    rememberServerChapter(chapter) {
      if (!chapter?.story_id || !chapter?.id) return chapter;
      const entry = ensureEntry(chapter.story_id, chapter.id);
      const draft = entry.draft;
      remember(entry, chapter);
      // The caller renders the server list in bulk. Only notify for a retired draft.
      if (draft && !entry.draft) emit(entry);
      return entry.confirmedChapter;
    },

    getState(storyId, chapterId) {
      const entry = entries.get(makeKey(storyId, chapterId));
      return entry ? snapshot(entry) : null;
    },

    getDraft(storyId, chapterId) {
      return entries.get(makeKey(storyId, chapterId))?.draft?.content ?? null;
    },

    getConfirmedChapter(storyId, chapterId) {
      return entries.get(makeKey(storyId, chapterId))?.confirmedChapter || null;
    },

    getPendingDrafts() {
      return [...entries.values()]
        .filter((entry) => entry.draft)
        .map(({ storyId, chapterId, draft }) => ({ storyId, chapterId, ...draft }));
    },

    dispose({ abandon = false } = {}) {
      if (!abandon && [...entries.values()].some((entry) => entry.draft)) return false;
      disposed = true;
      for (const entry of entries.values()) clearTimer(entry);
      entries.clear();
      return true;
    },
  };
}
