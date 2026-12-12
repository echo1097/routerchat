import { reportAuthLost } from "./devices/authLost.js";

export async function api(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  return response.json();
}

export async function responseError(response) {
  const fallback = response.statusText || "Request failed";
  const body = await response.text();
  let payload = null;

  if (body) {
    try {
      payload = JSON.parse(body);
    } catch {
      payload = null;
    }
  }

  const detail = payload?.detail;
  const message = typeof detail === "string"
    ? detail
    : detail?.message || payload?.error?.message || body || fallback;
  const error = new Error(message);
  error.name = "ApiError";
  error.status = response.status;
  error.payload = payload;
  error.code = detail?.code || payload?.error?.code || payload?.code || null;
  error.chapter = detail?.chapter || payload?.chapter || null;

  reportAuthLost(error.code);
  return error;
}

export async function responseErrorDetail(response) {
  const error = await responseError(response);
  return error.message;
}

// NDJSON records can span chunks, including the bytes of a single UTF-8 character.
export async function readEventStream(response, onEvent, { allowText = false } = {}) {
  if (!response.ok || !response.body) throw await responseError(response);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";

  function readLine(line) {
    if (!line.trim()) return;
    let event;
    try {
      event = JSON.parse(line);
    } catch (error) {
      if (!allowText) throw error;
      event = { type: "content", value: line };
    }
    onEvent(event);
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffered + decoder.decode(value, { stream: true })).split("\n");
      buffered = lines.pop();
      lines.forEach(readLine);
    }
    readLine(buffered + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
