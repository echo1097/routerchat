import { api, readEventStream, responseError } from "../api.js";

export const storyApi = {
  async listStories() {
    const payload = await api("/api/stories");
    return payload.stories || [];
  },

  async getStory(storyId) {
    return api(`/api/stories/${encodeURIComponent(storyId)}`);
  },

  async getGenerationStatus(run) {
    return api(`/api/stories/${encodeURIComponent(run.storyId)}/chapters/${encodeURIComponent(run.chapterId)}/generations/${encodeURIComponent(run.generationId)}`);
  },

  async createStory(data) {
    const payload = await api("/api/stories", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return payload.story;
  },

  async createStoryWithInitialChapter(data, initialChapter) {
    return api("/api/stories/with-initial-chapter", {
      method: "POST",
      body: JSON.stringify({ ...data, initial_chapter: initialChapter }),
    });
  },

  async updateStory(storyId, data) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return payload.story;
  },

  async moveStoryToProvider(storyId, providerId) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/provider`, {
      method: "POST",
      body: JSON.stringify({ id: providerId }),
    });
    return payload.story;
  },

  async deleteStory(storyId) {
    return api(`/api/stories/${encodeURIComponent(storyId)}`, { method: "DELETE" });
  },

  async importStory(data) {
    return api("/api/stories/import", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async closeStory(storyId) {
    return api(`/api/stories/${encodeURIComponent(storyId)}/close`, { method: "POST" });
  },

  async listChapters(storyId) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/chapters`);
    return payload.chapters || [];
  },

  async createChapter(storyId, data) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/chapters`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return payload.chapter;
  },

  async updateChapter(storyId, chapterId, data) {
    const payload = await api(
      `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(data),
      },
    );
    return payload.chapter;
  },

  async deleteChapter(storyId, chapterId) {
    return api(
      `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`,
      { method: "DELETE" },
    );
  },

  async saveChapterContent(storyId, chapterId, content, revision) {
    const payload = await api(
      `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/content`,
      {
        method: "PATCH",
        body: JSON.stringify({ content, revision }),
      },
    );
    return payload.chapter;
  },

  async listLorebook(storyId) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/lorebook`);
    return payload.entries || [];
  },

  async createLorebookEntry(storyId, data) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/lorebook`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return payload.entry;
  },

  async updateLorebookEntry(storyId, entryId, data) {
    const payload = await api(
      `/api/stories/${encodeURIComponent(storyId)}/lorebook/${encodeURIComponent(entryId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(data),
      },
    );
    return payload.entry;
  },

  async deleteLorebookEntry(storyId, entryId) {
    return api(
      `/api/stories/${encodeURIComponent(storyId)}/lorebook/${encodeURIComponent(entryId)}`,
      { method: "DELETE" },
    );
  },

  async getBrainstorm(storyId) {
    return api(`/api/stories/${encodeURIComponent(storyId)}/brainstorm`);
  },

  async updateBrainstormNode(storyId, nodeId, data) {
    const payload = await api(
      `/api/stories/${encodeURIComponent(storyId)}/brainstorm/nodes/${encodeURIComponent(nodeId)}`,
      { method: "PATCH", body: JSON.stringify(data) },
    );
    return payload.node;
  },

  async deleteBrainstormNode(storyId, nodeId, cascade = false) {
    return api(
      `/api/stories/${encodeURIComponent(storyId)}/brainstorm/nodes/${encodeURIComponent(nodeId)}?cascade=${cascade}`,
      { method: "DELETE" },
    );
  },

  async tidyBrainstorm(storyId) {
    const payload = await api(`/api/stories/${encodeURIComponent(storyId)}/brainstorm/tidy`, {
      method: "POST",
    });
    return payload.positions || [];
  },

  async updateBrainstormViewport(storyId, viewport) {
    return api(`/api/stories/${encodeURIComponent(storyId)}/brainstorm/viewport`, {
      method: "PATCH",
      body: JSON.stringify({
        position_x: viewport.x,
        position_y: viewport.y,
        zoom: viewport.zoom,
      }),
    });
  },

  async generateBrainstorm({ storyId, prompt, selectedIdeaIds, ideaCount, settings, onEvent, signal }) {
    const response = await fetch(
      `/api/stories/${encodeURIComponent(storyId)}/brainstorm/generate/stream`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          ...settings,
          write_system_prompt: settings.system_prompt,
          selected_idea_ids: selectedIdeaIds,
          brainstorm_idea_count: ideaCount,
          message: prompt,
        }),
      },
    );
    await readEventStream(response, onEvent);
  },

  async generateChapter({
    storyId,
    chapterId,
    prompt,
    settings,
    generationMode,
    chapterRevision,
    generationRunId,
    generationStatusId,
    repairContext,
    attachmentIds = [],
    onEvent,
    signal,
  }) {
    const response = await fetch(
      `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/generate/stream`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          ...settings,
          write_system_prompt: settings.system_prompt,
          write_generation_mode: generationMode,
          chapter_revision: chapterRevision,
          generation_run_id: generationRunId,
          generation_status_id: generationStatusId,
          repair_context: repairContext || null,
          message: prompt,
          attachment_ids: attachmentIds,
        }),
      },
    );

    if (!response.ok) {
      const error = await responseError(response);
      error.generationRejected = true;
      throw error;
    }
    if (!response.body) throw new Error("The generation stream is missing.");

    await readEventStream(response, onEvent);
  },
};
