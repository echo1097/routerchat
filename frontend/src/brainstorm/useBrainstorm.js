import { useEffect, useRef, useState } from "react";
import { liveErrorNotice, requestErrorNotice } from "../components/errorNotice.js";
import { storyApi } from "../writing/storyApi.js";
import { withUsageTime } from "../modelFormatting.js";

export function useBrainstorm({
  activeStoryId, activeChapterId, activeStoryIdRef, settings, isStreaming, setIsStreaming,
  abortRef, setStatus, showToast, setConfirmDialog,
}) {
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [viewport, setViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const [prompt, setPrompt] = useState("");
  const [latestGeneration, setLatestGeneration] = useState(null);
  const [errorNotice, setErrorNotice] = useState(null);
  const loadedStoryIdRef = useRef(null);
  const viewportTimeoutRef = useRef(null);
  const streamingRef = useRef(false);
  useEffect(() => () => window.clearTimeout(viewportTimeoutRef.current), []);

  useEffect(() => {
    setErrorNotice(null);
  }, [activeStoryId, activeChapterId]);

  function clearUnlessLoaded(storyId) {
    if (storyId && storyId === loadedStoryIdRef.current) return;
    loadedStoryIdRef.current = null;
    setNodes([]);
    setEdges([]);
    setViewport({ x: 0, y: 0, zoom: 1 });
    setLatestGeneration(null);
  }

  async function load(storyId, isCurrent = null) {
    const payload = await storyApi.getBrainstorm(storyId);
    if (isCurrent) {
      if (!isCurrent()) return null;
    } else if (activeStoryIdRef.current !== storyId) {
      return null;
    }
    loadedStoryIdRef.current = storyId;
    setNodes(payload.nodes || []);
    setEdges(payload.edges || []);
    setViewport(payload.viewport || { x: 0, y: 0, zoom: 1 });
    setLatestGeneration(payload.latest_generation || null);
    return payload;
  }

  function patchNode(id, changes) {
    setNodes((nodes) => nodes.map((node) => (
      node.id === id ? { ...node, ...changes(node) } : node
    )));
  }

  async function updateBrainstormNode(nodeId, changes) {
    if (!activeStoryId) return;
    patchNode(nodeId, (node) => ({
      ...changes,
      position_x: changes.position_x ?? node.position_x,
      position_y: changes.position_y ?? node.position_y,
    }));
    try {
      const updated = await storyApi.updateBrainstormNode(activeStoryId, nodeId, changes);
      // A saved position can arrive mid-stream. Keep the live reasoning intact.
      patchNode(updated.id, (node) => ({
        ...updated,
        generation_phase: node.generation_phase,
        reasoning: updated.reasoning ?? node.reasoning,
      }));
    } catch (error) {
      setStatus(error.message);
      await load(activeStoryId);
      throw error;
    }
  }

  async function deleteBrainstormNode(nodeId, hasDescendants = false, skipConfirm = false) {
    if (!activeStoryId || isStreaming) return;
    const nodeType = nodes.find((node) => node.id === nodeId)?.node_type;
    const performDelete = async () => {
      try {
        const payload = await storyApi.deleteBrainstormNode(
          activeStoryId,
          nodeId,
          hasDescendants,
        );
        const deletedIds = new Set(payload.deleted_node_ids || []);
        setNodes((current) => current.filter((node) => !deletedIds.has(node.id)));
        setEdges((current) => current.filter((edge) => (
          !deletedIds.has(edge.source_node_id) && !deletedIds.has(edge.target_node_id)
        )));
        if (!skipConfirm) {
          showToast(hasDescendants ? "Branch deleted" : `${nodeType === "prompt" ? "Prompt" : "Idea"} deleted`);
        }
      } catch (error) {
        setStatus(error.message);
        throw error;
      }
    };

    if (hasDescendants && !skipConfirm) {
      setConfirmDialog({
        title: "Delete brainstorm branch?",
        body: "This removes the selected card and every prompt and idea descended from it. This cannot be undone.",
        confirmLabel: "Delete branch",
        onConfirm: performDelete,
      });
      return;
    }
    await performDelete();
  }

  async function tidyBrainstorm() {
    if (!activeStoryId || isStreaming) return;
    try {
      const positions = await storyApi.tidyBrainstorm(activeStoryId);
      const positionById = new Map(positions.map((item) => [item.id, item]));
      setNodes((current) => current.map((node) => {
        const position = positionById.get(node.id);
        return position
          ? { ...node, position_x: position.position_x, position_y: position.position_y }
          : node;
      }));
    } catch (error) {
      setStatus(error.message);
    }
  }

  function updateBrainstormViewport(viewport) {
    if (!activeStoryId) return;
    setViewport(viewport);
    window.clearTimeout(viewportTimeoutRef.current);
    viewportTimeoutRef.current = window.setTimeout(() => {
      storyApi.updateBrainstormViewport(activeStoryId, viewport).catch((error) => {
        setStatus(error.message);
      });
    }, 350);
  }

  async function generateBrainstorm(text = prompt.trim(), selectedIdeaIds = [], ideaCount = 3) {
    if (isStreaming || !text || !activeStoryId) return false;
    let promptNodeId = null;
    streamingRef.current = true;
    setIsStreaming(true);
    setStatus("");
    setErrorNotice(null);
    setPrompt("");
    const abortController = new AbortController();
    abortRef.current = abortController;
    let streamError = null;
    let hasGeneratedIdeas = false;

    try {
      await storyApi.generateBrainstorm({
        storyId: activeStoryId,
        prompt: text,
        selectedIdeaIds,
        ideaCount,
        settings,
        signal: abortController.signal,
        onEvent: (event) => {
          if (event.type === "prompt") {
            const value = event.value || {};
            if (value.node) {
              promptNodeId = value.node.id;
              setNodes((current) => [
                ...current.filter((node) => node.id !== value.node.id),
                {
                  ...value.node,
                  generation_phase: value.node.generation_phase || "waiting",
                  reasoning: value.node.reasoning || "",
                },
              ]);
            }
            if (Array.isArray(value.edges)) {
              setEdges((current) => [
                ...current.filter((edge) => !value.edges.some((next) => next.id === edge.id)),
                ...value.edges,
              ]);
            }
            return;
          }
          if (event.type === "reasoning") {
            const reasoningValue = String(event.value || "");
            if (!promptNodeId || !reasoningValue) return;
            patchNode(promptNodeId, (node) => ({
              generation_phase: node.generation_phase === "working" ? "working" : "thinking",
              reasoning: (node.reasoning || "") + reasoningValue,
            }));
            return;
          }
          if (event.type === "working") {
            if (promptNodeId) patchNode(promptNodeId, () => ({ generation_phase: "working" }));
            return;
          }
          if (event.type === "ideas") {
            const value = event.value || {};
            hasGeneratedIdeas = Array.isArray(value.nodes) && value.nodes.some(
              (node) => node.node_type === "idea",
            );
            patchNode(promptNodeId, () => ({
              status: "complete", generation_phase: "complete", duration_ms: value.duration_ms,
            }));
            setNodes((current) => [...current, ...(value.nodes || [])]);
            setEdges((current) => [...current, ...(value.edges || [])]);
            return;
          }
          if (event.type === "usage") {
            setLatestGeneration(withUsageTime(event.value));
            return;
          }
          if (event.type === "error") {
            streamError = liveErrorNotice(event.value, "Brainstorming failed. Try again.");
          }
        },
      });
      if (abortController.signal.aborted) {
        setStatus("Brainstorm stopped");
        return false;
      }
      if (streamError) {
        setErrorNotice({ error: streamError, nodeId: promptNodeId });
        return false;
      }
      if (!hasGeneratedIdeas) {
        setErrorNotice({
          error: {
            kind: "incomplete",
            title: "Ideas didn't finish",
            message: "Brainstorming ended before any ideas were received. Try again.",
          },
          nodeId: promptNodeId,
        });
        return false;
      }

      showToast("Ideas added");
      return true;
    } catch (error) {
      if (error.name === "AbortError") {
        setStatus("Brainstorm stopped");
      } else {
        setErrorNotice({ error: requestErrorNotice(error), nodeId: promptNodeId });
      }
      return false;
    } finally {
      const endedByStop = abortController.signal.aborted;
      abortRef.current = null;
      try {
        await load(activeStoryId);
      } catch (error) {
        setStatus(error.message);
      }
      if (promptNodeId && !hasGeneratedIdeas) {
        setNodes((current) => current.map((node) => (
          node.id === promptNodeId && node.status === "generating"
            ? {
                ...node,
                status: endedByStop ? "cancelled" : "failed",
                generation_phase: "complete",
              }
            : node
        )));
      }
      streamingRef.current = false;
      setIsStreaming(false);
    }
  }

  return {
    clearUnlessLoaded,
    load,
    streamingRef,
    latestGeneration,
    viewProps: {
      graphNodes: nodes,
      graphEdges: edges,
      viewport,
      prompt,
      setPrompt,
      onGenerate: generateBrainstorm,
      onUpdateNode: updateBrainstormNode,
      onDeleteNode: deleteBrainstormNode,
      onUpdateViewport: updateBrainstormViewport,
      onTidy: tidyBrainstorm,
      onConfirm: setConfirmDialog,
      errorNotice,
      onDismissError: () => setErrorNotice(null),
    },
  };
}
