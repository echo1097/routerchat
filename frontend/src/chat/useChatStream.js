import { useState } from "react";
import { readEventStream } from "../api.js";
import { liveErrorNotice } from "../components/errorNotice.js";

export function useChatStream(setMessages) {
  const [streamingMessageId, setStreamingMessageId] = useState(null);
  const [phase, setPhase] = useState(null);
  const [reasoningDurations, setReasoningDurations] = useState({});

  function startChatStream(id, searching) {
    setStreamingMessageId(id);
    setPhase(searching ? "searching" : null);
  }

  function finishChatStream() {
    setStreamingMessageId(null);
    setPhase(null);
  }

  function updateMessage(id, update) {
    setMessages((messages) => messages.map((message) => (
      message.id === id ? { ...message, ...update(message) } : message
    )));
  }

  function showChatError(id, errorNotice) {
    updateMessage(id, () => ({ errorNotice }));
  }

  async function readChatStream(response, id) {
    const savedId = response.headers.get("X-Assistant-Message-Id") || id;
    let reasoningStart = null;
    let streamError = null;
    let frame = null;
    let pending = {};

    // Coalesce tokens into a single React update per frame. Capture the batch before
    // enqueuing the update so later tokens cannot change it.
    function flush() {
      frame = null;
      const batch = pending;
      pending = {};
      updateMessage(id, (message) => ({
        content: batch.content ? (message.content || "") + batch.content : message.content,
        reasoning: batch.reasoning ? (message.reasoning || "") + batch.reasoning : message.reasoning,
      }));
    }

    function finishReasoning() {
      if (reasoningStart === null) return;
      const duration = performance.now() - reasoningStart;
      reasoningStart = null;
      setReasoningDurations((current) => ({ ...current, [id]: duration, [savedId]: duration }));
      setPhase(null);
    }

    function handleEvent({ type, value }) {
      if (type === "error") {
        streamError = liveErrorNotice(value);
        return;
      }
      if (type === "sources") {
        updateMessage(id, () => ({ sources: value || [] }));
        return;
      }
      if (type === "usage") {
        finishReasoning();
        updateMessage(id, () => value || {});
        return;
      }
      const field = type === "reasoning" ? "reasoning" : "content";
      if (field === "reasoning") {
        reasoningStart ??= performance.now();
        setPhase("reasoning");
      } else {
        finishReasoning();
        setPhase(null);
      }
      pending[field] = (pending[field] || "") + String(value || "");
      frame ??= window.requestAnimationFrame(flush);
    }

    try {
      await readEventStream(response, handleEvent, { allowText: true });
    } finally {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        flush();
      }
      finishReasoning();
      setPhase(null);
      if (streamError) showChatError(id, streamError);
    }
    return streamError;
  }

  return {
    startChatStream,
    readChatStream,
    finishChatStream,
    showChatError,
    streamState: {
      streamingMessageId,
      reasoningStreamingMessageId: phase === "reasoning" ? streamingMessageId : null,
      searchingMessageId: phase === "searching" ? streamingMessageId : null,
      reasoningDurations,
    },
  };
}
