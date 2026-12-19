import { useCompactComposer } from "./useCompactComposer.js";
import { VoiceInput } from "../transcription/VoiceInput.jsx";
import { cx, PROMPT_BAR_CONTROL_MOTION } from "../uiShared.js";
import {
  supportsThinking,
  supportsImageInput,
  requiresThinking,
  effectiveThinkingEnabled,
  reasoningEffortLabel,
} from "../modelReasoning.js";
import { lazy, Suspense, useRef, useState, useEffect } from "react";
import { promptModelName } from "../modelFormatting.js";
import { useMediaQuery } from "../useMediaQuery.js";
import AttachmentChips from "../attachments/AttachmentChips.jsx";
import AttachButton from "../attachments/AttachButton.jsx";
import { MAX_FILES_PER_MESSAGE } from "../attachments/attachmentsApi.js";
import { MaskIcon } from "../components/IconButton.jsx";
import { ChevronDown, Square, Plus, SlidersHorizontal, BookOpen, Lightbulb, ScrollText, History as HistoryIcon, RefreshCw, ArrowUp } from "lucide-react";
import { ContextWindowMeter } from "../components/ContextWindowMeter.jsx";
import { SlidingTabs } from "../components/SlidingTabs.jsx";
import { DEFAULT_PROVIDER } from "../providers/providerApi.js";
import { PROVIDER_ICONS } from "../providers/providerOptions.js";

const WriteHistoryModal = lazy(() => import("../writing/WriteHistoryModal.jsx"));
const SystemPromptModal = lazy(() => import("../settings/SystemPromptModal.jsx"));

const WRITE_GENERATION_MODES = {
  edit: "Edit Chapter",
  new: "New Chapter",
};

const WRITE_MODE_OPTIONS = [
  { value: "edit", label: "Edits chapter" },
  { value: "new", label: "New chapter" },
];

const LOREBOOK_SAVING_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "manual", label: "Manual" },
];

function ComposerMenuButton({ label, detail, active = false, dataTour, disabled = false, onClick }) {
  return (
    <button
      type="button"
      role="menuitem"
      data-tour={dataTour}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "flex min-h-10 w-full items-center justify-between gap-4 rounded-xl px-3 py-2 text-left text-sm transition-[background-color,color,scale] duration-150 ease-out hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30 active:scale-[0.96] disabled:cursor-default disabled:hover:bg-transparent disabled:active:scale-100",
        active ? "text-neutral-100" : "text-neutral-300",
      )}
    >
      <span>{label}</span>
      <span className={cx("max-w-[132px] truncate text-xs", active ? "text-neutral-400" : "text-neutral-500")}>
        {detail}
      </span>
    </button>
  );
}

export function Composer({
  contextKey,
  value,
  setValue,
  disabled,
  isStreaming,
  settings,
  models,
  contextWindowInfo,
  modelLocked,
  onSubmit,
  onStop,
  onOpenSettings,
  onToggleThinking,
  openingMessage,
  variant = "default",
  forceShowThinking = false,
  showContextMeter = true,
  writeGenerationMode = null,
  onToggleWriteGenerationMode,
  writeHistoryEntries = [],
  writeHistoryTitle = "Chapter history",
  onOpenLorebook,
  onOpenBrainstorm,
  onUpdateLorebook,
  onSetLorebookAuto,
  lorebookUpdating = false,
  systemPrompt = "",
  onSaveSystemPrompt,
  tourUi = null,
  attachments = [],
  attachmentsUploading = false,
  onAttachFiles,
  onRemoveAttachment,
  dragActive = false,
  webSearchEnabled = false,
  onToggleWebSearch = null,
  provider = DEFAULT_PROVIDER,
  notice = null,
}) {
  const canThink = supportsThinking(models, settings.model) || forceShowThinking;
  const canAttach = Boolean(onAttachFiles);
  const canSeeImages = supportsImageInput(models, settings.model);
  const canWebSearch = Boolean(onToggleWebSearch) && !writeGenerationMode && provider.capabilities.webSearch;
  const webSearchOnLabel = provider.capabilities.cost
    ? `Web search is on, ${provider.name} bills each search`
    : "Web search is on";
  const reasoningRequired = requiresThinking(models, settings.model);
  const thinkingEnabled = effectiveThinkingEnabled(
    models, settings.model, settings.thinking_enabled,
  );
  const thinkingStateLabel = thinkingEnabled
    ? reasoningEffortLabel(models, settings.model, settings.reasoning_effort)
    : "Instant";
  const composerControlsRef = useRef(null);
  const tourUiRef = useRef(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [systemPromptOpen, setSystemPromptOpen] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const isEmptyVariant = variant === "empty";

  const isPhone = useMediaQuery("(max-width: 639px)");
  const isNarrowPhone = useMediaQuery("(max-width: 380px)");

  function composerPlaceholder() {
    if (isEmptyVariant) return isNarrowPhone ? "Ask…" : "Ask anything";
    if (isNarrowPhone) return writeGenerationMode ? "Write…" : "Ask…";
    if (isPhone) return writeGenerationMode ? "Write anything" : "Ask anything";

    const modelLabel = promptModelName(models, settings.model);
    return writeGenerationMode ? `Ask ${modelLabel} to write anything` : `Ask ${modelLabel} anything`;
  }
  const { textareaRef, composerSurfaceRef, leftControlsRef, rightControlsRef, measureRef, isCompact } = useCompactComposer(value, isEmptyVariant ? 184 : 126);

  useEffect(() => {
    function closeComposerMenus(event) {
      if (event.key === "Escape") {
        setContextMenuOpen(false);
        setModelMenuOpen(false);
      }
    }

    function closeOnOutsidePress(event) {
      if (tourUiRef.current) return;

      if (!composerControlsRef.current?.contains(event.target)) {
        setContextMenuOpen(false);
        setModelMenuOpen(false);
      }
    }

    document.addEventListener("keydown", closeComposerMenus);
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => {
      document.removeEventListener("keydown", closeComposerMenus);
      document.removeEventListener("pointerdown", closeOnOutsidePress);
    };
  }, []);

  useEffect(() => {
    if (!tourUi) {
      if (tourUiRef.current) {
        setContextMenuOpen(false);
        setModelMenuOpen(false);
        setSystemPromptOpen(false);
        setHistoryOpen(false);
      }
      tourUiRef.current = null;
      return;
    }

    tourUiRef.current = tourUi;

    setContextMenuOpen(
      ["tools", "generationMode", "lorebookMode", "lorebookUpdate"].includes(tourUi),
    );
    setModelMenuOpen(tourUi === "model");
    setSystemPromptOpen(tourUi === "systemPrompt");
    setHistoryOpen(tourUi === "history");
  }, [tourUi]);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        isStreaming ? onStop() : onSubmit();
      }}
      className={cx(
        isEmptyVariant
          ? "pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-4 pb-[12vh] pt-20 sm:px-8 lg:px-10"
          : "bg-[#080808] px-4 py-4 sm:px-8 lg:px-10",
        !isEmptyVariant && writeGenerationMode && "write-composer",
      )}
    >
      <div className={cx("mx-auto w-full", isEmptyVariant ? "pointer-events-auto max-w-[760px]" : !writeGenerationMode && "max-w-4xl")}>
        {isEmptyVariant && openingMessage && (
          <div className="mb-8 flex justify-center text-center text-[22px] font-medium leading-tight text-neutral-200 sm:text-3xl">
            <span className="lg:whitespace-nowrap">{openingMessage}</span>
          </div>
        )}
        {notice && <div className="mb-3">{notice}</div>}
        <div
          ref={composerSurfaceRef}
          className={cx(
            "adaptive-composer",
            canAttach && (attachments.length > 0 || attachmentsUploading) && "composer-has-attachments",
            isEmptyVariant && "landing-composer",
            isCompact && "compact-composer",
            isEmptyVariant && isCompact && "landing-composer-compact",
            "voice-surface relative bg-[#141414]",
            isEmptyVariant
              ? "rounded-[30px]"
              : "rounded-[24px]",
          )}
        >
          {canAttach && (
            <AttachmentChips
              attachments={attachments}
              uploading={attachmentsUploading}
              onRemove={onRemoveAttachment}
              className="composer-attachments"
            />
          )}
          <div ref={measureRef} aria-hidden="true" className="composer-measure" />
          <div className={cx("composer-input", isEmptyVariant ? "px-[18px] pt-[15px] sm:px-[21px] sm:pt-[18px]" : "px-4 pt-3")}>
            <textarea
              ref={textareaRef}
              value={value}
              rows={1}
              data-1p-ignore="true"
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  isStreaming ? onStop() : onSubmit();
                }
              }}
              placeholder={composerPlaceholder()}
              className={cx(
                "block w-full resize-none bg-transparent text-neutral-100 outline-none",
                isEmptyVariant
                  ? "max-h-[184px] min-h-[72px] text-base leading-7 placeholder:text-neutral-500 sm:text-lg sm:leading-8"
                  : "max-h-[126px] min-h-6 text-sm leading-6 placeholder:text-neutral-600",
              )}
            />

          </div>
          <div
            ref={composerControlsRef}
            className={cx(
              "composer-controls flex items-center gap-2",
              isEmptyVariant
                ? "flex-wrap justify-between px-3 pb-[4.5px] pt-[3px] sm:flex-nowrap sm:px-[15px]"
                : "justify-between px-4 pb-[5px] pt-[3px]",
            )}
            >
            <div ref={leftControlsRef} className="composer-left flex min-w-0 items-center gap-1.5">
              <div className="flex items-center gap-0.5">
              {canAttach && (
                <AttachButton
                  onFilesPicked={onAttachFiles}
                  allowImages={canSeeImages}
                  disabled={disabled || attachments.length >= MAX_FILES_PER_MESSAGE}
                  modelName={promptModelName(models, settings.model)}
                />
              )}
              {canWebSearch && (
                <button
                  type="button"
                  onClick={onToggleWebSearch}
                  aria-pressed={webSearchEnabled}
                  aria-label="Web search"
                  title={
                    webSearchEnabled
                      ? webSearchOnLabel
                      : "Search the web before answering"
                  }
                  className={cx(
                    "grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-white/[0.08] focus:outline-none",
                    webSearchEnabled
                      ? "text-blue-400"
                      : "text-neutral-400",
                    PROMPT_BAR_CONTROL_MOTION,
                  )}
                >
                  <MaskIcon src="/icons/web.png" size={13} />
                </button>
              )}
              </div>
              {writeGenerationMode && (
                <div className="relative">
                  <button
                    type="button"
                    data-tour="write-tools-button"
                    aria-label={`Writing tools: ${WRITE_GENERATION_MODES[writeGenerationMode]}`}
                    onClick={() => {
                      setContextMenuOpen((open) => !open);
                      setModelMenuOpen(false);
                    }}
                    aria-expanded={contextMenuOpen}
                    aria-haspopup="menu"
                    className={cx(
                      "inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-full bg-transparent px-3 text-xs font-medium text-neutral-300 hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30 active:scale-[0.96]",
                      PROMPT_BAR_CONTROL_MOTION,
                    )}
                  >
                    <SlidersHorizontal size={16} className="composer-tools-icon" />
                    <span className="composer-tools-label">{WRITE_GENERATION_MODES[writeGenerationMode]}</span>
                    <ChevronDown size={14} className={cx("writing-tools-chevron transition-transform duration-200", contextMenuOpen && "rotate-180")} />
                  </button>
                  {contextMenuOpen && (
                    <div role="menu" data-tour="write-tools-menu" className="write-tools-menu absolute bottom-[calc(100%+8px)] -left-4 z-30">
                      <div className="write-tools-tiles">
                        <button type="button" role="menuitem" className="write-tools-tile" aria-label="Open lorebook" onClick={() => { onOpenLorebook(); setContextMenuOpen(false); }}>
                          <BookOpen size={18} />
                          <span className="write-tools-tile-label">Lorebook</span>
                        </button>
                        <button type="button" role="menuitem" className="write-tools-tile" aria-label="Open brainstorm" onClick={() => { onOpenBrainstorm(); setContextMenuOpen(false); }}>
                          <Lightbulb size={18} />
                          <span className="write-tools-tile-label">Brainstorm</span>
                        </button>
                        <button type="button" role="menuitem" className="write-tools-tile" title="System prompt" aria-label={systemPrompt.trim() ? "Edit system prompt, custom" : "Edit system prompt"} onClick={() => { setSystemPromptOpen(true); setContextMenuOpen(false); }}>
                          <ScrollText size={18} />
                          {systemPrompt.trim() && <span className="write-tools-dot" />}
                          <span className="write-tools-tile-label">Instructions</span>
                        </button>
                        <button type="button" role="menuitem" className="write-tools-tile" aria-label={`Open history, ${writeHistoryEntries.length} saved events`} onClick={() => { setHistoryOpen(true); setContextMenuOpen(false); }}>
                          <HistoryIcon size={18} />
                          {writeHistoryEntries.length > 0 && <span className="write-tools-badge">{writeHistoryEntries.length}</span>}
                          <span className="write-tools-tile-label">History</span>
                        </button>
                      </div>
                      <div className="write-tools-divider" />
                      <div className="write-tools-modes">
                        <div className="write-tools-mode">
                          <span className="write-tools-mode-label">Next reply</span>
                          <div data-tour="write-generation-mode">
                            <SlidingTabs
                              className="write-tools-seg"
                              ariaLabel="Next reply"
                              options={WRITE_MODE_OPTIONS}
                              value={writeGenerationMode}
                              getValue={(option) => option.value}
                              getLabel={(option) => option.label}
                              onChange={(mode) => { if (mode !== writeGenerationMode) onToggleWriteGenerationMode(); }}
                            />
                          </div>
                        </div>
                        <div className="write-tools-mode">
                          <span className="write-tools-mode-label">Lorebook saving</span>
                          <div data-tour="write-lorebook-mode">
                            <SlidingTabs
                              className="write-tools-seg"
                              ariaLabel="Lorebook saving"
                              options={LOREBOOK_SAVING_OPTIONS}
                              value={settings.lorebook_auto ? "auto" : "manual"}
                              disabled={isStreaming || lorebookUpdating}
                              getValue={(option) => option.value}
                              getLabel={(option) => option.label}
                              onChange={(mode) => onSetLorebookAuto(mode === "auto")}
                            />
                          </div>
                        </div>
                        <button type="button" role="menuitem" data-tour="write-lorebook-update" className="write-tools-update" data-busy={lorebookUpdating} disabled={lorebookUpdating || isStreaming} onClick={() => { onUpdateLorebook(); setContextMenuOpen(false); }}>
                          <RefreshCw size={13} />
                          {lorebookUpdating ? "Saving story details…" : "Save story details to lorebook"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div ref={rightControlsRef} className="composer-right ml-auto flex min-w-0 items-center gap-1.5">
              <div className="flex min-w-0 items-center gap-0">
                {showContextMeter && <span data-tour="write-context-meter" className="rounded-full"><ContextWindowMeter info={contextWindowInfo} /></span>}
                <div className="relative min-w-0">
                <button
                  type="button"
                  data-tour="model-button"
                  onClick={() => { setModelMenuOpen((open) => !open); setContextMenuOpen(false); }}
                  aria-expanded={modelMenuOpen}
                  aria-haspopup="menu"
                  className={cx(
                    "inline-flex min-w-0 max-w-[220px] items-center justify-center gap-1.5 rounded-full text-xs font-medium text-neutral-300 hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30 active:scale-[0.96] sm:max-w-[280px]",
                    "h-8",
                    "px-3 bg-transparent shadow-none",
                    PROMPT_BAR_CONTROL_MOTION,
                  )}
                >
                  <span className="truncate">{promptModelName(models, settings.model)}</span>
                  {canThink && (
                    <span className="hidden text-neutral-500 sm:inline">
                      <span>{thinkingStateLabel}</span>
                    </span>
                  )}
                  <ChevronDown size={14} className={cx("thinking-toggle-chevron shrink-0 transition-transform duration-200", modelMenuOpen && "rotate-180")} />
                </button>
                {modelMenuOpen && (
                  <div role="menu" className="absolute bottom-[calc(100%+8px)] right-0 z-30 w-64 rounded-2xl bg-[#292929] p-1.5">
                    <ComposerMenuButton
                      label="Settings"
                      detail={(
                        <span className="inline-flex items-center gap-1.5">
                          <span className="truncate">{promptModelName(models, settings.model)}</span>
                          {PROVIDER_ICONS[provider.id] && (
                            <MaskIcon src={PROVIDER_ICONS[provider.id]} size={12} className="text-white" />
                          )}
                          {modelLocked && <span className="text-neutral-400">locked</span>}
                        </span>
                      )}
                      onClick={() => { onOpenSettings(); setModelMenuOpen(false); }}
                    />
                    {canThink && (
                      <ComposerMenuButton
                        label="Thinking"
                        detail={(
                          <>
                            <span>{reasoningRequired ? "Required" : thinkingEnabled ? "On" : "Off"}</span>
                          </>
                        )}
                        active={thinkingEnabled}
                        dataTour="thinking-button"
                        disabled={reasoningRequired}
                        onClick={() => { onToggleThinking(); setModelMenuOpen(false); }}
                      />
                    )}
                  </div>
                )}
                </div>
              </div>

            {provider.transcriptionAvailable !== false && (
              <VoiceInput value={value} setValue={setValue} onSubmit={onSubmit} disabled={disabled || isStreaming} contextKey={contextKey} />
            )}
            <button
              type="submit"
              data-tour="send-button"
              disabled={!isStreaming && ((!value.trim() && attachments.length === 0) || disabled)}
              className={cx(
                "group relative inline-flex shrink-0 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
                "h-8 w-8 hover:bg-white/[0.08] disabled:hover:bg-transparent",
                PROMPT_BAR_CONTROL_MOTION,
                isStreaming
                  ? "text-neutral-200"
                  : cx(
                    "text-neutral-300",
                    "disabled:cursor-not-allowed disabled:text-neutral-600 disabled:active:scale-100",
                  ),
              )}
              aria-label={isStreaming ? "Stop" : "Send"}
              title={isStreaming ? "Stop" : "Send"}
            >
              <span
                aria-hidden="true"
                className={cx(
                  "absolute inset-[3px] grid place-items-center overflow-hidden rounded-full transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
                  isStreaming
                    ? "scale-100 opacity-100 blur-0"
                    : "scale-[0.25] opacity-0 blur-[4px]",
                )}
              >
                <Square size={13} />
              </span>
              <span
                aria-hidden="true"
                className={cx(
                  "absolute inset-[3px] grid place-items-center overflow-hidden rounded-full transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
                  isStreaming
                    ? "scale-[0.25] opacity-0 blur-[4px]"
                    : "scale-100 opacity-100 blur-0",
                )}
              >
                <ArrowUp size={18} strokeWidth={3} aria-hidden="true" />
              </span>
            </button>
            </div>
          </div>
          {canAttach && dragActive && (
            <div
              className={cx(
                "attachment-drop-overlay pointer-events-none absolute inset-0 z-20 grid place-items-center",
                "border border-dashed border-white/25 bg-[#141414]/95",
                isEmptyVariant ? "rounded-[30px]" : "rounded-[24px]",
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-neutral-300">
                <Plus size={16} strokeWidth={2.25} />
                {canSeeImages ? "Drop files to attach" : "Drop documents to attach"}
              </span>
            </div>
          )}
        </div>
      </div>
      {writeGenerationMode && (
        <Suspense fallback={null}>
          <WriteHistoryModal
            open={historyOpen}
            entries={writeHistoryEntries}
            title={writeHistoryTitle}
            onClose={() => setHistoryOpen(false)}
          />
          <SystemPromptModal
            open={systemPromptOpen}
            value={systemPrompt}
            onSave={onSaveSystemPrompt}
            onClose={() => setSystemPromptOpen(false)}
          />
        </Suspense>
      )}
    </form>
  );
}
