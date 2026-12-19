import { useEffect, useRef, useState } from "react";
import { PENDING_CHAPTER_DRAFTS_STORAGE_KEY } from "../localStorage.js";
import { countWords } from "../streamingText.js";
import { createSaveCoordinator } from "./saveCoordinator.js";
import { storyApi } from "./storyApi.js";

const saveLabels = { queued: "Saving", saving: "Saving", saved: "Saved", failed: "Save failed" };

function withDraft(chapter, content) {
  if (content == null) return chapter;
  return { ...chapter, content, word_count: countWords(content) };
}

function readDrafts() {
  try {
    const drafts = JSON.parse(window.sessionStorage.getItem(PENDING_CHAPTER_DRAFTS_STORAGE_KEY) || "[]");
    return Array.isArray(drafts) ? drafts.filter((draft) => draft?.storyId && draft.chapterId) : [];
  } catch {
    return [];
  }
}

function storeDrafts(drafts) {
  try {
    if (drafts.length) {
      window.sessionStorage.setItem(PENDING_CHAPTER_DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
    } else {
      window.sessionStorage.removeItem(PENDING_CHAPTER_DRAFTS_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

export function useChapterDrafts({
  activeStoryIdRef, activeChapterIdRef, setChapters, setChapterSaveState, setStatus,
}) {
  const scrollPositions = useRef(new Map());
  const [chapterSaveCoordinator] = useState(() => createSaveCoordinator({
    saveChapter: ({ storyId, chapterId, content, revision }) => (
      storyApi.saveChapterContent(storyId, chapterId, content, revision)
    ),
    onStateChange: ({ storyId, chapterId, confirmedChapter, draft, state, error }) => {
      if (storyId !== activeStoryIdRef.current) return;
      if (confirmedChapter) {
        setChapters((chapters) => chapters.map((chapter) => (
          chapter.id === chapterId ? withDraft(confirmedChapter, draft?.content) : chapter
        )));
      }
      if (chapterId !== activeChapterIdRef.current) return;
      setChapterSaveState(saveLabels[state] || "");
      if (state === "failed" && error) setStatus(error.message);
    },
  }));

  useEffect(() => {
    function persist() {
      const unopened = readDrafts().filter(({ storyId, chapterId }) => (
        !chapterSaveCoordinator.getState(storyId, chapterId)
      ));
      storeDrafts([...unopened, ...chapterSaveCoordinator.getPendingDrafts()]);
    }

    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("pagehide", persist);
      persist();
      chapterSaveCoordinator.dispose({ abandon: true });
    };
  }, [chapterSaveCoordinator]);

  function restorePendingDrafts(chapters) {
    const drafts = readDrafts();
    if (!drafts.length) return;
    const remaining = [];
    for (const draft of drafts) {
      const { storyId, chapterId } = draft;
      const chapter = chapters.find((item) => item.id === chapterId && item.story_id === storyId);
      if (!chapter) {
        remaining.push(draft);
        continue;
      }
      // Never overwrite a newer server revision or an in-memory draft, including a blank one.
      const revision = Number.isInteger(draft.baseRevision) ? draft.baseRevision : chapter.revision;
      if (revision < chapter.revision || chapter.content === draft.content) continue;
      if (chapterSaveCoordinator.getDraft(storyId, chapterId) !== null) continue;
      chapterSaveCoordinator.queueDraft(storyId, chapterId, String(draft.content || ""), revision);
    }
    storeDrafts(remaining);
  }

  function mergeServerChapters(chapters, { restoreDrafts = false } = {}) {
    const confirmed = chapters.map((chapter) => chapterSaveCoordinator.rememberServerChapter(chapter));
    if (restoreDrafts) restorePendingDrafts(confirmed);
    return confirmed.map((chapter) => (
      withDraft(chapter, chapterSaveCoordinator.getDraft(chapter.story_id, chapter.id))
    ));
  }

  async function updateChapterMetadata(chapter, changes) {
    const storyId = activeStoryIdRef.current;
    await chapterSaveCoordinator.flush(storyId, chapter.id);
    const confirmed = chapterSaveCoordinator.getConfirmedChapter(storyId, chapter.id) || chapter;
    const updated = await storyApi.updateChapter(storyId, chapter.id, {
      ...changes,
      revision: confirmed.revision,
    });
    const [visible] = mergeServerChapters([updated]);
    if (storyId === activeStoryIdRef.current) {
      setChapters((current) => current.map((item) => item.id === chapter.id ? visible : item));
    }
    return updated;
  }

  function chapterCanvasScrollPosition(storyId, chapterId) {
    return scrollPositions.current.get(`${storyId}/${chapterId}`) || 0;
  }

  function rememberChapterCanvasScroll(storyId, chapterId, scrollTop) {
    if (!storyId || !chapterId || !Number.isFinite(scrollTop)) return;
    scrollPositions.current.set(`${storyId}/${chapterId}`, scrollTop);
  }

  return {
    chapterSaveCoordinator, mergeServerChapters, updateChapterMetadata,
    chapterCanvasScrollPosition, rememberChapterCanvasScroll,
  };
}
