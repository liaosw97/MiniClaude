import { feature } from 'bun:bundle';
import * as React from 'react';
import { memo, useCallback, useEffect, useRef } from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { logEvent } from 'src/services/analytics/index.js';
import { useAppState, useSetAppState } from 'src/state/AppState.js';
import { permissionModeShortTitle, type PermissionMode } from 'src/utils/permissions/PermissionMode.js';
import { getIsRemoteMode, getKairosActive, getMainThreadAgentType, getOriginalCwd, getSdkBetas, getSessionId } from '../bootstrap/state.js';
import { DEFAULT_OUTPUT_STYLE_NAME } from '../constants/outputStyles.js';
import { useNotifications } from '../context/notifications.js';
import { getTotalAPIDuration, getTotalCacheCreationInputTokens, getTotalCacheReadInputTokens, getTotalCost, getTotalDuration, getTotalInputTokens, getTotalLinesAdded, getTotalLinesRemoved, getTotalOutputTokens } from '../cost-tracker.js';
import { getCostCurrencyCode } from 'src/utils/modelCost.js';
import { useMainLoopModel } from '../hooks/useMainLoopModel.js';
import { type ReadonlySettings, useSettings } from '../hooks/useSettings.js';
import { Ansi, Box, Text } from '../ink.js';
import { getRawUtilization } from '../services/claudeAiLimits.js';
import type { Message } from '../types/message.js';
import type { StatusLineCommandInput } from '../types/statusLine.js';
import type { VimMode } from '../types/textInputTypes.js';
import { checkHasTrustDialogAccepted } from '../utils/config.js';
import { calculateContextPercentages, getContextWindowForModel } from '../utils/context.js';
import { getCwd } from '../utils/cwd.js';
import { logForDebugging } from '../utils/debug.js';
import { isFullscreenEnvEnabled } from '../utils/fullscreen.js';
import { createBaseHookInput, executeStatusLineCommand } from '../utils/hooks.js';
import { getLastAssistantMessage } from '../utils/messages.js';
import { getAPIProvider } from '../utils/model/providers.js';
import { getLastPromptCacheTtlSeconds } from '../bootstrap/state.js';
import { resolveActiveProviderName } from '../services/api/protocol/registry.js';
import { getInitialSettings } from '../utils/settings/settings.js';
import { buildPromptCache, pickProviderTtlSeconds } from '../utils/promptCache.js';
import { getRuntimeMainLoopModel, type ModelName, renderModelName } from '../utils/model/model.js';
import { getCurrentSessionTitle } from '../utils/sessionStorage.js';
import { doesMostRecentAssistantMessageExceed200k, getCurrentUsage } from '../utils/tokens.js';
import { getCurrentWorktreeSession } from '../utils/worktree.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { isVimModeEnabled } from './PromptInput/utils.js';
export function statusLineShouldDisplay(settings: ReadonlySettings): boolean {
  // Assistant mode: statusline fields (model, permission mode, cwd) reflect the
  // REPL/daemon process, not what the agent child is actually running. Hide it.
  if (feature('KAIROS') && getKairosActive()) return false;
  return true;
}
/**
 * 计算 statusline 载荷里的 prompt_cache TTL（秒）。
 * - 显式全局配置 statusLine.promptCacheTtlSeconds 永远优先（含 Anthropic 协议
 *   中转站：getAPIProvider() 把 type:"anthropic" 归一到 firstParty，latch 恒
 *   为 300/3600，此时只能靠这个覆盖）。
 * - firstParty：读 getCacheControl() latch 的真实 TTL（300/3600），缺省 300。
 * - 网关（openai-compatible/gemini/bedrock）：per-provider adapterConfig > 全局 statusLine > 1800。
 */
function resolvePromptCacheTtlSeconds(settings: ReadonlySettings): number {
  const globalOverride = (settings?.statusLine as { promptCacheTtlSeconds?: number } | undefined)?.promptCacheTtlSeconds;
  if (getAPIProvider() === 'firstParty') {
    return pickProviderTtlSeconds(globalOverride, getLastPromptCacheTtlSeconds(), 300);
  }
  let perProvider: unknown;
  try {
    const initial = getInitialSettings() as Record<string, unknown>;
    const providers = initial.providers as Record<string, { adapterConfig?: Record<string, unknown> }> | undefined;
    const active = resolveActiveProviderName();
    if (providers && active) perProvider = providers[active]?.adapterConfig?.promptCacheTtlSeconds;
  } catch {
    // settings 读取失败时退回全局/默认
  }
  return pickProviderTtlSeconds(perProvider, globalOverride);
}

function buildStatusLineCommandInput(permissionMode: PermissionMode, exceeds200kTokens: boolean, settings: ReadonlySettings, messages: Message[], addedDirs: string[], mainLoopModel: ModelName, vimMode?: VimMode): StatusLineCommandInput {
  const agentType = getMainThreadAgentType();
  const worktreeSession = getCurrentWorktreeSession();
  const runtimeModel = getRuntimeMainLoopModel({
    permissionMode,
    mainLoopModel,
    exceeds200kTokens
  });
  const outputStyleName = settings?.outputStyle || DEFAULT_OUTPUT_STYLE_NAME;
  const currentUsage = getCurrentUsage(messages);
  const contextWindowSize = getContextWindowForModel(runtimeModel, getSdkBetas());
  const contextPercentages = calculateContextPercentages(currentUsage, contextWindowSize);
  const sessionId = getSessionId();
  const sessionName = getCurrentSessionTitle(sessionId);
  const rawUtil = getRawUtilization();
  const rateLimits: StatusLineCommandInput['rate_limits'] = {
    ...(rawUtil?.five_hour && {
      five_hour: {
        used_percentage: rawUtil.five_hour.utilization * 100,
        resets_at: rawUtil.five_hour.resets_at
      }
    }),
    ...(rawUtil?.seven_day && {
      seven_day: {
        used_percentage: rawUtil.seven_day.utilization * 100,
        resets_at: rawUtil.seven_day.resets_at
      }
    })
  };
  const promptCache = buildPromptCache({
    messages,
    totalInputTokens: getTotalInputTokens(),
    totalCacheReadTokens: getTotalCacheReadInputTokens(),
    totalCacheCreationTokens: getTotalCacheCreationInputTokens(),
    ttlSeconds: resolvePromptCacheTtlSeconds(settings),
    nowMs: Date.now()
  });
  return {
    ...createBaseHookInput(),
    ...(sessionName && {
      session_name: sessionName
    }),
    model: {
      id: runtimeModel,
      display_name: renderModelName(runtimeModel)
    },
    workspace: {
      current_dir: getCwd(),
      project_dir: getOriginalCwd(),
      added_dirs: addedDirs
    },
    version: MACRO.VERSION,
    output_style: {
      name: outputStyleName
    },
    cost: {
      total_cost_usd: getTotalCost(),
      total_cost_currency: getCostCurrencyCode(),
      total_duration_ms: getTotalDuration(),
      total_api_duration_ms: getTotalAPIDuration(),
      total_lines_added: getTotalLinesAdded(),
      total_lines_removed: getTotalLinesRemoved()
    },
    context_window: {
      total_input_tokens: getTotalInputTokens(),
      total_output_tokens: getTotalOutputTokens(),
      context_window_size: contextWindowSize,
      current_usage: currentUsage,
      used_percentage: contextPercentages.used,
      remaining_percentage: contextPercentages.remaining
    },
    exceeds_200k_tokens: exceeds200kTokens,
    rate_limits: rateLimits,
    ...(promptCache && {
      prompt_cache: promptCache
    }),
    ...(isVimModeEnabled() && {
      vim: {
        mode: vimMode ?? 'INSERT'
      }
    }),
    ...(agentType && {
      agent: {
        name: agentType
      }
    }),
    ...(getIsRemoteMode() && {
      remote: {
        session_id: getSessionId()
      }
    }),
    ...(worktreeSession && {
      worktree: {
        name: worktreeSession.worktreeName,
        path: worktreeSession.worktreePath,
        branch: worktreeSession.worktreeBranch,
        original_cwd: worktreeSession.originalCwd,
        original_branch: worktreeSession.originalBranch
      }
    })
  };
}
type Props = {
  // messages stays behind a ref (read only in the debounced callback);
  // lastAssistantMessageId is the actual re-render trigger.
  messagesRef: React.RefObject<Message[]>;
  lastAssistantMessageId: string | null;
  vimMode?: VimMode;
};
export function getLastAssistantMessageId(messages: Message[]): string | null {
  return getLastAssistantMessage(messages)?.uuid ?? null;
}
function StatusLineInner({
  messagesRef,
  lastAssistantMessageId,
  vimMode
}: Props): React.ReactNode {
  const abortControllerRef = useRef<AbortController | undefined>(undefined);
  const permissionMode = useAppState(s => s.toolPermissionContext.mode);
  const additionalWorkingDirectories = useAppState(s => s.toolPermissionContext.additionalWorkingDirectories);
  const statusLineText = useAppState(s => s.statusLineText);
  const setAppState = useSetAppState();
  const settings = useSettings();
  const {
    addNotification
  } = useNotifications();
  // AppState-sourced model — same source as API requests. getMainLoopModel()
  // re-reads settings.json on every call, so another session's /model write
  // would leak into this session's statusline (anthropics/claude-code#37596).
  const mainLoopModel = useMainLoopModel();

  // Live terminal width. The statusline command reads COLUMNS to wrap to the
  // terminal; the process-level COLUMNS is frozen at startup (cli.tsx) and was
  // never refreshed on resize, so resizing the window left the HUD rendering
  // for the old width. useTerminalSize tracks resize, so we rewrite COLUMNS
  // before each run and re-run when the width changes.
  const { columns: terminalColumns } = useTerminalSize();

  // Keep latest values in refs for stable callback access
  const columnsRef = useRef(terminalColumns);
  columnsRef.current = terminalColumns;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const vimModeRef = useRef(vimMode);
  vimModeRef.current = vimMode;
  const permissionModeRef = useRef(permissionMode);
  permissionModeRef.current = permissionMode;
  const addedDirsRef = useRef(additionalWorkingDirectories);
  addedDirsRef.current = additionalWorkingDirectories;
  const mainLoopModelRef = useRef(mainLoopModel);
  mainLoopModelRef.current = mainLoopModel;

  // Track previous state to detect changes and cache expensive calculations
  const previousStateRef = useRef<{
    messageId: string | null;
    exceeds200kTokens: boolean;
    permissionMode: PermissionMode;
    vimMode: VimMode | undefined;
    mainLoopModel: ModelName;
  }>({
    messageId: null,
    exceeds200kTokens: false,
    permissionMode,
    vimMode,
    mainLoopModel
  });

  // Debounce timer ref
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Fires one repaint when the prompt cache expires, so `Cache ⏱ expired`
  // can show up. Without it the status line would freeze at `until HH:MM`.
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // True when the next invocation should log its result (first run or after settings reload)
  const logNextResultRef = useRef(true);

  // Stable update function — reads latest values from refs
  const doUpdate = useCallback(async () => {
    // Cancel any in-flight requests and any pending expiry repaint
    abortControllerRef.current?.abort();
    if (expiryTimerRef.current !== undefined) {
      clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = undefined;
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const msgs = messagesRef.current;
    const logResult = logNextResultRef.current;
    logNextResultRef.current = false;
    try {
      let exceeds200kTokens = previousStateRef.current.exceeds200kTokens;

      // Only recalculate 200k check if messages changed
      const currentMessageId = getLastAssistantMessageId(msgs);
      if (currentMessageId !== previousStateRef.current.messageId) {
        exceeds200kTokens = doesMostRecentAssistantMessageExceed200k(msgs);
        previousStateRef.current.messageId = currentMessageId;
        previousStateRef.current.exceeds200kTokens = exceeds200kTokens;
      }
      // Keep COLUMNS in sync with the live width so the statusline command wraps
      // for the terminal the user actually sees, not the startup width.
      if (columnsRef.current > 0) {
        process.env.COLUMNS = String(columnsRef.current);
      }
      const statusInput = buildStatusLineCommandInput(permissionModeRef.current, exceeds200kTokens, settingsRef.current, msgs, Array.from(addedDirsRef.current.keys()), mainLoopModelRef.current, vimModeRef.current);
      const text = await executeStatusLineCommand(statusInput, controller.signal, undefined, logResult);
      if (!controller.signal.aborted) {
        // Schedule one repaint when the cache goes cold so `expired` can render.
        const cache = statusInput.prompt_cache;
        if (cache?.warm && cache.expires_at > 0) {
          const delay = cache.expires_at * 1000 - Date.now();
          if (delay > 0) {
            expiryTimerRef.current = setTimeout(() => {
              expiryTimerRef.current = undefined;
              void doUpdate();
            }, delay + 1000);
          }
        }
        setAppState(prev => {
          if (prev.statusLineText === text) return prev;
          return {
            ...prev,
            statusLineText: text
          };
        });
      }
    } catch {
      // Silently ignore errors in status line updates
    }
  }, [messagesRef, setAppState]);

  // Stable debounced schedule function — no deps, uses refs
  const scheduleUpdate = useCallback(() => {
    if (debounceTimerRef.current !== undefined) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout((ref, doUpdate) => {
      ref.current = undefined;
      void doUpdate();
    }, 300, debounceTimerRef, doUpdate);
  }, [doUpdate]);

  // Track the width the statusline was last rendered for. A resize changes it,
  // which must re-run the command so the HUD wraps to the new terminal width.
  const previousColumnsRef = useRef(terminalColumns);

  // Only trigger update when assistant message, permission mode, vim mode, model,
  // or terminal width actually changes
  useEffect(() => {
    const columnsChanged = terminalColumns !== previousColumnsRef.current;
    if (lastAssistantMessageId !== previousStateRef.current.messageId || permissionMode !== previousStateRef.current.permissionMode || vimMode !== previousStateRef.current.vimMode || mainLoopModel !== previousStateRef.current.mainLoopModel || columnsChanged) {
      // Don't update messageId here — let doUpdate handle it so
      // exceeds200kTokens is recalculated with the latest messages
      previousStateRef.current.permissionMode = permissionMode;
      previousStateRef.current.vimMode = vimMode;
      previousStateRef.current.mainLoopModel = mainLoopModel;
      previousColumnsRef.current = terminalColumns;
      scheduleUpdate();
    }
  }, [lastAssistantMessageId, permissionMode, vimMode, mainLoopModel, terminalColumns, scheduleUpdate]);

  // When the statusLine command changes (hot reload), log the next result
  const statusLineCommand = settings?.statusLine?.command;
  const isFirstSettingsRender = useRef(true);
  useEffect(() => {
    if (isFirstSettingsRender.current) {
      isFirstSettingsRender.current = false;
      return;
    }
    logNextResultRef.current = true;
    void doUpdate();
  }, [statusLineCommand, doUpdate]);

  // Separate effect for logging on mount
  useEffect(() => {
    const statusLine = settings?.statusLine;
    if (statusLine) {
      logEvent('tengu_status_line_mount', {
        command_length: statusLine.command.length,
        padding: statusLine.padding
      });
      // Log if status line is configured but disabled by disableAllHooks
      if (settings.disableAllHooks === true) {
        logForDebugging('Status line is configured but disableAllHooks is true', {
          level: 'warn'
        });
      }
      // executeStatusLineCommand (hooks.ts) returns undefined when trust is
      // blocked — statusLineText stays undefined forever, user sees nothing,
      // and tengu_status_line_mount above fires anyway so telemetry looks fine.
      if (!checkHasTrustDialogAccepted()) {
        addNotification({
          key: 'statusline-trust-blocked',
          text: 'statusline skipped · restart to fix',
          color: 'warning',
          priority: 'low'
        });
        logForDebugging('Status line command skipped: workspace trust not accepted', {
          level: 'warn'
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // biome-ignore lint/correctness/useExhaustiveDependencies: intentional
  }, []); // Only run once on mount - settings stable for initial logging

  // Initial update on mount + cleanup on unmount
  useEffect(() => {
    void doUpdate();
    return () => {
      abortControllerRef.current?.abort();
      if (debounceTimerRef.current !== undefined) {
        clearTimeout(debounceTimerRef.current);
      }
      if (expiryTimerRef.current !== undefined) {
        clearTimeout(expiryTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // biome-ignore lint/correctness/useExhaustiveDependencies: intentional
  }, []); // Only run once on mount, not when doUpdate changes

  // Get padding from settings or default to 0
  const paddingX = settings?.statusLine?.padding ?? 0;

  // Compute built-in HUD data
  const msgs = messagesRef.current;
  const runtimeModel = getRuntimeMainLoopModel({
    permissionMode,
    mainLoopModel,
    exceeds200kTokens: doesMostRecentAssistantMessageExceed200k(msgs),
  });
  const currentUsage = getCurrentUsage(msgs);
  const contextWindowSize = getContextWindowForModel(runtimeModel, getSdkBetas());
  const ctx = calculateContextPercentages(currentUsage, contextWindowSize);
  const ctxUsed = Math.round(ctx.used);
  const cwd = getCwd();
  const projectName = cwd.split(/[/\\]/).filter(Boolean).pop() || cwd;
  const modelDisplayName = renderModelName(runtimeModel);

  // Git branch
  let branchName: string | undefined;
  try {
    const headPath = join(getOriginalCwd(), '.git', 'HEAD');
    const headContent = readFileSync(headPath, 'utf8').trim();
    const match = headContent.match(/^ref: refs\/heads\/(.+)$/m);
    if (match) branchName = match[1];
    else if (headContent) branchName = headContent.slice(0, 7); // detached HEAD, show short hash
  } catch { /* not a git repo or unable to read */ }

  // Permission mode
  const modeLabel = permissionModeShortTitle(permissionMode);

  // Session duration
  const totalSeconds = Math.floor(getTotalDuration() / 1000);
  const durationStr = totalSeconds < 60
    ? `${totalSeconds}s`
    : `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;

  // Format: model · branch · mode · ctx: XX% ████░░░░ · project · 5m 30s
  const parts = [modelDisplayName];
  if (branchName) parts.push(branchName);
  parts.push(modeLabel);
  if (process.env.TRACE_ENABLED === 'true') parts.push('TRACE');
  const hudText = parts.join(' \u00b7 ') + ` \u00b7 ctx: ${ctxUsed}% `;

  // Context bar: 10 blocks
  const barLen = 10;
  const filledBlocks = Math.round(ctxUsed / 100 * barLen);
  const emptyBlocks = barLen - filledBlocks;
  const barColor = ctxUsed > 80 ? 'error' : ctxUsed > 50 ? 'warning' : 'success';

  // StatusLine must have stable height in fullscreen — the footer is
  // flexShrink:0 so a 0→1 row change when the command finishes steals
  // a row from ScrollBox and shifts content. Reserve the row while loading
  // (same trick as PromptInputFooterLeftSide).
  return <Box paddingX={paddingX} gap={2}>
      {statusLineText ? 
        <Text dimColor wrap="truncate">
          <Ansi>{statusLineText}</Ansi>
        </Text> : 
        <Text dimColor>
          {hudText}
          <Text color={barColor}>{"█".repeat(filledBlocks)}</Text>
          <Text dimColor>{"░".repeat(emptyBlocks)}</Text>
          <Text dimColor> · {projectName} · {durationStr}</Text>
        </Text>}
    </Box>;
}

// Parent (PromptInputFooter) re-renders on every setMessages, but StatusLine's
// own props now only change when lastAssistantMessageId flips — memo keeps it
// from being dragged along (previously ~18 no-prop-change renders per session).
export const StatusLine = memo(StatusLineInner);
