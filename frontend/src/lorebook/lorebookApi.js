import { readEventStream } from "../api.js";

async function streamLorebook(storyId, action, body, onEvent, fallbackError) {
  const response = await fetch(
    `/api/stories/${encodeURIComponent(storyId)}/lorebook/${action}/stream`,
    {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: JSON.stringify(body),
    },
  );

  let result;
  let failure;
  await readEventStream(response, (event) => {
    onEvent(event);
    const { type, value } = event;
    if (type === "complete") result = value;
    if (type === "error") {
      failure = new Error(typeof value === "string" ? value : value?.message || fallbackError);
      failure.code = value?.code || null;
    }
  });
  if (failure) throw failure;
  return result;
}

export async function generateLorebookEntry({ storyId, category, brief, chapterId, onEvent }) {
  const result = await streamLorebook(
    storyId, "generate", { category, brief, chapter_id: chapterId || null },
    onEvent, "Could not generate the entry.",
  );
  if (!result?.entry) throw new Error("Entry generation ended before it returned an entry.");
  return result;
}

export async function updateLorebookStream({ storyId, chapterId, onEvent }) {
  const result = await streamLorebook(
    storyId, "update", { chapter_id: chapterId }, onEvent, "Could not update the lorebook.",
  );
  if (!result) throw new Error("The lorebook update ended before it finished.");
  return result;
}

export async function repairLorebook({ storyId, onEvent }) {
  const result = await streamLorebook(
    storyId, "repair", undefined, onEvent, "Could not rebuild lorebook.",
  );
  if (!Array.isArray(result?.entries)) {
    throw new Error("Lorebook repair ended before it returned a rebuilt lorebook.");
  }
  return result;
}

export async function repairTimeline({ storyId, currentTimeline, onEvent }) {
  const result = await streamLorebook(
    storyId, "timeline/repair", { current_timeline: currentTimeline },
    onEvent, "Could not rebuild timeline.",
  );
  if (!result?.entry) throw new Error("Timeline repair ended before it returned a rebuilt timeline.");
  return result;
}
