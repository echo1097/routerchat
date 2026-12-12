import { isAuthRequired } from "../devices/authLost.js";

const BILLING_LINKS = {
  OpenRouter: "https://openrouter.ai/settings/credits",
  Anthropic: "https://console.anthropic.com/settings/billing",
};

const FALLBACK_TITLE = "Something went wrong";

export function billingLink(provider) {
  return BILLING_LINKS[provider] || null;
}

export function savedErrorNotice(savedError) {
  if (!savedError || typeof savedError !== "string") return null;
  try {
    const parsed = JSON.parse(savedError);
    return parsed && typeof parsed === "object" && parsed.kind ? parsed : null;
  } catch {
    return null;
  }
}

export function liveErrorNotice(value, fallbackMessage = "Try again.") {
  if (value && typeof value === "object" && value.message) {
    return {
      kind: value.kind || "unknown",
      title: value.title || FALLBACK_TITLE,
      message: String(value.message),
      provider: value.provider || null,
    };
  }

  const message = typeof value === "string" && value.trim() ? value : fallbackMessage;
  return { kind: "unknown", title: FALLBACK_TITLE, message, provider: null };
}

export function requestErrorNotice(error) {
  if (error.code === "chat_revision_conflict") {
    return liveErrorNotice(error.payload?.detail);
  }
  if (error instanceof TypeError) {
    return {
      kind: "unknown",
      title: "Couldn't reach RouterChat",
      message: "The RouterChat backend isn't responding. Make sure it's running, then try again.",
    };
  }
  if (isAuthRequired(error.code)) {
    return { kind: "unknown", title: "This device isn't authorized", message: error.message };
  }
  if (error.status === 401) {
    return { kind: "badKey", title: "API key missing", message: error.message };
  }
  return liveErrorNotice(error.message);
}
