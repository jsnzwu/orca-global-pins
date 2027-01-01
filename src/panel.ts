// Global Pins Plan C `ui: "html"` sidebar panel.
// Uses window.orca (`orca/frame`), styles with Orca `--orca-*` CSS variables (plus mirrored agent
// status colors) and `html.light`/`html.dark` theme classes, and renders all dynamic content via `textContent`
// (never `innerHTML`) for strict XSS safety.
import type { FrameEvents, FrameTheme, OrcaFrameApi } from 'orca/frame'
import type { Disposable } from 'orca/host'
import { createTranslator, type MessageKey, type Translator } from './i18n'
import {
  looksLikeFilePath,
  MAX_DISPLAY_LABEL_LENGTH,
  pinTargetKey,
  sanitizeSnapshotName,
  shortTargetId
} from './pins'
import {
  isPinReasonCode,
  type AgentActivityState,
  type PinCandidate,
  type PinListItem,
  type PinReasonCode,
  type PinsDiscoveryStatus,
  type PinsListResult,
  type PinsScopeInput,
  type PinTarget,
  type WorkspaceChoice
} from './protocol'

/** Maximum pin rows rendered per page to keep long lists responsive and navigable. */
export const PIN_PAGE_SIZE = 25
/** Maximum options rendered in one select page. */
export const SELECT_PAGE_SIZE = 100
/** Explicit RPC timeout for `pins.focus` so paired remote jumps have room to settle. */
export const FOCUS_REQUEST_TIMEOUT_MS = 30_000
/** Input of the Host-API-only request issued alongside each full lookup. */
const LOCAL_SCOPE: PinsScopeInput = { scope: 'local' }

const MAX_LABEL_BYTES = 900
const utf8Encoder = new TextEncoder()

export type PanelTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

type PendingAction =
  | { kind: 'add'; targetKey: string; label: string }
  | { kind: 'focus'; targetKey: string; label: string }
  | { kind: 'remove'; targetKey: string; label: string }
  | { kind: 'reorder'; targetKey: string; label: string }
  | { kind: 'prune' }

type SectionId = 'pinned' | 'quickPin' | 'browse'

type PanelNotice = {
  tone: PanelTone
  message: string
  retry?: 'reload' | 'refresh' | 'focus'
  retryPin?: PinListItem
}

export type PanelFrameApi = Pick<OrcaFrameApi, 'locale' | 'on' | 'plugin'>

export type MountPanelOptions = {
  document?: Document
}

export type MountedGlobalPinsPanel = {
  /** Resolves once initial data requests settle (useful in tests). */
  ready: Promise<void>
  /** Triggers a manual refresh identical to clicking the Refresh button. */
  refresh: () => Promise<void>
  /** Disposes all Orca subscriptions. */
  dispose: () => void
}

const PANEL_STYLES = `
:root, html, body {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
  background: var(--orca-background);
  color: var(--orca-foreground);
  font-family: var(--orca-font-sans, system-ui, -apple-system, sans-serif);
  font-size: 12px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after {
  box-sizing: border-box;
}
/* Orca does not forward its agent status tokens to plugin panels, so mirror the official values. */
:root {
  --gp-agent-working-text: #b45309;
  --gp-agent-question: #ea580c;
  --gp-agent-question-text: #c2410c;
  --gp-agent-unverified: #b45309;
}
html.dark {
  --gp-agent-working-text: #facc15;
  --gp-agent-question: #f97316;
  --gp-agent-question-text: #fdba74;
  --gp-agent-unverified: #f59e0b;
}
@supports not selector(::-webkit-scrollbar) {
  html, body, .gp-root, .gp-dialog-list {
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--orca-muted-foreground) 32%, transparent) transparent;
  }
}
html::-webkit-scrollbar,
body::-webkit-scrollbar,
.gp-root::-webkit-scrollbar,
.gp-dialog-list::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
html::-webkit-scrollbar-track,
body::-webkit-scrollbar-track,
.gp-root::-webkit-scrollbar-track,
.gp-dialog-list::-webkit-scrollbar-track {
  background: transparent;
}
html::-webkit-scrollbar-thumb,
body::-webkit-scrollbar-thumb,
.gp-root::-webkit-scrollbar-thumb,
.gp-dialog-list::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--orca-muted-foreground) 32%, transparent);
  border-radius: 999px;
}
html::-webkit-scrollbar-thumb:hover,
body::-webkit-scrollbar-thumb:hover,
.gp-root::-webkit-scrollbar-thumb:hover,
.gp-dialog-list::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--orca-muted-foreground) 52%, transparent);
}
html::-webkit-scrollbar-thumb:active,
body::-webkit-scrollbar-thumb:active,
.gp-root::-webkit-scrollbar-thumb:active,
.gp-dialog-list::-webkit-scrollbar-thumb:active {
  background: color-mix(in srgb, var(--orca-muted-foreground) 68%, transparent);
}
html::-webkit-scrollbar-corner,
body::-webkit-scrollbar-corner,
.gp-root::-webkit-scrollbar-corner,
.gp-dialog-list::-webkit-scrollbar-corner {
  background: transparent;
}
.gp-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 10px 18px;
  min-height: 100vh;
  background: var(--orca-background);
  color: var(--orca-foreground);
}
.gp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px;
}
.gp-header-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.gp-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--orca-foreground);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gp-count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--orca-muted);
  color: var(--orca-muted-foreground);
  font-size: 10.5px;
  font-weight: 600;
}
.gp-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gp-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.gp-section-title {
  margin: 0;
  width: 100%;
  font-size: 14px;
  font-weight: 600;
  color: var(--orca-foreground);
}
.gp-section-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 2px 8px;
  margin: 0;
  border: none;
  border-radius: var(--orca-radius, 6px);
  background: transparent;
  color: var(--orca-foreground);
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.gp-section-toggle:hover {
  background: var(--orca-accent);
  color: var(--orca-accent-foreground);
}
.gp-section-toggle:focus-visible {
  outline: 2px solid var(--orca-ring);
  outline-offset: 1px;
}
.gp-section-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  font-size: 12px;
  flex-shrink: 0;
}
.gp-section-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--orca-radius, 6px);
  border: 1px solid var(--orca-border);
  background: var(--orca-secondary);
  color: var(--orca-secondary-foreground);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.gp-btn:hover:not(:disabled) {
  background: var(--orca-accent);
  color: var(--orca-accent-foreground);
}
.gp-btn:focus-visible {
  outline: 2px solid var(--orca-ring);
  outline-offset: 1px;
}
.gp-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.gp-btn-primary {
  background: transparent;
  color: var(--orca-foreground);
  border-color: color-mix(in srgb, var(--orca-primary) 45%, var(--orca-border));
}
.gp-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--orca-muted-foreground);
  padding: 0 6px;
}
.gp-btn-ghost:hover:not(:disabled) {
  background: var(--orca-accent);
  color: var(--orca-accent-foreground);
}
.gp-btn-destructive {
  background: var(--orca-destructive);
  color: var(--orca-destructive-foreground);
  border-color: transparent;
}
.gp-btn-destructive:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--orca-destructive);
  color: var(--orca-destructive-foreground);
}
.gp-btn-xs {
  height: 22px;
  padding: 0 6px;
  font-size: 11px;
}
.gp-refresh-busy {
  border-color: color-mix(in srgb, var(--orca-ring) 45%, var(--orca-border));
  color: var(--orca-foreground);
}
.gp-btn-spinner {
  width: 10px;
  height: 10px;
  border-width: 1.5px;
}
.gp-btn-icon {
  width: 24px;
  padding: 0;
}
.gp-pin-action {
  width: 20px;
  height: 20px;
  padding: 0;
  flex-shrink: 0;
  border-color: var(--orca-border);
}
.gp-pin-unpin:hover:not(:disabled),
.gp-pin-unpin:focus-visible {
  border-color: var(--orca-destructive);
  background: color-mix(in srgb, var(--orca-destructive) 14%, transparent);
  color: var(--orca-destructive);
}
.gp-banner {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: var(--orca-radius, 6px);
  background: color-mix(in srgb, var(--orca-muted-foreground) 8%, transparent);
  color: var(--orca-foreground);
  font-size: 11.5px;
}
.gp-banner-warning {
  background: color-mix(in srgb, var(--orca-ring) 16%, transparent);
}
.gp-banner-danger {
  background: color-mix(in srgb, var(--orca-destructive) 12%, transparent);
}
.gp-banner-success {
  background: color-mix(in srgb, var(--orca-primary) 10%, transparent);
}
.gp-banner-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.gp-banner-text {
  margin: 0;
  word-break: break-word;
}
.gp-banner-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.gp-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.gp-pin-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: var(--orca-radius, 6px);
  color: var(--orca-foreground);
  transition: background-color 120ms ease, opacity 120ms ease, box-shadow 120ms ease;
}
.gp-pin-card:hover,
.gp-pin-card:focus-within {
  background: color-mix(in srgb, var(--orca-accent) 60%, transparent);
}
.gp-pin-card-unavailable {
  opacity: 0.85;
}
.gp-pin-card-dragging {
  opacity: 0.45;
  outline: 1px dashed var(--orca-ring);
  outline-offset: -1px;
}
.gp-pin-card-drop-before {
  box-shadow: 0 -2px 0 0 var(--orca-primary);
}
.gp-pin-card-drop-after {
  box-shadow: 0 2px 0 0 var(--orca-primary);
}
.gp-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.gp-pin-top {
  display: flex;
  align-items: flex-start;
  gap: 3px;
}
/* The 20px title line matches the icon controls so they center on it. */
.gp-pin-top .gp-pin-label {
  line-height: 20px;
}
/* The negative margins make the row's vertical padding clickable; the bottom one stays within the card's 5px gap. */
.gp-pin-entry {
  display: flex;
  align-items: flex-start;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
  margin: -6px 0 -5px -4px;
  padding: 6px 4px 5px;
  border: none;
  border-radius: var(--orca-radius, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.gp-pin-entry:focus-visible {
  outline: 2px solid var(--orca-ring);
  outline-offset: -2px;
}
.gp-pin-entry:disabled,
.gp-pin-entry[aria-disabled="true"] {
  cursor: default;
}
.gp-target-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  color: var(--orca-muted-foreground);
  flex-shrink: 0;
}
.gp-target-icon svg {
  width: 14px;
  height: 14px;
  display: block;
}
.gp-pin-label-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}
.gp-pin-label {
  font-weight: 600;
  font-size: 12px;
  color: var(--orca-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-pin-context {
  font-size: 11px;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-pin-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.gp-pin-meta .gp-badge-host {
  display: inline-block;
  height: 16px;
  padding: 0 5px;
  line-height: 16px;
  max-width: 50%;
  flex-shrink: 0;
}
.gp-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.gp-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  background: color-mix(in srgb, var(--orca-muted-foreground) 12%, transparent);
  color: var(--orca-muted-foreground);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-badge-host {
  font-family: var(--orca-font-mono, ui-monospace, monospace);
}
.gp-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  color: var(--orca-muted-foreground);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-status-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}
.gp-status-icon svg {
  width: 12px;
  height: 12px;
  display: block;
}
.gp-status-spinner {
  position: relative;
  display: block;
  overflow: hidden;
  width: 12px;
  height: 12px;
}
.gp-braille-frames {
  position: absolute;
  top: 0;
  left: 0;
  width: 500%;
  height: 400%;
  display: block;
  animation: gp-braille-step 5s steps(5, jump-none) infinite;
}
/* Must follow .gp-status-icon svg, which has equal specificity. */
.gp-braille-frames svg {
  width: 100%;
  height: 100%;
}
.gp-braille-still {
  display: none;
}
@keyframes gp-braille-step {
  0%, 33.3334%, 66.6667% { transform: translate(0, 0); }
  8.3333%, 41.6666%, 75% { transform: translate(-80%, 0); animation-timing-function: step-end; }
  8.3334%, 41.6667%, 75.0001% { transform: translate(0, -25%); }
  16.6666%, 50%, 83.3333% { transform: translate(-80%, -25%); animation-timing-function: step-end; }
  16.6667%, 50.0001%, 83.3334% { transform: translate(0, -50%); }
  25%, 58.3333%, 91.6666% { transform: translate(-80%, -50%); animation-timing-function: step-end; }
  25.0001%, 58.3334%, 91.6667% { transform: translate(0, -75%); }
  33.3333%, 66.6666%, 100% { transform: translate(-80%, -75%); animation-timing-function: step-end; }
}
.gp-status-working {
  color: var(--gp-agent-working-text);
}
.gp-status-waiting,
.gp-status-blocked {
  color: var(--gp-agent-question-text);
}
.gp-status-waiting .gp-status-icon,
.gp-status-blocked .gp-status-icon {
  color: var(--gp-agent-question);
}
.gp-status-unverified {
  color: var(--gp-agent-unverified);
}
.gp-status-unavailable {
  color: var(--orca-destructive);
}
.gp-pin-status-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 20px;
  flex-shrink: 0;
}
.gp-pin-status-slot:empty {
  display: none;
}
.gp-pin-reason {
  margin: 0;
  font-size: 11px;
  color: var(--orca-muted-foreground);
  word-break: break-word;
}
.gp-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 8px;
}
.gp-quick-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 0 -8px;
  padding: 5px 8px;
  border-radius: var(--orca-radius, 6px);
  transition: background-color 120ms ease;
}
.gp-quick-row:hover,
.gp-quick-row:focus-within {
  background: color-mix(in srgb, var(--orca-accent) 60%, transparent);
}
.gp-quick-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}
.gp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gp-field-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--orca-muted-foreground);
}
.gp-field-partial {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 400;
  line-height: 1;
}
.gp-select {
  width: 100%;
  height: 28px;
  padding: 0 7px;
  border-radius: var(--orca-radius, 6px);
  border: 1px solid var(--orca-input, var(--orca-border));
  background: var(--orca-background);
  color: var(--orca-foreground);
  font-family: inherit;
  font-size: 11.5px;
}
.gp-select:focus-visible {
  outline: 2px solid var(--orca-ring);
  outline-offset: 1px;
}
.gp-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.gp-empty {
  padding: 12px 8px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gp-empty-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--orca-foreground);
}
.gp-empty-desc {
  margin: 0;
  font-size: 11px;
  color: var(--orca-muted-foreground);
}
.gp-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}
.gp-pagination-label {
  font-size: 11px;
  color: var(--orca-muted-foreground);
}
.gp-loading-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 4px;
  color: var(--orca-muted-foreground);
  font-size: 11.5px;
}
.gp-spinner {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  border: 2px solid var(--orca-border);
  border-top-color: var(--orca-primary);
  animation: gp-spin 0.75s linear infinite;
  flex-shrink: 0;
}
@keyframes gp-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .gp-spinner,
  .gp-braille-frames {
    animation: none;
  }
  .gp-braille-lit,
  .gp-braille-half {
    display: none;
  }
  .gp-braille-still {
    display: inline;
  }
  .gp-btn,
  .gp-section-toggle,
  .gp-pin-card,
  .gp-quick-row {
    transition: none;
  }
}
.gp-dialog {
  width: min(360px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  padding: 14px;
  border: 1px solid var(--orca-border);
  border-radius: var(--orca-radius, 6px);
  background: var(--orca-popover, var(--orca-card));
  color: var(--orca-popover-foreground, var(--orca-card-foreground));
}
.gp-dialog::backdrop {
  background: color-mix(in srgb, var(--orca-background) 70%, transparent);
}
.gp-dialog-title {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 600;
}
.gp-dialog-text {
  margin: 0 0 10px;
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
}
.gp-dialog-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  max-height: 40vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gp-dialog-item {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 6px 8px;
  border-radius: var(--orca-radius, 6px);
  background: var(--orca-muted);
}
.gp-dialog-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-dialog-item-context {
  font-size: 11px;
  color: var(--orca-muted-foreground);
}
.gp-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
`

function workspaceKey(hostId: string | null, workspaceId: string): string {
  return JSON.stringify([hostId, workspaceId])
}

const VALID_AGENT_STATES: ReadonlySet<string> = new Set<AgentActivityState>([
  'working',
  'blocked',
  'waiting',
  'done'
])

const GENERIC_AGENT_TITLES: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'agy',
  'opencode',
  'cursor',
  'copilot',
  'kiro',
  'kimi',
  'orca',
  'pi',
  'aider',
  'amp',
  'goose',
  'cline',
  'agent',
  'session',
  'terminal',
  'shell',
  'bash',
  'zsh',
  'fish',
  'sh',
  'dash',
  'ash',
  'ksh',
  'csh',
  'tcsh',
  'pwsh',
  'powershell',
  'cmd',
  'command prompt',
  'windows powershell',
  'nushell',
  'nu',
  'wsl',
  'tmux',
  'screen'
])

const UUID_BOUNDARY_RE =
  /(?<![\p{L}\p{N}_-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}_-])/iu
/** IDs are ASCII, so adjacent non-Latin prose does not hide one. */
const ID_CHAR_RE = /[A-Za-z0-9_-]/
const PATH_SAFE_CHAR_RE = /[\p{L}\p{N}_./\\~-]/u
const TOKEN_WRAPPER_LEADING = /^(?:(?![/\\~.]|\p{L}|\p{N})[\p{P}\p{S}])+/u
const TOKEN_WRAPPER_TRAILING = /(?:(?![/\\])[\p{P}\p{S}])+$/u
const TOKEN_SPLIT_RE = /[\s"'`\p{Ps}\p{Pe}\p{Pi}\p{Pf},;=]+/u
const MAX_LIVE_CACHE_ENTRIES = 128
/** Coalesces bursts of `agent.status.changed` into one title refetch per window. */
const TITLE_RESYNC_DELAY_MS = 750
/** How long an identical event is ignored after it asked for a title. */
const TITLE_RESYNC_RETRY_MS = 10_000
/** Mirrors the worker's redaction, so an event never shows a path the worker would cut. */
const LOOSE_PATH_RE =
  /(?<![A-Za-z])[A-Za-z]:[\\/]|\\|~(?!\d+\/)[^\s\\/]*\/|(?<![\w.])\.{1,2}\/|(?<=[^\x00-\x7f])\/[\w.-]+\//u
const MAX_KNOWN_WORKSPACES = 32

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > maxSize) {
    const oldest = map.keys().next()
    if (oldest.done) {
      break
    }
    map.delete(oldest.value)
  }
}

interface BoundedProtectedMap<K, V> {
  readonly size: number
  get(key: K): V | undefined
  has(key: K): boolean
  set(key: K, value: V, protectedNow: boolean): void
  delete(key: K): boolean
  entries(): IterableIterator<[K, V]>
  syncProtection(isProtected: (key: K, value: V) => boolean): void
}

function createBoundedProtectedMap<K, V>(
  maxSize: number,
  onEvict?: (key: K, value: V) => void
): BoundedProtectedMap<K, V> {
  const map = new Map<K, V>()
  const unprotected = new Set<K>()
  return {
    get size(): number {
      return map.size
    },
    get: (key) => map.get(key),
    has: (key) => map.has(key),
    set(key, value, protectedNow): void {
      if (map.has(key)) {
        map.delete(key)
      }
      map.set(key, value)
      if (protectedNow) {
        unprotected.delete(key)
      } else {
        unprotected.delete(key)
        unprotected.add(key)
      }
      while (map.size > maxSize && unprotected.size > 0) {
        let victim: K | undefined
        for (const candidate of unprotected) {
          if (candidate !== key) {
            victim = candidate
            break
          }
        }
        if (victim === undefined) {
          break
        }
        const victimValue = map.get(victim)
        unprotected.delete(victim)
        map.delete(victim)
        if (victimValue !== undefined) {
          onEvict?.(victim, victimValue)
        }
      }
    },
    delete(key): boolean {
      unprotected.delete(key)
      return map.delete(key)
    },
    entries: () => map.entries(),
    syncProtection(isProtected): void {
      unprotected.clear()
      for (const [key, value] of map.entries()) {
        if (!isProtected(key, value)) {
          unprotected.add(key)
        }
      }
      while (map.size > maxSize && unprotected.size > 0) {
        const oldest = unprotected.values().next()
        if (oldest.done) {
          break
        }
        const victim = oldest.value
        const victimValue = map.get(victim)
        unprotected.delete(victim)
        map.delete(victim)
        if (victimValue !== undefined) {
          onEvict?.(victim, victimValue)
        }
      }
    }
  }
}

function isAgentActivityState(value: unknown): value is AgentActivityState {
  return typeof value === 'string' && VALID_AGENT_STATES.has(value)
}

function stripTokenWrappers(token: string): string {
  return token.replace(TOKEN_WRAPPER_LEADING, '').replace(TOKEN_WRAPPER_TRAILING, '')
}

function looksLikeLivePath(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return false
  }
  if (looksLikeFilePath(trimmed)) {
    return true
  }
  if (/^~[\p{L}\p{N}._-]+[\\/]/u.test(trimmed)) {
    return true
  }
  if (/(?:^|[\\/])\.[\\/]/.test(trimmed)) {
    return true
  }
  if (/^file:/i.test(trimmed)) {
    return true
  }
  if (trimmed.includes('\\')) {
    return true
  }
  return false
}

function containsFilePath(value: string): boolean {
  const normalized = value.normalize('NFKC')
  if (looksLikeLivePath(value) || looksLikeLivePath(normalized)) {
    return true
  }
  for (const part of normalized.split(TOKEN_SPLIT_RE)) {
    if (part.length > 0 && part !== '/' && looksLikeLivePath(part)) {
      return true
    }
    const stripped = stripTokenWrappers(part)
    if (stripped.length > 0 && stripped !== '/' && looksLikeLivePath(stripped)) {
      return true
    }
    for (let i = 0; i < stripped.length; i += 1) {
      const ch = stripped[i]!
      if (PATH_SAFE_CHAR_RE.test(ch)) {
        continue
      }
      if (ch === ':' && i === 1 && /^[A-Za-z]$/.test(stripped[0]!)) {
        continue
      }
      const rawSuffix = stripped.slice(i + 1)
      if (rawSuffix.length > 0 && rawSuffix !== '/' && looksLikeLivePath(rawSuffix)) {
        return true
      }
      const suffix = stripTokenWrappers(rawSuffix)
      if (suffix.length > 0 && suffix !== '/' && looksLikeLivePath(suffix)) {
        return true
      }
    }
  }
  return false
}

function containsForbiddenIdAtBoundary(
  normalized: string,
  loweredForbidden: ReadonlySet<string>
): boolean {
  if (UUID_BOUNDARY_RE.test(normalized)) {
    return true
  }
  if (loweredForbidden.size === 0) {
    return false
  }
  const lowered = normalized.toLowerCase()
  for (const id of loweredForbidden) {
    let pos = lowered.indexOf(id)
    while (pos !== -1) {
      const beforeChar =
        pos > 0 ? (Array.from(lowered.slice(Math.max(0, pos - 2), pos)).pop() ?? '') : ''
      const afterChar =
        pos + id.length < lowered.length
          ? (Array.from(lowered.slice(pos + id.length, pos + id.length + 2))[0] ?? '')
          : ''
      if (
        (!beforeChar || !ID_CHAR_RE.test(beforeChar)) &&
        (!afterChar || !ID_CHAR_RE.test(afterChar))
      ) {
        return true
      }
      pos = lowered.indexOf(id, pos + 1)
    }
  }
  return false
}

function containsLoosePath(value: string): boolean {
  return value
    .normalize('NFKC')
    .split(' ')
    .some((word) => {
      const separators = word.split('/').length - 1
      return (
        LOOSE_PATH_RE.test(word) ||
        (separators >= 2 &&
          !word.includes('://') &&
          /\p{L}/u.test(word) &&
          (separators > 2 || /[A-Za-z]/.test(word)))
      )
    })
}

function sanitizeLiveAgentTitle(
  title: unknown,
  agent?: string,
  forbiddenIds?: readonly (string | undefined)[]
): string | undefined {
  if (typeof title !== 'string') {
    return undefined
  }
  const cleaned = sanitizeSnapshotName(title, MAX_DISPLAY_LABEL_LENGTH)
  if (cleaned.length === 0 || containsFilePath(cleaned) || containsLoosePath(cleaned)) {
    return undefined
  }
  const loweredForbidden = new Set<string>()
  if (forbiddenIds) {
    for (const id of forbiddenIds) {
      const trimmed = id?.normalize('NFKC').trim().toLowerCase()
      if (trimmed) {
        loweredForbidden.add(trimmed)
      }
    }
  }
  const normalizedCleaned = cleaned.normalize('NFKC')
  if (containsForbiddenIdAtBoundary(normalizedCleaned, loweredForbidden)) {
    return undefined
  }
  const normalized = cleaned.toLowerCase().replace(/\.exe$/, '')
  if (normalized.length === 0 || GENERIC_AGENT_TITLES.has(normalized)) {
    return undefined
  }
  if (agent !== undefined) {
    const normalizedAgent = agent.trim().toLowerCase().replace(/\.exe$/, '')
    if (normalizedAgent.length > 0 && normalized === normalizedAgent) {
      return undefined
    }
  }
  return cleaned
}

function isGenericSessionLabel(label: string, agent: string): boolean {
  const normalize = (value: string): string => value.trim().toLowerCase().replace(/\.exe$/, '')
  const normalized = normalize(label)
  return (
    normalized.length === 0 ||
    GENERIC_AGENT_TITLES.has(normalized) ||
    normalized === normalize(agent)
  )
}

function matchesWorkspaceIdOrDelimited(
  pinWorkspaceId: string,
  rawWorkspaceId: string | undefined,
  resolvedWorkspaceId: string | undefined
): boolean {
  if (resolvedWorkspaceId !== undefined && pinWorkspaceId === resolvedWorkspaceId) {
    return true
  }
  if (rawWorkspaceId === undefined) {
    return false
  }
  if (pinWorkspaceId === rawWorkspaceId) {
    return true
  }
  return (
    pinWorkspaceId.endsWith(`:${rawWorkspaceId}`) ||
    pinWorkspaceId.startsWith(`${rawWorkspaceId}::`) ||
    rawWorkspaceId.endsWith(`:${pinWorkspaceId}`) ||
    rawWorkspaceId.startsWith(`${pinWorkspaceId}::`)
  )
}

type LivePatchScopeKind = 'explicit' | 'raw' | 'unscoped'

function sessionPatchKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId.length}:${workspaceId}:${sessionId}`
}

function parseSessionPatchKey(key: string): { workspaceId: string; sessionId: string } {
  const colonIdx = key.indexOf(':')
  const wsLen = Number(key.slice(0, colonIdx))
  const wsStart = colonIdx + 1
  return {
    workspaceId: key.slice(wsStart, wsStart + wsLen),
    sessionId: key.slice(wsStart + wsLen + 1)
  }
}

function livePatchKey(kind: LivePatchScopeKind, workspaceId: string, sessionId: string): string {
  return `${kind}:${workspaceId.length}:${workspaceId}:${sessionId}`
}

type CollisionInputEntry = {
  key: string
  rawId: string
  disambiguator?: string
  sessionAgent?: string
}

function toCollisionInputEntry<
  T extends { disambiguator?: string; target: PinTarget }
>(item: T): CollisionInputEntry {
  const sessionAgent =
    item.target.kind === 'session' && item.target.agent.trim()
      ? item.target.agent.trim()
      : undefined
  return {
    key: pinTargetKey(item.target),
    rawId: targetShortFallbackId(item.target),
    ...(item.disambiguator !== undefined ? { disambiguator: item.disambiguator } : {}),
    ...(sessionAgent !== undefined ? { sessionAgent } : {})
  }
}

function computeCollisionGroupDisambiguators(
  group: readonly CollisionInputEntry[],
  result: Map<string, string | undefined>
): void {
  if (group.length === 0) {
    return
  }
  if (group.length === 1) {
    const only = group[0]!
    result.set(only.key, only.disambiguator)
    return
  }
  const firstPass = group.map((item) => ({
    key: item.key,
    rawId: item.rawId,
    sessionAgent: item.sessionAgent,
    value: item.disambiguator || shortTargetId(item.rawId)
  }))
  const counts = new Map<string, number>()
  for (const entry of firstPass) {
    const lower = entry.value.toLowerCase()
    counts.set(lower, (counts.get(lower) ?? 0) + 1)
  }
  const hasDup = Array.from(counts.values()).some((c) => c > 1)
  if (!hasDup) {
    for (const entry of firstPass) {
      result.set(entry.key, entry.value || undefined)
    }
    return
  }
  const pickDistinctSlice = (bucket: typeof firstPass): Map<string, string> => {
    const out = new Map<string, string>()
    const bucketIds = bucket.map((entry) => Array.from(entry.rawId))
    const maxLen = Math.max(...bucketIds.map((chars) => chars.length))
    let diffIdx = 0
    for (let i = 0; i < maxLen; i += 1) {
      const ch = bucketIds[0]?.[i]
      if (bucketIds.some((chars) => chars[i] !== ch)) {
        diffIdx = i
        break
      }
    }
    bucket.forEach((entry, idx) => {
      const chars = bucketIds[idx]!
      const sliceLen = Math.min(8, Math.max(1, chars.length - 1))
      const start = Math.max(0, Math.min(diffIdx, Math.max(0, chars.length - sliceLen)))
      const candidate = chars.slice(start, start + sliceLen).join('') || entry.value || `#${idx + 1}`
      out.set(entry.key, candidate)
    })
    return out
  }

  const secondPass = firstPass.map((entry) => ({ ...entry }))
  const dupFirstEntries = secondPass.filter((entry) => (counts.get(entry.value.toLowerCase()) ?? 0) > 1)
  if (dupFirstEntries.length > 1) {
    const refined = pickDistinctSlice(dupFirstEntries)
    for (const entry of dupFirstEntries) {
      entry.value = refined.get(entry.key) ?? entry.value
    }
  }

  // Refine any remaining colliding sub-buckets by their own differing index.
  const secondBuckets = new Map<string, typeof secondPass>()
  for (const entry of secondPass) {
    const lower = entry.value.toLowerCase()
    const bucket = secondBuckets.get(lower)
    if (bucket) {
      bucket.push(entry)
    } else {
      secondBuckets.set(lower, [entry])
    }
  }
  for (const bucket of secondBuckets.values()) {
    if (bucket.length > 1) {
      const refined = pickDistinctSlice(bucket)
      for (const entry of bucket) {
        entry.value = refined.get(entry.key) ?? entry.value
      }
    }
  }

  // Final guarantee: ensure every entry in the label group receives a strictly unique disambiguator.
  const finalCounts = new Map<string, number>()
  for (const entry of secondPass) {
    const lower = entry.value.toLowerCase()
    finalCounts.set(lower, (finalCounts.get(lower) ?? 0) + 1)
  }
  const usedInGroup = new Set<string>()
  for (const entry of secondPass) {
    const lower = entry.value.toLowerCase()
    if ((finalCounts.get(lower) ?? 0) === 1 && !usedInGroup.has(lower)) {
      usedInGroup.add(lower)
      result.set(entry.key, entry.value)
    }
  }
  let groupOrdinal = 1
  for (const entry of secondPass) {
    if (result.has(entry.key)) {
      continue
    }
    const base = entry.sessionAgent ?? entry.value
    let candidate = `${base} #${groupOrdinal}`
    while (usedInGroup.has(candidate.toLowerCase())) {
      groupOrdinal += 1
      candidate = `${base} #${groupOrdinal}`
    }
    groupOrdinal += 1
    usedInGroup.add(candidate.toLowerCase())
    result.set(entry.key, candidate)
  }
}

function buildCollisionDisambiguators<
  T extends { label: string; disambiguator?: string; target: PinTarget }
>(items: readonly T[]): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>()
  const groups = new Map<string, CollisionInputEntry[]>()
  for (const item of items) {
    const labelKey = item.label.toLowerCase()
    const entry = toCollisionInputEntry(item)
    const bucket = groups.get(labelKey)
    if (bucket) {
      bucket.push(entry)
    } else {
      groups.set(labelKey, [entry])
    }
  }
  for (const group of groups.values()) {
    computeCollisionGroupDisambiguators(group, result)
  }
  return result
}

type ScrollTarget = { scrollTop?: number; scrollLeft?: number }

function captureScrollOffsets(
  targets: readonly (ScrollTarget | null | undefined)[]
): { el: ScrollTarget; top: number; left: number }[] {
  const seen = new Set<ScrollTarget>()
  const saved: { el: ScrollTarget; top: number; left: number }[] = []
  for (const target of targets) {
    if (!target || seen.has(target)) {
      continue
    }
    seen.add(target)
    const top = typeof target.scrollTop === 'number' && target.scrollTop > 0 ? target.scrollTop : 0
    const left =
      typeof target.scrollLeft === 'number' && target.scrollLeft > 0 ? target.scrollLeft : 0
    if (top > 0 || left > 0) {
      saved.push({ el: target, top, left })
    }
  }
  return saved
}

function restoreScrollOffsets(
  saved: readonly { el: ScrollTarget; top: number; left: number }[]
): void {
  for (const entry of saved) {
    try {
      if (entry.top > 0 && entry.el.scrollTop !== entry.top) {
        entry.el.scrollTop = entry.top
      }
      if (entry.left > 0 && entry.el.scrollLeft !== entry.left) {
        entry.el.scrollLeft = entry.left
      }
    } catch {
      // Ignore read-only scroll properties in minimal DOM shims.
    }
  }
}

function isStorageReadOnlyCode(code: PinReasonCode | null | undefined): boolean {
  return code === 'corrupt_storage' || code === 'unsupported_version'
}

function extractReasonCode(error: unknown): PinReasonCode {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; name?: unknown }
    if (typeof record.code === 'string') {
      if (isPinReasonCode(record.code)) {
        return record.code
      }
      switch (record.code) {
        case 'capability_denied':
        case 'consent_required':
        case 'not_permitted':
          return 'permission_denied'
        case 'deadline_exceeded':
          return 'timeout'
        case 'too_many_requests':
          return 'rate_limited'
        case 'aborted':
          return 'cancelled'
        case 'unavailable':
        case 'disconnected':
          return 'host_unavailable'
        case 'too_large':
        case 'payload_too_large':
          return 'size_limit_exceeded'
        default:
          return 'action_failed'
      }
    }
    if (record.name === 'AbortError') {
      return 'cancelled'
    }
  }
  return 'action_failed'
}

function boundLabel(text: string, maxBytes: number = MAX_LABEL_BYTES): string {
  if (utf8Encoder.encode(text).byteLength <= maxBytes) {
    return text
  }
  const ellipsis = '…'
  const ellipsisBytes = utf8Encoder.encode(ellipsis).byteLength
  const budget = Math.max(0, maxBytes - ellipsisBytes)
  const chars = Array.from(text)
  let out = ''
  let bytes = 0
  for (const ch of chars) {
    const chBytes = utf8Encoder.encode(ch).byteLength
    if (bytes + chBytes > budget) {
      break
    }
    out += ch
    bytes += chBytes
  }
  return `${out.trimEnd()}${ellipsis}`
}

function formatWorkspaceContext(
  tr: Translator,
  workspaceName: string,
  projectName?: string,
  hostLabel?: string
): string {
  const base =
    projectName && projectName !== workspaceName
      ? tr.t('context.projectWorkspace', { project: projectName, workspace: workspaceName })
      : workspaceName
  if (hostLabel) {
    return tr.t('context.workspaceHost', { workspace: base, host: hostLabel })
  }
  return base
}

function formatTargetLabel(
  tr: Translator,
  label: string,
  disambiguator: string | undefined,
  fallbackId: string,
  hasCollision: boolean
): string {
  if (disambiguator) {
    return tr.t('context.withDisambiguator', { label, id: disambiguator })
  }
  if (hasCollision) {
    const shortId = shortTargetId(fallbackId)
    if (shortId) {
      return tr.t('context.withDisambiguator', { label, id: shortId })
    }
  }
  return label
}

function targetShortFallbackId(target: PinTarget): string {
  return target.kind === 'session' ? target.sessionId : target.terminalId
}

function clampPage(page: number, totalItems: number, pageSize: number): number {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  return Math.min(Math.max(0, page), totalPages - 1)
}

const SVG_NS = 'http://www.w3.org/2000/svg'

type SvgShape = readonly [
  tag: 'path' | 'circle' | 'rect' | 'line' | 'polygon',
  attrs: Readonly<Record<string, string>>
]

type StatusPillKind = AgentActivityState | 'unavailable' | 'unverified'

type KnownHarnessKind =
  | 'claude'
  | 'antigravity'
  | 'pi'
  | 'codex'
  | 'gemini'
  | 'opencode'
  | 'cursor'
  | 'copilot'
  | 'aider'
  | 'kiro'

type TargetIconKind = 'terminal' | KnownHarnessKind | 'generic'

const HARNESS_DISPLAY_NAMES: Readonly<Record<KnownHarnessKind, string>> = {
  claude: 'Claude',
  antigravity: 'Antigravity',
  pi: 'Pi',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  copilot: 'Copilot',
  aider: 'Aider',
  kiro: 'Kiro'
}

const STROKE_BASE: Readonly<Record<string, string>> = {
  stroke: 'currentColor',
  'stroke-width': '1.5',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round'
}

// The codex glyph (OpenAIIcon, 24x24) and the braille loader below are copied from stablyai/orca v1.4.327.
/*!
 * Orca (OpenAIIcon, AgentWorkingBraille) - MIT License
 * Copyright (c) 2026 Lovecast Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 * NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const TARGET_ICON_SHAPES: Readonly<Record<TargetIconKind, readonly SvgShape[]>> = {
  terminal: [
    ['rect', { ...STROKE_BASE, x: '1.75', y: '2.75', width: '12.5', height: '10.5', rx: '2' }],
    ['path', { ...STROKE_BASE, d: 'M4.5 6.2 7.2 8.5 4.5 10.8' }],
    ['line', { ...STROKE_BASE, x1: '8.4', y1: '10.8', x2: '11.5', y2: '10.8' }]
  ],
  claude: [
    ['line', { ...STROKE_BASE, x1: '8', y1: '2', x2: '8', y2: '14' }],
    ['line', { ...STROKE_BASE, x1: '2', y1: '8', x2: '14', y2: '8' }],
    ['line', { ...STROKE_BASE, x1: '3.75', y1: '3.75', x2: '12.25', y2: '12.25' }],
    ['line', { ...STROKE_BASE, x1: '12.25', y1: '3.75', x2: '3.75', y2: '12.25' }]
  ],
  antigravity: [
    ['path', { ...STROKE_BASE, d: 'M3.2 12.6 8 2.8 12.8 12.6' }],
    ['path', { ...STROKE_BASE, d: 'M2.2 10.2c3.5 1.8 8.1 1.8 11.6 0' }],
    ['circle', { cx: '8', cy: '7.6', r: '1.1', fill: 'currentColor' }]
  ],
  pi: [
    ['path', { ...STROKE_BASE, d: 'M3 4.5h10' }],
    ['path', { ...STROKE_BASE, d: 'M6 4.5v6.8c0 1-.4 1.7-1.2 2' }],
    ['path', { ...STROKE_BASE, d: 'M10.2 4.5v6.5c0 1.4.6 2.1 1.8 2.1' }]
  ],
  codex: [
    [
      'path',
      {
        fill: 'currentColor',
        'fill-rule': 'evenodd',
        stroke: 'none',
        d: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z'
      }
    ]
  ],
  gemini: [
    [
      'path',
      {
        ...STROKE_BASE,
        d: 'M8 1.8C8.7 5.3 10.7 7.3 14.2 8 10.7 8.7 8.7 10.7 8 14.2 7.3 10.7 5.3 8.7 1.8 8 5.3 7.3 7.3 5.3 8 1.8Z'
      }
    ]
  ],
  opencode: [
    ['path', { ...STROKE_BASE, d: 'M5.4 4.5 2.2 8 5.4 11.5' }],
    ['path', { ...STROKE_BASE, d: 'M10.6 4.5 13.8 8 10.6 11.5' }],
    ['line', { ...STROKE_BASE, x1: '9.2', y1: '3.6', x2: '6.8', y2: '12.4' }]
  ],
  cursor: [
    ['path', { ...STROKE_BASE, d: 'M3.2 2.4 13.2 7.1 8.8 8.7 7.2 13.2Z' }]
  ],
  copilot: [
    ['rect', { ...STROKE_BASE, x: '2', y: '4.8', width: '12', height: '7.4', rx: '3.2' }],
    ['circle', { cx: '6', cy: '8.5', r: '1.15', fill: 'currentColor' }],
    ['circle', { cx: '10', cy: '8.5', r: '1.15', fill: 'currentColor' }],
    ['path', { ...STROKE_BASE, d: 'M5.5 4.8V3.5a2.5 2.5 0 0 1 5 0v1.3' }]
  ],
  aider: [
    ['path', { ...STROKE_BASE, d: 'M3.2 12.8 7.5 3.4 11.8 12.8' }],
    ['line', { ...STROKE_BASE, x1: '4.9', y1: '9.5', x2: '10.1', y2: '9.5' }],
    ['circle', { cx: '12.8', cy: '4', r: '1.15', fill: 'currentColor' }]
  ],
  kiro: [
    ['path', { ...STROKE_BASE, d: 'M8 2 13.5 7.5 8 14 2.5 7.5Z' }],
    ['path', { ...STROKE_BASE, d: 'M6.8 5.6v4.8M10 5.6 7.4 8 10.2 10.4' }]
  ],
  generic: [
    ['circle', { ...STROKE_BASE, cx: '8', cy: '8.5', r: '4.5' }],
    ['line', { ...STROKE_BASE, x1: '8', y1: '2', x2: '8', y2: '4' }],
    ['circle', { cx: '8', cy: '8.5', r: '1.2', fill: 'currentColor' }]
  ]
}

const LUCIDE_STROKE: Readonly<Record<string, string>> = { ...STROKE_BASE, 'stroke-width': '2' }

// Verbatim Lucide 24x24 geometry: status glyphs match Orca's AgentStateDot.
/*!
 * Lucide icons (MessageCircleQuestion, Check, CircleDashed, PinOff) - ISC License
 * Copyright (c) 2026 Lucide Icons and Contributors
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without
 * fee is hereby granted, provided that the above copyright notice and this permission notice appear
 * in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
 * SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
 * AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
 * NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
 * OF THIS SOFTWARE.
 *
 * Check is derived from the Feather project - The MIT License (MIT)
 * Copyright (c) 2013-present Cole Bemis
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 * NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const QUESTION_ICON_SHAPES: readonly SvgShape[] = [
  [
    'path',
    {
      ...LUCIDE_STROKE,
      d: 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719'
    }
  ],
  ['path', { ...LUCIDE_STROKE, d: 'M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5' }],
  ['path', { ...LUCIDE_STROKE, d: 'M12 17h.01' }]
]

const UNPIN_ICON_SHAPES: readonly SvgShape[] = [
  'M12 17v5',
  'M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89',
  'm2 2 20 20',
  'M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11'
].map((d): SvgShape => ['path', { ...LUCIDE_STROKE, d }])

const BRAILLE_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const BOX = 12
const DOT = 2
const CORNER = 0.4
const COLUMNS = [3, 7]
const ROW_PITCH = 10 / 3
const TOP = (BOX - (2 * ROW_PITCH + DOT)) / 2
// Folded: one long row wastes most of its GPU raster tiles. Cells sit a box apart, so a step moves whole pixels at 1x.
const GRID_COLUMNS = 5
const GRID_ROWS = 4

const round = (value: number): number => Math.round(value * 100) / 100

// Bit n of a braille character is dot n+1: 1-3 run down the left column, 4-6 down the right.
function dotPath(dot: number, cell: number): string {
  const x = (cell % GRID_COLUMNS) * BOX + COLUMNS[Math.floor(dot / 3)]! + CORNER
  const y = Math.floor(cell / GRID_COLUMNS) * BOX + TOP + (dot % 3) * ROW_PITCH
  const side = round(DOT - 2 * CORNER)
  const corner = (dx: number, dy: number): string => `a${CORNER} ${CORNER} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(CORNER, CORNER)}v${side}${corner(-CORNER, CORNER)}h${-side}${corner(-CORNER, -CORNER)}v${-side}${corner(CORNER, -CORNER)}z`
}

function dotsPath(mask: number, cell = 0): string {
  return [0, 1, 2, 3, 4, 5].map((dot) => (mask & (1 << dot) ? dotPath(dot, cell) : '')).join('')
}

const BRAILLE_MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each frame, then its in-between, where only the changing dots are half lit.
const BRAILLE_PATHS = BRAILLE_MASKS.reduce(
  (paths, mask, index) => {
    const next = BRAILLE_MASKS[(index + 1) % BRAILLE_MASKS.length]!
    return {
      lit: paths.lit + dotsPath(mask, 2 * index) + dotsPath(mask & next, 2 * index + 1),
      half: paths.half + dotsPath(mask ^ next, 2 * index + 1)
    }
  },
  { lit: '', half: '' }
)

const BRAILLE_SHAPES: readonly SvgShape[] = [
  ['path', { class: 'gp-braille-lit', d: BRAILLE_PATHS.lit }],
  ['path', { class: 'gp-braille-half', d: BRAILLE_PATHS.half, opacity: '0.5' }],
  // Reduced motion shows every dot so the still mark looks intentional.
  ['path', { class: 'gp-braille-still', d: dotsPath(0b111111) }]
]

/** 24x24 glyphs; `working` is the animated braille loader instead. */
const STATUS_ICON_SHAPES: Readonly<Record<Exclude<StatusPillKind, 'working'>, readonly SvgShape[]>> = {
  done: [['path', { ...LUCIDE_STROKE, d: 'M20 6 9 17l-5-5' }]],
  waiting: QUESTION_ICON_SHAPES,
  blocked: QUESTION_ICON_SHAPES,
  unavailable: [['circle', { cx: '12', cy: '12', r: '7', fill: 'currentColor' }]],
  unverified: [
    'M10.1 2.182a10 10 0 0 1 3.8 0',
    'M13.9 21.818a10 10 0 0 1-3.8 0',
    'M17.609 3.721a10 10 0 0 1 2.69 2.7',
    'M2.182 13.9a10 10 0 0 1 0-3.8',
    'M20.279 17.609a10 10 0 0 1-2.7 2.69',
    'M21.818 10.1a10 10 0 0 1 0 3.8',
    'M3.721 6.391a10 10 0 0 1 2.7-2.69',
    'M6.391 20.279a10 10 0 0 1-2.69-2.7'
  ].map((d): SvgShape => ['path', { ...LUCIDE_STROKE, d }])
}

function normalizeHarnessKind(agent: string): KnownHarnessKind | 'generic' {
  const normalized = agent.trim().toLowerCase()
  if (!normalized) {
    return 'generic'
  }
  if (normalized === 'claude' || normalized.startsWith('claude-') || normalized.startsWith('claude_')) {
    return 'claude'
  }
  if (
    normalized === 'antigravity' ||
    normalized === 'agy' ||
    normalized.startsWith('antigravity-') ||
    normalized.startsWith('antigravity_')
  ) {
    return 'antigravity'
  }
  if (normalized === 'pi' || normalized.startsWith('pi-') || normalized.startsWith('pi_')) {
    return 'pi'
  }
  if (normalized === 'codex' || normalized.startsWith('codex-') || normalized.startsWith('codex_')) {
    return 'codex'
  }
  if (normalized === 'gemini' || normalized.startsWith('gemini-') || normalized.startsWith('gemini_')) {
    return 'gemini'
  }
  if (
    normalized === 'opencode' ||
    normalized === 'open-code' ||
    normalized === 'open_code' ||
    normalized.startsWith('opencode-') ||
    normalized.startsWith('opencode_')
  ) {
    return 'opencode'
  }
  if (normalized === 'cursor' || normalized.startsWith('cursor-') || normalized.startsWith('cursor_')) {
    return 'cursor'
  }
  if (
    normalized === 'copilot' ||
    normalized === 'github-copilot' ||
    normalized === 'gh-copilot' ||
    normalized.startsWith('copilot-') ||
    normalized.startsWith('copilot_')
  ) {
    return 'copilot'
  }
  if (normalized === 'aider' || normalized.startsWith('aider-') || normalized.startsWith('aider_')) {
    return 'aider'
  }
  if (normalized === 'kiro' || normalized.startsWith('kiro-') || normalized.startsWith('kiro_')) {
    return 'kiro'
  }
  return 'generic'
}

const SAFE_HARNESS_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._+&-]{0,31}$/

function formatSafeGenericHarnessName(agent: string): string | null {
  const trimmed = agent.trim()
  if (!trimmed || !SAFE_HARNESS_LABEL_RE.test(trimmed)) {
    return null
  }
  return trimmed
}

function createSvgIcon(
  doc: Document,
  size: number,
  shapes: readonly SvgShape[],
  viewBoxSize = 16
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg') as SVGSVGElement
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', `0 0 ${viewBoxSize} ${viewBoxSize}`)
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  for (const [tag, attrs] of shapes) {
    const node = doc.createElementNS(SVG_NS, tag)
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, value)
    }
    svg.appendChild(node)
  }
  return svg
}

function createBrailleLoader(doc: Document): HTMLElement {
  const svg = createSvgIcon(doc, 12, BRAILLE_SHAPES)
  svg.setAttribute('viewBox', `0 0 ${GRID_COLUMNS * BOX} ${GRID_ROWS * BOX}`)
  svg.setAttribute('fill', 'currentColor')
  const frames = doc.createElement('span')
  frames.className = 'gp-braille-frames'
  frames.appendChild(svg)
  const slot = doc.createElement('span')
  slot.className = 'gp-status-spinner'
  slot.appendChild(frames)
  return slot
}

function isRemoteHostBadge(hostId: string | null, hostLabel?: string): boolean {
  if (!hostLabel) {
    return false
  }
  if (hostId === null || hostId === 'local') {
    return false
  }
  return true
}

function ensureStyles(doc: Document, root: HTMLElement): void {
  const existing = doc.querySelector?.('style[data-global-pins-style="true"]')
  if (existing) {
    return
  }
  const styleEl = doc.createElement('style')
  styleEl.setAttribute('data-global-pins-style', 'true')
  styleEl.textContent = PANEL_STYLES
  if (doc.head) {
    doc.head.appendChild(styleEl)
  } else {
    root.appendChild(styleEl)
  }
}

/**
 * Mounts the Global Pins HTML sidebar panel into `root` backed by `frameApi` (`window.orca`).
 * Exported so unit and integration tests can exercise real DOM rendering, XSS safety, and i18n
 * without requiring a browser runtime.
 */
export function mountGlobalPinsPanel(
  root: HTMLElement,
  frameApi: PanelFrameApi,
  options?: MountPanelOptions
): MountedGlobalPinsPanel {
  const doc = options?.document ?? document

  ensureStyles(doc, root)

  let disposed = false
  const abortController = new AbortController()
  const signal = abortController.signal
  const subscriptions: Disposable[] = []

  const tr: Translator = createTranslator(frameApi.locale)

  // State
  let initialLoaded = false
  let refreshing = false
  /** Active manual Refresh rounds spanning pins, focused, workspaces, and candidates. */
  let manualRefreshInFlight = 0
  /** Preserves manual Refresh intent across a superseding background `pins.list` round. */
  let pendingManualPromptGone = false
  let pendingManualClearNotice = false
  let lastFocusedTerminals: {
    workspaceId: string
    terminalTitles: ReadonlyMap<string, string | undefined>
  } | null = null
  type WorkspaceTerminalIndex = {
    titlesById: ReadonlyMap<string, string | undefined>
    sanitizedTitles: ReadonlySet<string>
  }
  const buildWorkspaceTerminalIndex = (
    titlesById: ReadonlyMap<string, string | undefined>
  ): WorkspaceTerminalIndex => {
    const sanitizedTitles = new Set<string>()
    for (const title of titlesById.values()) {
      const sanitized = sanitizeLiveAgentTitle(title)
      if (sanitized !== undefined) {
        sanitizedTitles.add(sanitized)
      }
    }
    return { titlesById, sanitizedTitles }
  }
  /** Bounded per-workspace cache of terminal titles observed via `workspace.changed` so manual tab renames survive workspace switches in O(1). */
  const knownWorkspaceTerminals = new Map<string, WorkspaceTerminalIndex>()
  /** Bounded 1-to-1 live `terminalId <-> (workspaceId, sessionId)` mappings observed from `agent.status.changed`. */
  type DisplacedTerminalRecord = { terminalId: string; entry: LiveTerminalSessionEntry }
  type LiveTerminalSessionEntry = {
    workspaceId: string
    sessionId: string
    explicitListId: boolean
    rawAlias?: string
    explicitScope?: string
    nullFallbackQuarantined?: boolean
    unscopedBind?: boolean
    displacedScoped?: DisplacedTerminalRecord[]
    seq: number
  }
  let liveTerminalBindSeq = 0
  const liveSessionTerminals = new Map<string, string>()
  const liveTerminalsBySessionId = new Map<string, Set<string>>()
  const unscopedOrRawTerminalsBySessionId = new Map<string, Set<string>>()
  const displacedByOldTerminal = new Map<string, Set<string>>()
  const linkDisplacedTerminal = (holderTermId: string, oldTermId: string): void => {
    let holders = displacedByOldTerminal.get(oldTermId)
    if (!holders) {
      holders = new Set<string>()
      displacedByOldTerminal.set(oldTermId, holders)
    }
    holders.add(holderTermId)
  }
  const unlinkDisplacedTerminal = (holderTermId: string, oldTermId: string): void => {
    const holders = displacedByOldTerminal.get(oldTermId)
    if (!holders) {
      return
    }
    holders.delete(holderTermId)
    if (holders.size === 0) {
      displacedByOldTerminal.delete(oldTermId)
    }
  }
  const invalidateDisplacedTerminal = (oldTermId: string): void => {
    const holders = displacedByOldTerminal.get(oldTermId)
    if (!holders) {
      return
    }
    for (const holderTermId of holders) {
      const holder = liveTerminalSessions.get(holderTermId)
      if (holder?.displacedScoped) {
        const remaining = holder.displacedScoped.filter((rec) => rec.terminalId !== oldTermId)
        if (remaining.length > 0) {
          holder.displacedScoped = remaining
        } else {
          delete holder.displacedScoped
        }
      }
    }
    displacedByOldTerminal.delete(oldTermId)
  }
  const rawTerminalsByRawAliasKey = new Map<string, Set<string>>()
  const cleanupEvictedTerminal = (termId: string, entry: LiveTerminalSessionEntry): void => {
    const reverseKey = sessionPatchKey(entry.workspaceId, entry.sessionId)
    if (liveSessionTerminals.get(reverseKey) === termId) {
      liveSessionTerminals.delete(reverseKey)
    }
    const bySession = liveTerminalsBySessionId.get(entry.sessionId)
    if (bySession) {
      bySession.delete(termId)
      if (bySession.size === 0) {
        liveTerminalsBySessionId.delete(entry.sessionId)
      }
    }
    const rawOrUnscoped = unscopedOrRawTerminalsBySessionId.get(entry.sessionId)
    if (rawOrUnscoped) {
      rawOrUnscoped.delete(termId)
      if (rawOrUnscoped.size === 0) {
        unscopedOrRawTerminalsBySessionId.delete(entry.sessionId)
      }
    }
    if (entry.rawAlias !== undefined) {
      const aliasBucketKey = sessionPatchKey(entry.rawAlias, entry.sessionId)
      const aliasBucket = rawTerminalsByRawAliasKey.get(aliasBucketKey)
      if (aliasBucket) {
        aliasBucket.delete(termId)
        if (aliasBucket.size === 0) {
          rawTerminalsByRawAliasKey.delete(aliasBucketKey)
        }
      }
    }
    if (entry.displacedScoped) {
      for (const rec of entry.displacedScoped) {
        unlinkDisplacedTerminal(termId, rec.terminalId)
      }
    }
    const expScope = explicitTerminalScopeById.get(termId)
    if (expScope !== undefined) {
      explicitTerminalScopeById.set(termId, expScope, false)
    }
  }
  const liveTerminalSessions = createBoundedProtectedMap<string, LiveTerminalSessionEntry>(
    MAX_LIVE_CACHE_ENTRIES,
    cleanupEvictedTerminal
  )
  type ExplicitTerminalScope = { workspaceId: string; sessionId?: string }
  const explicitTerminalScopeById = createBoundedProtectedMap<string, ExplicitTerminalScope>(
    MAX_LIVE_CACHE_ENTRIES
  )
  type QuarantinedTerminalScope = { explicitWorkspaceId: string; blockedWorkspaceId: string }
  const quarantinedTerminalScopeById = new Map<string, QuarantinedTerminalScope>()
  /** Monotonic push sequence, active fetch start sequences, and recent patches with independent state/title sequencing. */
  type LiveSessionPatch = {
    kind: LivePatchScopeKind
    workspaceId: string
    sessionId: string
    stateSeq?: number
    state?: AgentActivityState
    stateAuthorTerminalId?: string
    stateExplicitScope?: string
    stateFromTerminalId?: string
    stateFromTerminalBindSeq?: number
    sessionStateSeq?: number
    sessionState?: AgentActivityState
    sessionStateAuthorTerminalId?: string
    sessionStateExplicitScope?: string
    titleSeq?: number
    title?: string
    titleAuthorTerminalId?: string
    titleExplicitScope?: string
    titleFromTerminalId?: string
    titleFromTerminalBindSeq?: number
    sessionTitleSeq?: number
    sessionTitle?: string
    sessionTitleAuthorTerminalId?: string
    sessionTitleExplicitScope?: string
    boundTerminalId?: string
    boundTerminalSeq?: number
    terminalId?: string
  }
  let liveStatusSeq = 0
  let pinsBaselineLiveSeq = 0
  let focusedBaselineLiveSeq = 0
  let browseBaselineLiveSeq = 0
  let nextFetchToken = 0
  const activeFetchStartSeqs = new Map<number, number>()
  const rawLivePatchKeysBySessionId = new Map<string, Set<string>>()
  const rawLivePatchKeysByAliasKey = new Map<string, Set<string>>()
  const forEachDelimitedAlias = (wsId: string, fn: (alias: string) => void): void => {
    for (let i = 0; i < wsId.length; i += 1) {
      if (wsId[i] !== ':') {
        continue
      }
      const suffix = wsId.slice(i + 1)
      if (suffix) {
        fn(suffix)
      }
      if (wsId[i + 1] === ':') {
        const prefix = wsId.slice(0, i)
        if (prefix) {
          fn(prefix)
        }
      }
    }
  }
  const MAX_UNLISTED_EXPLICIT_PER_SESSION = 32
  const MAX_RAW_VARIANTS_PER_TARGET = 32
  type RawVariantBudget = {
    rawWorkspaces: Set<string>
    overflowed?: boolean
  }
  const rawVariantsByTargetKey = createBoundedProtectedMap<string, RawVariantBudget>(
    MAX_LIVE_CACHE_ENTRIES
  )
  const isRawVariantOverflowed = (canonicalWs: string, sessionId: string): boolean =>
    rawVariantsByTargetKey.get(sessionPatchKey(canonicalWs, sessionId))?.overflowed === true
  const registerRawVariantForTarget = (
    canonicalWs: string,
    sessionId: string,
    rawWs: string
  ): { allowed: boolean; overflowedNow: boolean; evictedAliases: string[] } => {
    if (rawWs === canonicalWs) {
      return { allowed: true, overflowedNow: false, evictedAliases: [] }
    }
    const tKey = sessionPatchKey(canonicalWs, sessionId)
    let budget = rawVariantsByTargetKey.get(tKey)
    if (!budget) {
      budget = { rawWorkspaces: new Set<string>() }
      rawVariantsByTargetKey.set(tKey, budget, activeSessionPatchKeys.has(tKey))
    }
    if (budget.overflowed) {
      return { allowed: false, overflowedNow: false, evictedAliases: [] }
    }
    if (budget.rawWorkspaces.has(rawWs)) {
      return { allowed: true, overflowedNow: false, evictedAliases: [] }
    }
    if (budget.rawWorkspaces.size < MAX_RAW_VARIANTS_PER_TARGET) {
      budget.rawWorkspaces.add(rawWs)
      return { allowed: true, overflowedNow: false, evictedAliases: [] }
    }
    const evictedAliases = Array.from(budget.rawWorkspaces)
    budget.rawWorkspaces.clear()
    budget.overflowed = true
    for (const oldRawWs of evictedAliases) {
      deleteLiveSessionPatch(livePatchKey('raw', oldRawWs, sessionId))
    }
    return { allowed: false, overflowedNow: true, evictedAliases }
  }
  type UnlistedExplicitIndex = {
    ids: Set<string>
    aliases: Map<string, string | null>
    overflowed?: boolean
  }
  const unlistedExplicitBySessionId = createBoundedProtectedMap<string, UnlistedExplicitIndex>(
    MAX_LIVE_CACHE_ENTRIES
  )
  const recordUnlistedExplicitWorkspace = (sessionId: string, wsId: string): boolean => {
    if (!wsId || knownLocalWorkspaceIds.has(wsId)) {
      return false
    }
    let idx = unlistedExplicitBySessionId.get(sessionId)
    if (!idx) {
      idx = { ids: new Set<string>(), aliases: new Map<string, string | null>() }
      unlistedExplicitBySessionId.set(sessionId, idx, activeSessionTargetsById.has(sessionId))
    }
    if (idx.overflowed) {
      return false
    }
    if (!idx.ids.has(wsId)) {
      if (idx.ids.size >= MAX_UNLISTED_EXPLICIT_PER_SESSION) {
        idx.overflowed = true
        idx.ids.clear()
        idx.aliases.clear()
        return true
      }
      idx.ids.add(wsId)
      addDelimitedWorkspaceAliases(idx.aliases, wsId)
      return true
    }
    return false
  }
  const observedExplicitScopeBySession = createBoundedProtectedMap<string, string | null>(
    MAX_LIVE_CACHE_ENTRIES
  )
  const recordObservedExplicitScope = (sessionId: string, wsId: string): boolean => {
    if (!wsId) {
      return false
    }
    const prev = observedExplicitScopeBySession.get(sessionId)
    if (prev === null) {
      return false
    }
    if (prev !== undefined) {
      if (prev === wsId) {
        return false
      }
      observedExplicitScopeBySession.set(sessionId, null, activeSessionTargetsById.has(sessionId))
      return true
    }
    observedExplicitScopeBySession.set(sessionId, wsId, activeSessionTargetsById.has(sessionId))
    const activeWs = activeWorkspaceScopeBySession.get(sessionId)
    return activeWs !== undefined && activeWs !== wsId
  }
  const terminalOnlyPatchKeysBySessionId = new Map<string, Set<string>>()
  const terminalOnlyPatchKeysByTerminalId = new Map<string, Set<string>>()
  const rawAuthorPatchKeysByTerminalId = new Map<string, Set<string>>()
  const terminalOnlyPatchKeys = new Set<string>()
  const removeFromSetMap = (map: Map<string, Set<string>>, outerKey: string, value: string): void => {
    const bucket = map.get(outerKey)
    if (!bucket) {
      return
    }
    bucket.delete(value)
    if (bucket.size === 0) {
      map.delete(outerKey)
    }
  }
  const addToSetMap = (map: Map<string, Set<string>>, outerKey: string, value: string): void => {
    let bucket = map.get(outerKey)
    if (!bucket) {
      bucket = new Set<string>()
      map.set(outerKey, bucket)
    }
    bucket.add(value)
  }
  const addTerminalOnlyPatchKey = (sessionId: string, key: string): void => {
    addToSetMap(terminalOnlyPatchKeysBySessionId, sessionId, key)
    terminalOnlyPatchKeys.add(key)
  }
  const removeTerminalOnlyPatchKey = (sessionId: string, key: string): void => {
    removeFromSetMap(terminalOnlyPatchKeysBySessionId, sessionId, key)
    terminalOnlyPatchKeys.delete(key)
  }
  const syncTerminalOnlyPatchIndex = (
    key: string,
    patch: LiveSessionPatch,
    prevPatch?: LiveSessionPatch
  ): void => {
    if (prevPatch) {
      if (
        prevPatch.stateFromTerminalId !== undefined &&
        prevPatch.stateFromTerminalId !== patch.stateFromTerminalId &&
        prevPatch.stateFromTerminalId !== patch.titleFromTerminalId
      ) {
        removeFromSetMap(terminalOnlyPatchKeysByTerminalId, prevPatch.stateFromTerminalId, key)
      }
      if (
        prevPatch.titleFromTerminalId !== undefined &&
        prevPatch.titleFromTerminalId !== patch.stateFromTerminalId &&
        prevPatch.titleFromTerminalId !== patch.titleFromTerminalId
      ) {
        removeFromSetMap(terminalOnlyPatchKeysByTerminalId, prevPatch.titleFromTerminalId, key)
      }
    }
    if (patch.stateFromTerminalId !== undefined) {
      addToSetMap(terminalOnlyPatchKeysByTerminalId, patch.stateFromTerminalId, key)
    }
    if (patch.titleFromTerminalId !== undefined) {
      addToSetMap(terminalOnlyPatchKeysByTerminalId, patch.titleFromTerminalId, key)
    }
    if (patch.stateFromTerminalId !== undefined || patch.titleFromTerminalId !== undefined) {
      addTerminalOnlyPatchKey(patch.sessionId, key)
    } else {
      removeTerminalOnlyPatchKey(patch.sessionId, key)
    }
  }
  const forEachPatchAuthorTerminalId = (
    patch: LiveSessionPatch,
    fn: (termId: string) => void
  ): void => {
    if (patch.stateAuthorTerminalId !== undefined) fn(patch.stateAuthorTerminalId)
    if (patch.sessionStateAuthorTerminalId !== undefined) fn(patch.sessionStateAuthorTerminalId)
    if (patch.titleAuthorTerminalId !== undefined) fn(patch.titleAuthorTerminalId)
    if (patch.sessionTitleAuthorTerminalId !== undefined) fn(patch.sessionTitleAuthorTerminalId)
  }
  const syncRawAuthorPatchIndex = (
    key: string,
    patch: LiveSessionPatch,
    prevPatch?: LiveSessionPatch
  ): void => {
    if (prevPatch && prevPatch.kind === 'raw') {
      forEachPatchAuthorTerminalId(prevPatch, (oldTermId) => {
        if (
          patch.kind !== 'raw' ||
          (patch.stateAuthorTerminalId !== oldTermId &&
            patch.sessionStateAuthorTerminalId !== oldTermId &&
            patch.titleAuthorTerminalId !== oldTermId &&
            patch.sessionTitleAuthorTerminalId !== oldTermId)
        ) {
          removeFromSetMap(rawAuthorPatchKeysByTerminalId, oldTermId, key)
        }
      })
    }
    if (patch.kind === 'raw') {
      forEachPatchAuthorTerminalId(patch, (termId) => {
        addToSetMap(rawAuthorPatchKeysByTerminalId, termId, key)
      })
    }
  }
  const pruneStaleRawAuthorTerminal = (
    pKey: string,
    p: LiveSessionPatch,
    oldTermId: string | undefined
  ): void => {
    if (p.kind !== 'raw' || oldTermId === undefined) {
      return
    }
    if (
      p.stateAuthorTerminalId !== oldTermId &&
      p.sessionStateAuthorTerminalId !== oldTermId &&
      p.titleAuthorTerminalId !== oldTermId &&
      p.sessionTitleAuthorTerminalId !== oldTermId
    ) {
      removeFromSetMap(rawAuthorPatchKeysByTerminalId, oldTermId, pKey)
    }
  }
  const indexRawPatchAliases = (key: string, patch: LiveSessionPatch): void => {
    if (
      patch.kind !== 'raw' ||
      !patch.workspaceId ||
      knownLocalWorkspaceIds.has(patch.workspaceId)
    ) {
      return
    }
    forEachDelimitedAlias(patch.workspaceId, (alias) => {
      addToSetMap(rawLivePatchKeysByAliasKey, sessionPatchKey(alias, patch.sessionId), key)
    })
  }
  const cleanupEvictedPatch = (key: string, patch: LiveSessionPatch): void => {
    if (patch.kind === 'raw') {
      removeFromSetMap(rawLivePatchKeysBySessionId, patch.sessionId, key)
      if (patch.workspaceId) {
        forEachDelimitedAlias(patch.workspaceId, (alias) => {
          removeFromSetMap(rawLivePatchKeysByAliasKey, sessionPatchKey(alias, patch.sessionId), key)
        })
      }
      forEachPatchAuthorTerminalId(patch, (termId) => {
        removeFromSetMap(rawAuthorPatchKeysByTerminalId, termId, key)
      })
    }
    if (patch.stateFromTerminalId !== undefined) {
      removeFromSetMap(terminalOnlyPatchKeysByTerminalId, patch.stateFromTerminalId, key)
    }
    if (patch.titleFromTerminalId !== undefined) {
      removeFromSetMap(terminalOnlyPatchKeysByTerminalId, patch.titleFromTerminalId, key)
    }
    removeTerminalOnlyPatchKey(patch.sessionId, key)
  }
  const liveSessionPatches = createBoundedProtectedMap<string, LiveSessionPatch>(
    MAX_LIVE_CACHE_ENTRIES,
    cleanupEvictedPatch
  )
  const deleteLiveSessionPatch = (key: string): void => {
    const existing = liveSessionPatches.get(key)
    if (existing) {
      liveSessionPatches.delete(key)
      cleanupEvictedPatch(key, existing)
    }
  }
  /** Workspace id from the last `workspace.changed` context, to detect a confirmed switch. */
  let lastContextWorkspaceId: string | undefined
  /** Collapsible section state: only Pinned starts expanded; user choices persist across renders. */
  const expandedSections: Record<SectionId, boolean> = {
    pinned: true,
    quickPin: false,
    browse: false
  }
  let pins: PinListItem[] = []
  /** Last full-lookup row per target key so overlapping local-scope refreshes never lose display context. */
  const lastFullPins = new Map<string, PinListItem>()
  let discoveryStatus: PinsDiscoveryStatus | null = null
  let storageError: PinReasonCode | null = null
  let pinsPage = 0

  let workspaces: WorkspaceChoice[] = []
  let workspacesLoaded = false
  let workspacesLoading = false
  let workspacesTruncated = false
  let workspacesReason: PinReasonCode | null = null
  /** True while the shown workspaces come from a local-scope reply awaiting paired servers. */
  let workspacesPartial = false
  let workspacesPage = 0
  let selectedWorkspaceKey: string | null = null

  let candidates: PinCandidate[] = []
  let candidatesLoadedWorkspaceKey: string | null = null
  let candidatesLoading = false
  let candidatesTruncated = false
  let candidatesSessionsSupported = true
  let candidatesPartialReason: PinReasonCode | null = null
  let candidatesPage = 0
  let selectedCandidateKey: string | null = null

  let focusedWorkspace: WorkspaceChoice | null = null
  let focusedCandidates: PinCandidate[] = []
  let focusedLoaded = false
  let focusedLoading = false
  let focusedTruncated = false
  let focusedSessionsSupported = true
  let focusedPartialReason: PinReasonCode | null = null
  let focusedPage = 0

  let pendingAction: PendingAction | null = null
  let notice: PanelNotice | null = null
  let liveAnnouncement = ''
  /** Reorder revision whose own follow-up refresh is still settling; any later busy state clears stale reorder text. */
  let reorderAnnouncementRevision = -1
  /** Baseline server label/agentState + fetch-start sequence for targets that hold a live overlay, so newly discovered ambiguity recomputes each field from the remaining valid patches without losing valid scoped/raw updates. */
  type LivePatchedOriginal = {
    label: string
    agentState?: AgentActivityState
    baselineLiveSeq: number
    unscoped?: boolean
    rawAliases?: readonly string[]
  }
  const unscopedOriginalKeysBySessionId = new Map<string, Set<string>>()
  const origSessionByKey = new Map<string, string>()
  const cleanupEvictedOriginal = (origKey: string): void => {
    const sid = origSessionByKey.get(origKey)
    if (sid !== undefined) {
      origSessionByKey.delete(origKey)
      removeFromSetMap(unscopedOriginalKeysBySessionId, sid, origKey)
    }
  }
  const livePatchedOriginals = createBoundedProtectedMap<string, LivePatchedOriginal>(
    MAX_LIVE_CACHE_ENTRIES,
    cleanupEvictedOriginal
  )
  const setLivePatchedOriginal = (
    origKey: string,
    sessionId: string,
    orig: LivePatchedOriginal,
    protectedEntry: boolean
  ): void => {
    origSessionByKey.set(origKey, sessionId)
    if (orig.unscoped) {
      addToSetMap(unscopedOriginalKeysBySessionId, sessionId, origKey)
    } else {
      removeFromSetMap(unscopedOriginalKeysBySessionId, sessionId, origKey)
    }
    livePatchedOriginals.set(origKey, orig, protectedEntry)
  }
  const deleteLivePatchedOriginal = (origKey: string): void => {
    livePatchedOriginals.delete(origKey)
    cleanupEvictedOriginal(origKey)
  }
  type ActiveSessionTargetRef = {
    scope: 'pin' | 'focused' | 'browse'
    index: number
    target: Extract<PinTarget, { kind: 'session' }>
    label: string
  }
  /** Pre-indexed active session keys, original keys, local workspace IDs, delimited aliases, and session target positions for O(1) push handling. */
  const activeSessionPatchKeys = new Set<string>()
  const activeOriginalKeys = new Set<string>()
  const knownLocalWorkspaceIds = new Set<string>()
  const delimitedWorkspaceAliases = new Map<string, string | null>()
  const activeSessionTargetsById = new Map<string, ActiveSessionTargetRef[]>()
  const activeSessionTargetsByScopedKey = new Map<string, ActiveSessionTargetRef[]>()
  const activeWorkspaceScopeBySession = new Map<string, string | null>()
  const activeAmbiguousScopedKeys = new Set<string>()
  const activeAmbiguousUnscopedSessionIds = new Set<string>()
  /** Latest status push per terminal. Terminal targets follow the tab, not the session inside it. */
  type TerminalPatch = {
    terminalId: string
    workspaceListId?: string
    workspaceId?: string
    sessionId?: string
    state: AgentActivityState
    stateSeq: number
    title?: string
    titleSeq?: number
  }
  type TerminalRow = {
    target: PinTarget
    label: string
    agent?: string
    agentState?: AgentActivityState
    titleLocked?: true
  }
  const terminalPatches = new Map<string, TerminalPatch>()
  const activeTerminalRefs = new Map<string, { scope: 'pin' | 'focused' | 'browse'; index: number }[]>()
  let titleResyncTimer: ReturnType<typeof setTimeout> | undefined
  const titleResyncTargets = new Map<string, PinTarget>()
  /** Last status/title pair that requested a resync, per target, so repeats stay quiet. */
  const titleResyncSeen = new Map<string, { event: string; at: number }>()
  /** The newest title source per target; a resync reply applies only while it is still the one. */
  const titleVersions = new Map<string, number>()
  let titleVersion = 0
  /** Open confirmation modal dialog (Refresh prune or Unpin). */
  let activeDialog: HTMLDialogElement | null = null
  /** Header Refresh button of the latest render; regains focus as panel fallback when dialogs close. */
  let refreshButton: HTMLButtonElement | null = null
  /** Latest rendered section toggle buttons, pin entries, unpin triggers, and focusable controls. */
  const sectionToggleButtons: Partial<Record<SectionId, HTMLButtonElement>> = {}
  const pinEntryButtons = new Map<string, HTMLButtonElement>()
  const unpinButtons = new Map<string, HTMLButtonElement>()
  const focusTargets = new Map<string, HTMLElement>()
  const renderedPinStatusSlots = new Map<
    string,
    { container: HTMLElement; pill: HTMLElement | null }
  >()
  const renderedFocusedStatusSlots = new Map<
    string,
    { container: HTMLElement; pill: HTMLElement | null }
  >()
  const renderedBrowseOptionSlots = new Map<
    string,
    { option: HTMLOptionElement; basePrefix: string }
  >()
  type RenderedStatusUpdate = {
    scope: 'pin' | 'focused' | 'browse'
    targetKey: string
    nextState: AgentActivityState | undefined
  }
  type LiveUiUpdateBatch = {
    changed: boolean
    needsFullRender: boolean
    statusOnlyUpdates: RenderedStatusUpdate[]
  }
  const createLiveUiUpdateBatch = (): LiveUiUpdateBatch => ({
    changed: false,
    needsFullRender: false,
    statusOnlyUpdates: []
  })
  type CollisionLabelCache = {
    entriesByIndex: Array<CollisionInputEntry & { labelKey: string }>
    groupsByLabelKey: Map<string, Set<number>>
    disambiguators: Map<string, string | undefined>
  }
  const updateCollisionLabelGroup = (
    cache: CollisionLabelCache,
    index: number,
    nextLabel: string
  ): void => {
    const entry = cache.entriesByIndex[index]
    if (!entry) {
      return
    }
    const oldLabelKey = entry.labelKey
    const newLabelKey = nextLabel.toLowerCase()
    if (oldLabelKey === newLabelKey) {
      return
    }
    const recomputeLabelGroup = (labelKey: string): void => {
      const indices = cache.groupsByLabelKey.get(labelKey)
      if (!indices || indices.size === 0) {
        cache.groupsByLabelKey.delete(labelKey)
        return
      }
      const groupEntries: CollisionInputEntry[] = []
      for (const idx of indices) {
        const e = cache.entriesByIndex[idx]!
        cache.disambiguators.delete(e.key)
        groupEntries.push(e)
      }
      computeCollisionGroupDisambiguators(groupEntries, cache.disambiguators)
    }
    const oldBucket = cache.groupsByLabelKey.get(oldLabelKey)
    if (oldBucket) {
      oldBucket.delete(index)
      recomputeLabelGroup(oldLabelKey)
    }
    entry.labelKey = newLabelKey
    let newBucket = cache.groupsByLabelKey.get(newLabelKey)
    if (!newBucket) {
      newBucket = new Set<number>()
      cache.groupsByLabelKey.set(newLabelKey, newBucket)
    }
    newBucket.add(index)
    recomputeLabelGroup(newLabelKey)
  }
  let cachedPinCollisions: (CollisionLabelCache & {
    pinsRef: readonly PinListItem[]
    pinnedKeys: Set<string>
    indexByKey: Map<string, number>
  }) | null = null
  const ensurePinCollisionCache = (): CollisionLabelCache & {
    pinsRef: readonly PinListItem[]
    pinnedKeys: Set<string>
    indexByKey: Map<string, number>
  } => {
    if (cachedPinCollisions && cachedPinCollisions.pinsRef === pins) {
      return cachedPinCollisions
    }
    const entriesByIndex: Array<CollisionInputEntry & { labelKey: string }> = []
    const groupsByLabelKey = new Map<string, Set<number>>()
    const disambiguators = new Map<string, string | undefined>()
    const pinnedKeys = new Set<string>()
    const indexByKey = new Map<string, number>()
    for (let i = 0; i < pins.length; i += 1) {
      const pin = pins[i]!
      const labelKey = pin.label.toLowerCase()
      const entry = { ...toCollisionInputEntry(pin), labelKey }
      entriesByIndex.push(entry)
      pinnedKeys.add(entry.key)
      indexByKey.set(entry.key, i)
      let bucket = groupsByLabelKey.get(labelKey)
      if (!bucket) {
        bucket = new Set<number>()
        groupsByLabelKey.set(labelKey, bucket)
      }
      bucket.add(i)
    }
    for (const indices of groupsByLabelKey.values()) {
      const groupEntries: CollisionInputEntry[] = []
      for (const idx of indices) {
        groupEntries.push(entriesByIndex[idx]!)
      }
      computeCollisionGroupDisambiguators(groupEntries, disambiguators)
    }
    cachedPinCollisions = {
      pinsRef: pins,
      entriesByIndex,
      groupsByLabelKey,
      disambiguators,
      pinnedKeys,
      indexByKey
    }
    return cachedPinCollisions
  }
  const getPinCollisionDisambiguators = (): Map<string, string | undefined> =>
    ensurePinCollisionCache().disambiguators
  const getPinnedTargetKeys = (): ReadonlySet<string> => ensurePinCollisionCache().pinnedKeys
  const updateCachedPinLabelCollision = (index: number, nextLabel: string): void => {
    if (!cachedPinCollisions || cachedPinCollisions.pinsRef !== pins) {
      return
    }
    updateCollisionLabelGroup(cachedPinCollisions, index, nextLabel)
  }
  type CandidateViewCache = CollisionLabelCache & {
    listRef: readonly PinCandidate[]
    pinnedKeysRef: ReadonlySet<string>
    filtered: PinCandidate[]
    byKey: Map<string, PinCandidate>
    filteredIndexBySourceIndex: Map<number, number>
  }
  const createCandidateViewCache = (includePinned: boolean) => {
    let cache: CandidateViewCache | null = null
    return {
      get(list: readonly PinCandidate[], pinnedKeys: ReadonlySet<string>): CandidateViewCache {
        if (cache && cache.listRef === list && cache.pinnedKeysRef === pinnedKeys) {
          return cache
        }
        const filtered: PinCandidate[] = []
        const byKey = new Map<string, PinCandidate>()
        const filteredIndexBySourceIndex = new Map<number, number>()
        const entriesByIndex: Array<CollisionInputEntry & { labelKey: string }> = []
        const groupsByLabelKey = new Map<string, Set<number>>()
        const disambiguators = new Map<string, string | undefined>()
        for (let i = 0; i < list.length; i += 1) {
          const cand = list[i]!
          if (!includePinned && cand.alreadyPinned) {
            continue
          }
          const entryBase = toCollisionInputEntry(cand)
          if (!includePinned && pinnedKeys.has(entryBase.key)) {
            continue
          }
          const fIdx = filtered.length
          filtered.push(cand)
          byKey.set(entryBase.key, cand)
          filteredIndexBySourceIndex.set(i, fIdx)
          const labelKey = cand.label.toLowerCase()
          entriesByIndex.push({ ...entryBase, labelKey })
          let bucket = groupsByLabelKey.get(labelKey)
          if (!bucket) {
            bucket = new Set<number>()
            groupsByLabelKey.set(labelKey, bucket)
          }
          bucket.add(fIdx)
        }
        for (const indices of groupsByLabelKey.values()) {
          const groupEntries: CollisionInputEntry[] = []
          for (const idx of indices) {
            groupEntries.push(entriesByIndex[idx]!)
          }
          computeCollisionGroupDisambiguators(groupEntries, disambiguators)
        }
        cache = {
          listRef: list,
          pinnedKeysRef: pinnedKeys,
          filtered,
          byKey,
          filteredIndexBySourceIndex,
          entriesByIndex,
          groupsByLabelKey,
          disambiguators
        }
        return cache
      },
      updateItem(
        list: readonly PinCandidate[],
        sourceIndex: number,
        nextItem: PinCandidate,
        labelChanged: boolean
      ): void {
        if (!cache || cache.listRef !== list) {
          return
        }
        const fIdx = cache.filteredIndexBySourceIndex.get(sourceIndex)
        if (fIdx === undefined) {
          return
        }
        cache.filtered[fIdx] = nextItem
        const entry = cache.entriesByIndex[fIdx]
        if (entry) {
          cache.byKey.set(entry.key, nextItem)
        }
        if (labelChanged) {
          updateCollisionLabelGroup(cache, fIdx, nextItem.label)
        }
      }
    }
  }
  const focusedCandidateViewCache = createCandidateViewCache(true)
  const browseCandidateViewCache = createCandidateViewCache(false)
  /** Target key whose pin entry should regain focus after a keyboard reorder + refresh render. */
  let pendingReorderFocusKey: string | null = null
  /** Focus target to preserve across in-flight `shellEl.replaceChildren` renders after dialog close. */
  type FocusRestore =
    | { kind: 'unpin'; targetKey: string }
    | { kind: 'pinnedHeader' }
    | { kind: 'row'; focusKey: string }
  let pendingFocusRestore: FocusRestore | null = null
  /** Element last focused by `applyPendingFocusRestore` so user focus moves cancel restoration. */
  let lastRestoredFocusEl: HTMLElement | null = null
  let pinsFetchInFlight = 0
  let pendingWriteRefreshCount = 0

  // Drag-and-drop state (mutates CSS classes directly on live cards so DOM stays intact mid-drag)
  let dragFromIndex: number | null = null
  let dropTarget: { index: number; position: 'before' | 'after' } | null = null
  let draggedCardEl: HTMLElement | null = null
  let dropTargetCardEl: HTMLElement | null = null

  function clearDragVisuals(): void {
    draggedCardEl?.classList.remove('gp-pin-card-dragging')
    dropTargetCardEl?.classList.remove('gp-pin-card-drop-before', 'gp-pin-card-drop-after')
    draggedCardEl = null
    dropTargetCardEl = null
    dragFromIndex = null
    dropTarget = null
  }

  function computeReorderIndex(
    fromIndex: number,
    targetIndex: number,
    position: 'before' | 'after',
    length: number
  ): number {
    const rawInsertIdx = position === 'after' ? targetIndex + 1 : targetIndex
    const adjusted = fromIndex < rawInsertIdx ? rawInsertIdx - 1 : rawInsertIdx
    return Math.min(Math.max(0, adjusted), Math.max(0, length - 1))
  }

  // Sequence guards
  let pinsRefreshSeq = 0
  let confirmedRevision = -1
  let inFlightEventRevision = -1
  /** Highest `pins.changed` revision that already started a refresh round. */
  let handledEventRevision = -1
  let workspacesFetchSeq = 0
  let candidatesFetchSeq = 0
  let focusedFetchSeq = 0

  // Root containers
  const shellEl = doc.createElement('div')
  shellEl.className = 'gp-root'
  shellEl.setAttribute('data-testid', 'global-pins-root')
  shellEl.addEventListener('focusin', (event) => {
    if (event.target && event.target !== lastRestoredFocusEl) {
      clearPendingFocusRestore()
    }
  })

  const win = doc.defaultView
  if (win?.addEventListener && win?.removeEventListener) {
    const onWindowBlur = (): void => clearPendingFocusRestore()
    win.addEventListener('blur', onWindowBlur)
    subscriptions.push({
      dispose: () => win.removeEventListener('blur', onWindowBlur)
    })
  }

  const liveStatusEl = doc.createElement('div')
  liveStatusEl.className = 'gp-sr-only'
  liveStatusEl.setAttribute('role', 'status')
  liveStatusEl.setAttribute('aria-live', 'polite')
  liveStatusEl.setAttribute('data-testid', 'live-status')
  let lastLiveStatusText = ''

  root.replaceChildren(shellEl, liveStatusEl)

  function registerFocusTarget<T extends HTMLElement>(key: string, el: T): T {
    el.setAttribute('data-focus-key', key)
    focusTargets.set(key, el)
    return el
  }

  function isHeaderBusy(): boolean {
    return refreshing || manualRefreshInFlight > 0 || (workspacesPartial && workspacesLoaded)
  }

  function addDelimitedWorkspaceAliases(
    aliasMap: Map<string, string | null>,
    knownId: string
  ): void {
    const record = (alias: string): void => {
      if (!alias || alias === knownId) {
        return
      }
      const prev = aliasMap.get(alias)
      if (prev === undefined) {
        aliasMap.set(alias, knownId)
      } else if (prev !== knownId) {
        aliasMap.set(alias, null)
      }
    }
    for (let i = 0; i < knownId.length; i += 1) {
      if (knownId[i] === ':') {
        record(knownId.slice(i + 1))
        if (knownId[i + 1] === ':') {
          record(knownId.slice(0, i))
        }
      }
    }
  }

  function rebuildActiveTargetIndexes(): Set<string> {
    activeSessionPatchKeys.clear()
    activeOriginalKeys.clear()
    knownLocalWorkspaceIds.clear()
    delimitedWorkspaceAliases.clear()
    activeSessionTargetsById.clear()
    activeSessionTargetsByScopedKey.clear()
    activeWorkspaceScopeBySession.clear()
    activeAmbiguousScopedKeys.clear()
    activeAmbiguousUnscopedSessionIds.clear()
    activeTerminalRefs.clear()
    const firstTargetByScopedKey = new Map<string, string>()
    const firstTargetBySessionId = new Map<string, string>()

    const indexWorkspace = (hostId: string | null | undefined, workspaceId: string | undefined): void => {
      if (!hostId?.startsWith('runtime:') && workspaceId) {
        if (!knownLocalWorkspaceIds.has(workspaceId)) {
          knownLocalWorkspaceIds.add(workspaceId)
          addDelimitedWorkspaceAliases(delimitedWorkspaceAliases, workspaceId)
        }
      }
    }
    const indexSessionItem = (
      scope: 'pin' | 'focused' | 'browse',
      index: number,
      target: PinTarget,
      label: string
    ): void => {
      indexWorkspace(target.hostId, target.workspaceId)
      if (target.hostId?.startsWith('runtime:')) {
        return
      }
      if (target.kind !== 'session') {
        const refs = activeTerminalRefs.get(target.terminalId)
        if (refs) {
          refs.push({ scope, index })
        } else {
          activeTerminalRefs.set(target.terminalId, [{ scope, index }])
        }
        return
      }
      const sKey = sessionPatchKey(target.workspaceId, target.sessionId)
      const tKey = pinTargetKey(target)
      activeSessionPatchKeys.add(sKey)
      activeOriginalKeys.add(`${scope}|${tKey}`)
      const prevScopedTarget = firstTargetByScopedKey.get(sKey)
      if (prevScopedTarget === undefined) {
        firstTargetByScopedKey.set(sKey, tKey)
      } else if (prevScopedTarget !== tKey) {
        activeAmbiguousScopedKeys.add(sKey)
      }
      const prevSessionTarget = firstTargetBySessionId.get(target.sessionId)
      if (prevSessionTarget === undefined) {
        firstTargetBySessionId.set(target.sessionId, tKey)
      } else if (prevSessionTarget !== tKey) {
        activeAmbiguousUnscopedSessionIds.add(target.sessionId)
      }
      const prevWs = activeWorkspaceScopeBySession.get(target.sessionId)
      if (prevWs === undefined) {
        activeWorkspaceScopeBySession.set(target.sessionId, target.workspaceId)
      } else if (prevWs !== null && prevWs !== target.workspaceId) {
        activeWorkspaceScopeBySession.set(target.sessionId, null)
      }
      const ref: ActiveSessionTargetRef = { scope, index, target, label }
      let bucket = activeSessionTargetsById.get(target.sessionId)
      if (!bucket) {
        bucket = []
        activeSessionTargetsById.set(target.sessionId, bucket)
      }
      bucket.push(ref)
      let scopedBucket = activeSessionTargetsByScopedKey.get(sKey)
      if (!scopedBucket) {
        scopedBucket = []
        activeSessionTargetsByScopedKey.set(sKey, scopedBucket)
      }
      scopedBucket.push(ref)
    }

    for (let i = 0; i < pins.length; i += 1) {
      const pin = pins[i]!
      indexSessionItem('pin', i, pin.target, pin.label)
    }
    if (focusedWorkspace) {
      indexWorkspace(focusedWorkspace.hostId, focusedWorkspace.workspaceId)
    }
    for (const ws of workspaces) {
      indexWorkspace(ws.hostId, ws.workspaceId)
    }
    for (let i = 0; i < focusedCandidates.length; i += 1) {
      const cand = focusedCandidates[i]!
      indexSessionItem('focused', i, cand.target, cand.label)
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const cand = candidates[i]!
      indexSessionItem('browse', i, cand.target, cand.label)
    }

    if (unlistedExplicitBySessionId.size > 0) {
      for (const [sid, idx] of Array.from(unlistedExplicitBySessionId.entries())) {
        if (idx.overflowed) {
          continue
        }
        let removedAny = false
        for (const wsId of Array.from(idx.ids)) {
          if (knownLocalWorkspaceIds.has(wsId)) {
            idx.ids.delete(wsId)
            removedAny = true
          }
        }
        if (idx.ids.size === 0) {
          unlistedExplicitBySessionId.delete(sid)
        } else if (removedAny) {
          idx.aliases.clear()
          for (const wsId of idx.ids) {
            addDelimitedWorkspaceAliases(idx.aliases, wsId)
          }
        }
      }
    }
    for (const [termId, entry] of liveTerminalSessions.entries()) {
      if (
        entry.explicitListId &&
        entry.workspaceId !== '' &&
        !knownLocalWorkspaceIds.has(entry.workspaceId)
      ) {
        recordUnlistedExplicitWorkspace(entry.sessionId, entry.workspaceId)
        addToSetMap(unscopedOrRawTerminalsBySessionId, entry.sessionId, termId)
      }
    }
    rawLivePatchKeysByAliasKey.clear()
    for (const [key, patch] of Array.from(liveSessionPatches.entries())) {
      if (!liveSessionPatches.has(key)) {
        continue
      }
      if (
        patch.kind === 'explicit' &&
        patch.workspaceId !== '' &&
        !knownLocalWorkspaceIds.has(patch.workspaceId)
      ) {
        recordUnlistedExplicitWorkspace(patch.sessionId, patch.workspaceId)
      } else if (
        patch.kind === 'raw' &&
        patch.workspaceId !== '' &&
        !knownLocalWorkspaceIds.has(patch.workspaceId)
      ) {
        const resolved = canonicalizeWorkspaceId(patch.workspaceId)
        if (resolved && resolved !== patch.workspaceId && knownLocalWorkspaceIds.has(resolved)) {
          const variantCheck = registerRawVariantForTarget(
            resolved,
            patch.sessionId,
            patch.workspaceId
          )
          if (!variantCheck.allowed) {
            deleteLiveSessionPatch(key)
            continue
          }
        }
        indexRawPatchAliases(key, patch)
      }
    }

    const cleanedSessions = reconcileLiveTerminalAliases()

    liveSessionPatches.syncProtection((_key, patch) => {
      if (patch.kind === 'unscoped') {
        return activeSessionTargetsById.has(patch.sessionId)
      }
      if (activeSessionPatchKeys.has(sessionPatchKey(patch.workspaceId, patch.sessionId))) {
        return true
      }
      if (patch.kind === 'raw' && patch.workspaceId !== '' && !knownLocalWorkspaceIds.has(patch.workspaceId)) {
        const resolved = canonicalizeWorkspaceId(patch.workspaceId)
        if (
          resolved &&
          !isRawVariantOverflowed(resolved, patch.sessionId) &&
          activeSessionPatchKeys.has(sessionPatchKey(resolved, patch.sessionId))
        ) {
          return true
        }
      }
      return false
    })
    rawVariantsByTargetKey.syncProtection((tKey) => activeSessionPatchKeys.has(tKey))
    liveTerminalSessions.syncProtection((_termId, entry) =>
      isActiveSessionPatchKey(sessionPatchKey(entry.workspaceId, entry.sessionId))
    )
    explicitTerminalScopeById.syncProtection((termId) => {
      const live = liveTerminalSessions.get(termId)
      return (
        live !== undefined &&
        isActiveSessionPatchKey(sessionPatchKey(live.workspaceId, live.sessionId))
      )
    })
    livePatchedOriginals.syncProtection((origKey) => activeOriginalKeys.has(origKey))
    unlistedExplicitBySessionId.syncProtection((sid) => activeSessionTargetsById.has(sid))
    observedExplicitScopeBySession.syncProtection((sid) => activeSessionTargetsById.has(sid))
    return cleanedSessions
  }

  function revokeTerminalOnlyPatchesFromTerminal(
    termId: string,
    sessionId: string,
    workspaceId: string | undefined,
    _rawAlias?: string
  ): { clearedAny: boolean; affectedWorkspaces: Set<string>; clearedRawAliases: Set<string> } {
    const affectedWorkspaces = new Set<string>()
    const clearedRawAliases = new Set<string>()
    const termKeys = terminalOnlyPatchKeysByTerminalId.get(termId)
    if (!termKeys || termKeys.size === 0) {
      return { clearedAny: false, affectedWorkspaces, clearedRawAliases }
    }
    let clearedAny = false
    for (const pKey of Array.from(termKeys)) {
      const p = liveSessionPatches.get(pKey)
      if (!p) {
        removeFromSetMap(terminalOnlyPatchKeysByTerminalId, termId, pKey)
        removeTerminalOnlyPatchKey(sessionId, pKey)
        continue
      }
      if (p.sessionId !== sessionId) {
        continue
      }
      let mutated = false
      if (p.stateFromTerminalId === termId) {
        delete p.stateFromTerminalId
        delete p.stateFromTerminalBindSeq
        if (p.sessionState !== undefined && p.sessionStateSeq !== undefined) {
          p.state = p.sessionState
          p.stateSeq = p.sessionStateSeq
          if (p.sessionStateAuthorTerminalId !== undefined) {
            p.stateAuthorTerminalId = p.sessionStateAuthorTerminalId
          } else {
            delete p.stateAuthorTerminalId
          }
          if (p.sessionStateExplicitScope !== undefined) {
            p.stateExplicitScope = p.sessionStateExplicitScope
          } else {
            delete p.stateExplicitScope
          }
        } else {
          delete p.state
          delete p.stateSeq
          delete p.stateAuthorTerminalId
          delete p.stateExplicitScope
        }
        mutated = true
      }
      if (p.titleFromTerminalId === termId) {
        delete p.titleFromTerminalId
        delete p.titleFromTerminalBindSeq
        if (p.sessionTitle !== undefined && p.sessionTitleSeq !== undefined) {
          p.title = p.sessionTitle
          p.titleSeq = p.sessionTitleSeq
          if (p.sessionTitleAuthorTerminalId !== undefined) {
            p.titleAuthorTerminalId = p.sessionTitleAuthorTerminalId
          } else {
            delete p.titleAuthorTerminalId
          }
          if (p.sessionTitleExplicitScope !== undefined) {
            p.titleExplicitScope = p.sessionTitleExplicitScope
          } else {
            delete p.titleExplicitScope
          }
        } else {
          delete p.title
          delete p.titleSeq
          delete p.titleAuthorTerminalId
          delete p.titleExplicitScope
        }
        mutated = true
      }
      if (mutated) {
        clearedAny = true
        removeFromSetMap(terminalOnlyPatchKeysByTerminalId, termId, pKey)
        pruneStaleRawAuthorTerminal(pKey, p, termId)
        if (p.kind === 'raw') {
          clearedRawAliases.add(p.workspaceId)
          affectedWorkspaces.add(canonicalizeWorkspaceId(p.workspaceId) ?? p.workspaceId)
        } else if (p.kind === 'explicit') {
          affectedWorkspaces.add(p.workspaceId)
        }
        if (workspaceId) {
          affectedWorkspaces.add(workspaceId)
        }
        if (p.state === undefined && p.title === undefined) {
          deleteLiveSessionPatch(pKey)
        } else if (p.stateFromTerminalId === undefined && p.titleFromTerminalId === undefined) {
          removeTerminalOnlyPatchKey(sessionId, pKey)
        }
      }
    }
    return { clearedAny, affectedWorkspaces, clearedRawAliases }
  }

  function revokeRawFieldsAuthoredByTerminal(
    termId: string,
    sessionId: string,
    rawWs: string | undefined
  ): { clearedAny: boolean; canonicalWorkspaceId?: string } {
    if (!rawWs) {
      return { clearedAny: false }
    }
    const pKey = livePatchKey('raw', rawWs, sessionId)
    const p = liveSessionPatches.get(pKey)
    if (!p || p.kind !== 'raw') {
      return { clearedAny: false }
    }
    let mutated = false
    if (p.sessionStateAuthorTerminalId === termId) {
      delete p.sessionState
      delete p.sessionStateSeq
      delete p.sessionStateAuthorTerminalId
      delete p.sessionStateExplicitScope
      mutated = true
    }
    if (p.stateFromTerminalId === termId || p.stateAuthorTerminalId === termId) {
      delete p.stateFromTerminalId
      delete p.stateFromTerminalBindSeq
      if (p.sessionState !== undefined && p.sessionStateSeq !== undefined) {
        p.state = p.sessionState
        p.stateSeq = p.sessionStateSeq
        if (p.sessionStateAuthorTerminalId !== undefined) {
          p.stateAuthorTerminalId = p.sessionStateAuthorTerminalId
        } else {
          delete p.stateAuthorTerminalId
        }
        if (p.sessionStateExplicitScope !== undefined) {
          p.stateExplicitScope = p.sessionStateExplicitScope
        } else {
          delete p.stateExplicitScope
        }
      } else {
        delete p.state
        delete p.stateSeq
        delete p.stateAuthorTerminalId
        delete p.stateExplicitScope
      }
      mutated = true
    }
    if (p.sessionTitleAuthorTerminalId === termId) {
      delete p.sessionTitle
      delete p.sessionTitleSeq
      delete p.sessionTitleAuthorTerminalId
      delete p.sessionTitleExplicitScope
      mutated = true
    }
    if (p.titleFromTerminalId === termId || p.titleAuthorTerminalId === termId) {
      delete p.titleFromTerminalId
      delete p.titleFromTerminalBindSeq
      if (p.sessionTitle !== undefined && p.sessionTitleSeq !== undefined) {
        p.title = p.sessionTitle
        p.titleSeq = p.sessionTitleSeq
        if (p.sessionTitleAuthorTerminalId !== undefined) {
          p.titleAuthorTerminalId = p.sessionTitleAuthorTerminalId
        } else {
          delete p.titleAuthorTerminalId
        }
        if (p.sessionTitleExplicitScope !== undefined) {
          p.titleExplicitScope = p.sessionTitleExplicitScope
        } else {
          delete p.titleExplicitScope
        }
      } else {
        delete p.title
        delete p.titleSeq
        delete p.titleAuthorTerminalId
        delete p.titleExplicitScope
      }
      mutated = true
    }
    if (!mutated) {
      removeFromSetMap(rawAuthorPatchKeysByTerminalId, termId, pKey)
      return { clearedAny: false }
    }
    removeFromSetMap(terminalOnlyPatchKeysByTerminalId, termId, pKey)
    removeFromSetMap(rawAuthorPatchKeysByTerminalId, termId, pKey)
    const canonicalWs = canonicalizeWorkspaceId(rawWs) ?? rawWs
    if (p.state === undefined && p.title === undefined) {
      deleteLiveSessionPatch(pKey)
    } else if (p.stateFromTerminalId === undefined && p.titleFromTerminalId === undefined) {
      removeTerminalOnlyPatchKey(sessionId, pKey)
    }
    return { clearedAny: true, canonicalWorkspaceId: canonicalWs }
  }

  function revokeContradictedRawFieldsForTerminal(
    termId: string,
    explicitWorkspaceId: string
  ): Map<string, Set<string>> {
    const affectedBySession = new Map<string, Set<string>>()
    const pKeys = rawAuthorPatchKeysByTerminalId.get(termId)
    if (!pKeys || pKeys.size === 0) {
      return affectedBySession
    }
    for (const pKey of Array.from(pKeys)) {
      const p = liveSessionPatches.get(pKey)
      if (!p || p.kind !== 'raw') {
        removeFromSetMap(rawAuthorPatchKeysByTerminalId, termId, pKey)
        continue
      }
      const isKnownExact = knownLocalWorkspaceIds.has(p.workspaceId)
      const canonicalWs = isKnownExact
        ? p.workspaceId
        : (canonicalizeWorkspaceId(p.workspaceId) ?? p.workspaceId)
      const isConsistent = isKnownExact
        ? explicitWorkspaceId === p.workspaceId
        : canonicalWs !== p.workspaceId
          ? explicitWorkspaceId === canonicalWs
          : explicitWorkspaceId !== p.workspaceId &&
            matchesWorkspaceIdOrDelimited(explicitWorkspaceId, p.workspaceId, undefined)
      if (isConsistent) {
        if (!isKnownExact && canonicalWs === p.workspaceId) {
          let scopeConflict = false
          if (p.stateAuthorTerminalId === termId) {
            if (p.stateExplicitScope !== undefined && p.stateExplicitScope !== explicitWorkspaceId) {
              scopeConflict = true
            } else {
              p.stateExplicitScope = explicitWorkspaceId
            }
          }
          if (p.sessionStateAuthorTerminalId === termId) {
            if (
              p.sessionStateExplicitScope !== undefined &&
              p.sessionStateExplicitScope !== explicitWorkspaceId
            ) {
              scopeConflict = true
            } else {
              p.sessionStateExplicitScope = explicitWorkspaceId
            }
          }
          if (p.titleAuthorTerminalId === termId) {
            if (p.titleExplicitScope !== undefined && p.titleExplicitScope !== explicitWorkspaceId) {
              scopeConflict = true
            } else {
              p.titleExplicitScope = explicitWorkspaceId
            }
          }
          if (p.sessionTitleAuthorTerminalId === termId) {
            if (
              p.sessionTitleExplicitScope !== undefined &&
              p.sessionTitleExplicitScope !== explicitWorkspaceId
            ) {
              scopeConflict = true
            } else {
              p.sessionTitleExplicitScope = explicitWorkspaceId
            }
          }
          if (!scopeConflict) {
            continue
          }
        } else {
          continue
        }
      }
      const cleared = revokeRawFieldsAuthoredByTerminal(termId, p.sessionId, p.workspaceId)
      if (cleared.clearedAny) {
        const wsToRecompute = cleared.canonicalWorkspaceId ?? canonicalWs
        let wsSet = affectedBySession.get(p.sessionId)
        if (!wsSet) {
          wsSet = new Set<string>()
          affectedBySession.set(p.sessionId, wsSet)
        }
        wsSet.add(wsToRecompute)
      }
    }
    return affectedBySession
  }

  function reconcileLiveTerminalAliases(
    knownIds: ReadonlySet<string> = knownLocalWorkspaceIds,
    aliasMap: ReadonlyMap<string, string | null> = delimitedWorkspaceAliases,
    overrideUnscopedSessionIds?: ReadonlySet<string>
  ): Set<string> {
    const cleanedSessions = new Set<string>()
    if (liveTerminalSessions.size === 0) {
      return cleanedSessions
    }
    const unscopedSessionIds =
      overrideUnscopedSessionIds ??
      collectAmbiguitySets(pins, focusedCandidates, candidates).unscopedSessionIds
    const entriesByCanonicalSession = new Map<
      string,
      { termId: string; entry: LiveTerminalSessionEntry }[]
    >()
    const restoredCandidates: DisplacedTerminalRecord[] = []
    for (const [termId, entry] of Array.from(liveTerminalSessions.entries())) {
      if (
        (entry.workspaceId === '' || entry.unscopedBind) &&
        isUnscopedSessionAmbiguous(entry.sessionId, unscopedSessionIds)
      ) {
        liveTerminalSessions.delete(termId)
        cleanupEvictedTerminal(termId, entry)
        if (
          revokeTerminalOnlyPatchesFromTerminal(
            termId,
            entry.sessionId,
            entry.workspaceId,
            entry.rawAlias
          ).clearedAny
        ) {
          cleanedSessions.add(entry.sessionId)
        }
        if (entry.displacedScoped) {
          restoredCandidates.push(...entry.displacedScoped)
        }
        continue
      }
      const termExplicitScope = !entry.explicitListId
        ? (entry.explicitScope ?? explicitTerminalScopeById.get(termId)?.workspaceId)
        : undefined
      if (entry.rawAlias !== undefined) {
        const stillUnique =
          !knownIds.has(entry.rawAlias) &&
          !isRawAliasAmbiguousAgainstKnownOrExplicit(
            entry.rawAlias,
            entry.sessionId,
            knownIds,
            aliasMap
          ) &&
          !isRawVariantOverflowed(entry.workspaceId, entry.sessionId) &&
          (termExplicitScope === undefined || termExplicitScope === entry.workspaceId) &&
          canonicalizeWorkspaceIdWithIndex(entry.rawAlias, knownIds, aliasMap) === entry.workspaceId
        if (!stillUnique) {
          if (termExplicitScope !== undefined && termExplicitScope !== entry.workspaceId) {
            explicitTerminalScopeById.set(termId, { workspaceId: termExplicitScope }, false)
          }
          liveTerminalSessions.delete(termId)
          cleanupEvictedTerminal(termId, entry)
          if (
            revokeTerminalOnlyPatchesFromTerminal(
              termId,
              entry.sessionId,
              entry.workspaceId,
              entry.rawAlias
            ).clearedAny
          ) {
            cleanedSessions.add(entry.sessionId)
          }
          if (entry.displacedScoped) {
            restoredCandidates.push(...entry.displacedScoped)
          }
          continue
        }
      }
      if (
        !entry.explicitListId &&
        entry.workspaceId !== '' &&
        knownIds.has(entry.workspaceId) &&
        termExplicitScope !== undefined &&
        termExplicitScope !== entry.workspaceId
      ) {
        explicitTerminalScopeById.set(termId, { workspaceId: termExplicitScope }, false)
        liveTerminalSessions.delete(termId)
        cleanupEvictedTerminal(termId, entry)
        if (
          revokeTerminalOnlyPatchesFromTerminal(
            termId,
            entry.sessionId,
            entry.workspaceId,
            entry.rawAlias
          ).clearedAny
        ) {
          cleanedSessions.add(entry.sessionId)
        }
        if (entry.displacedScoped) {
          restoredCandidates.push(...entry.displacedScoped)
        }
        continue
      }
      if (!entry.explicitListId && entry.workspaceId !== '' && !knownIds.has(entry.workspaceId)) {
        if (
          isRawAliasAmbiguousAgainstKnownOrExplicit(
            entry.workspaceId,
            entry.sessionId,
            knownIds,
            aliasMap
          )
        ) {
          liveTerminalSessions.delete(termId)
          cleanupEvictedTerminal(termId, entry)
          if (
            revokeTerminalOnlyPatchesFromTerminal(
              termId,
              entry.sessionId,
              entry.workspaceId,
              entry.rawAlias
            ).clearedAny
          ) {
            cleanedSessions.add(entry.sessionId)
          }
          if (entry.displacedScoped) {
            restoredCandidates.push(...entry.displacedScoped)
          }
          continue
        }
        const canonical = canonicalizeWorkspaceIdWithIndex(entry.workspaceId, knownIds, aliasMap)
        if (canonical && canonical !== entry.workspaceId) {
          if (
            (termExplicitScope !== undefined && termExplicitScope !== canonical) ||
            isRawVariantOverflowed(canonical, entry.sessionId)
          ) {
            if (termExplicitScope !== undefined && termExplicitScope !== canonical) {
              explicitTerminalScopeById.set(termId, { workspaceId: termExplicitScope }, false)
            }
            liveTerminalSessions.delete(termId)
            cleanupEvictedTerminal(termId, entry)
            if (
              revokeTerminalOnlyPatchesFromTerminal(
                termId,
                entry.sessionId,
                entry.workspaceId,
                entry.rawAlias
              ).clearedAny
            ) {
              cleanedSessions.add(entry.sessionId)
            }
            if (entry.displacedScoped) {
              restoredCandidates.push(...entry.displacedScoped)
            }
            continue
          }
          const oldReverseKey = sessionPatchKey(entry.workspaceId, entry.sessionId)
          if (liveSessionTerminals.get(oldReverseKey) === termId) {
            liveSessionTerminals.delete(oldReverseKey)
          }
          entry.rawAlias = entry.rawAlias ?? entry.workspaceId
          entry.workspaceId = canonical
          liveSessionTerminals.set(sessionPatchKey(canonical, entry.sessionId), termId)
          addToSetMap(
            rawTerminalsByRawAliasKey,
            sessionPatchKey(entry.rawAlias, entry.sessionId),
            termId
          )
        }
      }
      if (entry.workspaceId !== '' && knownIds.has(entry.workspaceId)) {
        const rawBucket = unscopedOrRawTerminalsBySessionId.get(entry.sessionId)
        if (rawBucket) {
          rawBucket.delete(termId)
          if (rawBucket.size === 0) {
            unscopedOrRawTerminalsBySessionId.delete(entry.sessionId)
          }
        }
      }
      const sKey = sessionPatchKey(entry.workspaceId, entry.sessionId)
      let group = entriesByCanonicalSession.get(sKey)
      if (!group) {
        group = []
        entriesByCanonicalSession.set(sKey, group)
      }
      group.push({ termId, entry })
    }
    for (const displaced of restoredCandidates) {
      const restored = restoreDisplacedTerminalBinding(displaced, knownIds, aliasMap)
      if (!restored) {
        continue
      }
      const sKey = sessionPatchKey(restored.workspaceId, restored.sessionId)
      let group = entriesByCanonicalSession.get(sKey)
      if (!group) {
        group = []
        entriesByCanonicalSession.set(sKey, group)
      }
      group.push({ termId: displaced.terminalId, entry: restored })
    }
    const isProvisionalTerminalEntry = (entry: LiveTerminalSessionEntry): boolean =>
      entry.unscopedBind === true ||
      (!entry.explicitListId && (entry.displacedScoped?.length ?? 0) > 0)
    const winnerByCanonicalScope = new Map<
      string,
      { termId: string; seq: number; entry: LiveTerminalSessionEntry }
    >()
    for (const [sKey, group] of entriesByCanonicalSession.entries()) {
      let winner = group[0]!
      if (group.length > 1) {
        for (const candidate of group) {
          if (candidate.entry.seq > winner.entry.seq) {
            winner = candidate
          }
        }
        for (const item of group) {
          if (item.termId !== winner.termId) {
            liveTerminalSessions.delete(item.termId)
            cleanupEvictedTerminal(item.termId, item.entry)
          }
        }
        liveSessionTerminals.set(sKey, winner.termId)
      }
      winnerByCanonicalScope.set(sKey, {
        termId: winner.termId,
        seq: winner.entry.seq,
        entry: winner.entry
      })
    }
    if (terminalOnlyPatchKeysBySessionId.size > 0 && winnerByCanonicalScope.size > 0) {
      for (const [sid, tPatchKeys] of Array.from(terminalOnlyPatchKeysBySessionId.entries())) {
        for (const pKey of Array.from(tPatchKeys)) {
          const p = liveSessionPatches.get(pKey)
          if (!p) {
            removeTerminalOnlyPatchKey(sid, pKey)
            continue
          }
          let canonicalWs: string
          if (p.kind === 'explicit') {
            canonicalWs = p.workspaceId
          } else if (p.kind === 'unscoped') {
            canonicalWs = ''
          } else if (knownIds.has(p.workspaceId)) {
            canonicalWs = p.workspaceId
          } else if (
            isRawAliasAmbiguousAgainstKnownOrExplicit(p.workspaceId, sid, knownIds, aliasMap)
          ) {
            continue
          } else {
            canonicalWs =
              canonicalizeWorkspaceIdWithIndex(p.workspaceId, knownIds, aliasMap) ?? p.workspaceId
          }
          const winner = winnerByCanonicalScope.get(sessionPatchKey(canonicalWs, sid))
          if (!winner || isProvisionalTerminalEntry(winner.entry)) {
            continue
          }
          if (
            p.kind === 'explicit' &&
            !winner.entry.explicitListId &&
            winner.entry.rawAlias !== undefined
          ) {
            continue
          }
          let mutated = false
          const clearedTermIds: string[] = []
          if (
            p.stateFromTerminalId !== undefined &&
            p.stateFromTerminalId !== winner.termId &&
            (p.stateFromTerminalBindSeq ?? 0) < winner.seq
          ) {
            clearedTermIds.push(p.stateFromTerminalId)
            delete p.stateFromTerminalId
            delete p.stateFromTerminalBindSeq
            if (p.sessionState !== undefined && p.sessionStateSeq !== undefined) {
              p.state = p.sessionState
              p.stateSeq = p.sessionStateSeq
              if (p.sessionStateAuthorTerminalId !== undefined) {
                p.stateAuthorTerminalId = p.sessionStateAuthorTerminalId
              } else {
                delete p.stateAuthorTerminalId
              }
              if (p.sessionStateExplicitScope !== undefined) {
                p.stateExplicitScope = p.sessionStateExplicitScope
              } else {
                delete p.stateExplicitScope
              }
            } else {
              delete p.state
              delete p.stateSeq
              delete p.stateAuthorTerminalId
              delete p.stateExplicitScope
            }
            mutated = true
          }
          if (
            p.titleFromTerminalId !== undefined &&
            p.titleFromTerminalId !== winner.termId &&
            (p.titleFromTerminalBindSeq ?? 0) < winner.seq
          ) {
            clearedTermIds.push(p.titleFromTerminalId)
            delete p.titleFromTerminalId
            delete p.titleFromTerminalBindSeq
            if (p.sessionTitle !== undefined && p.sessionTitleSeq !== undefined) {
              p.title = p.sessionTitle
              p.titleSeq = p.sessionTitleSeq
              if (p.sessionTitleAuthorTerminalId !== undefined) {
                p.titleAuthorTerminalId = p.sessionTitleAuthorTerminalId
              } else {
                delete p.titleAuthorTerminalId
              }
              if (p.sessionTitleExplicitScope !== undefined) {
                p.titleExplicitScope = p.sessionTitleExplicitScope
              } else {
                delete p.titleExplicitScope
              }
            } else {
              delete p.title
              delete p.titleSeq
              delete p.titleAuthorTerminalId
              delete p.titleExplicitScope
            }
            mutated = true
          }
          if (mutated) {
            cleanedSessions.add(sid)
            for (const oldTermId of clearedTermIds) {
              if (p.stateFromTerminalId !== oldTermId && p.titleFromTerminalId !== oldTermId) {
                removeFromSetMap(terminalOnlyPatchKeysByTerminalId, oldTermId, pKey)
              }
              pruneStaleRawAuthorTerminal(pKey, p, oldTermId)
            }
            if (p.state === undefined && p.title === undefined) {
              deleteLiveSessionPatch(pKey)
            } else if (
              p.stateFromTerminalId === undefined &&
              p.titleFromTerminalId === undefined
            ) {
              removeTerminalOnlyPatchKey(sid, pKey)
            }
          }
        }
      }
    }
    return cleanedSessions
  }

  function isActiveSessionPatchKey(sKey: string): boolean {
    if (activeSessionPatchKeys.has(sKey)) {
      return true
    }
    if (sKey.startsWith('0::')) {
      return activeSessionTargetsById.has(sKey.slice(3))
    }
    return false
  }

  function isUnscopedSessionAmbiguous(
    sessionId: string,
    uiUnscopedSessionIds: ReadonlySet<string>,
    targetWorkspaceId?: string
  ): boolean {
    if (uiUnscopedSessionIds.has(sessionId)) {
      return true
    }
    const activeWs = activeWorkspaceScopeBySession.get(sessionId)
    if (activeWs === null) {
      return true
    }
    const observed = observedExplicitScopeBySession.get(sessionId)
    if (observed === null) {
      return true
    }
    if (observed !== undefined) {
      if (targetWorkspaceId !== undefined && observed !== targetWorkspaceId) {
        return true
      }
      if (activeWs !== undefined && observed !== activeWs) {
        return true
      }
    }
    const unlisted = unlistedExplicitBySessionId.get(sessionId)
    if (unlisted && (unlisted.overflowed || unlisted.ids.size > 0)) {
      if (unlisted.overflowed || unlisted.ids.size > 1) {
        return true
      }
      if (activeWs !== undefined || targetWorkspaceId !== undefined) {
        return true
      }
    }
    return false
  }

  function isRawAliasAmbiguousAgainstKnownOrExplicit(
    rawWsId: string | undefined,
    sessionId: string,
    knownIds: ReadonlySet<string>,
    aliasMap: ReadonlyMap<string, string | null>
  ): boolean {
    if (!rawWsId || knownIds.has(rawWsId)) {
      return false
    }
    if (isAmbiguousRawWorkspaceAlias(rawWsId, knownIds, aliasMap)) {
      return true
    }
    const unlisted = unlistedExplicitBySessionId.get(sessionId)
    if (!unlisted || (!unlisted.overflowed && unlisted.ids.size === 0)) {
      return false
    }
    if (unlisted.overflowed) {
      return true
    }
    if (unlisted.aliases.get(rawWsId) === null) {
      return true
    }
    const explicitMatches = new Set<string>()
    const knownCanonical = canonicalizeWorkspaceIdWithIndex(rawWsId, knownIds, aliasMap)
    const hasKnownCanonical =
      knownCanonical !== undefined && knownCanonical !== rawWsId && knownIds.has(knownCanonical)
    if (hasKnownCanonical) {
      const liveTermId = liveSessionTerminals.get(sessionPatchKey(knownCanonical, sessionId))
      const liveTerm = liveTermId !== undefined ? liveTerminalSessions.get(liveTermId) : undefined
      if (
        liveTerm?.explicitListId ||
        liveSessionPatches.has(livePatchKey('explicit', knownCanonical, sessionId))
      ) {
        explicitMatches.add(knownCanonical)
      }
    }
    const considerUnlisted = (wsId: string): boolean => {
      explicitMatches.add(wsId)
      if (explicitMatches.size > 1) {
        return true
      }
      if (hasKnownCanonical && wsId !== knownCanonical && wsId !== rawWsId) {
        return true
      }
      return false
    }
    if (unlisted.ids.has(rawWsId) && considerUnlisted(rawWsId)) {
      return true
    }
    const aliasHit = unlisted.aliases.get(rawWsId)
    if (typeof aliasHit === 'string' && considerUnlisted(aliasHit)) {
      return true
    }
    for (let i = 0; i < rawWsId.length; i += 1) {
      if (rawWsId[i] !== ':') {
        continue
      }
      const suffix = rawWsId.slice(i + 1)
      if (suffix && unlisted.ids.has(suffix) && considerUnlisted(suffix)) {
        return true
      }
      if (rawWsId[i + 1] === ':') {
        const prefix = rawWsId.slice(0, i)
        if (prefix && unlisted.ids.has(prefix) && considerUnlisted(prefix)) {
          return true
        }
      }
    }
    return false
  }

  function isAmbiguousRawWorkspaceAlias(
    rawWsId: string | undefined,
    knownIds: ReadonlySet<string>,
    aliasMap: ReadonlyMap<string, string | null>
  ): boolean {
    if (!rawWsId || knownIds.has(rawWsId)) {
      return false
    }
    const aliasHit = aliasMap.get(rawWsId)
    if (aliasHit === null) {
      return true
    }
    let firstMatch: string | undefined = aliasHit
    for (let i = 0; i < rawWsId.length; i += 1) {
      if (rawWsId[i] !== ':') {
        continue
      }
      const suffix = rawWsId.slice(i + 1)
      if (suffix && knownIds.has(suffix)) {
        if (firstMatch !== undefined && firstMatch !== suffix) {
          return true
        }
        firstMatch = suffix
      }
      if (rawWsId[i + 1] === ':') {
        const prefix = rawWsId.slice(0, i)
        if (prefix && knownIds.has(prefix)) {
          if (firstMatch !== undefined && firstMatch !== prefix) {
            return true
          }
          firstMatch = prefix
        }
      }
    }
    return false
  }

  function canonicalizeWorkspaceIdWithIndex(
    rawWsId: string | undefined,
    knownIds: ReadonlySet<string>,
    aliasMap: ReadonlyMap<string, string | null>
  ): string | undefined {
    if (!rawWsId) {
      return undefined
    }
    if (knownIds.has(rawWsId)) {
      return rawWsId
    }
    const aliasHit = aliasMap.get(rawWsId)
    if (aliasHit === null) {
      return rawWsId
    }
    let uniqueMatch: string | undefined = aliasHit
    for (let i = 0; i < rawWsId.length; i += 1) {
      if (rawWsId[i] !== ':') {
        continue
      }
      const suffix = rawWsId.slice(i + 1)
      if (suffix && knownIds.has(suffix)) {
        if (uniqueMatch !== undefined && uniqueMatch !== suffix) {
          return rawWsId
        }
        uniqueMatch = suffix
      }
      if (rawWsId[i + 1] === ':') {
        const prefix = rawWsId.slice(0, i)
        if (prefix && knownIds.has(prefix)) {
          if (uniqueMatch !== undefined && uniqueMatch !== prefix) {
            return rawWsId
          }
          uniqueMatch = prefix
        }
      }
    }
    return uniqueMatch ?? rawWsId
  }

  function canonicalizeWorkspaceId(rawWsId: string | undefined): string | undefined {
    return canonicalizeWorkspaceIdWithIndex(rawWsId, knownLocalWorkspaceIds, delimitedWorkspaceAliases)
  }

  function restoreDisplacedTerminalBinding(
    displaced: DisplacedTerminalRecord,
    knownIds: ReadonlySet<string> = knownLocalWorkspaceIds,
    aliasMap: ReadonlyMap<string, string | null> = delimitedWorkspaceAliases
  ): LiveTerminalSessionEntry | null {
    if (liveTerminalSessions.has(displaced.terminalId)) {
      return null
    }
    const restored = displaced.entry
    const restoredExplicitScope = !restored.explicitListId
      ? (restored.explicitScope ?? explicitTerminalScopeById.get(displaced.terminalId)?.workspaceId)
      : undefined
    if (restored.rawAlias !== undefined) {
      const stillUnique =
        !knownIds.has(restored.rawAlias) &&
        !isAmbiguousRawWorkspaceAlias(restored.rawAlias, knownIds, aliasMap) &&
        !isRawVariantOverflowed(restored.workspaceId, restored.sessionId) &&
        (restoredExplicitScope === undefined || restoredExplicitScope === restored.workspaceId) &&
        canonicalizeWorkspaceIdWithIndex(restored.rawAlias, knownIds, aliasMap) ===
          restored.workspaceId
      if (!stillUnique) {
        return null
      }
    }
    if (
      !restored.explicitListId &&
      restored.workspaceId !== '' &&
      knownIds.has(restored.workspaceId) &&
      restoredExplicitScope !== undefined &&
      restoredExplicitScope !== restored.workspaceId
    ) {
      return null
    }
    if (!restored.explicitListId && restored.workspaceId !== '' && !knownIds.has(restored.workspaceId)) {
      if (isAmbiguousRawWorkspaceAlias(restored.workspaceId, knownIds, aliasMap)) {
        return null
      }
      const canonical = canonicalizeWorkspaceIdWithIndex(restored.workspaceId, knownIds, aliasMap)
      if (canonical && canonical !== restored.workspaceId) {
        if (
          (restoredExplicitScope !== undefined && restoredExplicitScope !== canonical) ||
          isRawVariantOverflowed(canonical, restored.sessionId)
        ) {
          return null
        }
        restored.rawAlias = restored.rawAlias ?? restored.workspaceId
        restored.workspaceId = canonical
      }
    }
    const sKey = sessionPatchKey(restored.workspaceId, restored.sessionId)
    const existingForScope = liveSessionTerminals.get(sKey)
    if (existingForScope !== undefined) {
      const existingEntry = liveTerminalSessions.get(existingForScope)
      if (existingEntry && existingEntry.seq > restored.seq) {
        return null
      }
    }
    liveTerminalSessions.set(displaced.terminalId, restored, isActiveSessionPatchKey(sKey))
    liveSessionTerminals.set(sKey, displaced.terminalId)
    let bySession = liveTerminalsBySessionId.get(restored.sessionId)
    if (!bySession) {
      bySession = new Set<string>()
      liveTerminalsBySessionId.set(restored.sessionId, bySession)
    }
    bySession.add(displaced.terminalId)
    if (restored.workspaceId === '' || !knownIds.has(restored.workspaceId)) {
      let rawBucket = unscopedOrRawTerminalsBySessionId.get(restored.sessionId)
      if (!rawBucket) {
        rawBucket = new Set<string>()
        unscopedOrRawTerminalsBySessionId.set(restored.sessionId, rawBucket)
      }
      rawBucket.add(displaced.terminalId)
    }
    if (restored.rawAlias !== undefined) {
      addToSetMap(
        rawTerminalsByRawAliasKey,
        sessionPatchKey(restored.rawAlias, restored.sessionId),
        displaced.terminalId
      )
    }
    return restored
  }

  function bindLiveTerminalSession(
    terminalId: string,
    workspaceId: string,
    sessionId: string,
    explicitListId: boolean,
    rawAlias?: string,
    matchedTargetWorkspaceId?: string,
    knownPrevOnTerminal?: LiveTerminalSessionEntry
  ): LiveTerminalSessionEntry | undefined {
    // Any live reuse of terminalId invalidates prior provisional displaced records pointing at it (O(1)).
    invalidateDisplacedTerminal(terminalId)

    const prevOnTerminal =
      knownPrevOnTerminal !== undefined
        ? knownPrevOnTerminal
        : liveTerminalSessions.get(terminalId)
    // Never downgrade an existing scoped binding on the same terminal/session to an unscoped binding.
    if (
      workspaceId === '' &&
      prevOnTerminal &&
      prevOnTerminal.sessionId === sessionId &&
      prevOnTerminal.workspaceId !== ''
    ) {
      prevOnTerminal.seq = ++liveTerminalBindSeq
      return prevOnTerminal
    }
    // Never downgrade an existing explicit binding on the same terminal/session to a weaker raw/alias binding.
    if (
      !explicitListId &&
      workspaceId !== '' &&
      prevOnTerminal &&
      prevOnTerminal.explicitListId &&
      !prevOnTerminal.unscopedBind &&
      prevOnTerminal.sessionId === sessionId &&
      (prevOnTerminal.workspaceId === workspaceId ||
        matchesWorkspaceIdOrDelimited(prevOnTerminal.workspaceId, rawAlias ?? workspaceId, undefined))
    ) {
      prevOnTerminal.seq = ++liveTerminalBindSeq
      return prevOnTerminal
    }
    // O(1) fast path for an unchanged scoped re-bind on the same terminal (preserves any displacedScoped).
    if (
      workspaceId !== '' &&
      prevOnTerminal &&
      !prevOnTerminal.unscopedBind &&
      prevOnTerminal.sessionId === sessionId &&
      prevOnTerminal.workspaceId === workspaceId &&
      prevOnTerminal.explicitListId === explicitListId &&
      prevOnTerminal.rawAlias === rawAlias
    ) {
      if (explicitListId) {
        delete prevOnTerminal.nullFallbackQuarantined
        quarantinedTerminalScopeById.delete(terminalId)
      }
      prevOnTerminal.seq = ++liveTerminalBindSeq
      return prevOnTerminal
    }

    const existingTermIds = liveTerminalsBySessionId.get(sessionId)
    let bindWorkspaceId = workspaceId
    let bindExplicitListId = explicitListId
    let bindRawAlias = rawAlias
    let bindUnscoped = false
    const bindDisplacedScoped: DisplacedTerminalRecord[] = []
    const restoreOnConflict: DisplacedTerminalRecord[] = []
    const addDisplaced = (rec: DisplacedTerminalRecord): void => {
      if (
        rec.terminalId !== terminalId &&
        !bindDisplacedScoped.some((existing) => existing.terminalId === rec.terminalId)
      ) {
        bindDisplacedScoped.push(rec)
      }
    }

    if (prevOnTerminal?.displacedScoped && prevOnTerminal.displacedScoped.length > 0) {
      const prevCanonical = prevOnTerminal.explicitListId
        ? prevOnTerminal.workspaceId
        : (canonicalizeWorkspaceId(prevOnTerminal.workspaceId) ?? prevOnTerminal.workspaceId)
      const nextCanonical = explicitListId
        ? workspaceId
        : (canonicalizeWorkspaceId(workspaceId) ?? workspaceId)
      if (prevOnTerminal.unscopedBind) {
        const confirmsSameBinding =
          workspaceId !== '' &&
          prevOnTerminal.sessionId === sessionId &&
          prevCanonical === nextCanonical
        if (!confirmsSameBinding) {
          restoreOnConflict.push(...prevOnTerminal.displacedScoped)
        }
      } else if (
        workspaceId !== '' &&
        explicitListId &&
        prevOnTerminal.sessionId === sessionId &&
        (prevCanonical === nextCanonical ||
          matchesWorkspaceIdOrDelimited(workspaceId, prevOnTerminal.workspaceId, undefined))
      ) {
        for (const rec of prevOnTerminal.displacedScoped) {
          if (rec.entry.workspaceId !== workspaceId) {
            restoreOnConflict.push(rec)
          }
        }
      } else if (
        workspaceId !== '' &&
        !explicitListId &&
        prevOnTerminal.sessionId === sessionId &&
        (prevCanonical === nextCanonical ||
          matchesWorkspaceIdOrDelimited(prevOnTerminal.workspaceId, workspaceId, undefined))
      ) {
        for (const rec of prevOnTerminal.displacedScoped) {
          addDisplaced(rec)
        }
      } else {
        restoreOnConflict.push(...prevOnTerminal.displacedScoped)
      }
    }

    if (workspaceId === '') {
      bindUnscoped = true
      const distinctScopedWorkspaces = new Set<string>()
      let soleScopedTermId: string | undefined
      let soleScopedEntry: LiveTerminalSessionEntry | undefined
      let soleScopedCanonical: string | undefined
      if (existingTermIds) {
        for (const oldTermId of existingTermIds) {
          const entry = liveTerminalSessions.get(oldTermId)
          if (!entry || entry.workspaceId === '') {
            continue
          }
          const canonical = entry.explicitListId
            ? entry.workspaceId
            : (canonicalizeWorkspaceId(entry.workspaceId) ?? entry.workspaceId)
          distinctScopedWorkspaces.add(canonical)
          if (distinctScopedWorkspaces.size > 1) {
            // Session is already bound across multiple distinct workspaces: ignore unscoped move (O(1)).
            return prevOnTerminal
          }
          soleScopedTermId = oldTermId
          soleScopedEntry = entry
          soleScopedCanonical = canonical
        }
      }
      if (
        soleScopedEntry !== undefined &&
        soleScopedTermId !== undefined &&
        (matchedTargetWorkspaceId === undefined || soleScopedCanonical === matchedTargetWorkspaceId)
      ) {
        // Unambiguous provisional move of a uniquely scoped session: invalidate stale terminals,
        // preserve scoped identity, and retain displaced non-provisional bindings for rollback.
        if (soleScopedEntry.displacedScoped && soleScopedEntry.displacedScoped.length > 0) {
          for (const rec of soleScopedEntry.displacedScoped) {
            addDisplaced(rec)
          }
        } else if (!soleScopedEntry.unscopedBind && soleScopedTermId !== terminalId) {
          addDisplaced({ terminalId: soleScopedTermId, entry: soleScopedEntry })
        }
        if (existingTermIds) {
          for (const oldTermId of Array.from(existingTermIds)) {
            const entry = liveTerminalSessions.get(oldTermId)
            if (entry) {
              liveTerminalSessions.delete(oldTermId)
              cleanupEvictedTerminal(oldTermId, entry)
            } else {
              existingTermIds.delete(oldTermId)
            }
          }
        }
        bindWorkspaceId = soleScopedEntry.workspaceId
        bindExplicitListId = soleScopedEntry.explicitListId
        bindRawAlias = soleScopedEntry.rawAlias
      } else {
        const unscopedTerm = liveSessionTerminals.get(sessionPatchKey('', sessionId))
        if (unscopedTerm !== undefined) {
          const entry = liveTerminalSessions.get(unscopedTerm)
          if (entry && entry.workspaceId === '') {
            liveTerminalSessions.delete(unscopedTerm)
            cleanupEvictedTerminal(unscopedTerm, entry)
          }
        }
      }
    } else {
      // O(1) scoped invalidation via reverse map + small unscoped/unresolved-raw bucket (never scans all same-ID workspaces).
      const nextCanonical = explicitListId
        ? workspaceId
        : (canonicalizeWorkspaceId(workspaceId) ?? workspaceId)
      const candidatesToCheck = new Set<string>()
      const exactTerm = liveSessionTerminals.get(sessionPatchKey(workspaceId, sessionId))
      if (exactTerm !== undefined) {
        candidatesToCheck.add(exactTerm)
      }
      if (nextCanonical !== workspaceId) {
        const canonicalTerm = liveSessionTerminals.get(sessionPatchKey(nextCanonical, sessionId))
        if (canonicalTerm !== undefined) {
          candidatesToCheck.add(canonicalTerm)
        }
      }
      const unscopedTerm = liveSessionTerminals.get(sessionPatchKey('', sessionId))
      if (unscopedTerm !== undefined) {
        candidatesToCheck.add(unscopedTerm)
      }
      const rawOrUnscoped = unscopedOrRawTerminalsBySessionId.get(sessionId)
      if (rawOrUnscoped) {
        for (const oldTermId of rawOrUnscoped) {
          candidatesToCheck.add(oldTermId)
        }
      }
      if (explicitListId && rawTerminalsByRawAliasKey.size > 0) {
        const addAliasMatches = (alias: string): void => {
          const bucket = rawTerminalsByRawAliasKey.get(sessionPatchKey(alias, sessionId))
          if (bucket) {
            for (const tid of bucket) {
              candidatesToCheck.add(tid)
            }
          }
        }
        addAliasMatches(workspaceId)
        for (let i = 0; i < workspaceId.length; i += 1) {
          if (workspaceId[i] !== ':') {
            continue
          }
          const suffix = workspaceId.slice(i + 1)
          if (suffix) {
            addAliasMatches(suffix)
          }
          if (workspaceId[i + 1] === ':') {
            const prefix = workspaceId.slice(0, i)
            if (prefix) {
              addAliasMatches(prefix)
            }
          }
        }
      }
      // If a raw alias already matches >1 distinct known/explicit workspaces, it is provably ambiguous: do not bind or evict explicit bindings.
      if (
        !explicitListId &&
        isRawAliasAmbiguousAgainstKnownOrExplicit(
          rawAlias ?? workspaceId,
          sessionId,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      ) {
        return prevOnTerminal
      }
      for (const oldTermId of candidatesToCheck) {
        const entry = liveTerminalSessions.get(oldTermId)
        if (!entry) {
          continue
        }
        let sameWorkspace = entry.workspaceId === workspaceId
        let matchedByPreDiscoveryAlias = false
        if (!sameWorkspace && (!explicitListId || !entry.explicitListId)) {
          if (entry.workspaceId === '') {
            sameWorkspace = true
          } else if (
            explicitListId &&
            !entry.explicitListId &&
            entry.rawAlias !== undefined &&
            matchesWorkspaceIdOrDelimited(workspaceId, entry.rawAlias, undefined)
          ) {
            sameWorkspace = true
          } else {
            const entryCanonical = entry.explicitListId
              ? entry.workspaceId
              : (canonicalizeWorkspaceId(entry.workspaceId) ?? entry.workspaceId)
            if (entryCanonical === nextCanonical) {
              sameWorkspace = true
            } else if (
              !knownLocalWorkspaceIds.has(entryCanonical) &&
              !knownLocalWorkspaceIds.has(nextCanonical) &&
              matchesWorkspaceIdOrDelimited(entry.workspaceId, workspaceId, undefined)
            ) {
              sameWorkspace = true
              matchedByPreDiscoveryAlias = true
            }
          }
        }
        if (sameWorkspace) {
          if (entry.displacedScoped && entry.displacedScoped.length > 0) {
            if (explicitListId) {
              for (const rec of entry.displacedScoped) {
                if (rec.entry.workspaceId !== workspaceId) {
                  restoreOnConflict.push(rec)
                }
              }
            } else {
              for (const rec of entry.displacedScoped) {
                addDisplaced(rec)
              }
            }
          } else if (
            (matchedByPreDiscoveryAlias || rawAlias !== undefined) &&
            !explicitListId &&
            entry.explicitListId &&
            !entry.unscopedBind &&
            oldTermId !== terminalId
          ) {
            addDisplaced({ terminalId: oldTermId, entry })
          }
          liveTerminalSessions.delete(oldTermId)
          cleanupEvictedTerminal(oldTermId, entry)
        }
      }
    }
    if (prevOnTerminal) {
      liveTerminalSessions.delete(terminalId)
      cleanupEvictedTerminal(terminalId, prevOnTerminal)
    }
    const bindExplicitScope = !bindExplicitListId
      ? (explicitTerminalScopeById.get(terminalId)?.workspaceId ?? prevOnTerminal?.explicitScope)
      : undefined
    const entry: LiveTerminalSessionEntry = {
      workspaceId: bindWorkspaceId,
      sessionId,
      explicitListId: bindExplicitListId,
      ...(bindRawAlias !== undefined ? { rawAlias: bindRawAlias } : {}),
      ...(bindExplicitScope !== undefined ? { explicitScope: bindExplicitScope } : {}),
      ...(bindUnscoped ? { unscopedBind: true } : {}),
      ...(bindDisplacedScoped.length > 0 ? { displacedScoped: bindDisplacedScoped } : {}),
      seq: ++liveTerminalBindSeq
    }
    const reverseKey = sessionPatchKey(bindWorkspaceId, sessionId)
    liveTerminalSessions.set(terminalId, entry, isActiveSessionPatchKey(reverseKey))
    liveSessionTerminals.set(reverseKey, terminalId)
    let bySession = liveTerminalsBySessionId.get(sessionId)
    if (!bySession) {
      bySession = new Set<string>()
      liveTerminalsBySessionId.set(sessionId, bySession)
    }
    bySession.add(terminalId)
    if (bindWorkspaceId === '' || !knownLocalWorkspaceIds.has(bindWorkspaceId)) {
      let rawBucket = unscopedOrRawTerminalsBySessionId.get(sessionId)
      if (!rawBucket) {
        rawBucket = new Set<string>()
        unscopedOrRawTerminalsBySessionId.set(sessionId, rawBucket)
      }
      rawBucket.add(terminalId)
    }
    if (bindRawAlias !== undefined) {
      addToSetMap(
        rawTerminalsByRawAliasKey,
        sessionPatchKey(bindRawAlias, sessionId),
        terminalId
      )
    }
    if (bindExplicitListId && bindWorkspaceId !== '') {
      recordUnlistedExplicitWorkspace(sessionId, bindWorkspaceId)
      recordObservedExplicitScope(sessionId, bindWorkspaceId)
    }
    for (const rec of bindDisplacedScoped) {
      linkDisplacedTerminal(terminalId, rec.terminalId)
    }
    for (const rec of restoreOnConflict) {
      restoreDisplacedTerminalBinding(rec)
    }
    return entry
  }

  function unbindLiveTerminal(terminalId: string): void {
    const existing = liveTerminalSessions.get(terminalId)
    if (existing) {
      liveTerminalSessions.delete(terminalId)
      cleanupEvictedTerminal(terminalId, existing)
    }
    explicitTerminalScopeById.delete(terminalId)
    invalidateDisplacedTerminal(terminalId)
  }

  function hasManualTerminalTitle(
    workspaceId: string,
    terminalId: string | undefined,
    agent?: string,
    currentLabel?: string,
    rawWorkspaceId?: string
  ): boolean {
    if (knownWorkspaceTerminals.size === 0) {
      return false
    }
    const checkIndex = (wsIndex: WorkspaceTerminalIndex): boolean => {
      if (terminalId !== undefined) {
        const termTitle = wsIndex.titlesById.get(terminalId)
        if (sanitizeLiveAgentTitle(termTitle, agent) !== undefined) {
          return true
        }
      }
      if (
        currentLabel !== undefined &&
        wsIndex.sanitizedTitles.has(currentLabel) &&
        sanitizeLiveAgentTitle(currentLabel, agent) !== undefined
      ) {
        return true
      }
      return false
    }
    const direct = knownWorkspaceTerminals.get(workspaceId)
    if (direct && checkIndex(direct)) {
      return true
    }
    const rawIndex =
      rawWorkspaceId && rawWorkspaceId !== workspaceId
        ? knownWorkspaceTerminals.get(rawWorkspaceId)
        : undefined
    if (rawIndex && rawIndex !== direct && checkIndex(rawIndex)) {
      return true
    }
    for (const [knownWsId, wsIndex] of knownWorkspaceTerminals.entries()) {
      if (
        wsIndex !== direct &&
        wsIndex !== rawIndex &&
        matchesWorkspaceIdOrDelimited(workspaceId, knownWsId, undefined) &&
        checkIndex(wsIndex)
      ) {
        return true
      }
    }
    return false
  }

  function findTerminalIdForSession(workspaceId: string, sessionId: string): string | undefined {
    return (
      liveSessionTerminals.get(sessionPatchKey(workspaceId, sessionId)) ??
      liveSessionTerminals.get(sessionPatchKey('', sessionId))
    )
  }

  function collectAmbiguitySets(
    primary: readonly { target: PinTarget }[],
    otherA: readonly { target: PinTarget }[],
    otherB: readonly { target: PinTarget }[]
  ): { scopedKeys: Set<string>; unscopedSessionIds: Set<string> } {
    const targetsByScopedKey = new Map<string, Set<string>>()
    const targetsBySessionId = new Map<string, Set<string>>()
    for (const collection of [primary, otherA, otherB]) {
      for (const item of collection) {
        if (item.target.kind !== 'session' || item.target.hostId?.startsWith('runtime:')) {
          continue
        }
        const tKey = pinTargetKey(item.target)
        const sKey = sessionPatchKey(item.target.workspaceId, item.target.sessionId)
        let scopedSet = targetsByScopedKey.get(sKey)
        if (!scopedSet) {
          scopedSet = new Set<string>()
          targetsByScopedKey.set(sKey, scopedSet)
        }
        scopedSet.add(tKey)

        let globalSet = targetsBySessionId.get(item.target.sessionId)
        if (!globalSet) {
          globalSet = new Set<string>()
          targetsBySessionId.set(item.target.sessionId, globalSet)
        }
        globalSet.add(tKey)
      }
    }
    const scopedKeys = new Set<string>()
    for (const [sKey, set] of targetsByScopedKey.entries()) {
      if (set.size > 1) {
        scopedKeys.add(sKey)
      }
    }
    const unscopedSessionIds = new Set<string>()
    for (const [sid, set] of targetsBySessionId.entries()) {
      if (set.size > 1) {
        unscopedSessionIds.add(sid)
      }
    }
    return { scopedKeys, unscopedSessionIds }
  }

  type CanonicalRawPatchEntry = {
    patch: LiveSessionPatch
    matchedRawAlias?: string
  }

  function isRawFieldContradictedByTerminalEvidence(
    patch: LiveSessionPatch,
    fieldAuthorTerminalId: string | undefined,
    fieldExplicitScope: string | undefined,
    canonicalWorkspaceId: string
  ): boolean {
    if (patch.kind !== 'raw') {
      return false
    }
    if (fieldExplicitScope !== undefined && fieldExplicitScope !== canonicalWorkspaceId) {
      return true
    }
    if (fieldAuthorTerminalId === undefined) {
      return false
    }
    const quarantinedScope = quarantinedTerminalScopeById.get(fieldAuthorTerminalId)
    if (
      quarantinedScope !== undefined &&
      (quarantinedScope.blockedWorkspaceId === canonicalWorkspaceId ||
        quarantinedScope.explicitWorkspaceId !== canonicalWorkspaceId)
    ) {
      return true
    }
    const termExplicit = explicitTerminalScopeById.get(fieldAuthorTerminalId)
    return termExplicit !== undefined && termExplicit.workspaceId !== canonicalWorkspaceId
  }

  function findRetainedExplicitScopeForTerminal(
    termId: string,
    rawWsId?: string,
    sessionId?: string
  ): string | undefined {
    const direct =
      explicitTerminalScopeById.get(termId)?.workspaceId ??
      quarantinedTerminalScopeById.get(termId)?.explicitWorkspaceId
    if (direct !== undefined) {
      return direct
    }
    const bound = liveTerminalSessions.get(termId)?.explicitScope
    if (bound !== undefined) {
      return bound
    }
    const checkPatch = (patch: LiveSessionPatch | undefined): string | undefined => {
      if (!patch || patch.kind !== 'raw') {
        return undefined
      }
      if (patch.stateAuthorTerminalId === termId && patch.stateExplicitScope !== undefined) {
        return patch.stateExplicitScope
      }
      if (
        patch.sessionStateAuthorTerminalId === termId &&
        patch.sessionStateExplicitScope !== undefined
      ) {
        return patch.sessionStateExplicitScope
      }
      if (patch.titleAuthorTerminalId === termId && patch.titleExplicitScope !== undefined) {
        return patch.titleExplicitScope
      }
      if (
        patch.sessionTitleAuthorTerminalId === termId &&
        patch.sessionTitleExplicitScope !== undefined
      ) {
        return patch.sessionTitleExplicitScope
      }
      return undefined
    }
    if (rawWsId !== undefined && sessionId !== undefined) {
      const fromDirectPatch = checkPatch(liveSessionPatches.get(livePatchKey('raw', rawWsId, sessionId)))
      if (fromDirectPatch !== undefined) {
        return fromDirectPatch
      }
    }
    const authoredKeys = rawAuthorPatchKeysByTerminalId.get(termId)
    if (authoredKeys) {
      for (const pKey of authoredKeys) {
        const found = checkPatch(liveSessionPatches.get(pKey))
        if (found !== undefined) {
          return found
        }
      }
    }
    return undefined
  }

  function buildCanonicalRawPatchIndex(
    sessionIds: ReadonlySet<string>,
    knownIds: ReadonlySet<string>,
    aliasMap: ReadonlyMap<string, string | null>
  ): Map<string, CanonicalRawPatchEntry[]> {
    const index = new Map<string, CanonicalRawPatchEntry[]>()
    if (rawLivePatchKeysBySessionId.size === 0 || sessionIds.size === 0) {
      return index
    }
    for (const sid of sessionIds) {
      const rawKeys = rawLivePatchKeysBySessionId.get(sid)
      if (!rawKeys || rawKeys.size === 0) {
        continue
      }
      for (const key of Array.from(rawKeys)) {
        const patch = liveSessionPatches.get(key)
        if (!patch || patch.kind !== 'raw') {
          continue
        }
        let canonicalWs: string
        let matchedRawAlias: string | undefined
        if (knownIds.has(patch.workspaceId)) {
          canonicalWs = patch.workspaceId
        } else if (
          isRawAliasAmbiguousAgainstKnownOrExplicit(patch.workspaceId, sid, knownIds, aliasMap)
        ) {
          continue
        } else {
          const resolved = canonicalizeWorkspaceIdWithIndex(patch.workspaceId, knownIds, aliasMap)
          if (!resolved) {
            continue
          }
          canonicalWs = resolved
          if (resolved !== patch.workspaceId) {
            if (knownIds.has(resolved)) {
              const variantCheck = registerRawVariantForTarget(resolved, sid, patch.workspaceId)
              if (!variantCheck.allowed) {
                deleteLiveSessionPatch(key)
                if (variantCheck.overflowedNow) {
                  const sKey = sessionPatchKey(resolved, sid)
                  const existingBucket = index.get(sKey)
                  if (existingBucket) {
                    const exactOnly = existingBucket.filter((e) => e.matchedRawAlias === undefined)
                    if (exactOnly.length > 0) {
                      index.set(sKey, exactOnly)
                    } else {
                      index.delete(sKey)
                    }
                  }
                }
                continue
              }
            } else if (isRawVariantOverflowed(resolved, sid)) {
              continue
            }
            matchedRawAlias = patch.workspaceId
          }
        }
        const scopeKey = sessionPatchKey(canonicalWs, sid)
        let bucket = index.get(scopeKey)
        if (!bucket) {
          bucket = []
          index.set(scopeKey, bucket)
        }
        bucket.push(matchedRawAlias !== undefined ? { patch, matchedRawAlias } : { patch })
      }
    }
    return index
  }

  function resolveMergedLivePatch(
    workspaceId: string,
    sessionId: string,
    unscopedAmbiguous: boolean,
    knownIds: ReadonlySet<string>,
    aliasMap: ReadonlyMap<string, string | null>,
    preIndexedRawPatches?: ReadonlyMap<string, readonly CanonicalRawPatchEntry[]>
  ): {
    stateSeq?: number
    state?: AgentActivityState
    stateUnscoped: boolean
    stateRawAlias?: string
    titleSeq?: number
    title?: string
    titleUnscoped: boolean
    titleRawAlias?: string
    terminalId?: string
  } | null {
    const eligiblePatches: CanonicalRawPatchEntry[] = []
    const explicitPatch = liveSessionPatches.get(livePatchKey('explicit', workspaceId, sessionId))
    if (explicitPatch) {
      eligiblePatches.push({ patch: explicitPatch })
    }
    if (!unscopedAmbiguous) {
      const unscopedPatch = liveSessionPatches.get(livePatchKey('unscoped', '', sessionId))
      if (unscopedPatch) {
        eligiblePatches.push({ patch: unscopedPatch })
      }
    }
    if (preIndexedRawPatches !== undefined) {
      const rawBucket = preIndexedRawPatches.get(sessionPatchKey(workspaceId, sessionId))
      if (rawBucket) {
        for (const item of rawBucket) {
          eligiblePatches.push(item)
        }
      }
    } else if (rawLivePatchKeysBySessionId.has(sessionId)) {
      const candidateRawKeys = new Set<string>()
      const addIfPresent = (rKey: string): void => {
        if (liveSessionPatches.has(rKey)) {
          candidateRawKeys.add(rKey)
        }
      }
      addIfPresent(livePatchKey('raw', workspaceId, sessionId))
      forEachDelimitedAlias(workspaceId, (alias) => {
        addIfPresent(livePatchKey('raw', alias, sessionId))
      })
      const aliasBucket = rawLivePatchKeysByAliasKey.get(sessionPatchKey(workspaceId, sessionId))
      if (aliasBucket) {
        for (const rKey of aliasBucket) {
          candidateRawKeys.add(rKey)
        }
      }
      for (const key of candidateRawKeys) {
        const patch = liveSessionPatches.get(key)
        if (!patch || patch.kind !== 'raw') {
          continue
        }
        if (patch.workspaceId === workspaceId) {
          eligiblePatches.push({ patch })
        } else if (
          !knownIds.has(patch.workspaceId) &&
          !isRawAliasAmbiguousAgainstKnownOrExplicit(
            patch.workspaceId,
            sessionId,
            knownIds,
            aliasMap
          ) &&
          !isRawVariantOverflowed(workspaceId, sessionId) &&
          canonicalizeWorkspaceIdWithIndex(patch.workspaceId, knownIds, aliasMap) === workspaceId
        ) {
          eligiblePatches.push({ patch, matchedRawAlias: patch.workspaceId })
        }
      }
    }
    if (eligiblePatches.length === 0) {
      return null
    }

    let maxBoundTerminalSeq: number | undefined
    let maxBoundTerminalId: string | undefined
    const liveTermId = liveSessionTerminals.get(sessionPatchKey(workspaceId, sessionId))
    if (liveTermId !== undefined) {
      const liveEntry = liveTerminalSessions.get(liveTermId)
      if (liveEntry) {
        maxBoundTerminalSeq = liveEntry.seq
        maxBoundTerminalId = liveTermId
      }
    }
    for (const { patch } of eligiblePatches) {
      if (
        patch.boundTerminalSeq !== undefined &&
        patch.boundTerminalId !== undefined &&
        (maxBoundTerminalSeq === undefined || patch.boundTerminalSeq > maxBoundTerminalSeq)
      ) {
        maxBoundTerminalSeq = patch.boundTerminalSeq
        maxBoundTerminalId = patch.boundTerminalId
      }
    }

    let bestStateSeq = -1
    let bestState: AgentActivityState | undefined
    let bestStateUnscoped = false
    let bestStateRawAlias: string | undefined
    let bestTerminalId: string | undefined
    let bestTitleSeq = -1
    let bestTitle: string | undefined
    let bestTitleUnscoped = false
    let bestTitleRawAlias: string | undefined

    for (const { patch, matchedRawAlias } of eligiblePatches) {
      const stateSuperseded =
        patch.stateFromTerminalId !== undefined &&
        maxBoundTerminalSeq !== undefined &&
        patch.stateFromTerminalId !== maxBoundTerminalId &&
        (patch.stateFromTerminalBindSeq ?? 0) < maxBoundTerminalSeq
      const candState = stateSuperseded ? patch.sessionState : patch.state
      const candStateSeq = stateSuperseded ? patch.sessionStateSeq : patch.stateSeq
      const candStateAuthor = stateSuperseded
        ? patch.sessionStateAuthorTerminalId
        : (patch.stateFromTerminalId ?? patch.stateAuthorTerminalId)
      const candStateExplicitScope = stateSuperseded
        ? patch.sessionStateExplicitScope
        : patch.stateExplicitScope
      if (
        candState !== undefined &&
        candStateSeq !== undefined &&
        candStateSeq > bestStateSeq &&
        !isRawFieldContradictedByTerminalEvidence(
          patch,
          candStateAuthor,
          candStateExplicitScope,
          workspaceId
        )
      ) {
        bestStateSeq = candStateSeq
        bestState = candState
        bestStateUnscoped = patch.kind === 'unscoped'
        bestStateRawAlias = matchedRawAlias
        bestTerminalId = patch.terminalId
      }
      const titleSuperseded =
        patch.titleFromTerminalId !== undefined &&
        maxBoundTerminalSeq !== undefined &&
        patch.titleFromTerminalId !== maxBoundTerminalId &&
        (patch.titleFromTerminalBindSeq ?? 0) < maxBoundTerminalSeq
      const candTitle = titleSuperseded ? patch.sessionTitle : patch.title
      const candTitleSeq = titleSuperseded ? patch.sessionTitleSeq : patch.titleSeq
      const candTitleAuthor = titleSuperseded
        ? patch.sessionTitleAuthorTerminalId
        : (patch.titleFromTerminalId ?? patch.titleAuthorTerminalId)
      const candTitleExplicitScope = titleSuperseded
        ? patch.sessionTitleExplicitScope
        : patch.titleExplicitScope
      if (
        candTitle !== undefined &&
        candTitleSeq !== undefined &&
        candTitleSeq > bestTitleSeq &&
        !isRawFieldContradictedByTerminalEvidence(
          patch,
          candTitleAuthor,
          candTitleExplicitScope,
          workspaceId
        )
      ) {
        bestTitleSeq = candTitleSeq
        bestTitle = candTitle
        bestTitleUnscoped = patch.kind === 'unscoped'
        bestTitleRawAlias = matchedRawAlias
      }
    }
    if (bestState === undefined && bestTitle === undefined) {
      return null
    }
    return {
      ...(bestState !== undefined ? { stateSeq: bestStateSeq, state: bestState } : {}),
      stateUnscoped: bestStateUnscoped,
      ...(bestStateRawAlias !== undefined ? { stateRawAlias: bestStateRawAlias } : {}),
      ...(bestTitle !== undefined ? { titleSeq: bestTitleSeq, title: bestTitle } : {}),
      titleUnscoped: bestTitleUnscoped,
      ...(bestTitleRawAlias !== undefined ? { titleRawAlias: bestTitleRawAlias } : {}),
      ...(bestTerminalId !== undefined ? { terminalId: bestTerminalId } : {})
    }
  }

  function mergeRawAliases(
    existing: readonly string[] | undefined,
    additions: readonly (string | undefined)[]
  ): readonly string[] | undefined {
    let needsCopy = false
    for (const alias of additions) {
      if (alias && (!existing || !existing.includes(alias))) {
        needsCopy = true
        break
      }
    }
    if (!needsCopy) {
      return existing && existing.length > 0 ? existing : undefined
    }
    const next = new Set<string>(existing ?? [])
    for (const alias of additions) {
      if (alias) {
        next.add(alias)
      }
    }
    return next.size > 0 ? Array.from(next) : undefined
  }

  function recomputeLiveFieldsFromBaseline(
    target: Extract<PinTarget, { kind: 'session' }>,
    orig: LivePatchedOriginal,
    unscopedAmbiguous: boolean,
    preIndexedRawPatches?: ReadonlyMap<string, readonly CanonicalRawPatchEntry[]>
  ): {
    label: string
    agentState: AgentActivityState | undefined
    usedUnscoped: boolean
    usedRawAliases: readonly string[] | undefined
  } {
    const patch = resolveMergedLivePatch(
      target.workspaceId,
      target.sessionId,
      unscopedAmbiguous,
      knownLocalWorkspaceIds,
      delimitedWorkspaceAliases,
      preIndexedRawPatches
    )
    if (!patch) {
      return {
        label: orig.label,
        agentState: orig.agentState,
        usedUnscoped: false,
        usedRawAliases: undefined
      }
    }
    const stateNewer =
      patch.state !== undefined &&
      patch.stateSeq !== undefined &&
      patch.stateSeq > orig.baselineLiveSeq
    const termId = patch.terminalId ?? findTerminalIdForSession(target.workspaceId, target.sessionId)
    const titleSafe =
      patch.title !== undefined &&
      sanitizeLiveAgentTitle(patch.title, target.agent, [target.sessionId, termId]) !== undefined
    const titleNewer =
      titleSafe &&
      patch.titleSeq !== undefined &&
      patch.titleSeq > orig.baselineLiveSeq &&
      !hasManualTerminalTitle(target.workspaceId, termId, target.agent, orig.label)
    const nextState = stateNewer && patch.state !== undefined ? patch.state : orig.agentState
    const nextLabel = titleNewer && patch.title !== undefined ? patch.title : orig.label
    const usedUnscoped =
      (stateNewer && patch.stateUnscoped) || (titleNewer && patch.titleUnscoped)
    const usedRawAliases = mergeRawAliases(undefined, [
      stateNewer ? patch.stateRawAlias : undefined,
      titleNewer ? patch.titleRawAlias : undefined
    ])
    return { label: nextLabel, agentState: nextState, usedUnscoped, usedRawAliases }
  }

  function reconcileAmbiguousLiveOverlays(cleanedSessions?: ReadonlySet<string>): boolean {
    if (livePatchedOriginals.size === 0 && liveSessionPatches.size === 0) {
      return false
    }
    const { scopedKeys, unscopedSessionIds } = collectAmbiguitySets(
      pins,
      focusedCandidates,
      candidates
    )
    const scopedAmbiguousSessionIds = new Set<string>()
    for (const sKey of scopedKeys) {
      const { workspaceId: wsId, sessionId: sid } = parseSessionPatchKey(sKey)
      deleteLiveSessionPatch(livePatchKey('explicit', wsId, sid))
      deleteLiveSessionPatch(livePatchKey('raw', wsId, sid))
      scopedAmbiguousSessionIds.add(sid)
    }
    if (scopedAmbiguousSessionIds.size > 0 && rawLivePatchKeysBySessionId.size > 0) {
      for (const sid of scopedAmbiguousSessionIds) {
        const rawKeys = rawLivePatchKeysBySessionId.get(sid)
        if (!rawKeys) {
          continue
        }
        for (const key of Array.from(rawKeys)) {
          const patch = liveSessionPatches.get(key)
          if (!patch || patch.kind !== 'raw') {
            continue
          }
          if (
            !knownLocalWorkspaceIds.has(patch.workspaceId) &&
            scopedKeys.has(sessionPatchKey(canonicalizeWorkspaceId(patch.workspaceId) ?? patch.workspaceId, sid))
          ) {
            deleteLiveSessionPatch(key)
          }
        }
      }
    }
    for (const sid of unscopedSessionIds) {
      deleteLiveSessionPatch(livePatchKey('unscoped', '', sid))
    }
    if (unlistedExplicitBySessionId.size > 0) {
      for (const [sid] of unlistedExplicitBySessionId.entries()) {
        if (isUnscopedSessionAmbiguous(sid, unscopedSessionIds)) {
          deleteLiveSessionPatch(livePatchKey('unscoped', '', sid))
        }
      }
    }
    if (observedExplicitScopeBySession.size > 0) {
      for (const [sid] of observedExplicitScopeBySession.entries()) {
        if (isUnscopedSessionAmbiguous(sid, unscopedSessionIds)) {
          deleteLiveSessionPatch(livePatchKey('unscoped', '', sid))
        }
      }
    }
    if (rawLivePatchKeysBySessionId.size > 0) {
      for (const [sid, rawKeys] of Array.from(rawLivePatchKeysBySessionId.entries())) {
        for (const key of Array.from(rawKeys)) {
          const patch = liveSessionPatches.get(key)
          if (
            patch &&
            patch.kind === 'raw' &&
            isRawAliasAmbiguousAgainstKnownOrExplicit(
              patch.workspaceId,
              sid,
              knownLocalWorkspaceIds,
              delimitedWorkspaceAliases
            )
          ) {
            deleteLiveSessionPatch(key)
          }
        }
      }
    }
    if (livePatchedOriginals.size === 0) {
      return false
    }
    const isRawAliasInvalid = (
      alias: string,
      sessionId: string,
      targetWorkspaceId: string
    ): boolean =>
      knownLocalWorkspaceIds.has(alias) ||
      isRawVariantOverflowed(targetWorkspaceId, sessionId) ||
      isRawAliasAmbiguousAgainstKnownOrExplicit(
        alias,
        sessionId,
        knownLocalWorkspaceIds,
        delimitedWorkspaceAliases
      ) ||
      canonicalizeWorkspaceId(alias) !== targetWorkspaceId

    let preIndexedRawPatches: Map<string, CanonicalRawPatchEntry[]> | undefined
    const getPreIndexedRawPatches = (): ReadonlyMap<string, readonly CanonicalRawPatchEntry[]> => {
      if (preIndexedRawPatches === undefined) {
        const activeSids = new Set<string>(activeSessionTargetsById.keys())
        preIndexedRawPatches = buildCanonicalRawPatchIndex(
          activeSids,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      }
      return preIndexedRawPatches
    }

    let uiChanged = false
    pins = pins.map((pin) => {
      if (pin.target.kind !== 'session' || pin.target.hostId?.startsWith('runtime:')) {
        return pin
      }
      const sKey = sessionPatchKey(pin.target.workspaceId, pin.target.sessionId)
      const tKey = pinTargetKey(pin.target)
      const origKey = `pin|${tKey}`
      const orig = livePatchedOriginals.get(origKey)
      if (!orig) {
        return pin
      }
      const pinSessionId = pin.target.sessionId
      const pinWorkspaceId = pin.target.workspaceId
      const isScopedAmbiguous = scopedKeys.has(sKey)
      const isUnscopedAmbiguous =
        orig.unscoped === true &&
        isUnscopedSessionAmbiguous(pinSessionId, unscopedSessionIds, pinWorkspaceId)
      const invalidAliases = (orig.rawAliases ?? []).filter((alias) =>
        isRawAliasInvalid(alias, pinSessionId, pinWorkspaceId)
      )
      const hasCleanedSession = cleanedSessions?.has(pinSessionId) === true
      if (
        !isScopedAmbiguous &&
        !isUnscopedAmbiguous &&
        invalidAliases.length === 0 &&
        !hasCleanedSession
      ) {
        return pin
      }
      for (const alias of invalidAliases) {
        deleteLiveSessionPatch(livePatchKey('raw', alias, pin.target.sessionId))
      }
      let nextLabel = orig.label
      let nextState = orig.agentState
      if (isScopedAmbiguous) {
        deleteLivePatchedOriginal(origKey)
      } else {
        const recomputed = recomputeLiveFieldsFromBaseline(
          pin.target,
          orig,
          isUnscopedSessionAmbiguous(pinSessionId, unscopedSessionIds, pinWorkspaceId),
          getPreIndexedRawPatches()
        )
        nextLabel = recomputed.label
        nextState = recomputed.agentState
        if (
          nextLabel === orig.label &&
          nextState === orig.agentState &&
          !recomputed.usedUnscoped &&
          recomputed.usedRawAliases === undefined
        ) {
          deleteLivePatchedOriginal(origKey)
        } else {
          setLivePatchedOriginal(
            origKey,
            pinSessionId,
            {
              label: orig.label,
              agentState: orig.agentState,
              baselineLiveSeq: orig.baselineLiveSeq,
              ...(recomputed.usedUnscoped ? { unscoped: true } : {}),
              ...(recomputed.usedRawAliases !== undefined
                ? { rawAliases: recomputed.usedRawAliases }
                : {})
            },
            true
          )
        }
      }
      if (pin.titleLocked) {
        nextLabel = pin.label
      }
      if (nextLabel === pin.label && nextState === pin.agentState) {
        return pin
      }
      uiChanged = true
      const reverted: PinListItem = {
        ...pin,
        label: nextLabel,
        ...(nextState !== undefined ? { agentState: nextState } : {})
      }
      if (nextState === undefined) {
        delete reverted.agentState
      }
      const cached = lastFullPins.get(tKey)
      if (cached) {
        const revertedCached: PinListItem = {
          ...cached,
          label: nextLabel,
          ...(nextState !== undefined ? { agentState: nextState } : {})
        }
        if (nextState === undefined) {
          delete revertedCached.agentState
        }
        lastFullPins.set(tKey, revertedCached)
      }
      return reverted
    })
    const revertCandidates = (list: PinCandidate[], scope: 'focused' | 'browse'): PinCandidate[] =>
      list.map((cand) => {
        if (cand.target.kind !== 'session' || cand.target.hostId?.startsWith('runtime:')) {
          return cand
        }
        const sKey = sessionPatchKey(cand.target.workspaceId, cand.target.sessionId)
        const origKey = `${scope}|${pinTargetKey(cand.target)}`
        const orig = livePatchedOriginals.get(origKey)
        if (!orig) {
          return cand
        }
        const candSessionId = cand.target.sessionId
        const candWorkspaceId = cand.target.workspaceId
        const isScopedAmbiguous = scopedKeys.has(sKey)
        const isUnscopedAmbiguous =
          orig.unscoped === true &&
          isUnscopedSessionAmbiguous(candSessionId, unscopedSessionIds, candWorkspaceId)
        const invalidAliases = (orig.rawAliases ?? []).filter((alias) =>
          isRawAliasInvalid(alias, candSessionId, candWorkspaceId)
        )
        const hasCleanedSession = cleanedSessions?.has(candSessionId) === true
        if (
          !isScopedAmbiguous &&
          !isUnscopedAmbiguous &&
          invalidAliases.length === 0 &&
          !hasCleanedSession
        ) {
          return cand
        }
        for (const alias of invalidAliases) {
          deleteLiveSessionPatch(livePatchKey('raw', alias, cand.target.sessionId))
        }
        let nextLabel = orig.label
        let nextState = orig.agentState
        if (isScopedAmbiguous) {
          deleteLivePatchedOriginal(origKey)
        } else {
          const recomputed = recomputeLiveFieldsFromBaseline(
            cand.target,
            orig,
            isUnscopedSessionAmbiguous(candSessionId, unscopedSessionIds, candWorkspaceId),
            getPreIndexedRawPatches()
          )
          nextLabel = recomputed.label
          nextState = recomputed.agentState
          if (
            nextLabel === orig.label &&
            nextState === orig.agentState &&
            !recomputed.usedUnscoped &&
            recomputed.usedRawAliases === undefined
          ) {
            deleteLivePatchedOriginal(origKey)
          } else {
            setLivePatchedOriginal(
              origKey,
              candSessionId,
              {
                label: orig.label,
                agentState: orig.agentState,
                baselineLiveSeq: orig.baselineLiveSeq,
                ...(recomputed.usedUnscoped ? { unscoped: true } : {}),
                ...(recomputed.usedRawAliases !== undefined
                  ? { rawAliases: recomputed.usedRawAliases }
                  : {})
              },
              true
            )
          }
        }
        if (cand.titleLocked) {
          nextLabel = cand.label
        }
        if (nextLabel === cand.label && nextState === cand.agentState) {
          return cand
        }
        uiChanged = true
        const reverted: PinCandidate = {
          ...cand,
          label: nextLabel,
          ...(nextState !== undefined ? { agentState: nextState } : {})
        }
        if (nextState === undefined) {
          delete reverted.agentState
        }
        return reverted
      })
    focusedCandidates = revertCandidates(focusedCandidates, 'focused')
    candidates = revertCandidates(candidates, 'browse')
    return uiChanged
  }

  type SessionReconcileScope = {
    affectedWorkspaces?: ReadonlySet<string>
    affectedAliases?: ReadonlySet<string>
    revokedAliases?: ReadonlySet<string>
    revokedUnscoped?: boolean
    forceRecomputeWorkspaces?: ReadonlySet<string>
  }

  function collectNewlyAmbiguousEvidenceForSession(
    sessionId: string,
    explicitWorkspaceId: string,
    newlyUnlistedExplicit: boolean,
    newlyMultiWorkspaceExplicit: boolean,
    affectedWorkspaces: Set<string>,
    affectedAliases: Set<string>,
    revokedAliases: Set<string>
  ): { revokedAny: boolean; revokedUnscoped: boolean } {
    let revokedAny = false
    let revokedUnscoped = false
    if (!newlyUnlistedExplicit && !newlyMultiWorkspaceExplicit) {
      return { revokedAny, revokedUnscoped }
    }
    const candidateRawKeys = new Set<string>()
    const considerRawKey = (rawWs: string): void => {
      const rKey = livePatchKey('raw', rawWs, sessionId)
      if (liveSessionPatches.has(rKey)) {
        candidateRawKeys.add(rKey)
      }
      if (
        rawTerminalsByRawAliasKey.has(sessionPatchKey(rawWs, sessionId)) &&
        isRawAliasAmbiguousAgainstKnownOrExplicit(
          rawWs,
          sessionId,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      ) {
        affectedAliases.add(rawWs)
        revokedAliases.add(rawWs)
        const canonicalWs = canonicalizeWorkspaceId(rawWs)
        if (canonicalWs) {
          affectedWorkspaces.add(canonicalWs)
        }
        revokedAny = true
      }
    }
    considerRawKey(explicitWorkspaceId)
    forEachDelimitedAlias(explicitWorkspaceId, considerRawKey)
    const aliasBucket = rawLivePatchKeysByAliasKey.get(
      sessionPatchKey(explicitWorkspaceId, sessionId)
    )
    if (aliasBucket) {
      for (const rKey of aliasBucket) {
        candidateRawKeys.add(rKey)
      }
    }
    if (newlyUnlistedExplicit && unlistedExplicitBySessionId.get(sessionId)?.overflowed) {
      const allSessionRawKeys = rawLivePatchKeysBySessionId.get(sessionId)
      if (allSessionRawKeys) {
        for (const rKey of allSessionRawKeys) {
          candidateRawKeys.add(rKey)
        }
      }
      const allSessionTerms = liveTerminalsBySessionId.get(sessionId)
      if (allSessionTerms) {
        for (const termId of allSessionTerms) {
          const termEntry = liveTerminalSessions.get(termId)
          if (termEntry?.rawAlias !== undefined) {
            affectedAliases.add(termEntry.rawAlias)
            revokedAliases.add(termEntry.rawAlias)
            if (termEntry.workspaceId) {
              affectedWorkspaces.add(termEntry.workspaceId)
            }
            revokedAny = true
          }
        }
      }
    }
    for (const rKey of candidateRawKeys) {
      const rPatch = liveSessionPatches.get(rKey)
      if (
        rPatch &&
        rPatch.kind === 'raw' &&
        isRawAliasAmbiguousAgainstKnownOrExplicit(
          rPatch.workspaceId,
          sessionId,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      ) {
        deleteLiveSessionPatch(rKey)
        affectedAliases.add(rPatch.workspaceId)
        revokedAliases.add(rPatch.workspaceId)
        const canonicalWs = canonicalizeWorkspaceId(rPatch.workspaceId)
        if (canonicalWs) {
          affectedWorkspaces.add(canonicalWs)
        }
        revokedAny = true
      }
    }
    if (isUnscopedSessionAmbiguous(sessionId, activeAmbiguousUnscopedSessionIds)) {
      const unscopedKey = livePatchKey('unscoped', '', sessionId)
      if (liveSessionPatches.has(unscopedKey)) {
        deleteLiveSessionPatch(unscopedKey)
        revokedUnscoped = true
        revokedAny = true
      } else if (unscopedOriginalKeysBySessionId.has(sessionId)) {
        revokedUnscoped = true
        revokedAny = true
      } else {
        const activeWs = activeWorkspaceScopeBySession.get(sessionId)
        const boundTermId =
          (typeof activeWs === 'string'
            ? liveSessionTerminals.get(sessionPatchKey(activeWs, sessionId))
            : undefined) ?? liveSessionTerminals.get(sessionPatchKey('', sessionId))
        if (boundTermId !== undefined && liveTerminalSessions.get(boundTermId)?.unscopedBind) {
          revokedUnscoped = true
          revokedAny = true
        }
      }
    }
    return { revokedAny, revokedUnscoped }
  }

  function reconcileSessionLiveOverlays(
    sessionId: string,
    scope: SessionReconcileScope,
    uiBatch?: LiveUiUpdateBatch
  ): boolean {
    const unscopedAmbiguous = isUnscopedSessionAmbiguous(
      sessionId,
      activeAmbiguousUnscopedSessionIds
    )
    const affectedWorkspaces = new Set<string>(scope.affectedWorkspaces ?? [])
    const forceRecomputeWorkspaces = new Set<string>(scope.forceRecomputeWorkspaces ?? [])
    const activeWs = activeWorkspaceScopeBySession.get(sessionId)
    if (scope.revokedUnscoped && typeof activeWs === 'string') {
      affectedWorkspaces.add(activeWs)
    }

    const candidateTermIds = new Set<string>()
    for (const ws of affectedWorkspaces) {
      const tid = liveSessionTerminals.get(sessionPatchKey(ws, sessionId))
      if (tid !== undefined) {
        candidateTermIds.add(tid)
      }
    }
    if (scope.affectedAliases) {
      for (const alias of scope.affectedAliases) {
        const bucket = rawTerminalsByRawAliasKey.get(sessionPatchKey(alias, sessionId))
        if (bucket) {
          for (const tid of bucket) {
            candidateTermIds.add(tid)
          }
        }
        const rawTid = liveSessionTerminals.get(sessionPatchKey(alias, sessionId))
        if (rawTid !== undefined) {
          candidateTermIds.add(rawTid)
        }
      }
    }
    if (scope.revokedUnscoped) {
      const unscopedTid = liveSessionTerminals.get(sessionPatchKey('', sessionId))
      if (unscopedTid !== undefined) {
        candidateTermIds.add(unscopedTid)
      }
    }
    if (candidateTermIds.size > 0) {
      const restoredCandidates: DisplacedTerminalRecord[] = []
      for (const termId of candidateTermIds) {
        const entry = liveTerminalSessions.get(termId)
        if (!entry) {
          continue
        }
        const revokeUnscoped =
          (entry.workspaceId === '' || entry.unscopedBind) && unscopedAmbiguous
        const revokeRawAlias =
          entry.rawAlias !== undefined &&
          (scope.revokedAliases?.has(entry.rawAlias) === true ||
            knownLocalWorkspaceIds.has(entry.rawAlias) ||
            isRawVariantOverflowed(entry.workspaceId, sessionId) ||
            isRawAliasAmbiguousAgainstKnownOrExplicit(
              entry.rawAlias,
              sessionId,
              knownLocalWorkspaceIds,
              delimitedWorkspaceAliases
            ) ||
            canonicalizeWorkspaceId(entry.rawAlias) !== entry.workspaceId)
        const revokeUnresolvedRaw =
          !entry.explicitListId &&
          entry.workspaceId !== '' &&
          !knownLocalWorkspaceIds.has(entry.workspaceId) &&
          (scope.revokedAliases?.has(entry.workspaceId) === true ||
            isRawAliasAmbiguousAgainstKnownOrExplicit(
              entry.workspaceId,
              sessionId,
              knownLocalWorkspaceIds,
              delimitedWorkspaceAliases
            ))
        if (revokeUnscoped || revokeRawAlias || revokeUnresolvedRaw) {
          liveTerminalSessions.delete(termId)
          cleanupEvictedTerminal(termId, entry)
          const cleared = revokeTerminalOnlyPatchesFromTerminal(
            termId,
            sessionId,
            entry.workspaceId,
            entry.rawAlias
          )
          if (cleared.clearedAny) {
            for (const ws of cleared.affectedWorkspaces) {
              affectedWorkspaces.add(ws)
              forceRecomputeWorkspaces.add(ws)
            }
          }
          if (entry.displacedScoped) {
            restoredCandidates.push(...entry.displacedScoped)
          }
        }
      }
      for (const displaced of restoredCandidates) {
        restoreDisplacedTerminalBinding(displaced)
      }
    }

    if (unscopedAmbiguous) {
      deleteLiveSessionPatch(livePatchKey('unscoped', '', sessionId))
    }
    const candidateRawKeys = new Set<string>()
    const collectRawKey = (rawWs: string): void => {
      const rKey = livePatchKey('raw', rawWs, sessionId)
      if (liveSessionPatches.has(rKey)) {
        candidateRawKeys.add(rKey)
      }
    }
    if (scope.affectedAliases) {
      for (const alias of scope.affectedAliases) {
        collectRawKey(alias)
        const aliasBucket = rawLivePatchKeysByAliasKey.get(sessionPatchKey(alias, sessionId))
        if (aliasBucket) {
          for (const rKey of aliasBucket) {
            candidateRawKeys.add(rKey)
          }
        }
      }
    }
    for (const ws of affectedWorkspaces) {
      collectRawKey(ws)
      forEachDelimitedAlias(ws, collectRawKey)
      const aliasBucket = rawLivePatchKeysByAliasKey.get(sessionPatchKey(ws, sessionId))
      if (aliasBucket) {
        for (const rKey of aliasBucket) {
          candidateRawKeys.add(rKey)
        }
      }
    }
    for (const key of candidateRawKeys) {
      const patch = liveSessionPatches.get(key)
      if (
        patch &&
        patch.kind === 'raw' &&
        (scope.revokedAliases?.has(patch.workspaceId) === true ||
          isRawAliasAmbiguousAgainstKnownOrExplicit(
            patch.workspaceId,
            sessionId,
            knownLocalWorkspaceIds,
            delimitedWorkspaceAliases
          ))
      ) {
        deleteLiveSessionPatch(key)
      }
    }

    if (livePatchedOriginals.size === 0) {
      return false
    }

    const candidateWorkspaces = new Set<string>(affectedWorkspaces)
    for (const ws of forceRecomputeWorkspaces) {
      candidateWorkspaces.add(ws)
    }
    if (candidateWorkspaces.size === 0) {
      return false
    }

    const isRawAliasInvalid = (alias: string, targetWorkspaceId: string): boolean =>
      scope.revokedAliases?.has(alias) === true ||
      knownLocalWorkspaceIds.has(alias) ||
      isRawAliasAmbiguousAgainstKnownOrExplicit(
        alias,
        sessionId,
        knownLocalWorkspaceIds,
        delimitedWorkspaceAliases
      ) ||
      canonicalizeWorkspaceId(alias) !== targetWorkspaceId

    let uiChanged = false
    for (const targetWorkspaceId of candidateWorkspaces) {
      if (!targetWorkspaceId) {
        continue
      }
      const sKey = sessionPatchKey(targetWorkspaceId, sessionId)
      const refs = activeSessionTargetsByScopedKey.get(sKey)
      if (!refs || refs.length === 0) {
        continue
      }
      const isScopedAmbiguous = activeAmbiguousScopedKeys.has(sKey)
      const forceRowRecompute = forceRecomputeWorkspaces.has(targetWorkspaceId)
      for (const ref of refs) {
        const tKey = pinTargetKey(ref.target)
        const origKey = `${ref.scope}|${tKey}`
        const orig = livePatchedOriginals.get(origKey)
        if (!orig) {
          continue
        }
        const isRowUnscopedAmbiguous =
          orig.unscoped === true &&
          isUnscopedSessionAmbiguous(
            sessionId,
            activeAmbiguousUnscopedSessionIds,
            targetWorkspaceId
          )
        const invalidAliases = (orig.rawAliases ?? []).filter((alias) =>
          isRawAliasInvalid(alias, targetWorkspaceId)
        )
        if (
          !isScopedAmbiguous &&
          !isRowUnscopedAmbiguous &&
          invalidAliases.length === 0 &&
          !forceRowRecompute
        ) {
          continue
        }
        for (const alias of invalidAliases) {
          deleteLiveSessionPatch(livePatchKey('raw', alias, sessionId))
        }
        let nextLabel = orig.label
        let nextState = orig.agentState
        if (isScopedAmbiguous) {
          deleteLivePatchedOriginal(origKey)
        } else {
          const recomputed = recomputeLiveFieldsFromBaseline(
            ref.target,
            orig,
            isUnscopedSessionAmbiguous(
              sessionId,
              activeAmbiguousUnscopedSessionIds,
              targetWorkspaceId
            )
          )
          nextLabel = recomputed.label
          nextState = recomputed.agentState
          if (
            nextLabel === orig.label &&
            nextState === orig.agentState &&
            !recomputed.usedUnscoped &&
            recomputed.usedRawAliases === undefined
          ) {
            deleteLivePatchedOriginal(origKey)
          } else {
            setLivePatchedOriginal(
              origKey,
              sessionId,
              {
                label: orig.label,
                agentState: orig.agentState,
                baselineLiveSeq: orig.baselineLiveSeq,
                ...(recomputed.usedUnscoped ? { unscoped: true } : {}),
                ...(recomputed.usedRawAliases !== undefined
                  ? { rawAliases: recomputed.usedRawAliases }
                  : {})
              },
              true
            )
          }
        }
        const row = (
          ref.scope === 'pin' ? pins : ref.scope === 'focused' ? focusedCandidates : candidates
        )[ref.index]
        if (row?.titleLocked) {
          nextLabel = row.label
        }
        if (ref.scope === 'pin') {
          const pin = pins[ref.index]
          if (!pin || (nextLabel === pin.label && nextState === pin.agentState)) {
            continue
          }
          const labelChanged = nextLabel !== pin.label
          uiChanged = true
          if (uiBatch) {
            uiBatch.changed = true
            if (labelChanged) {
              uiBatch.needsFullRender = true
            } else {
              uiBatch.statusOnlyUpdates.push({ scope: 'pin', targetKey: tKey, nextState })
            }
          }
          ref.label = nextLabel
          const reverted: PinListItem = {
            ...pin,
            label: nextLabel,
            ...(nextState !== undefined ? { agentState: nextState } : {})
          }
          if (nextState === undefined) {
            delete reverted.agentState
          }
          pins[ref.index] = reverted
          if (labelChanged) {
            updateCachedPinLabelCollision(ref.index, nextLabel)
          }
          const cached = lastFullPins.get(tKey)
          if (cached) {
            const revertedCached: PinListItem = {
              ...cached,
              label: nextLabel,
              ...(nextState !== undefined ? { agentState: nextState } : {})
            }
            if (nextState === undefined) {
              delete revertedCached.agentState
            }
            lastFullPins.set(tKey, revertedCached)
          }
        } else {
          const list = ref.scope === 'focused' ? focusedCandidates : candidates
          const cand = list[ref.index]
          if (!cand || (nextLabel === cand.label && nextState === cand.agentState)) {
            continue
          }
          const labelChanged = nextLabel !== cand.label
          uiChanged = true
          if (uiBatch) {
            uiBatch.changed = true
            if (labelChanged) {
              uiBatch.needsFullRender = true
            } else {
              uiBatch.statusOnlyUpdates.push({ scope: ref.scope, targetKey: tKey, nextState })
            }
          }
          ref.label = nextLabel
          const reverted: PinCandidate = {
            ...cand,
            label: nextLabel,
            ...(nextState !== undefined ? { agentState: nextState } : {})
          }
          if (nextState === undefined) {
            delete reverted.agentState
          }
          list[ref.index] = reverted
          if (ref.scope === 'focused') {
            focusedCandidateViewCache.updateItem(list, ref.index, reverted, labelChanged)
          } else {
            browseCandidateViewCache.updateItem(list, ref.index, reverted, labelChanged)
          }
        }
      }
    }
    return uiChanged
  }

  function reconcileAndIndex(): boolean {
    const cleanedSessions = rebuildActiveTargetIndexes()
    const uiChanged = reconcileAmbiguousLiveOverlays(cleanedSessions)
    rebuildActiveTargetIndexes()
    return uiChanged
  }

  function buildOverlayWorkspaceIndex(
    items: readonly { target: PinTarget }[]
  ): { knownIds: Set<string>; aliasMap: Map<string, string | null> } {
    const knownIds = new Set<string>(knownLocalWorkspaceIds)
    const aliasMap = new Map<string, string | null>(delimitedWorkspaceAliases)
    for (const item of items) {
      if (!item.target.hostId?.startsWith('runtime:') && item.target.workspaceId) {
        if (!knownIds.has(item.target.workspaceId)) {
          knownIds.add(item.target.workspaceId)
          addDelimitedWorkspaceAliases(aliasMap, item.target.workspaceId)
        }
      }
    }
    return { knownIds, aliasMap }
  }

  function isTerminalPatchFor(
    target: PinTarget,
    patch: TerminalPatch,
    knownIds: ReadonlySet<string> = knownLocalWorkspaceIds,
    aliasMap: ReadonlyMap<string, string | null> = delimitedWorkspaceAliases
  ): boolean {
    if (
      target.kind !== 'terminal' ||
      target.terminalId !== patch.terminalId ||
      target.hostId?.startsWith('runtime:')
    ) {
      return false
    }
    if (patch.workspaceListId !== undefined) {
      return target.workspaceId === patch.workspaceListId
    }
    return (
      !isAmbiguousRawWorkspaceAlias(patch.workspaceId, knownIds, aliasMap) &&
      target.workspaceId === canonicalizeWorkspaceIdWithIndex(patch.workspaceId, knownIds, aliasMap)
    )
  }

  /** The row with the values pushed after `sinceSeq`, or the same object when nothing changes. */
  function applyTerminalPatch<T extends TerminalRow>(
    row: T,
    patch: TerminalPatch,
    sinceSeq: number
  ): T {
    // A row without an agent shows no status; the resync it triggers supplies both together.
    const state =
      row.agent && patch.stateSeq > sinceSeq && row.agentState !== patch.state
        ? patch.state
        : undefined
    // Pushed titles are pane titles: they never replace a locked tab title.
    const title =
      !row.titleLocked &&
      patch.title !== undefined &&
      (patch.titleSeq ?? 0) > sinceSeq &&
      patch.title !== row.label &&
      sanitizeLiveAgentTitle(patch.title, row.agent) !== undefined &&
      !hasManualTerminalTitle(
        row.target.workspaceId,
        patch.terminalId,
        row.agent,
        row.label,
        patch.workspaceId
      )
        ? patch.title
        : undefined
    if (state === undefined && title === undefined) {
      return row
    }
    return {
      ...row,
      ...(state !== undefined ? { agentState: state } : {}),
      ...(title !== undefined ? { label: title } : {})
    }
  }

  function overlayTerminalPatches<T extends TerminalRow & { availability?: string }>(
    items: T[],
    sinceSeq: number
  ): T[] {
    if (terminalPatches.size === 0) {
      return items
    }
    const { knownIds, aliasMap } = buildOverlayWorkspaceIndex(items)
    return items.map((item) => {
      if (
        item.target.kind !== 'terminal' ||
        (item.availability !== undefined && item.availability !== 'available')
      ) {
        return item
      }
      const patch = terminalPatches.get(item.target.terminalId)
      return patch && isTerminalPatchFor(item.target, patch, knownIds, aliasMap)
        ? applyTerminalPatch(item, patch, sinceSeq)
        : item
    })
  }

  /** Matches a push to terminal rows by `terminalId`, independently of the session-keyed patches. */
  function applyTerminalStatus(
    payload: FrameEvents['agent.status.changed'],
    state: AgentActivityState
  ): void {
    const terminalId = nonEmptyString(payload.terminalId)
    if (terminalId === undefined) {
      return
    }
    const prev = terminalPatches.get(terminalId)
    const sessionId = nonEmptyString(payload.sessionId)
    const sessionChanged = sessionId !== undefined && sessionId !== prev?.sessionId
    const title = sanitizeLiveAgentTitle(payload.title, undefined, [
      terminalId,
      sessionId ?? prev?.sessionId,
      payload.paneKey
    ])
    const seq = ++liveStatusSeq
    const patch: TerminalPatch = {
      terminalId,
      workspaceListId: nonEmptyString(payload.workspaceListId),
      workspaceId: nonEmptyString(payload.workspaceId),
      sessionId: sessionId ?? prev?.sessionId,
      state,
      stateSeq: seq,
      // An older title stays only while the same session runs.
      ...(title !== undefined
        ? { title, titleSeq: seq }
        : sessionChanged
          ? {}
          : { title: prev?.title, titleSeq: prev?.titleSeq })
    }
    // Kept only for a shown terminal or a reply in flight: a later read already includes this push.
    if (activeTerminalRefs.has(terminalId) || activeFetchStartSeqs.size > 0) {
      setBoundedMapEntry(terminalPatches, terminalId, patch, MAX_LIVE_CACHE_ENTRIES)
    }

    const pinnedKeys = getPinnedTargetKeys()
    const rows: TerminalRow[] = []
    const statusOnlyUpdates: RenderedStatusUpdate[] = []
    let needsFullRender = false
    for (const { scope, index } of activeTerminalRefs.get(terminalId) ?? []) {
      if (scope === 'pin') {
        const pin = pins[index]
        if (!pin || pin.availability !== 'available' || !isTerminalPatchFor(pin.target, patch)) {
          continue
        }
        const next = applyTerminalPatch(pin, patch, seq - 1)
        rows.push(next)
        if (next === pin) {
          continue
        }
        const targetKey = pinTargetKey(pin.target)
        pins[index] = next
        const cached = lastFullPins.get(targetKey)
        if (cached?.availability === 'available') {
          lastFullPins.set(targetKey, applyTerminalPatch(cached, patch, seq - 1))
        }
        if (next.label !== pin.label) {
          updateCachedPinLabelCollision(index, next.label)
          needsFullRender = true
        } else {
          statusOnlyUpdates.push({ scope, targetKey, nextState: state })
        }
        continue
      }
      const list = scope === 'focused' ? focusedCandidates : candidates
      const candidate = list[index]
      if (!candidate || !isTerminalPatchFor(candidate.target, patch)) {
        continue
      }
      const targetKey = pinTargetKey(candidate.target)
      const next = applyTerminalPatch(candidate, patch, seq - 1)
      // A pinned Browse candidate is not shown, so it never asks for a resync.
      if (scope === 'focused' || (!candidate.alreadyPinned && !pinnedKeys.has(targetKey))) {
        rows.push(next)
      }
      if (next === candidate) {
        continue
      }
      const labelChanged = next.label !== candidate.label
      list[index] = next
      const viewCache = scope === 'focused' ? focusedCandidateViewCache : browseCandidateViewCache
      viewCache.updateItem(list, index, next, labelChanged)
      if (labelChanged) {
        needsFullRender = true
      } else {
        statusOnlyUpdates.push({ scope, targetKey, nextState: state })
      }
    }
    flushLiveUiUpdateBatch({
      changed: needsFullRender || statusOnlyUpdates.length > 0,
      needsFullRender,
      statusOnlyUpdates
    })

    if (rows.length === 0) {
      return
    }
    const missingAgent = rows.some((row) => !row.agent)
    let staleTitle = ''
    if (
      !rows.every((row) => title !== undefined && sanitizeLiveAgentTitle(title, row.agent) !== undefined)
    ) {
      const raw = typeof payload.title === 'string' ? payload.title.trim() : ''
      if (raw !== '' && !rows.some((row) => isGenericSessionLabel(raw, row.agent ?? ''))) {
        staleTitle = `title:${raw}`
      } else if (rows.some((row) => isGenericSessionLabel(row.label, row.agent ?? ''))) {
        staleTitle = `state:${state}`
      }
    }
    // A locked row cannot take a pane title: a new one means its tab title may have changed too.
    const retitled =
      title !== undefined && title !== prev?.title && rows.some((row) => row.titleLocked) ? title : ''
    if (sessionChanged || missingAgent || staleTitle !== '' || retitled !== '') {
      queueTitleResync(
        rows[0]!.target,
        JSON.stringify([patch.sessionId, staleTitle, missingAgent, retitled])
      )
    }
  }

  function overlayLivePatchesOnPins(
    items: PinListItem[],
    startedAtLiveSeq: number
  ): PinListItem[] {
    for (const item of items) {
      deleteLivePatchedOriginal(`pin|${pinTargetKey(item.target)}`)
    }
    items = overlayTerminalPatches(items, startedAtLiveSeq)
    if (liveSessionPatches.size === 0) {
      return items
    }
    const { scopedKeys, unscopedSessionIds } = collectAmbiguitySets(
      items,
      focusedCandidates,
      candidates
    )
    const { knownIds, aliasMap } = buildOverlayWorkspaceIndex(items)
    // Reconcile converging/ambiguous terminal aliases BEFORE resolving live patches so losing terminal-only patches cannot win.
    reconcileLiveTerminalAliases(knownIds, aliasMap, unscopedSessionIds)
    const itemSessionIds = new Set<string>()
    for (const item of items) {
      if (
        item.availability === 'available' &&
        item.target.kind === 'session' &&
        !item.target.hostId?.startsWith('runtime:')
      ) {
        itemSessionIds.add(item.target.sessionId)
      }
    }
    const preIndexedRawPatches = buildCanonicalRawPatchIndex(itemSessionIds, knownIds, aliasMap)
    return items.map((item) => {
      if (
        item.availability !== 'available' ||
        item.target.kind !== 'session' ||
        item.target.hostId?.startsWith('runtime:')
      ) {
        return item
      }
      const sKey = sessionPatchKey(item.target.workspaceId, item.target.sessionId)
      if (scopedKeys.has(sKey)) {
        return item
      }
      const patch = resolveMergedLivePatch(
        item.target.workspaceId,
        item.target.sessionId,
        isUnscopedSessionAmbiguous(item.target.sessionId, unscopedSessionIds, item.target.workspaceId),
        knownIds,
        aliasMap,
        preIndexedRawPatches
      )
      if (!patch) {
        return item
      }
      const stateNewer =
        patch.state !== undefined &&
        patch.stateSeq !== undefined &&
        patch.stateSeq > startedAtLiveSeq
      const applyState = stateNewer && patch.state !== undefined && item.agentState !== patch.state
      const termId =
        patch.terminalId ?? findTerminalIdForSession(item.target.workspaceId, item.target.sessionId)
      const titleSafe =
        patch.title !== undefined &&
        sanitizeLiveAgentTitle(patch.title, item.target.agent, [item.target.sessionId, termId]) !==
          undefined
      const titleNewer =
        !item.titleLocked &&
        titleSafe &&
        patch.titleSeq !== undefined &&
        patch.titleSeq > startedAtLiveSeq &&
        !hasManualTerminalTitle(item.target.workspaceId, termId, item.target.agent, item.label)
      const applyTitle = titleNewer && patch.title !== item.label
      const usedUnscoped =
        (stateNewer && patch.stateUnscoped) || (titleNewer && patch.titleUnscoped)
      const usedRawAliases = mergeRawAliases(undefined, [
        stateNewer ? patch.stateRawAlias : undefined,
        titleNewer ? patch.titleRawAlias : undefined
      ])
      const needsOriginalTracking =
        applyState || applyTitle || usedUnscoped || usedRawAliases !== undefined
      if (!needsOriginalTracking) {
        return item
      }
      setLivePatchedOriginal(
        `pin|${pinTargetKey(item.target)}`,
        item.target.sessionId,
        {
          label: item.label,
          agentState: item.agentState,
          baselineLiveSeq: startedAtLiveSeq,
          ...(usedUnscoped ? { unscoped: true } : {}),
          ...(usedRawAliases !== undefined ? { rawAliases: usedRawAliases } : {})
        },
        true
      )
      if (!applyState && !applyTitle) {
        return item
      }
      return {
        ...item,
        ...(applyState ? { agentState: patch.state } : {}),
        ...(applyTitle ? { label: patch.title } : {})
      }
    })
  }

  function overlayLivePatchesOnCandidates(
    items: PinCandidate[],
    startedAtLiveSeq: number,
    otherCandidates: readonly PinCandidate[],
    scope: 'focused' | 'browse'
  ): PinCandidate[] {
    for (const item of items) {
      deleteLivePatchedOriginal(`${scope}|${pinTargetKey(item.target)}`)
    }
    items = overlayTerminalPatches(items, startedAtLiveSeq)
    if (liveSessionPatches.size === 0) {
      return items
    }
    const { scopedKeys, unscopedSessionIds } = collectAmbiguitySets(items, pins, otherCandidates)
    const { knownIds, aliasMap } = buildOverlayWorkspaceIndex(items)
    reconcileLiveTerminalAliases(knownIds, aliasMap, unscopedSessionIds)
    const itemSessionIds = new Set<string>()
    for (const item of items) {
      if (item.target.kind === 'session' && !item.target.hostId?.startsWith('runtime:')) {
        itemSessionIds.add(item.target.sessionId)
      }
    }
    const preIndexedRawPatches = buildCanonicalRawPatchIndex(itemSessionIds, knownIds, aliasMap)
    return items.map((item) => {
      if (item.target.kind !== 'session' || item.target.hostId?.startsWith('runtime:')) {
        return item
      }
      const sKey = sessionPatchKey(item.target.workspaceId, item.target.sessionId)
      if (scopedKeys.has(sKey)) {
        return item
      }
      const patch = resolveMergedLivePatch(
        item.target.workspaceId,
        item.target.sessionId,
        isUnscopedSessionAmbiguous(item.target.sessionId, unscopedSessionIds, item.target.workspaceId),
        knownIds,
        aliasMap,
        preIndexedRawPatches
      )
      if (!patch) {
        return item
      }
      const stateNewer =
        patch.state !== undefined &&
        patch.stateSeq !== undefined &&
        patch.stateSeq > startedAtLiveSeq
      const applyState = stateNewer && patch.state !== undefined && item.agentState !== patch.state
      const termId =
        patch.terminalId ?? findTerminalIdForSession(item.target.workspaceId, item.target.sessionId)
      const titleSafe =
        patch.title !== undefined &&
        sanitizeLiveAgentTitle(patch.title, item.target.agent, [item.target.sessionId, termId]) !==
          undefined
      const titleNewer =
        !item.titleLocked &&
        titleSafe &&
        patch.titleSeq !== undefined &&
        patch.titleSeq > startedAtLiveSeq &&
        !hasManualTerminalTitle(item.target.workspaceId, termId, item.target.agent, item.label)
      const applyTitle = titleNewer && patch.title !== item.label
      const usedUnscoped =
        (stateNewer && patch.stateUnscoped) || (titleNewer && patch.titleUnscoped)
      const usedRawAliases = mergeRawAliases(undefined, [
        stateNewer ? patch.stateRawAlias : undefined,
        titleNewer ? patch.titleRawAlias : undefined
      ])
      const needsOriginalTracking =
        applyState || applyTitle || usedUnscoped || usedRawAliases !== undefined
      if (!needsOriginalTracking) {
        return item
      }
      setLivePatchedOriginal(
        `${scope}|${pinTargetKey(item.target)}`,
        item.target.sessionId,
        {
          label: item.label,
          agentState: item.agentState,
          baselineLiveSeq: startedAtLiveSeq,
          ...(usedUnscoped ? { unscoped: true } : {}),
          ...(usedRawAliases !== undefined ? { rawAliases: usedRawAliases } : {})
        },
        true
      )
      if (!applyState && !applyTitle) {
        return item
      }
      return {
        ...item,
        ...(applyState ? { agentState: patch.state } : {}),
        ...(applyTitle ? { label: patch.title } : {})
      }
    })
  }

  function pruneObsoleteLivePatches(settledStartedAtLiveSeq: number): void {
    let pruneCeiling = settledStartedAtLiveSeq
    for (const activeStart of activeFetchStartSeqs.values()) {
      if (activeStart < pruneCeiling) {
        pruneCeiling = activeStart
      }
    }
    for (const [, orig] of livePatchedOriginals.entries()) {
      if (orig.baselineLiveSeq < pruneCeiling) {
        pruneCeiling = orig.baselineLiveSeq
      }
    }
    for (const [key, patch] of Array.from(liveSessionPatches.entries())) {
      const maxSeq = Math.max(
        patch.stateSeq ?? 0,
        patch.titleSeq ?? 0,
        patch.sessionStateSeq ?? 0,
        patch.sessionTitleSeq ?? 0
      )
      if (maxSeq <= pruneCeiling) {
        deleteLiveSessionPatch(key)
      }
    }
  }

  function clearPendingFocusRestore(): void {
    pendingFocusRestore = null
    lastRestoredFocusEl = null
  }

  function hasInFlightRender(): boolean {
    return (
      pinsFetchInFlight > 0 ||
      refreshing ||
      manualRefreshInFlight > 0 ||
      workspacesLoading ||
      candidatesLoading ||
      focusedLoading ||
      inFlightEventRevision !== -1 ||
      pendingWriteRefreshCount > 0
    )
  }

  function applyPendingFocusRestore(): void {
    if (disposed || activeDialog !== null || pendingFocusRestore === null) {
      return
    }
    if (typeof doc.hasFocus === 'function' && !doc.hasFocus()) {
      clearPendingFocusRestore()
      return
    }
    let target: HTMLElement | null
    if (pendingFocusRestore.kind === 'row') {
      const rowButton = focusTargets.get(pendingFocusRestore.focusKey) as
        | HTMLButtonElement
        | undefined
      target =
        rowButton && !rowButton.disabled
          ? rowButton
          : (sectionToggleButtons.quickPin ?? refreshButton)
    } else {
      target =
        pendingFocusRestore.kind === 'unpin'
          ? (unpinButtons.get(pendingFocusRestore.targetKey) ??
            sectionToggleButtons.pinned ??
            refreshButton)
          : (sectionToggleButtons.pinned ?? refreshButton)
    }
    lastRestoredFocusEl = target ?? null
    target?.focus()
    if (!hasInFlightRender()) {
      pendingFocusRestore = null
    }
  }


  function syncTheme(theme: FrameTheme): void {
    const htmlEl = doc.documentElement
    if (htmlEl && htmlEl.classList) {
      htmlEl.classList.remove('light', 'dark')
      htmlEl.classList.add(theme.colorScheme)
    }
    shellEl.setAttribute('data-theme', theme.colorScheme)
  }

  function createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
  ): HTMLElementTagNameMap[K] {
    const el = doc.createElement(tag)
    if (className) {
      el.className = className
    }
    if (text !== undefined) {
      el.textContent = text
    }
    return el
  }

  function createBadge(text: string): HTMLElement {
    const badge = createEl('span', 'gp-badge')
    badge.appendChild(createEl('span', undefined, text))
    return badge
  }

  function createTargetIcon(pin: PinListItem, kindLabel: string): HTMLElement {
    const agent = pin.agent ?? (pin.target.kind === 'session' ? pin.target.agent : undefined)
    let iconKind: TargetIconKind = 'terminal'
    let accessibleLabel = kindLabel
    if (agent) {
      const harnessKind = normalizeHarnessKind(agent)
      iconKind = harnessKind
      const harnessName =
        harnessKind !== 'generic'
          ? HARNESS_DISPLAY_NAMES[harnessKind]
          : formatSafeGenericHarnessName(agent)
      accessibleLabel = harnessName
        ? tr.t('context.harnessKind', { harness: harnessName, kind: kindLabel })
        : kindLabel
    }
    const wrap = createEl('span', 'gp-target-icon')
    wrap.setAttribute('role', 'img')
    wrap.setAttribute('aria-label', accessibleLabel)
    wrap.setAttribute('title', accessibleLabel)
    wrap.setAttribute('data-testid', 'pin-target-icon')
    wrap.setAttribute('data-icon-kind', iconKind)
    wrap.appendChild(createSvgIcon(doc, 14, TARGET_ICON_SHAPES[iconKind], iconKind === 'codex' ? 24 : 16))
    return wrap
  }

  function populateStatusPill(pill: HTMLElement, status: StatusPillKind, iconOnly: boolean): void {
    const labelKey: MessageKey =
      status === 'unavailable' || status === 'unverified'
        ? (`availability.${status}` as MessageKey)
        : (`agentState.${status}` as MessageKey)
    pill.className = `gp-status-pill gp-status-${status}`
    pill.setAttribute('data-testid', 'pin-status-pill')
    pill.setAttribute('data-status', status)

    const iconWrap = createEl('span', 'gp-status-icon')
    iconWrap.setAttribute('aria-hidden', 'true')
    iconWrap.appendChild(
      status === 'working'
        ? createBrailleLoader(doc)
        : createSvgIcon(doc, 12, STATUS_ICON_SHAPES[status], 24)
    )
    const statusText = tr.t(labelKey)
    if (iconOnly) {
      pill.setAttribute('role', 'img')
      pill.setAttribute('aria-label', statusText)
      pill.setAttribute('title', statusText)
      pill.replaceChildren(iconWrap)
      return
    }
    pill.replaceChildren(iconWrap, createEl('span', undefined, statusText))
  }

  function createStatusPill(status: StatusPillKind, iconOnly = false): HTMLElement {
    const pill = createEl('span')
    populateStatusPill(pill, status, iconOnly)
    return pill
  }

  /** Icon-only pinned-row action; while busy a spinner takes the icon's place in the fixed box. */
  function createPinActionButton(
    className: string,
    shapes: readonly SvgShape[],
    label: string,
    busy: boolean
  ): HTMLButtonElement {
    const button = createEl('button', `gp-btn gp-btn-ghost gp-pin-action ${className}`)
    button.type = 'button'
    button.draggable = false
    button.setAttribute('aria-label', label)
    button.setAttribute('title', label)
    button.appendChild(
      busy ? createEl('span', 'gp-spinner gp-btn-spinner') : createSvgIcon(doc, 13, shapes, 24)
    )
    return button
  }

  function updateRenderedStatusInPlace(
    scope: 'pin' | 'focused' | 'browse',
    targetKey: string,
    nextState: AgentActivityState | undefined
  ): boolean {
    if (scope === 'pin') {
      if (!expandedSections.pinned) {
        return true
      }
      const slot = renderedPinStatusSlots.get(targetKey)
      if (!slot) {
        return true
      }
      if (nextState !== undefined) {
        if (slot.pill) {
          populateStatusPill(slot.pill, nextState, true)
          return true
        }
        const pill = createStatusPill(nextState, true)
        slot.container.appendChild(pill)
        slot.pill = pill
        return true
      }
      if (slot.pill) {
        slot.pill.remove()
        slot.pill = null
      }
      return true
    }
    if (scope === 'focused') {
      if (!expandedSections.quickPin) {
        return true
      }
      const slot = renderedFocusedStatusSlots.get(targetKey)
      if (!slot) {
        return true
      }
      if (nextState !== undefined) {
        if (slot.pill) {
          populateStatusPill(slot.pill, nextState, false)
          return true
        }
        const pill = createStatusPill(nextState)
        slot.container.appendChild(pill)
        slot.pill = pill
        return true
      }
      if (slot.pill) {
        slot.pill.remove()
        slot.pill = null
      }
      return true
    }
    if (!expandedSections.browse) {
      return true
    }
    const slot = renderedBrowseOptionSlots.get(targetKey)
    if (!slot) {
      return true
    }
    const stateSuffix = nextState
      ? ` · ${tr.t(`agentState.${nextState}` as MessageKey)}`
      : ''
    slot.option.textContent = boundLabel(`${slot.basePrefix}${stateSuffix}`)
    return true
  }

  function flushLiveUiUpdateBatch(batch: LiveUiUpdateBatch): void {
    if (!batch.changed) {
      return
    }
    if (batch.needsFullRender) {
      render()
      return
    }
    for (const u of batch.statusOnlyUpdates) {
      if (!updateRenderedStatusInPlace(u.scope, u.targetKey, u.nextState)) {
        render()
        return
      }
    }
  }

  /**
   * The worker resolves titles an event cannot: ones the panel refuses to apply (commands,
   * embedded paths) and ones the event omits while a target still shows a generic name.
   */
  function scheduleTitleResync(
    refs: readonly ActiveSessionTargetRef[],
    state: AgentActivityState,
    title: unknown
  ): void {
    const { target } = refs[0]!
    const trimmed = typeof title === 'string' ? title.trim() : ''
    const newTitle = isGenericSessionLabel(trimmed, target.agent) ? '' : trimmed
    if (newTitle === '' && !refs.some((ref) => isGenericSessionLabel(ref.label, target.agent))) {
      return
    }
    queueTitleResync(target, newTitle === '' ? `state:${state}` : `title:${newTitle}`)
  }

  /** Debounced; an identical request for a target stays quiet for `TITLE_RESYNC_RETRY_MS`. */
  function queueTitleResync(target: PinTarget, event: string): void {
    const targetKey = pinTargetKey(target)
    const seen = titleResyncSeen.get(targetKey)
    if (seen?.event === event && Date.now() - seen.at < TITLE_RESYNC_RETRY_MS) {
      return
    }
    setBoundedMapEntry(titleResyncSeen, targetKey, { event, at: Date.now() }, MAX_LIVE_CACHE_ENTRIES)
    titleResyncTargets.set(targetKey, target)
    titleResyncTimer ??= setTimeout(flushTitleResync, TITLE_RESYNC_DELAY_MS)
  }

  function flushTitleResync(): void {
    titleResyncTimer = undefined
    // A list read already in flight would replace a relabel with what it saw earlier.
    if (activeFetchStartSeqs.size > 0) {
      titleResyncTimer = setTimeout(flushTitleResync, TITLE_RESYNC_DELAY_MS)
      return
    }
    const byRead = new Map<string, PinTarget[]>()
    for (const target of titleResyncTargets.values()) {
      // Candidates are terminals only, so legacy session pins share one local list read.
      const key =
        target.kind === 'session' ? 'session' : workspaceKey(target.hostId, target.workspaceId)
      byRead.set(key, [...(byRead.get(key) ?? []), target])
    }
    titleResyncTargets.clear()
    if (!disposed) {
      for (const targets of byRead.values()) {
        void resyncTitles(targets)
      }
    }
  }

  /** Reads one workspace (legacy session pins: the local list) and updates the rows in place. */
  async function resyncTitles(targets: PinTarget[]): Promise<void> {
    const { kind, hostId, workspaceId } = targets[0]!
    const keys = targets.map(pinTargetKey)
    const version = ++titleVersion
    for (const key of keys) {
      setBoundedMapEntry(titleVersions, key, version, MAX_LIVE_CACHE_ENTRIES)
    }
    const listGeneration = () => `${pinsRefreshSeq} ${focusedFetchSeq} ${candidatesFetchSeq}`
    const generation = listGeneration()
    const startedAtLiveSeq = liveStatusSeq
    let reply
    try {
      reply =
        kind === 'session'
          ? await frameApi.plugin.request('pins.list', LOCAL_SCOPE, { signal })
          : await frameApi.plugin.request('pins.candidates', { hostId, workspaceId }, { signal })
    } catch {
      return
    }
    if (disposed) {
      return
    }
    // A failed agent lookup returns bare terminals, which say nothing about the tab's agent.
    if (
      'candidates' in reply &&
      reply.partialReason !== undefined &&
      reply.partialReason !== 'truncated_lookup'
    ) {
      return
    }
    const wanted = new Set(keys.filter((key) => titleVersions.get(key) === version))
    // A list read overlapped this one, so ask again once it has settled.
    if (listGeneration() !== generation || activeFetchStartSeqs.size > 0) {
      for (const target of targets) {
        if (wanted.has(pinTargetKey(target))) {
          titleResyncTargets.set(pinTargetKey(target), target)
        }
      }
      titleResyncTimer ??= setTimeout(flushTitleResync, TITLE_RESYNC_DELAY_MS)
      return
    }
    const replyRows: (TerminalRow & { disambiguator?: string })[] =
      'candidates' in reply
        ? reply.candidates
        : reply.pins.filter((pin) => pin.availability === 'available')
    const fresh = new Map(replyRows.map((row) => [pinTargetKey(row.target), row]))
    for (const target of targets) {
      const key = pinTargetKey(target)
      if (target.kind !== 'terminal' || !wanted.has(key)) {
        continue
      }
      const patch = terminalPatches.get(target.terminalId)
      const state = fresh.get(key)?.agentState
      // Another session than the pushing one is current, so its next push must read again.
      if (patch && patch.stateSeq <= startedAtLiveSeq && state !== undefined && state !== patch.state) {
        patch.sessionId = undefined
        titleResyncSeen.delete(key)
      }
    }
    let changed = false
    const relabel = <T extends TerminalRow & { disambiguator?: string }>(item: T): T => {
      const key = pinTargetKey(item.target)
      const next = wanted.has(key) ? fresh.get(key) : undefined
      if (!next) {
        return item
      }
      const isTerminal = item.target.kind === 'terminal'
      if (!isTerminal && next.label === item.label && next.titleLocked === item.titleLocked) {
        return item
      }
      const { disambiguator: _, titleLocked: _locked, ...rest } = item
      let updated = {
        ...rest,
        label: next.label,
        ...(next.titleLocked ? { titleLocked: next.titleLocked } : {}),
        ...(next.disambiguator === undefined ? {} : { disambiguator: next.disambiguator })
      } as T
      if (item.target.kind === 'terminal') {
        updated.agent = next.agent
        updated.agentState = next.agentState
        // A push newer than this read wins over its reply.
        const patch = terminalPatches.get(item.target.terminalId)
        if (patch && isTerminalPatchFor(item.target, patch)) {
          updated = applyTerminalPatch(updated, patch, startedAtLiveSeq)
        }
        if (
          updated.label === item.label &&
          updated.titleLocked === item.titleLocked &&
          updated.disambiguator === item.disambiguator &&
          updated.agent === item.agent &&
          updated.agentState === item.agentState
        ) {
          return item
        }
      }
      changed = true
      return updated
    }
    pins = pins.map(relabel)
    focusedCandidates = focusedCandidates.map((item) => {
      const next =
        'candidates' in reply && wanted.has(pinTargetKey(item.target))
          ? (fresh.get(pinTargetKey(item.target)) as PinCandidate | undefined)
          : undefined
      const relabeled = relabel(item)
      if (
        !next ||
        (next.alreadyPinned === item.alreadyPinned && next.pinnedKey === item.pinnedKey)
      ) {
        return relabeled
      }
      // A tab that changed session can leave or enter a saved session pin.
      changed = true
      const { alreadyPinned: _alreadyPinned, pinnedKey: _pinnedKey, ...rest } = relabeled
      return {
        ...rest,
        ...(next.alreadyPinned === undefined ? {} : { alreadyPinned: next.alreadyPinned }),
        ...(next.pinnedKey === undefined ? {} : { pinnedKey: next.pinnedKey })
      }
    })
    candidates = candidates.map(relabel)
    for (const pin of pins) {
      const key = pinTargetKey(pin.target)
      if (wanted.has(key) && lastFullPins.has(key)) {
        lastFullPins.set(key, pin)
      }
    }
    if (changed) {
      rebuildActiveTargetIndexes()
      render()
    }
  }

  let cachedWorkspacesByKey: {
    workspacesRef: readonly WorkspaceChoice[]
    byKey: Map<string, WorkspaceChoice>
  } | null = null
  const getWorkspacesByKey = (): Map<string, WorkspaceChoice> => {
    if (cachedWorkspacesByKey && cachedWorkspacesByKey.workspacesRef === workspaces) {
      return cachedWorkspacesByKey.byKey
    }
    const byKey = new Map<string, WorkspaceChoice>()
    for (const ws of workspaces) {
      byKey.set(workspaceKey(ws.hostId, ws.workspaceId), ws)
    }
    cachedWorkspacesByKey = { workspacesRef: workspaces, byKey }
    return byKey
  }

  function findSelectedWorkspace(): WorkspaceChoice | undefined {
    if (!selectedWorkspaceKey) {
      return undefined
    }
    return getWorkspacesByKey().get(selectedWorkspaceKey)
  }

  function clearPendingFlags(): void {
    if (!pins.some((item) => item.pending)) {
      return
    }
    pins = pins.map((item) => {
      if (!item.pending) {
        return item
      }
      const { pending: _pending, ...settled } = item
      return settled
    })
  }

  async function fetchPins(opts?: {
    clearNoticeOnSuccess?: boolean
    markRefreshing?: boolean
    /** Offers to delete the pins this full reply confirms gone; only a manual Refresh sets it. */
    promptGone?: boolean
  }): Promise<boolean> {
    if (disposed || signal.aborted) {
      return false
    }
    const seq = ++pinsRefreshSeq
    const startedAtLiveSeq = liveStatusSeq
    const fetchToken = ++nextFetchToken
    activeFetchStartSeqs.set(fetchToken, startedAtLiveSeq)
    if (opts?.promptGone) {
      pendingManualPromptGone = true
    }
    if (opts?.clearNoticeOnSuccess) {
      pendingManualClearNotice = true
    }
    if (opts?.markRefreshing && initialLoaded) {
      refreshing = true
      render()
    }

    // The local-scope reply renders first and only while this round's full reply is outstanding.
    let fullSettled = false
    let applied = false
    pinsFetchInFlight += 1
    const full = frameApi.plugin
      .request('pins.list', undefined, { signal })
      .finally(() => {
        fullSettled = true
        pinsFetchInFlight = Math.max(0, pinsFetchInFlight - 1)
      })
    frameApi.plugin.request('pins.list', LOCAL_SCOPE, { signal }).then(
      (local) => {
        if (
          !fullSettled &&
          !disposed &&
          seq === pinsRefreshSeq &&
          local.storageError === undefined &&
          local.revision >= confirmedRevision
        ) {
          applyLocalPins(local, startedAtLiveSeq)
        }
      },
      () => undefined
    )

    try {
      const result = await full
      if (disposed || seq !== pinsRefreshSeq) {
        if (!hasInFlightRender()) {
          pendingFocusRestore = null
        }
        return false
      }

      if (isStorageReadOnlyCode(result.storageError)) {
        inFlightEventRevision = -1
        pendingManualPromptGone = false
        pendingManualClearNotice = false
        storageError = result.storageError ?? 'corrupt_storage'
        discoveryStatus = result.discoveryStatus ?? null
        initialLoaded = true
        refreshing = false
        render()
        return false
      }

      if (result.revision < confirmedRevision) {
        inFlightEventRevision = -1
        pendingManualPromptGone = false
        pendingManualClearNotice = false
        clearPendingFlags()
        refreshing = false
        render()
        return false
      }

      inFlightEventRevision = -1
      confirmedRevision = Math.max(confirmedRevision, result.revision)
      pinsBaselineLiveSeq = startedAtLiveSeq
      const mergedPins = overlayLivePatchesOnPins(result.pins, startedAtLiveSeq)
      applied = true
      pins = mergedPins
      lastFullPins.clear()
      for (const item of mergedPins) {
        if (!item.pending) {
          lastFullPins.set(pinTargetKey(item.target), item)
        }
      }
      reconcileAndIndex()
      discoveryStatus = result.discoveryStatus ?? null
      storageError = null
      pinsPage = clampPage(pinsPage, mergedPins.length, PIN_PAGE_SIZE)
      initialLoaded = true
      refreshing = false

      const shouldClearNotice = pendingManualClearNotice
      const shouldPromptGone = pendingManualPromptGone
      pendingManualClearNotice = false
      pendingManualPromptGone = false

      if (shouldClearNotice) {
        notice = null
      }
      render()
      const gone = mergedPins.filter((pin) => pin.confirmedGone)
      if (shouldPromptGone && gone.length > 0 && pendingAction === null) {
        openPruneDialog(gone, result.revision)
      }
      return true
    } catch (error) {
      if (disposed || seq !== pinsRefreshSeq) {
        if (!hasInFlightRender()) {
          pendingFocusRestore = null
        }
        return false
      }
      inFlightEventRevision = -1
      pendingManualPromptGone = false
      pendingManualClearNotice = false
      const code = extractReasonCode(error)
      if (isStorageReadOnlyCode(code)) {
        storageError = code
      } else if (code !== 'cancelled') {
        notice = {
          tone: 'danger',
          message: tr.t('notice.operationFailed', {
            operation: tr.t('action.refresh'),
            reason: tr.formatReason(code)
          }),
          retry: 'reload'
        }
      }
      initialLoaded = true
      clearPendingFlags()
      refreshing = false
      pendingReorderFocusKey = null
      render()
      return false
    } finally {
      activeFetchStartSeqs.delete(fetchToken)
      if (applied) {
        pruneObsoleteLivePatches(startedAtLiveSeq)
      }
    }
  }

  /**
   * Shows a local-scope `pins.list` reply. A pending paired-server pin keeps its last full row
   * display fields (even across overlapping refreshes) while marking `pending: true` when
   * previously unverified so stale `Unverified` pills/guidance do not linger during refresh.
   */
  function applyLocalPins(result: PinsListResult, startedAtLiveSeq: number): void {
    pinsBaselineLiveSeq = startedAtLiveSeq
    pins = overlayLivePatchesOnPins(
      result.pins.map((item) => {
        if (!item.pending) {
          return item
        }
        const cached = lastFullPins.get(pinTargetKey(item.target))
        if (!cached) {
          return item
        }
        return cached.availability === 'unverified' ? { ...cached, pending: true } : cached
      }),
      startedAtLiveSeq
    )
    reconcileAndIndex()
    discoveryStatus = result.discoveryStatus ?? null
    storageError = null
    pinsPage = clampPage(pinsPage, pins.length, PIN_PAGE_SIZE)
    initialLoaded = true
    refreshing = refreshing || result.pins.some((item) => item.pending)
    render()
  }

  async function fetchWorkspaces(): Promise<void> {
    if (disposed || signal.aborted) {
      return
    }
    const seq = ++workspacesFetchSeq
    workspacesLoading = true
    render()

    let fullSettled = false
    const full = frameApi.plugin
      .request('pins.workspaces', undefined, { signal })
      .finally(() => {
        fullSettled = true
      })
    if (!workspacesLoaded) {
      frameApi.plugin.request('pins.workspaces', LOCAL_SCOPE, { signal }).then(
        (local) => {
          if (
            fullSettled ||
            disposed ||
            seq !== workspacesFetchSeq ||
            local.workspaces.length === 0 ||
            (local.reason !== undefined && local.reason !== 'truncated_lookup')
          ) {
            return
          }
          // Never clears a selection: the full reply alone decides which choices disappeared.
          workspaces = local.workspaces
          workspacesTruncated = local.truncated
          workspacesReason = local.reason ?? null
          workspacesPage = clampPage(workspacesPage, local.workspaces.length, SELECT_PAGE_SIZE)
          workspacesLoaded = true
          workspacesPartial = true
          reconcileAndIndex()
          render()
        },
        () => undefined
      )
    }

    try {
      const result = await full
      if (disposed || seq !== workspacesFetchSeq) {
        return
      }
      workspaces = result.workspaces
      workspacesTruncated = result.truncated
      workspacesReason = result.reason ?? null
      workspacesPartial = false
      workspacesPage = clampPage(workspacesPage, result.workspaces.length, SELECT_PAGE_SIZE)
      workspacesLoaded = true
      workspacesLoading = false

      if (selectedWorkspaceKey && !getWorkspacesByKey().has(selectedWorkspaceKey)) {
        candidatesFetchSeq += 1
        selectedWorkspaceKey = null
        candidates = []
        candidatesLoadedWorkspaceKey = null
        candidatesLoading = false
        candidatesTruncated = false
        candidatesSessionsSupported = true
        candidatesPartialReason = null
        candidatesPage = 0
        selectedCandidateKey = null
      }
      reconcileAndIndex()
      render()
    } catch (error) {
      if (disposed || seq !== workspacesFetchSeq) {
        return
      }
      const code = extractReasonCode(error)
      if (code !== 'cancelled') {
        workspacesReason = code
      }
      workspacesLoaded = true
      workspacesLoading = false
      workspacesPartial = false
      render()
    }
  }

  async function fetchCandidatesForWorkspace(workspace: WorkspaceChoice): Promise<void> {
    if (disposed || signal.aborted) {
      return
    }
    const targetWsKey = workspaceKey(workspace.hostId, workspace.workspaceId)
    const seq = ++candidatesFetchSeq
    const startedAtLiveSeq = liveStatusSeq
    const fetchToken = ++nextFetchToken
    activeFetchStartSeqs.set(fetchToken, startedAtLiveSeq)
    const isSameWorkspaceRefresh = candidatesLoadedWorkspaceKey === targetWsKey
    let applied = false
    candidatesLoading = true
    if (!isSameWorkspaceRefresh) {
      candidatesPartialReason = null
      render()
    }

    try {
      const result = await frameApi.plugin.request(
        'pins.candidates',
        { hostId: workspace.hostId, workspaceId: workspace.workspaceId },
        { signal }
      )
      if (disposed || seq !== candidatesFetchSeq || selectedWorkspaceKey !== targetWsKey) {
        return
      }
      browseBaselineLiveSeq = startedAtLiveSeq
      candidates = overlayLivePatchesOnCandidates(
        result.candidates,
        startedAtLiveSeq,
        focusedCandidates,
        'browse'
      )
      applied = true
      reconcileAndIndex()
      candidatesLoadedWorkspaceKey = targetWsKey
      candidatesTruncated = result.truncated
      candidatesSessionsSupported = result.sessionsSupported
      candidatesPartialReason = result.partialReason ?? null
      candidatesPage = clampPage(candidatesPage, candidates.length, SELECT_PAGE_SIZE)
      candidatesLoading = false

      if (selectedCandidateKey) {
        const pinnedKeys = getPinnedTargetKeys()
        const stillSelectable = candidates.some(
          (candidate) =>
            pinTargetKey(candidate.target) === selectedCandidateKey &&
            !candidate.alreadyPinned &&
            !pinnedKeys.has(selectedCandidateKey!)
        )
        if (!stillSelectable) {
          selectedCandidateKey = null
        }
      }
      render()
    } catch (error) {
      if (disposed || seq !== candidatesFetchSeq || selectedWorkspaceKey !== targetWsKey) {
        return
      }
      const code = extractReasonCode(error)
      candidates = []
      candidatesLoadedWorkspaceKey = targetWsKey
      candidatesTruncated = false
      candidatesSessionsSupported = true
      candidatesPartialReason = code === 'cancelled' ? null : code
      candidatesLoading = false
      rebuildActiveTargetIndexes()
      render()
    } finally {
      activeFetchStartSeqs.delete(fetchToken)
      if (applied) {
        pruneObsoleteLivePatches(startedAtLiveSeq)
      }
    }
  }

  function clearFocusedWorkspace(): void {
    focusedFetchSeq += 1
    focusedWorkspace = null
    focusedCandidates = []
    focusedLoaded = true
    focusedLoading = false
    focusedTruncated = false
    focusedSessionsSupported = true
    focusedPartialReason = null
    focusedPage = 0
    rebuildActiveTargetIndexes()
    render()
  }

  async function fetchFocused(): Promise<void> {
    if (disposed || signal.aborted) {
      return
    }
    const seq = ++focusedFetchSeq
    const startedAtLiveSeq = liveStatusSeq
    const fetchToken = ++nextFetchToken
    activeFetchStartSeqs.set(fetchToken, startedAtLiveSeq)
    let applied = false
    focusedLoading = true
    render()

    let fullSettled = false
    const full = frameApi.plugin
      .request('pins.focused', undefined, { signal })
      .finally(() => {
        fullSettled = true
      })
    // The local reply fills an empty card or refreshes the workspace already shown. It never
    // replaces a different shown workspace (such as a paired one the Host API cannot see): only a
    // confirmed switch, which empties the card first, or the full reply does that.
    frameApi.plugin.request('pins.focused', LOCAL_SCOPE, { signal }).then(
      (local) => {
        const shown = focusedWorkspace
        if (
          fullSettled ||
          disposed ||
          seq !== focusedFetchSeq ||
          local.workspace === null ||
          (shown !== null &&
            (shown.hostId !== local.workspace.hostId ||
              shown.workspaceId !== local.workspace.workspaceId))
        ) {
          return
        }
        focusedWorkspace = local.workspace
        if (
          lastFocusedTerminals !== null &&
          !local.workspace.hostId?.startsWith('runtime:') &&
          local.workspace.workspaceId !== lastFocusedTerminals.workspaceId &&
          matchesWorkspaceIdOrDelimited(
            local.workspace.workspaceId,
            lastFocusedTerminals.workspaceId,
            undefined
          )
        ) {
          setBoundedMapEntry(
            knownWorkspaceTerminals,
            local.workspace.workspaceId,
            buildWorkspaceTerminalIndex(lastFocusedTerminals.terminalTitles),
            MAX_KNOWN_WORKSPACES
          )
        }
        focusedBaselineLiveSeq = startedAtLiveSeq
        focusedCandidates = overlayLivePatchesOnCandidates(
          local.candidates,
          startedAtLiveSeq,
          candidates,
          'focused'
        )
        reconcileAndIndex()
        focusedTruncated = local.truncated
        focusedSessionsSupported = local.sessionsSupported
        focusedPartialReason = local.partialReason ?? null
        focusedPage =
          shown === null ? 0 : clampPage(focusedPage, focusedCandidates.length, PIN_PAGE_SIZE)
        focusedLoaded = true
        render()
      },
      () => undefined
    )

    try {
      const result = await full
      if (disposed || seq !== focusedFetchSeq) {
        return
      }
      const workspaceChanged =
        focusedWorkspace?.workspaceId !== result.workspace?.workspaceId ||
        focusedWorkspace?.hostId !== result.workspace?.hostId

      focusedWorkspace = result.workspace
      if (
        result.workspace !== null &&
        lastFocusedTerminals !== null &&
        !result.workspace.hostId?.startsWith('runtime:') &&
        result.workspace.workspaceId !== lastFocusedTerminals.workspaceId &&
        matchesWorkspaceIdOrDelimited(
          result.workspace.workspaceId,
          lastFocusedTerminals.workspaceId,
          undefined
        )
      ) {
        setBoundedMapEntry(
          knownWorkspaceTerminals,
          result.workspace.workspaceId,
          buildWorkspaceTerminalIndex(lastFocusedTerminals.terminalTitles),
          MAX_KNOWN_WORKSPACES
        )
      }
      focusedBaselineLiveSeq = startedAtLiveSeq
      focusedCandidates = overlayLivePatchesOnCandidates(
        result.candidates,
        startedAtLiveSeq,
        candidates,
        'focused'
      )
      applied = true
      reconcileAndIndex()
      focusedTruncated = result.truncated
      focusedSessionsSupported = result.sessionsSupported
      focusedPartialReason = result.partialReason ?? null
      focusedPage = workspaceChanged
        ? 0
        : clampPage(focusedPage, focusedCandidates.length, PIN_PAGE_SIZE)
      focusedLoaded = true
      focusedLoading = false
      render()
    } catch (error) {
      if (disposed || seq !== focusedFetchSeq) {
        return
      }
      const rawCode =
        error !== null &&
        typeof error === 'object' &&
        typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : undefined
      const code = extractReasonCode(error)
      focusedWorkspace = null
      focusedCandidates = []
      focusedTruncated = false
      focusedSessionsSupported = true
      focusedPartialReason = code === 'cancelled' || rawCode === 'unknown_method' ? null : code
      focusedPage = 0
      focusedLoaded = true
      focusedLoading = false
      rebuildActiveTargetIndexes()
      render()
    } finally {
      activeFetchStartSeqs.delete(fetchToken)
      if (applied) {
        pruneObsoleteLivePatches(startedAtLiveSeq)
      }
    }
  }

  async function handleRefresh(clearNotice = true): Promise<void> {
    if (pendingAction !== null || disposed) {
      return
    }
    clearPendingFocusRestore()
    liveAnnouncement = ''
    reorderAnnouncementRevision = -1
    const selectedWs = findSelectedWorkspace()
    manualRefreshInFlight += 1
    if (initialLoaded) {
      render()
    }
    const jobs: Promise<unknown>[] = [
      fetchPins({ clearNoticeOnSuccess: clearNotice, markRefreshing: true, promptGone: true }),
      fetchFocused(),
      fetchWorkspaces()
    ]
    if (selectedWs) {
      jobs.push(fetchCandidatesForWorkspace(selectedWs))
    }
    try {
      await Promise.all(jobs)
    } finally {
      manualRefreshInFlight = Math.max(0, manualRefreshInFlight - 1)
      if (!disposed) {
        render()
      }
    }
  }

  /** Re-reads pins and live targets after this panel's write unless a `pins.changed` already did. */
  async function refreshAfterWrite(revision: number): Promise<void> {
    if (revision <= handledEventRevision) {
      return
    }
    const selectedWs = findSelectedWorkspace()
    const followUps: Promise<unknown>[] = [fetchPins({ clearNoticeOnSuccess: false }), fetchFocused()]
    if (selectedWs) {
      followUps.push(fetchCandidatesForWorkspace(selectedWs))
    }
    await Promise.all(followUps)
  }

  async function addPinCandidate(
    candidate: PinCandidate,
    opts?: { clearSelectedCandidate?: boolean; returnFocus?: FocusRestore }
  ): Promise<void> {
    if (disposed || signal.aborted || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
      return
    }
    const candidateKey = pinTargetKey(candidate.target)
    const pinnedKeys = getPinnedTargetKeys()
    if (candidate.alreadyPinned || pinnedKeys.has(candidateKey)) {
      notice = {
        tone: 'neutral',
        message: tr.t('notice.alreadyPinned', { label: candidate.label })
      }
      render()
      return
    }

    pendingAction = { kind: 'add', targetKey: candidateKey, label: candidate.label }
    clearPendingFocusRestore()
    render()

    try {
      const result = await frameApi.plugin.request(
        'pins.add',
        { target: candidate.target },
        { signal }
      )
      if (disposed) {
        return
      }
      pendingAction = null
      pendingFocusRestore = opts?.returnFocus ?? pendingFocusRestore

      if (result.reason) {
        if (isStorageReadOnlyCode(result.reason)) {
          storageError = result.reason
        }
        notice = {
          tone: 'danger',
          message: tr.t('notice.operationFailed', {
            operation: tr.t('action.pin'),
            reason: tr.formatReason(result.reason)
          })
        }
        render()
        return
      }

      if (result.revision > confirmedRevision) {
        confirmedRevision = result.revision
      }

      if (result.added) {
        if (opts?.clearSelectedCandidate) {
          selectedCandidateKey = null
        }
        notice = {
          tone: 'success',
          message: tr.t('notice.pinAdded', { label: candidate.label })
        }
      } else {
        notice = {
          tone: 'neutral',
          message: tr.t('notice.alreadyPinned', { label: candidate.label })
        }
      }
      pendingWriteRefreshCount += 1
      try {
        render()
        await refreshAfterWrite(result.revision)
      } finally {
        pendingWriteRefreshCount = Math.max(0, pendingWriteRefreshCount - 1)
        if (!hasInFlightRender()) {
          pendingFocusRestore = null
        }
      }
    } catch (error) {
      if (disposed) {
        return
      }
      pendingAction = null
      pendingFocusRestore = opts?.returnFocus ?? pendingFocusRestore
      const code = extractReasonCode(error)
      if (isStorageReadOnlyCode(code)) {
        storageError = code
      }
      notice = {
        tone: 'danger',
        message: tr.t('notice.operationFailed', {
          operation: tr.t('action.pin'),
          reason: tr.formatReason(code)
        })
      }
      render()
    }
  }

  async function handleFocus(pin: PinListItem): Promise<void> {
    if (disposed || signal.aborted || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
      return
    }
    const targetKey = pinTargetKey(pin.target)
    pendingAction = { kind: 'focus', targetKey, label: pin.label }
    clearPendingFocusRestore()
    render()

    try {
      const result = await frameApi.plugin.request(
        'pins.focus',
        { target: pin.target },
        { signal, timeoutMs: FOCUS_REQUEST_TIMEOUT_MS }
      )
      if (disposed) {
        return
      }
      pendingAction = null

      if (result.focused) {
        notice = null
        render()
        return
      }

      if (result.reason === 'focus_not_confirmed') {
        notice = {
          tone: 'warning',
          message: tr.t('notice.focusNotConfirmed', { label: pin.label }),
          retry: 'focus',
          retryPin: pin
        }
        render()
        return
      }

      notice = {
        tone: 'warning',
        message: tr.t('notice.operationFailed', {
          operation: tr.t('action.jump'),
          reason: tr.formatReason(result.reason)
        }),
        retry: 'refresh'
      }
      render()
    } catch (error) {
      if (disposed) {
        return
      }
      pendingAction = null
      const code = extractReasonCode(error)
      notice = {
        tone: 'danger',
        message: tr.t('notice.operationFailed', {
          operation: tr.t('action.jump'),
          reason: tr.formatReason(code)
        }),
        retry: 'focus',
        retryPin: pin
      }
      render()
    }
  }

  async function handleRemove(pin: PinListItem, returnFocus?: FocusRestore): Promise<void> {
    if (disposed || signal.aborted || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
      return
    }
    const targetKey = pinTargetKey(pin.target)
    pendingAction = { kind: 'remove', targetKey, label: pin.label }
    render()

    try {
      const result = await frameApi.plugin.request(
        'pins.remove',
        { target: pin.target },
        { signal }
      )
      if (disposed) {
        return
      }
      pendingAction = null

      if (result.reason) {
        if (isStorageReadOnlyCode(result.reason)) {
          storageError = result.reason
        }
        notice = {
          tone: 'danger',
          message: tr.t('notice.operationFailed', {
            operation: tr.t('action.unpin'),
            reason: tr.formatReason(result.reason)
          })
        }
        pendingFocusRestore = returnFocus ?? { kind: 'unpin', targetKey }
        render()
        return
      }

      const previousConfirmed = confirmedRevision
      const latestKnownRevision = Math.max(confirmedRevision, handledEventRevision)
      if (result.revision > confirmedRevision) {
        confirmedRevision = result.revision
      }

      if (result.revision >= latestKnownRevision) {
        if (result.removed && result.revision > previousConfirmed) {
          pins = pins.filter((item) => pinTargetKey(item.target) !== targetKey)
          pinsPage = clampPage(pinsPage, pins.length, PIN_PAGE_SIZE)
          rebuildActiveTargetIndexes()
        }
        notice = {
          tone: 'neutral',
          message: tr.t('notice.pinRemoved', { label: pin.label })
        }
      }

      if (result.removed) {
        focusedCandidates = focusedCandidates.map((cand) => {
          if ((cand.pinnedKey ?? pinTargetKey(cand.target)) !== targetKey) {
            return cand
          }
          const { alreadyPinned: _alreadyPinned, pinnedKey: _pinnedKey, ...rest } = cand
          return rest
        })
      }

      pendingFocusRestore = returnFocus ?? { kind: 'pinnedHeader' }
      pendingWriteRefreshCount += 1
      try {
        render()
        await refreshAfterWrite(result.revision)
      } finally {
        pendingWriteRefreshCount = Math.max(0, pendingWriteRefreshCount - 1)
        if (!hasInFlightRender()) {
          pendingFocusRestore = null
        }
      }
    } catch (error) {
      if (disposed) {
        return
      }
      pendingAction = null
      const code = extractReasonCode(error)
      if (isStorageReadOnlyCode(code)) {
        storageError = code
      }
      notice = {
        tone: 'danger',
        message: tr.t('notice.operationFailed', {
          operation: tr.t('action.unpin'),
          reason: tr.formatReason(code)
        })
      }
      pendingFocusRestore = returnFocus ?? { kind: 'unpin', targetKey }
      render()
    }
  }

  async function handleReorder(
    pin: PinListItem,
    fromIndex: number,
    toIndex: number,
    opts?: { restoreFocus?: boolean }
  ): Promise<void> {
    if (
      disposed ||
      signal.aborted ||
      pendingAction !== null ||
      isStorageReadOnlyCode(storageError) ||
      pins.length <= 1 ||
      confirmedRevision < 0
    ) {
      return
    }
    const clampedTo = Math.min(Math.max(0, toIndex), pins.length - 1)
    if (clampedTo === fromIndex) {
      return
    }
    const targetKey = pinTargetKey(pin.target)
    const expectedRevision = confirmedRevision
    pendingAction = { kind: 'reorder', targetKey, label: pin.label }
    clearPendingFocusRestore()
    render()

    try {
      const result = await frameApi.plugin.request(
        'pins.reorder',
        { target: pin.target, toIndex: clampedTo, revision: expectedRevision },
        { signal }
      )
      if (disposed) {
        return
      }
      pendingAction = null

      if (result.reason) {
        if (isStorageReadOnlyCode(result.reason)) {
          storageError = result.reason
        }
        notice = {
          tone: 'danger',
          message: tr.t('notice.operationFailed', {
            operation: tr.t('action.reorder'),
            reason: tr.formatReason(result.reason)
          }),
          retry: 'refresh'
        }
        render()
        return
      }

      if (!result.reordered) {
        if (result.revision !== expectedRevision) {
          notice = {
            tone: 'warning',
            message: tr.t('notice.reorderStale'),
            retry: 'refresh'
          }
        }
        render()
        return
      }

      confirmedRevision = Math.max(confirmedRevision, result.revision)
      const currentIdx = pins.findIndex((item) => pinTargetKey(item.target) === targetKey)
      if (currentIdx !== -1) {
        const nextPins = pins.slice()
        const [moved] = nextPins.splice(currentIdx, 1)
        nextPins.splice(Math.min(clampedTo, nextPins.length), 0, moved!)
        pins = nextPins
        rebuildActiveTargetIndexes()
      }
      pinsPage = clampPage(Math.floor(clampedTo / PIN_PAGE_SIZE), pins.length, PIN_PAGE_SIZE)
      liveAnnouncement = tr.t('notice.pinReordered', {
        label: pin.label,
        position: clampedTo + 1,
        total: pins.length
      })
      reorderAnnouncementRevision = result.revision
      if (opts?.restoreFocus) {
        pendingReorderFocusKey = targetKey
      }
      render()

      await refreshAfterWrite(result.revision)
    } catch (error) {
      if (disposed) {
        return
      }
      pendingAction = null
      const code = extractReasonCode(error)
      if (isStorageReadOnlyCode(code)) {
        storageError = code
      }
      notice = {
        tone: 'danger',
        message: tr.t('notice.operationFailed', {
          operation: tr.t('action.reorder'),
          reason: tr.formatReason(code)
        }),
        retry: 'refresh'
      }
      render()
    }
  }

  /**
   * Opens one accessible in-panel `<dialog>` confirmation modal at a time.
   * Cancel/Keep is focused first and Escape closes without a return value so only explicit
   * confirmation executes the destructive action.
   */
  function openConfirmDialog(opts: {
    testId: string
    idPrefix: string
    title: string
    body: string
    items: { label: string; context: string }[]
    cancelLabel: string
    cancelTestId: string
    cancelAriaLabel?: string
    confirmLabel: string
    confirmTestId: string
    confirmAriaLabel?: string
    onConfirm: () => void
    onCancel: () => void
  }): void {
    if (disposed || signal.aborted || activeDialog !== null) {
      return
    }
    clearPendingFocusRestore()
    pendingReorderFocusKey = null
    const dialog = createEl('dialog', 'gp-dialog')
    dialog.setAttribute('data-testid', opts.testId)
    dialog.setAttribute('aria-labelledby', `${opts.idPrefix}-title`)
    dialog.setAttribute('aria-describedby', `${opts.idPrefix}-desc`)

    const title = createEl('h2', 'gp-dialog-title', opts.title)
    title.id = `${opts.idPrefix}-title`
    const description = createEl('p', 'gp-dialog-text', opts.body)
    description.id = `${opts.idPrefix}-desc`

    const list = createEl('ul', 'gp-dialog-list')
    for (const entry of opts.items) {
      const item = createEl('li', 'gp-dialog-item')
      item.appendChild(createEl('span', undefined, entry.label))
      item.appendChild(createEl('span', 'gp-dialog-item-context', entry.context))
      list.appendChild(item)
    }

    const actions = createEl('div', 'gp-dialog-actions')
    const cancelBtn = createEl('button', 'gp-btn', opts.cancelLabel)
    cancelBtn.type = 'button'
    cancelBtn.autofocus = true
    cancelBtn.setAttribute('data-testid', opts.cancelTestId)
    if (opts.cancelAriaLabel) {
      cancelBtn.setAttribute('aria-label', opts.cancelAriaLabel)
    }
    cancelBtn.addEventListener('click', () => dialog.close('cancel'))

    const confirmBtn = createEl('button', 'gp-btn gp-btn-destructive', opts.confirmLabel)
    confirmBtn.type = 'button'
    confirmBtn.setAttribute('data-testid', opts.confirmTestId)
    if (opts.confirmAriaLabel) {
      confirmBtn.setAttribute('aria-label', opts.confirmAriaLabel)
    }
    confirmBtn.addEventListener('click', () => dialog.close('confirm'))

    actions.append(cancelBtn, confirmBtn)
    dialog.append(title, description, list, actions)

    dialog.addEventListener('close', () => {
      dialog.remove()
      if (activeDialog === dialog) {
        activeDialog = null
      }
      if (disposed) {
        return
      }
      if (dialog.returnValue === 'confirm') {
        opts.onConfirm()
      } else {
        opts.onCancel()
      }
    })

    activeDialog = dialog
    root.appendChild(dialog)
    dialog.showModal()
  }

  /**
   * Asks before unpinning a single saved pin. Cancel, Escape, or disposal leaves the pin saved;
   * only Confirm Unpin sends `pins.remove` after re-checking current state and guards.
   */
  function openUnpinDialog(
    pin: PinListItem,
    displayLabel: string,
    workspaceContext: string,
    kindLabel: string,
    returnFocusKey?: string
  ): void {
    if (
      disposed ||
      signal.aborted ||
      pendingAction !== null ||
      isStorageReadOnlyCode(storageError) ||
      activeDialog !== null
    ) {
      return
    }
    const targetKey = pinTargetKey(pin.target)
    const returnFocus: FocusRestore | undefined =
      returnFocusKey === undefined ? undefined : { kind: 'row', focusKey: returnFocusKey }
    const restoreTriggerFocus = (): void => {
      pendingFocusRestore = returnFocus ?? { kind: 'unpin', targetKey }
      applyPendingFocusRestore()
    }
    openConfirmDialog({
      testId: 'unpin-dialog',
      idPrefix: 'gp-unpin',
      title: tr.t('dialog.unpinTitle'),
      body: tr.t('dialog.unpinBody'),
      items: [
        {
          label: displayLabel,
          context: boundLabel(
            tr.t('context.kindAndWorkspace', { kind: kindLabel, workspace: workspaceContext })
          )
        }
      ],
      cancelLabel: tr.t('action.cancelUnpin'),
      cancelTestId: 'unpin-cancel-btn',
      cancelAriaLabel: boundLabel(
        tr.t('aria.cancelUnpin', {
          kind: kindLabel,
          label: displayLabel,
          workspace: workspaceContext
        })
      ),
      confirmLabel: tr.t('action.confirmUnpin'),
      confirmTestId: 'unpin-confirm-btn',
      confirmAriaLabel: boundLabel(
        tr.t('aria.confirmUnpin', {
          kind: kindLabel,
          label: displayLabel,
          workspace: workspaceContext
        })
      ),
      onConfirm: () => {
        if (signal.aborted || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
          pendingFocusRestore = returnFocus ?? { kind: 'pinnedHeader' }
          applyPendingFocusRestore()
          return
        }
        if (!pins.some((item) => pinTargetKey(item.target) === targetKey)) {
          notice = { tone: 'neutral', message: tr.formatReason('not_saved') }
          pendingFocusRestore = returnFocus ?? { kind: 'pinnedHeader' }
          render()
          return
        }
        void handleRemove(pin, returnFocus)
      },
      onCancel: restoreTriggerFocus
    })
  }

  /**
   * Asks before deleting pins a manual Refresh confirmed gone. Keep, Escape, or disposal leaves
   * every pin saved; only Delete removes exactly these targets, and only at `revision`.
   */
  function openPruneDialog(gone: PinListItem[], revision: number): void {
    // The modal makes the panel inert, so only a programmatic refresh can reach an open dialog.
    if (activeDialog !== null || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
      return
    }
    const items = gone.map((pin) => {
      const label = pin.label.toLowerCase()
      const hasCollision = gone.filter((other) => other.label.toLowerCase() === label).length > 1
      return {
        label: boundLabel(
          formatTargetLabel(
            tr,
            pin.label,
            pin.disambiguator,
            targetShortFallbackId(pin.target),
            hasCollision
          )
        ),
        context: boundLabel(
          tr.t('context.kindAndWorkspace', {
            kind: tr.t(pin.target.kind === 'session' ? 'kind.session' : 'kind.terminal'),
            workspace: formatWorkspaceContext(tr, pin.workspaceName, pin.projectName, pin.hostLabel)
          })
        )
      }
    })

    async function prunePins(targets: PinTarget[]): Promise<void> {
      if (signal.aborted || pendingAction !== null || isStorageReadOnlyCode(storageError)) {
        return
      }
      pendingAction = { kind: 'prune' }
      render()
      try {
        const result = await frameApi.plugin.request('pins.prune', { targets, revision }, { signal })
        if (disposed) {
          return
        }
        pendingAction = null
        if (result.reason) {
          if (isStorageReadOnlyCode(result.reason)) {
            storageError = result.reason
          }
          notice = {
            tone: 'danger',
            message: tr.t('notice.operationFailed', {
              operation: tr.t('action.deletePins'),
              reason: tr.formatReason(result.reason)
            })
          }
        } else if (!result.removed) {
          notice = { tone: 'warning', message: tr.t('notice.pruneStale'), retry: 'refresh' }
        } else {
          confirmedRevision = Math.max(confirmedRevision, result.revision)
          notice = { tone: 'neutral', message: tr.t('notice.pinsDeleted', { count: targets.length }) }
        }
        render()
        refreshButton?.focus()
        if (result.removed) {
          await refreshAfterWrite(result.revision)
        }
      } catch (error) {
        if (disposed) {
          return
        }
        pendingAction = null
        const code = extractReasonCode(error)
        if (isStorageReadOnlyCode(code)) {
          storageError = code
        }
        notice = {
          tone: 'danger',
          message: tr.t('notice.operationFailed', {
            operation: tr.t('action.deletePins'),
            reason: tr.formatReason(code)
          })
        }
        render()
        refreshButton?.focus()
      }
    }

    openConfirmDialog({
      testId: 'prune-dialog',
      idPrefix: 'gp-prune',
      title: tr.t('dialog.pruneTitle', { count: gone.length }),
      body: tr.t('dialog.pruneBody'),
      items,
      cancelLabel: tr.t('action.keepPins'),
      cancelTestId: 'prune-keep-btn',
      confirmLabel: tr.t('action.deletePins'),
      confirmTestId: 'prune-delete-btn',
      onConfirm: () => void prunePins(gone.map((pin) => pin.target)),
      onCancel: () => refreshButton?.focus()
    })
  }

  function renderBanner(
    tone: PanelTone,
    message: string,
    actions?: { label: string; ariaLabel?: string; onClick: () => void }[],
    dismissible = false,
    focusPrefix?: string
  ): HTMLElement {
    const cls = tone === 'neutral' ? 'gp-banner' : `gp-banner gp-banner-${tone}`
    const banner = createEl('div', cls)
    banner.setAttribute('role', tone === 'danger' ? 'alert' : 'status')

    const topRow = createEl('div', 'gp-banner-row')
    topRow.appendChild(createEl('p', 'gp-banner-text', message))
    if (dismissible) {
      const rawClose = createEl('button', 'gp-btn gp-btn-ghost gp-btn-xs', '×')
      const closeBtn = focusPrefix
        ? registerFocusTarget(`${focusPrefix}:dismiss`, rawClose)
        : rawClose
      closeBtn.type = 'button'
      closeBtn.setAttribute('aria-label', tr.t('aria.dismissNotice'))
      closeBtn.addEventListener('click', () => {
        notice = null
        render()
      })
      topRow.appendChild(closeBtn)
    }
    banner.appendChild(topRow)

    if (actions && actions.length > 0) {
      const actionsRow = createEl('div', 'gp-banner-actions')
      actions.forEach((act, idx) => {
        const rawBtn = createEl('button', 'gp-btn gp-btn-xs', act.label)
        const btn = focusPrefix
          ? registerFocusTarget(`${focusPrefix}:action:${idx}:${act.label}`, rawBtn)
          : rawBtn
        btn.type = 'button'
        if (act.ariaLabel) {
          btn.setAttribute('aria-label', act.ariaLabel)
        }
        btn.disabled = pendingAction !== null
        btn.addEventListener('click', act.onClick)
        actionsRow.appendChild(btn)
      })
      banner.appendChild(actionsRow)
    }
    return banner
  }

  function renderPagination(
    page: number,
    totalItems: number,
    pageSize: number,
    sectionName: string,
    onPageChange: (next: number) => void
  ): HTMLElement | null {
    const totalPages = Math.ceil(totalItems / pageSize)
    if (totalPages <= 1) {
      return null
    }
    const safePage = clampPage(page, totalItems, pageSize)
    const row = createEl('div', 'gp-pagination')

    const prevBtn = registerFocusTarget(
      `page-prev:${sectionName}`,
      createEl('button', 'gp-btn gp-btn-xs', tr.t('pagination.previous'))
    )
    prevBtn.type = 'button'
    prevBtn.setAttribute('aria-label', tr.t('aria.previousPage', { section: sectionName }))
    prevBtn.disabled = safePage === 0
    prevBtn.addEventListener('click', () => onPageChange(safePage - 1))

    const indicator = createEl(
      'span',
      'gp-pagination-label',
      tr.t('pagination.indicator', { page: safePage + 1, total: totalPages })
    )

    const nextBtn = registerFocusTarget(
      `page-next:${sectionName}`,
      createEl('button', 'gp-btn gp-btn-xs', tr.t('pagination.next'))
    )
    nextBtn.type = 'button'
    nextBtn.setAttribute('aria-label', tr.t('aria.nextPage', { section: sectionName }))
    nextBtn.disabled = safePage >= totalPages - 1
    nextBtn.addEventListener('click', () => onPageChange(safePage + 1))

    row.appendChild(prevBtn)
    row.appendChild(indicator)
    row.appendChild(nextBtn)
    return row
  }

  function createCollapsibleSection(
    sectionId: SectionId,
    testId: string,
    headingText: string,
    renderBody: () => HTMLElement[]
  ): HTMLElement {
    const section = createEl('section', 'gp-section')
    section.setAttribute('data-testid', testId)

    const expanded = expandedSections[sectionId]
    const bodyId = `gp-section-body-${sectionId}`
    const header = createEl('div', 'gp-section-header')
    const heading = createEl('h2', 'gp-section-title')
    const toggleBtn = registerFocusTarget(
      `section:${sectionId}`,
      createEl('button', 'gp-section-toggle')
    )
    toggleBtn.type = 'button'
    toggleBtn.setAttribute('data-testid', `section-toggle-${sectionId}`)
    toggleBtn.setAttribute('aria-expanded', String(expanded))
    toggleBtn.setAttribute('aria-controls', bodyId)
    const toggleLabel = tr.t(expanded ? 'aria.collapseSection' : 'aria.expandSection', {
      section: headingText
    })
    toggleBtn.setAttribute('aria-label', toggleLabel)
    toggleBtn.setAttribute('title', toggleLabel)

    const chevron = createEl('span', 'gp-section-chevron', expanded ? '▾' : '▸')
    chevron.setAttribute('aria-hidden', 'true')
    toggleBtn.appendChild(chevron)
    toggleBtn.appendChild(createEl('span', undefined, headingText))

    const toggle = (): void => {
      clearPendingFocusRestore()
      expandedSections[sectionId] = !expandedSections[sectionId]
      render()
      sectionToggleButtons[sectionId]?.focus()
    }
    toggleBtn.addEventListener('click', toggle)
    toggleBtn.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault?.()
        toggle()
      }
    })
    sectionToggleButtons[sectionId] = toggleBtn

    heading.appendChild(toggleBtn)
    header.appendChild(heading)
    section.appendChild(header)

    if (expanded) {
      const body = createEl('div', 'gp-section-body')
      body.id = bodyId
      body.append(...renderBody())
      section.appendChild(body)
    }

    return section
  }

  function renderPinnedSection(): HTMLElement {
    const headingText =
      pins.length > 0
        ? tr.t('panel.pinnedHeading', { count: pins.length })
        : tr.t('panel.pinnedHeadingEmpty')
    pinEntryButtons.clear()
    unpinButtons.clear()

    return createCollapsibleSection('pinned', 'pinned-section', headingText, () => {
      const nodes: HTMLElement[] = []

      if (!initialLoaded) {
        const loadingRow = createEl('div', 'gp-loading-row')
        loadingRow.setAttribute('role', 'status')
        loadingRow.appendChild(createEl('span', 'gp-spinner'))
        loadingRow.appendChild(createEl('span', undefined, tr.t('loading.initial')))
        nodes.push(loadingRow)
        return nodes
      }

      if (storageError) {
        nodes.push(
          renderBanner(
            'danger',
            `${tr.t('notice.storageReadOnly')} ${tr.formatReason(storageError)}`,
            [
              {
                label: tr.t('action.reload'),
                ariaLabel: tr.t('aria.reloadPins'),
                onClick: () => void fetchPins({ clearNoticeOnSuccess: true, markRefreshing: true })
              }
            ],
            false,
            'storage-error'
          )
        )
        return nodes
      }

      // Discovery status notices
      if (discoveryStatus) {
        if (discoveryStatus.truncated) {
          nodes.push(renderBanner('warning', tr.t('notice.truncatedPins')))
        }
        if (!discoveryStatus.sessionsSupported) {
          nodes.push(renderBanner('neutral', tr.t('notice.sessionsUnsupported')))
        }
        if (!discoveryStatus.focusSupported) {
          nodes.push(renderBanner('warning', tr.t('notice.focusUnsupported')))
        }
        if (
          discoveryStatus.reason &&
          discoveryStatus.reason !== 'truncated_lookup' &&
          discoveryStatus.reason !== 'sessions_unsupported'
        ) {
          nodes.push(
            renderBanner(
              'warning',
              `${tr.t('notice.partialDiscovery')} ${tr.formatReason(discoveryStatus.reason)}`,
              [
                {
                  label: tr.t('action.refresh'),
                  ariaLabel: tr.t('aria.refreshPins'),
                  onClick: () => void handleRefresh(true)
                }
              ],
              false,
              'discovery-partial'
            )
          )
        }
      }

      if (pins.length === 0) {
        const empty = createEl('div', 'gp-empty')
        empty.appendChild(createEl('p', 'gp-empty-title', tr.t('empty.pinsTitle')))
        empty.appendChild(createEl('p', 'gp-empty-desc', tr.t('empty.pinsDescription')))
        nodes.push(empty)
        return nodes
      }

      const pinDisambiguators = getPinCollisionDisambiguators()

      const safePage = clampPage(pinsPage, pins.length, PIN_PAGE_SIZE)
      const startIdx = safePage * PIN_PAGE_SIZE
      const pagePins = pins.slice(startIdx, startIdx + PIN_PAGE_SIZE)
      const listEl = createEl('ul', 'gp-list')

      const readOnly = isStorageReadOnlyCode(storageError)
      const focusAllowedGlobally = discoveryStatus ? discoveryStatus.focusSupported : true
      const canReorder = !readOnly && pins.length > 1 && pendingAction === null

      pagePins.forEach((pin, idx) => {
        const globalIdx = startIdx + idx
        const targetKey = pinTargetKey(pin.target)
        const resolvedDisambiguator = pinDisambiguators.get(targetKey)
        const displayLabel = boundLabel(
          formatTargetLabel(
            tr,
            pin.label,
            resolvedDisambiguator,
            targetShortFallbackId(pin.target),
            resolvedDisambiguator !== undefined
          )
        )
        const workspaceContext = boundLabel(
          formatWorkspaceContext(tr, pin.workspaceName, pin.projectName, pin.hostLabel)
        )
        const kindLabel = tr.t(pin.target.kind === 'session' ? 'kind.session' : 'kind.terminal')
        const isFocusing = pendingAction?.kind === 'focus' && pendingAction.targetKey === targetKey
        const isRemoving = pendingAction?.kind === 'remove' && pendingAction.targetKey === targetKey
        const canJump =
          pin.availability === 'available' &&
          focusAllowedGlobally &&
          !readOnly &&
          pendingAction === null

        const li = createEl(
          'li',
          pin.availability === 'available' || pin.pending
            ? 'gp-pin-card'
            : 'gp-pin-card gp-pin-card-unavailable'
        )
        li.setAttribute('data-testid', `pin-row-${globalIdx}`)
        li.setAttribute('data-pin-kind', pin.target.kind)
        li.setAttribute('data-pin-index', String(globalIdx))

        const topRow = createEl('div', 'gp-pin-top')

        const handleReorderKeydown = (event: KeyboardEvent): void => {
          if (!canReorder || !event.altKey) {
            return
          }
          if (event.key === 'ArrowUp' && globalIdx > 0) {
            event.preventDefault?.()
            event.stopPropagation?.()
            void handleReorder(pin, globalIdx, globalIdx - 1, { restoreFocus: true })
          } else if (event.key === 'ArrowDown' && globalIdx < pins.length - 1) {
            event.preventDefault?.()
            event.stopPropagation?.()
            void handleReorder(pin, globalIdx, globalIdx + 1, { restoreFocus: true })
          }
        }
        li.addEventListener('keydown', handleReorderKeydown)

        const entryBtn = registerFocusTarget(
          `pin-jump:${targetKey}`,
          createEl('button', 'gp-pin-entry')
        )
        entryBtn.type = 'button'
        // A disabled button can be neither dragged nor focused, so a reorderable entry stays enabled.
        entryBtn.disabled = !canJump && !canReorder
        if (!canJump) {
          entryBtn.setAttribute('aria-disabled', 'true')
        }
        entryBtn.draggable = canReorder
        entryBtn.setAttribute('draggable', String(canReorder))
        if (canReorder) {
          entryBtn.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
        }
        entryBtn.setAttribute('data-testid', `pin-jump-${globalIdx}`)
        pinEntryButtons.set(targetKey, entryBtn)
        const jumpAriaLabel = boundLabel(
          isFocusing
            ? tr.t('pending.focusing', { label: displayLabel })
            : tr.t('aria.jumpTarget', {
                kind: kindLabel,
                label: displayLabel,
                workspace: workspaceContext
              })
        )
        entryBtn.setAttribute('aria-label', jumpAriaLabel)
        entryBtn.setAttribute('title', jumpAriaLabel)
        // A drag must not jump; the next press or key re-arms the entry even if `dragend` never fires.
        let suppressClick = false
        entryBtn.addEventListener('pointerdown', () => {
          suppressClick = false
        })
        entryBtn.addEventListener('keydown', (event) => {
          suppressClick = false
          handleReorderKeydown(event)
        })
        entryBtn.addEventListener('click', () => {
          const afterDrag = suppressClick
          suppressClick = false
          if (!afterDrag && canJump) {
            void handleFocus(pin)
          }
        })

        const unpinBtn = registerFocusTarget(
          `pin-unpin:${targetKey}`,
          createPinActionButton(
            'gp-pin-unpin',
            UNPIN_ICON_SHAPES,
            boundLabel(
              isRemoving
                ? tr.t('pending.unpinning', { label: displayLabel })
                : tr.t('aria.unpinTarget', {
                    kind: kindLabel,
                    label: displayLabel,
                    workspace: workspaceContext
                  })
            ),
            isRemoving
          )
        )
        unpinBtn.disabled = readOnly || pendingAction !== null
        unpinBtn.addEventListener('click', () =>
          openUnpinDialog(pin, displayLabel, workspaceContext, kindLabel)
        )
        unpinButtons.set(targetKey, unpinBtn)

        const cachedPin = lastFullPins.get(targetKey)
        const showPendingRow =
          Boolean(pin.pending) && (!cachedPin || cachedPin.availability === 'unverified')

        let statusPillKind: StatusPillKind | null = null
        if (pin.availability === 'unavailable') {
          statusPillKind = 'unavailable'
        } else if (pin.availability === 'unverified' && !showPendingRow) {
          statusPillKind = 'unverified'
        } else if (pin.availability === 'available' && pin.agentState) {
          statusPillKind = pin.agentState
        }

        if (statusPillKind !== null || pin.availability === 'available') {
          // The slot fixes the pill's position, so live updates never reorder the row.
          const statusSlot = createEl('span', 'gp-pin-status-slot')
          const statusPillEl =
            statusPillKind !== null ? createStatusPill(statusPillKind, true) : null
          if (statusPillEl) {
            statusSlot.appendChild(statusPillEl)
          }
          if (pin.availability === 'available') {
            renderedPinStatusSlots.set(targetKey, { container: statusSlot, pill: statusPillEl })
          }
          // The button's aria-label hides its children, so the status is exposed as its description.
          statusSlot.id = `gp-pin-status-${globalIdx}`
          entryBtn.setAttribute('aria-describedby', statusSlot.id)
          entryBtn.appendChild(statusSlot)
        }
        const targetIcon = createTargetIcon(pin, kindLabel)
        if (isFocusing) {
          targetIcon.replaceChildren(createEl('span', 'gp-spinner'))
        }
        entryBtn.appendChild(targetIcon)

        const hasHostBadge = isRemoteHostBadge(pin.target.hostId, pin.hostLabel)
        const labelWrap = createEl('div', 'gp-pin-label-wrap')
        const labelEl = createEl('span', 'gp-pin-label', displayLabel)
        labelEl.setAttribute('title', displayLabel)
        const metaEl = createEl('div', 'gp-pin-meta')
        // The badge already names the host, so the visible context leaves it out.
        const contextEl = createEl(
          'span',
          'gp-pin-context',
          hasHostBadge
            ? boundLabel(formatWorkspaceContext(tr, pin.workspaceName, pin.projectName))
            : workspaceContext
        )
        contextEl.setAttribute('title', workspaceContext)
        metaEl.appendChild(contextEl)
        if (hasHostBadge) {
          const hostBadge = createEl('span', 'gp-badge gp-badge-host', pin.hostLabel!)
          hostBadge.setAttribute('data-testid', 'remote-host-badge')
          metaEl.appendChild(hostBadge)
        }
        labelWrap.appendChild(labelEl)
        labelWrap.appendChild(metaEl)
        entryBtn.appendChild(labelWrap)
        topRow.appendChild(entryBtn)
        topRow.appendChild(unpinBtn)
        li.appendChild(topRow)

        entryBtn.addEventListener('dragstart', (event) => {
          if (!canReorder) {
            event.preventDefault?.()
            return
          }
          suppressClick = true
          clearDragVisuals()
          dragFromIndex = globalIdx
          draggedCardEl = li
          li.classList.add('gp-pin-card-dragging')
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData?.('text/plain', String(globalIdx))
            // The entry is the drag source, so the whole row is set as the drag image.
            const rect = li.getBoundingClientRect()
            event.dataTransfer.setDragImage?.(
              li,
              typeof event.clientX === 'number' ? event.clientX - rect.left : 0,
              typeof event.clientY === 'number' ? event.clientY - rect.top : 0
            )
          }
        })

        li.addEventListener('dragover', (event) => {
          if (!canReorder || dragFromIndex === null) {
            return
          }
          event.preventDefault?.()
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'move'
          }
          const rect = li.getBoundingClientRect()
          const midY = rect.top + (rect.bottom - rect.top) / 2
          const position: 'before' | 'after' =
            typeof event.clientY === 'number'
              ? event.clientY >= midY
                ? 'after'
                : 'before'
              : globalIdx > dragFromIndex
                ? 'after'
                : 'before'
          if (dropTargetCardEl && dropTargetCardEl !== li) {
            dropTargetCardEl.classList.remove('gp-pin-card-drop-before', 'gp-pin-card-drop-after')
          }
          dropTargetCardEl = li
          dropTarget = { index: globalIdx, position }
          li.classList.remove('gp-pin-card-drop-before', 'gp-pin-card-drop-after')
          li.classList.add(
            position === 'after' ? 'gp-pin-card-drop-after' : 'gp-pin-card-drop-before'
          )
        })

        li.addEventListener('dragleave', (event) => {
          const related = event.relatedTarget as Node | null
          if (dropTargetCardEl === li && (!related || !li.contains?.(related))) {
            li.classList.remove('gp-pin-card-drop-before', 'gp-pin-card-drop-after')
            dropTargetCardEl = null
            dropTarget = null
          }
        })

        li.addEventListener('drop', (event) => {
          event.preventDefault?.()
          if (!canReorder || dragFromIndex === null) {
            clearDragVisuals()
            return
          }
          const fromIndex = dragFromIndex
          const rect = li.getBoundingClientRect()
          const midY = rect.top + (rect.bottom - rect.top) / 2
          const position: 'before' | 'after' =
            dropTarget?.index === globalIdx
              ? dropTarget.position
              : typeof event.clientY === 'number'
                ? event.clientY >= midY
                  ? 'after'
                  : 'before'
                : globalIdx > fromIndex
                  ? 'after'
                  : 'before'
          clearDragVisuals()
          const draggedPin = pins[fromIndex]
          if (!draggedPin) {
            return
          }
          const toIndex = computeReorderIndex(fromIndex, globalIdx, position, pins.length)
          if (toIndex !== fromIndex) {
            void handleReorder(draggedPin, fromIndex, toIndex)
          }
        })

        entryBtn.addEventListener('dragend', () => {
          clearDragVisuals()
        })

        if (showPendingRow) {
          // A paired-server pin awaiting its initial or unverified full lookup shows loading, not Refresh/Unpin guidance.
          const loadingRow = createEl('div', 'gp-loading-row')
          loadingRow.setAttribute('role', 'status')
          loadingRow.appendChild(createEl('span', 'gp-spinner'))
          loadingRow.appendChild(createEl('span', undefined, tr.t('loading.refreshing')))
          li.appendChild(loadingRow)
        } else if (pin.availability !== 'available') {
          const guidance =
            pin.availability === 'unavailable'
              ? tr.t('notice.unavailablePin')
              : tr.t('notice.unverifiedPin')
          const reasonDetail = pin.reason ? `${tr.formatReason(pin.reason)} ` : ''
          li.appendChild(createEl('p', 'gp-pin-reason', `${reasonDetail}${guidance}`))
        }

        listEl.appendChild(li)
      })

      nodes.push(listEl)

      const pagination = renderPagination(
        safePage,
        pins.length,
        PIN_PAGE_SIZE,
        tr.t('panel.pinnedHeadingEmpty'),
        (nextPage) => {
          pinsPage = nextPage
          render()
        }
      )
      if (pagination) {
        nodes.push(pagination)
      }
      return nodes
    })
  }

  function renderQuickPinSection(): HTMLElement {
    return createCollapsibleSection(
      'quickPin',
      'quick-pin-section',
      tr.t('panel.currentWorkspaceHeading'),
      () => {
        const card = createEl('div', 'gp-card')

        if (!focusedLoaded || (focusedLoading && focusedWorkspace === null)) {
          const loadingRow = createEl('div', 'gp-loading-row')
          loadingRow.setAttribute('role', 'status')
          loadingRow.appendChild(createEl('span', 'gp-spinner'))
          loadingRow.appendChild(createEl('span', undefined, tr.t('loading.focused')))
          card.appendChild(loadingRow)
          return [card]
        }

        if (focusedWorkspace === null) {
          if (focusedPartialReason) {
            card.appendChild(renderBanner('warning', tr.formatReason(focusedPartialReason)))
          } else {
            card.appendChild(createEl('p', 'gp-empty-desc', tr.t('empty.noFocusedWorkspace')))
          }
          return [card]
        }

        const wsContext = boundLabel(
          formatWorkspaceContext(
            tr,
            focusedWorkspace.workspaceName,
            focusedWorkspace.projectName,
            focusedWorkspace.hostLabel
          )
        )
        const wsHead = createEl('div', 'gp-badges')
        wsHead.appendChild(createEl('span', 'gp-pin-label', wsContext))
        if (isRemoteHostBadge(focusedWorkspace.hostId, focusedWorkspace.hostLabel)) {
          wsHead.appendChild(
            createEl('span', 'gp-badge gp-badge-host', focusedWorkspace.hostLabel!)
          )
        }
        card.appendChild(wsHead)

        if (focusedTruncated) {
          card.appendChild(
            renderBanner('warning', tr.t('notice.truncatedCandidates', { workspace: wsContext }))
          )
        }
        if (!focusedSessionsSupported) {
          card.appendChild(renderBanner('neutral', tr.t('notice.sessionsUnsupported')))
        }

        const quickView = focusedCandidateViewCache.get(focusedCandidates, getPinnedTargetKeys())
        const listed = quickView.filtered

        if (focusedCandidates.length === 0) {
          card.appendChild(
            createEl('p', 'gp-empty-desc', tr.t('empty.noCandidates', { workspace: wsContext }))
          )
          return [card]
        }

        const safePage = clampPage(focusedPage, listed.length, PIN_PAGE_SIZE)
        const pageCandidates = listed.slice(
          safePage * PIN_PAGE_SIZE,
          (safePage + 1) * PIN_PAGE_SIZE
        )
        const readOnly = isStorageReadOnlyCode(storageError)
        const quickDisambiguators = quickView.disambiguators
        const pinIndexByKey = ensurePinCollisionCache().indexByKey

        for (const candidate of pageCandidates) {
          const candidateKey = pinTargetKey(candidate.target)
          const resolvedDisambiguator = quickDisambiguators.get(candidateKey)
          const displayLabel = boundLabel(
            formatTargetLabel(
              tr,
              candidate.label,
              resolvedDisambiguator,
              targetShortFallbackId(candidate.target),
              resolvedDisambiguator !== undefined
            )
          )
          const runsAgent = candidate.kind === 'session' || candidate.agent !== undefined
          const kindLabel = tr.t(runsAgent ? 'kind.session' : 'kind.terminal')
          const pinIndex =
            pinIndexByKey.get(candidateKey) ??
            (candidate.pinnedKey === undefined
              ? undefined
              : pinIndexByKey.get(candidate.pinnedKey))
          const record = pinIndex === undefined ? undefined : pins[pinIndex]
          const isPinned = candidate.alreadyPinned === true || record !== undefined

          const row = createEl('div', 'gp-quick-row')
          const meta = createEl('div', 'gp-quick-meta')
          meta.appendChild(createEl('span', 'gp-pin-label', displayLabel))

          const metaBadges = createEl('div', 'gp-badges')
          metaBadges.appendChild(createBadge(runsAgent ? kindLabel : tr.t('badge.terminalOnly')))
          if (isPinned) {
            metaBadges.appendChild(createBadge(tr.t('badge.alreadyPinned')))
          }
          let focusedStatusPillEl: HTMLElement | null = null
          if (candidate.agentState) {
            focusedStatusPillEl = createStatusPill(candidate.agentState)
            metaBadges.appendChild(focusedStatusPillEl)
          }
          renderedFocusedStatusSlots.set(candidateKey, {
            container: metaBadges,
            pill: focusedStatusPillEl
          })
          meta.appendChild(metaBadges)
          row.appendChild(meta)

          const focusKey = `quick-pin:${candidateKey}`
          const actionBtn = registerFocusTarget(
            focusKey,
            createEl(
              'button',
              isPinned ? 'gp-btn gp-btn-xs gp-pin-unpin' : 'gp-btn gp-btn-primary gp-btn-xs'
            )
          )
          actionBtn.type = 'button'
          const targetNames = { kind: kindLabel, label: displayLabel, workspace: wsContext }
          if (isPinned) {
            const isRemoving =
              pendingAction?.kind === 'remove' &&
              (pendingAction.targetKey === candidateKey ||
                pendingAction.targetKey === candidate.pinnedKey)
            const pendingText = tr.t('pending.unpinning', { label: displayLabel })
            actionBtn.textContent = isRemoving ? pendingText : tr.t('action.unpin')
            actionBtn.disabled = record === undefined || readOnly || pendingAction !== null
            actionBtn.setAttribute(
              'aria-label',
              boundLabel(isRemoving ? pendingText : tr.t('aria.unpinTarget', targetNames))
            )
            if (record) {
              actionBtn.addEventListener('click', () =>
                // A legacy session pin is named by itself, so a tab that moved on cannot mislabel it.
                openUnpinDialog(
                  record,
                  candidate.pinnedKey === undefined ? displayLabel : record.label,
                  wsContext,
                  kindLabel,
                  focusKey
                )
              )
            }
          } else {
            const isPinning =
              pendingAction?.kind === 'add' && pendingAction.targetKey === candidateKey
            actionBtn.textContent = isPinning
              ? tr.t('pending.pinning', { label: displayLabel })
              : tr.t('action.pin')
            actionBtn.disabled = readOnly || pendingAction !== null
            actionBtn.setAttribute(
              'aria-label',
              boundLabel(tr.t('aria.quickPinTarget', targetNames))
            )
            actionBtn.addEventListener(
              'click',
              () => void addPinCandidate(candidate, { returnFocus: { kind: 'row', focusKey } })
            )
          }
          row.appendChild(actionBtn)
          card.appendChild(row)
        }

        const pagination = renderPagination(
          safePage,
          listed.length,
          PIN_PAGE_SIZE,
          tr.t('panel.currentWorkspaceHeading'),
          (nextPage) => {
            focusedPage = nextPage
            render()
          }
        )
        if (pagination) {
          card.appendChild(pagination)
        }

        return [card]
      }
    )
  }

  function renderBrowseSection(): HTMLElement {
    return createCollapsibleSection('browse', 'browse-section', tr.t('panel.addHeading'), () => {
      const card = createEl('div', 'gp-card')
      const readOnly = isStorageReadOnlyCode(storageError)

      if (!workspacesLoaded) {
        const loadingRow = createEl('div', 'gp-loading-row')
        loadingRow.setAttribute('role', 'status')
        loadingRow.appendChild(createEl('span', 'gp-spinner'))
        loadingRow.appendChild(createEl('span', undefined, tr.t('loading.workspaces')))
        card.appendChild(loadingRow)
        return [card]
      }

      if (workspacesTruncated) {
        card.appendChild(renderBanner('warning', tr.t('notice.truncatedWorkspaces')))
      } else if (workspacesReason) {
        card.appendChild(renderBanner('warning', tr.formatReason(workspacesReason)))
      }

      if (workspaces.length === 0) {
        card.appendChild(createEl('p', 'gp-empty-desc', tr.t('empty.noWorkspaces')))
        return [card]
      }

      // Workspace picker
      const wsField = createEl('div', 'gp-field')
      const wsLabel = createEl('label', 'gp-field-label')
      wsLabel.setAttribute('for', 'gp-workspace-select')
      wsLabel.appendChild(createEl('span', undefined, tr.t('picker.workspaceLabel')))
      if (workspacesPartial) {
        const partialStatus = createEl('span', 'gp-field-partial')
        partialStatus.setAttribute('role', 'status')
        partialStatus.setAttribute('data-testid', 'workspaces-partial-status')
        const partialSpinner = createEl('span', 'gp-spinner gp-btn-spinner')
        partialSpinner.setAttribute('aria-hidden', 'true')
        partialStatus.appendChild(partialSpinner)
        partialStatus.appendChild(createEl('span', undefined, tr.t('loading.workspaces')))
        wsLabel.appendChild(partialStatus)
      }
      wsField.appendChild(wsLabel)

      const wsSelect = registerFocusTarget('workspace-select', createEl('select', 'gp-select'))
      wsSelect.id = 'gp-workspace-select'
      wsSelect.setAttribute('data-testid', 'workspace-select')
      wsSelect.setAttribute('aria-label', tr.t('aria.selectWorkspace'))
      if (workspacesPartial) {
        wsSelect.setAttribute('aria-busy', 'true')
      }
      wsSelect.disabled = readOnly || pendingAction !== null

      const wsPlaceholder = createEl('option', undefined, tr.t('picker.workspacePlaceholder'))
      wsPlaceholder.value = ''
      wsSelect.appendChild(wsPlaceholder)

      const safeWsPage = clampPage(workspacesPage, workspaces.length, SELECT_PAGE_SIZE)
      const pageWorkspaces = workspaces.slice(
        safeWsPage * SELECT_PAGE_SIZE,
        (safeWsPage + 1) * SELECT_PAGE_SIZE
      )

      for (const ws of pageWorkspaces) {
        const key = workspaceKey(ws.hostId, ws.workspaceId)
        const optLabel = boundLabel(
          formatWorkspaceContext(tr, ws.workspaceName, ws.projectName, ws.hostLabel)
        )
        const opt = createEl('option', undefined, optLabel)
        opt.value = key
        if (key === selectedWorkspaceKey) {
          opt.selected = true
        }
        wsSelect.appendChild(opt)
      }
      wsSelect.value = selectedWorkspaceKey ?? ''
      wsSelect.addEventListener('change', () => {
        const nextKey = wsSelect.value || null
        if (nextKey === selectedWorkspaceKey) {
          return
        }
        candidatesFetchSeq += 1
        selectedWorkspaceKey = nextKey
        selectedCandidateKey = null
        candidates = []
        candidatesLoadedWorkspaceKey = null
        candidatesLoading = false
        candidatesTruncated = false
        candidatesSessionsSupported = true
        candidatesPartialReason = null
        candidatesPage = 0
        rebuildActiveTargetIndexes()
        const chosen = findSelectedWorkspace()
        render()
        if (chosen) {
          void fetchCandidatesForWorkspace(chosen)
        }
      })
      wsField.appendChild(wsSelect)
      card.appendChild(wsField)

      const wsPagination = renderPagination(
        safeWsPage,
        workspaces.length,
        SELECT_PAGE_SIZE,
        tr.t('picker.workspaceLabel'),
        (nextPage) => {
          workspacesPage = nextPage
          render()
        }
      )
      if (wsPagination) {
        card.appendChild(wsPagination)
      }

      const selectedWs = findSelectedWorkspace()
      if (!selectedWs) {
        card.appendChild(createEl('p', 'gp-empty-desc', tr.t('empty.selectWorkspacePrompt')))
        return [card]
      }

      const selectedWsContext = boundLabel(
        formatWorkspaceContext(
          tr,
          selectedWs.workspaceName,
          selectedWs.projectName,
          selectedWs.hostLabel
        )
      )

      if (candidatesLoading && candidatesLoadedWorkspaceKey !== selectedWorkspaceKey) {
        const loadingRow = createEl('div', 'gp-loading-row')
        loadingRow.setAttribute('role', 'status')
        loadingRow.appendChild(createEl('span', 'gp-spinner'))
        loadingRow.appendChild(
          createEl('span', undefined, tr.t('loading.candidates', { workspace: selectedWsContext }))
        )
        card.appendChild(loadingRow)
        return [card]
      }

      if (candidatesTruncated) {
        card.appendChild(
          renderBanner(
            'warning',
            tr.t('notice.truncatedCandidates', { workspace: selectedWsContext })
          )
        )
      }
      if (!candidatesSessionsSupported) {
        card.appendChild(renderBanner('neutral', tr.t('notice.sessionsUnsupported')))
      }
      if (
        candidatesPartialReason &&
        candidatesPartialReason !== 'truncated_lookup' &&
        candidatesPartialReason !== 'sessions_unsupported'
      ) {
        card.appendChild(renderBanner('warning', tr.formatReason(candidatesPartialReason)))
      }

      const pinnedKeys = getPinnedTargetKeys()
      const browseView = browseCandidateViewCache.get(candidates, pinnedKeys)
      const selectableCandidates = browseView.filtered

      if (candidates.length === 0) {
        card.appendChild(
          createEl('p', 'gp-empty-desc', tr.t('empty.noCandidates', { workspace: selectedWsContext }))
        )
        return [card]
      }

      if (selectableCandidates.length === 0) {
        card.appendChild(
          createEl('p', 'gp-empty-desc', tr.t('empty.allPinned', { workspace: selectedWsContext }))
        )
        return [card]
      }

      const candField = createEl('div', 'gp-field')
      const candLabel = createEl('label', 'gp-field-label', tr.t('picker.candidateLabel'))
      candLabel.setAttribute('for', 'gp-candidate-select')
      candField.appendChild(candLabel)

      const candSelect = registerFocusTarget('candidate-select', createEl('select', 'gp-select'))
      candSelect.id = 'gp-candidate-select'
      candSelect.setAttribute('data-testid', 'candidate-select')
      candSelect.setAttribute(
        'aria-label',
        boundLabel(tr.t('aria.selectCandidate', { workspace: selectedWsContext }))
      )
      candSelect.disabled = readOnly || pendingAction !== null

      const candPlaceholder = createEl('option', undefined, tr.t('picker.candidatePlaceholder'))
      candPlaceholder.value = ''
      candSelect.appendChild(candPlaceholder)

      const safeCandPage = clampPage(candidatesPage, selectableCandidates.length, SELECT_PAGE_SIZE)
      const pageCandidates = selectableCandidates.slice(
        safeCandPage * SELECT_PAGE_SIZE,
        (safeCandPage + 1) * SELECT_PAGE_SIZE
      )
      const candDisambiguators = browseView.disambiguators
      const formatCandidateLabel = (candidate: PinCandidate): string => {
        const resolvedDisambiguator = candDisambiguators.get(pinTargetKey(candidate.target))
        return boundLabel(
          formatTargetLabel(
            tr,
            candidate.label,
            resolvedDisambiguator,
            targetShortFallbackId(candidate.target),
            resolvedDisambiguator !== undefined
          )
        )
      }

      for (const candidate of pageCandidates) {
        const key = pinTargetKey(candidate.target)
        const label = formatCandidateLabel(candidate)
        const kindText =
          candidate.kind === 'terminal' && candidate.agent === undefined
            ? tr.t('badge.terminalOnly')
            : tr.t('kind.session')
        const basePrefix = `${kindText}: ${label}`
        const stateSuffix = candidate.agentState
          ? ` · ${tr.t(`agentState.${candidate.agentState}` as MessageKey)}`
          : ''
        const opt = createEl('option', undefined, boundLabel(`${basePrefix}${stateSuffix}`))
        opt.value = key
        if (key === selectedCandidateKey) {
          opt.selected = true
        }
        renderedBrowseOptionSlots.set(key, { option: opt, basePrefix })
        candSelect.appendChild(opt)
      }
      candSelect.value = selectedCandidateKey ?? ''
      candSelect.addEventListener('change', () => {
        selectedCandidateKey = candSelect.value || null
        render()
      })
      candField.appendChild(candSelect)
      card.appendChild(candField)

      const chosenCandidate =
        selectedCandidateKey !== null ? browseView.byKey.get(selectedCandidateKey) : undefined
      const pinSelectedBtn = registerFocusTarget(
        'pin-selected',
        createEl(
          'button',
          'gp-btn gp-btn-primary',
          pendingAction?.kind === 'add'
            ? tr.t('pending.pinning', { label: pendingAction.label })
            : tr.t('action.pin')
        )
      )
      pinSelectedBtn.type = 'button'
      pinSelectedBtn.setAttribute('data-testid', 'pin-selected-btn')
      pinSelectedBtn.disabled = !chosenCandidate || readOnly || pendingAction !== null
      pinSelectedBtn.setAttribute(
        'aria-label',
        chosenCandidate
          ? boundLabel(
              tr.t('aria.pinSelected', {
                label: formatCandidateLabel(chosenCandidate),
                workspace: selectedWsContext
              })
            )
          : tr.t('aria.pinSelectedGeneric')
      )
      pinSelectedBtn.addEventListener('click', () => {
        if (chosenCandidate) {
          void addPinCandidate(chosenCandidate, { clearSelectedCandidate: true })
        }
      })
      card.appendChild(pinSelectedBtn)

      return [card]
    })
  }

  function render(): void {
    if (disposed) {
      return
    }
    const docHasFocus = typeof doc.hasFocus !== 'function' || doc.hasFocus()
    let preservedFocusKey: string | null = null
    if (
      activeDialog === null &&
      pendingReorderFocusKey === null &&
      pendingFocusRestore === null &&
      docHasFocus
    ) {
      const activeEl = (doc as { activeElement?: Element | null }).activeElement ?? null
      if (activeEl && shellEl.contains?.(activeEl as Node)) {
        preservedFocusKey = activeEl.getAttribute?.('data-focus-key') ?? null
      }
    }

    focusTargets.clear()
    renderedPinStatusSlots.clear()
    renderedFocusedStatusSlots.clear()
    renderedBrowseOptionSlots.clear()
    const children: HTMLElement[] = []
    const headerBusy = isHeaderBusy()

    // Header
    const header = createEl('header', 'gp-header')
    const titleWrap = createEl('div', 'gp-header-title-wrap')
    titleWrap.appendChild(createEl('h1', 'gp-title', tr.t('panel.title')))
    if (initialLoaded && !storageError && pins.length > 0) {
      titleWrap.appendChild(createEl('span', 'gp-count-pill', String(pins.length)))
    }
    header.appendChild(titleWrap)

    const refreshBtn = registerFocusTarget(
      'refresh',
      createEl('button', headerBusy ? 'gp-btn gp-btn-xs gp-refresh-busy' : 'gp-btn gp-btn-xs')
    )
    refreshBtn.type = 'button'
    refreshBtn.setAttribute('data-testid', 'refresh-btn')
    refreshBtn.setAttribute('aria-label', tr.t('aria.refreshPins'))
    if (headerBusy) {
      refreshBtn.setAttribute('aria-busy', 'true')
      const spinner = createEl('span', 'gp-spinner gp-btn-spinner')
      spinner.setAttribute('aria-hidden', 'true')
      refreshBtn.appendChild(spinner)
    }
    refreshBtn.appendChild(createEl('span', undefined, tr.t('action.refresh')))
    refreshBtn.disabled = pendingAction !== null
    refreshBtn.addEventListener('click', () => {
      if (!isHeaderBusy()) {
        void handleRefresh(true)
      }
    })
    header.appendChild(refreshBtn)
    refreshButton = refreshBtn
    children.push(header)

    // Top recoverable notice banner
    if (notice) {
      const retryActions: { label: string; ariaLabel?: string; onClick: () => void }[] = []
      if (notice.retry === 'reload') {
        retryActions.push({
          label: tr.t('action.reload'),
          ariaLabel: tr.t('aria.reloadPins'),
          onClick: () => void fetchPins({ clearNoticeOnSuccess: true, markRefreshing: true })
        })
      } else if (notice.retry === 'refresh') {
        retryActions.push({
          label: tr.t('action.refresh'),
          ariaLabel: tr.t('aria.refreshPins'),
          onClick: () => void handleRefresh(true)
        })
      } else if (notice.retry === 'focus' && notice.retryPin) {
        const retryTarget = notice.retryPin
        retryActions.push({
          label: tr.t('action.retry'),
          ariaLabel: tr.t('aria.retryAction', { action: tr.t('action.jump') }),
          onClick: () => void handleFocus(retryTarget)
        })
      }
      children.push(renderBanner(notice.tone, notice.message, retryActions, true, 'notice'))
    }

    children.push(renderPinnedSection())
    children.push(renderQuickPinSection())
    children.push(renderBrowseSection())

    const busyLiveText =
      refreshing || manualRefreshInFlight > 0
        ? tr.t('loading.refreshing')
        : workspacesPartial && workspacesLoaded
          ? tr.t('loading.workspaces')
          : null
    if (busyLiveText !== null && reorderAnnouncementRevision === -1) {
      liveAnnouncement = ''
    }
    const nextLiveText = busyLiveText ?? liveAnnouncement
    if (nextLiveText !== lastLiveStatusText) {
      lastLiveStatusText = nextLiveText
      liveStatusEl.textContent = nextLiveText
    }
    if (busyLiveText === null && !hasInFlightRender()) {
      reorderAnnouncementRevision = -1
    }

    const savedScroll = captureScrollOffsets([
      (doc as { scrollingElement?: ScrollTarget | null }).scrollingElement,
      doc.documentElement,
      doc.body,
      root,
      shellEl
    ])
    shellEl.replaceChildren(...children)
    restoreScrollOffsets(savedScroll)
    if (activeDialog === null) {
      if (pendingReorderFocusKey !== null) {
        pinEntryButtons.get(pendingReorderFocusKey)?.focus()
        if (!hasInFlightRender()) {
          pendingReorderFocusKey = null
        }
      } else if (pendingFocusRestore !== null) {
        applyPendingFocusRestore()
      } else if (preservedFocusKey !== null) {
        const nextEl = focusTargets.get(preservedFocusKey) as
          | (HTMLElement & { disabled?: boolean })
          | undefined
        if (nextEl && !nextEl.disabled) {
          nextEl.focus({ preventScroll: true })
        }
      }
    }
  }

  // Subscribe to Orca frame events and worker posts
  subscriptions.push(
    frameApi.on('theme', (theme) => {
      if (!disposed && theme && (theme.colorScheme === 'light' || theme.colorScheme === 'dark')) {
        syncTheme(theme)
      }
    })
  )

  subscriptions.push(
    frameApi.plugin.on('pins.changed', (event) => {
      if (disposed || signal.aborted) {
        return
      }
      if (
        event &&
        typeof event.revision === 'number' &&
        (event.revision <= confirmedRevision || event.revision <= inFlightEventRevision)
      ) {
        return
      }
      if (event && typeof event.revision === 'number') {
        if (event.revision > reorderAnnouncementRevision) {
          reorderAnnouncementRevision = -1
        }
        inFlightEventRevision = event.revision
        handledEventRevision = Math.max(handledEventRevision, event.revision)
      }
      void fetchPins({ clearNoticeOnSuccess: false })
      void fetchFocused()
      const selectedWs = findSelectedWorkspace()
      if (selectedWs) {
        void fetchCandidatesForWorkspace(selectedWs)
      }
    })
  )

  subscriptions.push(
    frameApi.on('agent.status.changed', (payload) => {
      if (disposed || signal.aborted || !payload || typeof payload !== 'object') {
        return
      }
      if (!isAgentActivityState(payload.state)) {
        return
      }
      const nextState = payload.state
      applyTerminalStatus(payload, nextState)
      const rawPayloadWorkspaceId = nonEmptyString(payload.workspaceId)
      const explicitWorkspaceListId = nonEmptyString(payload.workspaceListId)
      const isExplicitListId = explicitWorkspaceListId !== undefined
      if (
        !isExplicitListId &&
        isAmbiguousRawWorkspaceAlias(
          rawPayloadWorkspaceId,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      ) {
        return
      }
      const payloadWorkspaceId = isExplicitListId
        ? explicitWorkspaceListId
        : canonicalizeWorkspaceId(rawPayloadWorkspaceId)
      const payloadSessionId = nonEmptyString(payload.sessionId)
      const payloadTerminalId = nonEmptyString(payload.terminalId)

      let resolvedSessionId = payloadSessionId
      let resolvedWorkspaceId = payloadWorkspaceId
      let resolvedRawAlias: string | undefined =
        !isExplicitListId &&
        rawPayloadWorkspaceId !== undefined &&
        payloadWorkspaceId !== undefined &&
        rawPayloadWorkspaceId !== payloadWorkspaceId
          ? rawPayloadWorkspaceId
          : undefined
      let resolvedFromTerminal: LiveTerminalSessionEntry | undefined
      let promotedExplicitTerminal: LiveTerminalSessionEntry | undefined
      if (resolvedSessionId === undefined && payloadTerminalId !== undefined) {
        const mapped = liveTerminalSessions.get(payloadTerminalId)
        if (mapped) {
          if (!isExplicitListId && mapped.nullFallbackQuarantined) {
            return
          }
          let workspaceMatches = false
          if (resolvedWorkspaceId === undefined) {
            workspaceMatches = true
          } else if (mapped.workspaceId === resolvedWorkspaceId) {
            workspaceMatches = true
          } else if (mapped.workspaceId === '') {
            const activeWs = activeWorkspaceScopeBySession.get(mapped.sessionId)
            workspaceMatches =
              !isExplicitListId || activeWs === undefined || activeWs === explicitWorkspaceListId
          } else if (isExplicitListId && mapped.explicitListId) {
            workspaceMatches = false
          } else if (
            !mapped.explicitListId &&
            !knownLocalWorkspaceIds.has(mapped.workspaceId) &&
            canonicalizeWorkspaceId(mapped.workspaceId) === resolvedWorkspaceId
          ) {
            workspaceMatches = true
          } else if (
            !isExplicitListId &&
            !knownLocalWorkspaceIds.has(resolvedWorkspaceId) &&
            canonicalizeWorkspaceId(resolvedWorkspaceId) === mapped.workspaceId
          ) {
            workspaceMatches = true
          }
          if (workspaceMatches) {
            if (
              !isExplicitListId &&
              mapped.rawAlias !== undefined &&
              isRawAliasAmbiguousAgainstKnownOrExplicit(
                mapped.rawAlias,
                mapped.sessionId,
                knownLocalWorkspaceIds,
                delimitedWorkspaceAliases
              )
            ) {
              liveTerminalSessions.delete(payloadTerminalId)
              cleanupEvictedTerminal(payloadTerminalId, mapped)
              return
            }
            if (mapped.unscopedBind) {
              const bucket = activeSessionTargetsById.get(mapped.sessionId)
              if (bucket && bucket.length > 1) {
                const distinctTargets = new Set<string>()
                for (const item of bucket) {
                  distinctTargets.add(pinTargetKey(item.target))
                  if (distinctTargets.size > 1) {
                    return
                  }
                }
              }
            }
            if (
              isExplicitListId &&
              (mapped.unscopedBind || !mapped.explicitListId || mapped.rawAlias !== undefined)
            ) {
              const oldReverseKey = sessionPatchKey(mapped.workspaceId, mapped.sessionId)
              if (mapped.workspaceId !== explicitWorkspaceListId) {
                if (liveSessionTerminals.get(oldReverseKey) === payloadTerminalId) {
                  liveSessionTerminals.delete(oldReverseKey)
                }
                mapped.workspaceId = explicitWorkspaceListId
                liveSessionTerminals.set(
                  sessionPatchKey(explicitWorkspaceListId, mapped.sessionId),
                  payloadTerminalId
                )
              }
              mapped.explicitListId = true
              if (mapped.rawAlias !== undefined) {
                removeFromSetMap(
                  rawTerminalsByRawAliasKey,
                  sessionPatchKey(mapped.rawAlias, mapped.sessionId),
                  payloadTerminalId
                )
                delete mapped.rawAlias
              }
              if (knownLocalWorkspaceIds.has(explicitWorkspaceListId)) {
                removeFromSetMap(
                  unscopedOrRawTerminalsBySessionId,
                  mapped.sessionId,
                  payloadTerminalId
                )
              }
              delete mapped.unscopedBind
              if (mapped.displacedScoped) {
                for (const rec of mapped.displacedScoped) {
                  unlinkDisplacedTerminal(payloadTerminalId, rec.terminalId)
                }
                delete mapped.displacedScoped
              }
              promotedExplicitTerminal = mapped
            }
            if (isExplicitListId && mapped.workspaceId === explicitWorkspaceListId) {
              delete mapped.nullFallbackQuarantined
              quarantinedTerminalScopeById.delete(payloadTerminalId)
            }
            resolvedFromTerminal = mapped
            resolvedSessionId = mapped.sessionId
            if (resolvedWorkspaceId === undefined && mapped.workspaceId.length > 0) {
              resolvedWorkspaceId = mapped.explicitListId
                ? mapped.workspaceId
                : canonicalizeWorkspaceId(mapped.workspaceId)
              resolvedRawAlias = mapped.rawAlias
            }
          } else if (isExplicitListId) {
            const conflictingAlias =
              mapped.rawAlias !== undefined &&
              matchesWorkspaceIdOrDelimited(explicitWorkspaceListId, mapped.rawAlias, undefined)
                ? mapped.rawAlias
                : !mapped.explicitListId &&
                    mapped.workspaceId !== '' &&
                    !knownLocalWorkspaceIds.has(mapped.workspaceId) &&
                    matchesWorkspaceIdOrDelimited(
                      explicitWorkspaceListId,
                      mapped.workspaceId,
                      undefined
                    )
                  ? mapped.workspaceId
                  : undefined
            const isProvisionalMapped =
              mapped.unscopedBind === true ||
              mapped.rawAlias !== undefined ||
              (!mapped.explicitListId && mapped.workspaceId !== '')
            if (conflictingAlias !== undefined || isProvisionalMapped) {
              const staleSessionId = mapped.sessionId
              quarantinedTerminalScopeById.delete(payloadTerminalId)
              explicitTerminalScopeById.set(
                payloadTerminalId,
                { workspaceId: explicitWorkspaceListId, sessionId: staleSessionId },
                false
              )
              const affectedWorkspaces = new Set<string>()
              const affectedAliases = new Set<string>()
              const revokedAliases = new Set<string>()
              const forceRecomputeWorkspaces = new Set<string>()
              if (mapped.workspaceId) {
                affectedWorkspaces.add(mapped.workspaceId)
              }
              const cleared = revokeTerminalOnlyPatchesFromTerminal(
                payloadTerminalId,
                staleSessionId,
                mapped.workspaceId,
                mapped.rawAlias
              )
              if (cleared.clearedAny) {
                for (const ws of cleared.affectedWorkspaces) {
                  affectedWorkspaces.add(ws)
                  forceRecomputeWorkspaces.add(ws)
                }
                for (const alias of cleared.clearedRawAliases) {
                  affectedAliases.add(alias)
                }
              }
              const rawAuthoredWs =
                mapped.rawAlias ??
                (!mapped.explicitListId && mapped.workspaceId !== ''
                  ? mapped.workspaceId
                  : undefined)
              const rawAuthoredCleared = revokeRawFieldsAuthoredByTerminal(
                payloadTerminalId,
                staleSessionId,
                rawAuthoredWs
              )
              if (rawAuthoredCleared.clearedAny) {
                if (rawAuthoredWs) {
                  affectedAliases.add(rawAuthoredWs)
                }
                if (rawAuthoredCleared.canonicalWorkspaceId) {
                  affectedWorkspaces.add(rawAuthoredCleared.canonicalWorkspaceId)
                  forceRecomputeWorkspaces.add(rawAuthoredCleared.canonicalWorkspaceId)
                }
                if (mapped.workspaceId) {
                  forceRecomputeWorkspaces.add(mapped.workspaceId)
                }
              }
              const extraContradicted = revokeContradictedRawFieldsForTerminal(
                payloadTerminalId,
                explicitWorkspaceListId
              )
              const extraReconcileBySession = new Map<string, Set<string>>()
              for (const [sid, wsSet] of extraContradicted.entries()) {
                if (sid === staleSessionId) {
                  for (const ws of wsSet) {
                    affectedWorkspaces.add(ws)
                    forceRecomputeWorkspaces.add(ws)
                  }
                } else {
                  extraReconcileBySession.set(sid, wsSet)
                }
              }
              liveTerminalSessions.delete(payloadTerminalId)
              cleanupEvictedTerminal(payloadTerminalId, mapped)
              if (mapped.displacedScoped) {
                for (const rec of mapped.displacedScoped) {
                  if (rec.entry.workspaceId !== explicitWorkspaceListId) {
                    restoreDisplacedTerminalBinding(rec)
                  }
                }
              }
              let revokedUnscopedForMapped = mapped.unscopedBind === true
              if (conflictingAlias !== undefined || mapped.unscopedBind) {
                const newlyUnlisted = recordUnlistedExplicitWorkspace(
                  staleSessionId,
                  explicitWorkspaceListId
                )
                const newlyMulti = recordObservedExplicitScope(
                  staleSessionId,
                  explicitWorkspaceListId
                )
                const extraAmbig = collectNewlyAmbiguousEvidenceForSession(
                  staleSessionId,
                  explicitWorkspaceListId,
                  newlyUnlisted,
                  newlyMulti,
                  affectedWorkspaces,
                  affectedAliases,
                  revokedAliases
                )
                if (extraAmbig.revokedUnscoped) {
                  revokedUnscopedForMapped = true
                }
              }
              if (conflictingAlias !== undefined) {
                deleteLiveSessionPatch(livePatchKey('raw', conflictingAlias, staleSessionId))
                affectedAliases.add(conflictingAlias)
                revokedAliases.add(conflictingAlias)
                const canonicalAliasWs = canonicalizeWorkspaceId(conflictingAlias)
                if (canonicalAliasWs) {
                  affectedWorkspaces.add(canonicalAliasWs)
                  forceRecomputeWorkspaces.add(canonicalAliasWs)
                }
                if (mapped.workspaceId) {
                  forceRecomputeWorkspaces.add(mapped.workspaceId)
                }
              }
              if (mapped.unscopedBind) {
                deleteLiveSessionPatch(livePatchKey('unscoped', '', staleSessionId))
              }
              const mappedUiBatch = createLiveUiUpdateBatch()
              reconcileSessionLiveOverlays(
                staleSessionId,
                {
                  affectedWorkspaces,
                  affectedAliases,
                  revokedAliases,
                  revokedUnscoped: revokedUnscopedForMapped,
                  forceRecomputeWorkspaces
                },
                mappedUiBatch
              )
              for (const [sid, wsSet] of extraReconcileBySession.entries()) {
                reconcileSessionLiveOverlays(
                  sid,
                  {
                    affectedWorkspaces: wsSet,
                    forceRecomputeWorkspaces: wsSet
                  },
                  mappedUiBatch
                )
              }
              flushLiveUiUpdateBatch(mappedUiBatch)
              return
            } else {
              mapped.nullFallbackQuarantined = true
              setBoundedMapEntry(
                quarantinedTerminalScopeById,
                payloadTerminalId,
                {
                  explicitWorkspaceId: explicitWorkspaceListId,
                  blockedWorkspaceId: mapped.workspaceId
                },
                MAX_LIVE_CACHE_ENTRIES
              )
              explicitTerminalScopeById.set(
                payloadTerminalId,
                { workspaceId: explicitWorkspaceListId },
                false
              )
            }
          }
        } else if (isExplicitListId) {
          const existingQuarantine = quarantinedTerminalScopeById.get(payloadTerminalId)
          if (existingQuarantine !== undefined) {
            if (existingQuarantine.blockedWorkspaceId === explicitWorkspaceListId) {
              quarantinedTerminalScopeById.delete(payloadTerminalId)
            } else {
              setBoundedMapEntry(
                quarantinedTerminalScopeById,
                payloadTerminalId,
                {
                  explicitWorkspaceId: explicitWorkspaceListId,
                  blockedWorkspaceId: existingQuarantine.blockedWorkspaceId
                },
                MAX_LIVE_CACHE_ENTRIES
              )
            }
          }
          explicitTerminalScopeById.set(
            payloadTerminalId,
            { workspaceId: explicitWorkspaceListId },
            false
          )
          const contradicted = revokeContradictedRawFieldsForTerminal(
            payloadTerminalId,
            explicitWorkspaceListId
          )
          if (contradicted.size > 0) {
            const uiBatch = createLiveUiUpdateBatch()
            for (const [sid, wsSet] of contradicted.entries()) {
              reconcileSessionLiveOverlays(
                sid,
                {
                  affectedWorkspaces: wsSet,
                  forceRecomputeWorkspaces: wsSet
                },
                uiBatch
              )
            }
            flushLiveUiUpdateBatch(uiBatch)
          }
        }
      } else if (
        resolvedWorkspaceId === undefined &&
        payloadTerminalId !== undefined &&
        payloadSessionId !== undefined
      ) {
        const mapped = liveTerminalSessions.get(payloadTerminalId)
        if (mapped && mapped.sessionId === payloadSessionId && mapped.workspaceId.length > 0) {
          if (mapped.nullFallbackQuarantined) {
            return
          }
          if (
            mapped.rawAlias !== undefined &&
            isRawAliasAmbiguousAgainstKnownOrExplicit(
              mapped.rawAlias,
              mapped.sessionId,
              knownLocalWorkspaceIds,
              delimitedWorkspaceAliases
            )
          ) {
            liveTerminalSessions.delete(payloadTerminalId)
            cleanupEvictedTerminal(payloadTerminalId, mapped)
            return
          }
          if (mapped.unscopedBind) {
            const bucket = activeSessionTargetsById.get(mapped.sessionId)
            if (bucket && bucket.length > 1) {
              const distinctTargets = new Set<string>()
              for (const item of bucket) {
                distinctTargets.add(pinTargetKey(item.target))
                if (distinctTargets.size > 1) {
                  return
                }
              }
            }
          }
          resolvedFromTerminal = mapped
          resolvedWorkspaceId = mapped.explicitListId
            ? mapped.workspaceId
            : canonicalizeWorkspaceId(mapped.workspaceId)
          resolvedRawAlias = mapped.rawAlias
        }
      }
      if (resolvedSessionId === undefined) {
        return
      }
      let terminalExplicitExactMatch = false
      if (isExplicitListId && payloadTerminalId !== undefined) {
        quarantinedTerminalScopeById.delete(payloadTerminalId)
        explicitTerminalScopeById.set(
          payloadTerminalId,
          { workspaceId: explicitWorkspaceListId, sessionId: resolvedSessionId },
          false
        )
        const contradicted = revokeContradictedRawFieldsForTerminal(
          payloadTerminalId,
          explicitWorkspaceListId
        )
        if (contradicted.size > 0) {
          const uiBatch = createLiveUiUpdateBatch()
          for (const [sid, wsSet] of contradicted.entries()) {
            reconcileSessionLiveOverlays(
              sid,
              {
                affectedWorkspaces: wsSet,
                forceRecomputeWorkspaces: wsSet
              },
              uiBatch
            )
          }
          flushLiveUiUpdateBatch(uiBatch)
        }
      } else if (!isExplicitListId && payloadTerminalId !== undefined) {
        if (liveTerminalSessions.get(payloadTerminalId)?.nullFallbackQuarantined) {
          return
        }
        const quarantinedScope = quarantinedTerminalScopeById.get(payloadTerminalId)
        if (
          quarantinedScope !== undefined &&
          (rawPayloadWorkspaceId === undefined ||
            resolvedWorkspaceId === undefined ||
            resolvedWorkspaceId !== quarantinedScope.explicitWorkspaceId ||
            resolvedWorkspaceId === quarantinedScope.blockedWorkspaceId)
        ) {
          return
        }
        const termExplicitWs = findRetainedExplicitScopeForTerminal(
          payloadTerminalId,
          rawPayloadWorkspaceId,
          resolvedSessionId
        )
        if (termExplicitWs !== undefined) {
          if (rawPayloadWorkspaceId === undefined) {
            if (resolvedWorkspaceId === undefined) {
              resolvedWorkspaceId = termExplicitWs
              terminalExplicitExactMatch = true
            } else if (resolvedWorkspaceId !== termExplicitWs) {
              return
            }
          } else {
            if (
              (resolvedRawAlias !== undefined ||
                (resolvedWorkspaceId !== undefined &&
                  knownLocalWorkspaceIds.has(resolvedWorkspaceId))) &&
              termExplicitWs !== resolvedWorkspaceId
            ) {
              return
            }
            if (
              !knownLocalWorkspaceIds.has(rawPayloadWorkspaceId) &&
              termExplicitWs !== rawPayloadWorkspaceId &&
              !matchesWorkspaceIdOrDelimited(
                termExplicitWs,
                rawPayloadWorkspaceId,
                undefined
              )
            ) {
              return
            }
            if (
              resolvedRawAlias === undefined &&
              rawPayloadWorkspaceId === termExplicitWs &&
              !knownLocalWorkspaceIds.has(rawPayloadWorkspaceId)
            ) {
              terminalExplicitExactMatch = true
            }
          }
        }
      }
      const rawAliasToValidate = rawPayloadWorkspaceId ?? resolvedRawAlias
      if (
        !isExplicitListId &&
        rawAliasToValidate !== undefined &&
        isRawAliasAmbiguousAgainstKnownOrExplicit(
          rawAliasToValidate,
          resolvedSessionId,
          knownLocalWorkspaceIds,
          delimitedWorkspaceAliases
        )
      ) {
        return
      }
      const rawAliasForBudget =
        !isExplicitListId &&
        resolvedWorkspaceId !== undefined &&
        knownLocalWorkspaceIds.has(resolvedWorkspaceId)
          ? (resolvedRawAlias ??
              (rawPayloadWorkspaceId !== undefined &&
              rawPayloadWorkspaceId !== resolvedWorkspaceId &&
              !knownLocalWorkspaceIds.has(rawPayloadWorkspaceId)
                ? rawPayloadWorkspaceId
                : undefined))
          : undefined
      if (rawAliasForBudget !== undefined && resolvedWorkspaceId !== undefined) {
        const variantCheck = registerRawVariantForTarget(
          resolvedWorkspaceId,
          resolvedSessionId,
          rawAliasForBudget
        )
        if (!variantCheck.allowed) {
          if (variantCheck.overflowedNow) {
            const affectedWorkspaces = new Set<string>([resolvedWorkspaceId])
            const affectedAliases = new Set<string>(variantCheck.evictedAliases)
            const revokedAliases = new Set<string>(variantCheck.evictedAliases)
            const overflowUiBatch = createLiveUiUpdateBatch()
            reconcileSessionLiveOverlays(
              resolvedSessionId,
              {
                affectedWorkspaces,
                affectedAliases,
                revokedAliases,
                forceRecomputeWorkspaces: affectedWorkspaces
              },
              overflowUiBatch
            )
            flushLiveUiUpdateBatch(overflowUiBatch)
          }
          return
        }
      }

      if (resolvedWorkspaceId === undefined) {
        if (isUnscopedSessionAmbiguous(resolvedSessionId, new Set())) {
          return
        }
        const existingTerms = liveTerminalsBySessionId.get(resolvedSessionId)
        if (existingTerms && existingTerms.size > 1) {
          const distinctWorkspaces = new Set<string>()
          for (const termId of existingTerms) {
            const entry = liveTerminalSessions.get(termId)
            if (!entry || entry.workspaceId === '') {
              continue
            }
            const canonical = entry.explicitListId
              ? entry.workspaceId
              : (canonicalizeWorkspaceId(entry.workspaceId) ?? entry.workspaceId)
            distinctWorkspaces.add(canonical)
            if (distinctWorkspaces.size > 1) {
              return
            }
          }
        }
      }

      // Skip ambiguous matches BEFORE mutating any terminal bindings or live caches (O(1) via scoped/session index).
      const matchedTargetKeys = new Set<string>()
      const matchedRefs: ActiveSessionTargetRef[] = []
      let matchedTarget: Extract<PinTarget, { kind: 'session' }> | null = null
      let matchedLabel: string | undefined
      const sessionBucket =
        resolvedWorkspaceId !== undefined
          ? activeSessionTargetsByScopedKey.get(
              sessionPatchKey(resolvedWorkspaceId, resolvedSessionId)
            )
          : activeSessionTargetsById.get(resolvedSessionId)
      if (sessionBucket) {
        for (const item of sessionBucket) {
          const key = pinTargetKey(item.target)
          matchedTargetKeys.add(key)
          if (matchedTargetKeys.size > 1) {
            return
          }
          matchedRefs.push(item)
          if (matchedTarget === null) {
            matchedTarget = item.target
            matchedLabel = item.label
          }
        }
      }

      let boundTerminalIdForPatch: string | undefined
      let boundTerminalSeqForPatch: number | undefined
      const newlyUnlistedExplicit = isExplicitListId
        ? recordUnlistedExplicitWorkspace(resolvedSessionId, explicitWorkspaceListId)
        : false
      const newlyMultiWorkspaceExplicit = isExplicitListId
        ? recordObservedExplicitScope(resolvedSessionId, explicitWorkspaceListId)
        : false
      const prevOnTerminalBeforeBind =
        payloadTerminalId !== undefined && payloadSessionId !== undefined
          ? liveTerminalSessions.get(payloadTerminalId)
          : undefined
      let directRevokedSessionId: string | undefined
      const directAffectedWorkspaces = new Set<string>()
      const directAffectedAliases = new Set<string>()
      const directRevokedAliases = new Set<string>()
      const directForceRecomputeWorkspaces = new Set<string>()
      let directRevokedUnscoped = false
      if (
        isExplicitListId &&
        payloadTerminalId !== undefined &&
        prevOnTerminalBeforeBind !== undefined &&
        prevOnTerminalBeforeBind.workspaceId !== explicitWorkspaceListId &&
        (prevOnTerminalBeforeBind.unscopedBind === true ||
          prevOnTerminalBeforeBind.rawAlias !== undefined ||
          (!prevOnTerminalBeforeBind.explicitListId && prevOnTerminalBeforeBind.workspaceId !== ''))
      ) {
        const staleSid = prevOnTerminalBeforeBind.sessionId
        const cleared = revokeTerminalOnlyPatchesFromTerminal(
          payloadTerminalId,
          staleSid,
          prevOnTerminalBeforeBind.workspaceId,
          prevOnTerminalBeforeBind.rawAlias
        )
        if (cleared.clearedAny) {
          directRevokedSessionId = staleSid
          for (const ws of cleared.affectedWorkspaces) {
            directAffectedWorkspaces.add(ws)
            directForceRecomputeWorkspaces.add(ws)
          }
          for (const alias of cleared.clearedRawAliases) {
            directAffectedAliases.add(alias)
          }
        }
        const rawAuthoredWs =
          prevOnTerminalBeforeBind.rawAlias ??
          (!prevOnTerminalBeforeBind.explicitListId && prevOnTerminalBeforeBind.workspaceId !== ''
            ? prevOnTerminalBeforeBind.workspaceId
            : undefined)
        const rawAuthoredCleared = revokeRawFieldsAuthoredByTerminal(
          payloadTerminalId,
          staleSid,
          rawAuthoredWs
        )
        if (rawAuthoredCleared.clearedAny) {
          directRevokedSessionId = staleSid
          if (rawAuthoredWs) {
            directAffectedAliases.add(rawAuthoredWs)
          }
          if (rawAuthoredCleared.canonicalWorkspaceId) {
            directAffectedWorkspaces.add(rawAuthoredCleared.canonicalWorkspaceId)
            directForceRecomputeWorkspaces.add(rawAuthoredCleared.canonicalWorkspaceId)
          }
          if (prevOnTerminalBeforeBind.workspaceId) {
            directAffectedWorkspaces.add(prevOnTerminalBeforeBind.workspaceId)
            directForceRecomputeWorkspaces.add(prevOnTerminalBeforeBind.workspaceId)
          }
        }
        const directConflictingAlias =
          prevOnTerminalBeforeBind.rawAlias !== undefined &&
          matchesWorkspaceIdOrDelimited(
            explicitWorkspaceListId,
            prevOnTerminalBeforeBind.rawAlias,
            undefined
          )
            ? prevOnTerminalBeforeBind.rawAlias
            : !prevOnTerminalBeforeBind.explicitListId &&
                prevOnTerminalBeforeBind.workspaceId !== '' &&
                !knownLocalWorkspaceIds.has(prevOnTerminalBeforeBind.workspaceId) &&
                matchesWorkspaceIdOrDelimited(
                  explicitWorkspaceListId,
                  prevOnTerminalBeforeBind.workspaceId,
                  undefined
                )
              ? prevOnTerminalBeforeBind.workspaceId
              : undefined
        if (directConflictingAlias !== undefined) {
          directRevokedSessionId = staleSid
          deleteLiveSessionPatch(livePatchKey('raw', directConflictingAlias, staleSid))
          directAffectedAliases.add(directConflictingAlias)
          directRevokedAliases.add(directConflictingAlias)
          if (prevOnTerminalBeforeBind.workspaceId) {
            directAffectedWorkspaces.add(prevOnTerminalBeforeBind.workspaceId)
            directForceRecomputeWorkspaces.add(prevOnTerminalBeforeBind.workspaceId)
          }
          const canonicalWs = canonicalizeWorkspaceId(directConflictingAlias)
          if (canonicalWs) {
            directAffectedWorkspaces.add(canonicalWs)
            directForceRecomputeWorkspaces.add(canonicalWs)
          }
        }
        if (prevOnTerminalBeforeBind.unscopedBind) {
          directRevokedSessionId = staleSid
          deleteLiveSessionPatch(livePatchKey('unscoped', '', staleSid))
          directRevokedUnscoped = true
          if (prevOnTerminalBeforeBind.workspaceId) {
            directAffectedWorkspaces.add(prevOnTerminalBeforeBind.workspaceId)
          }
        }
      }
      if (payloadTerminalId !== undefined && payloadSessionId !== undefined) {
        const effectiveBindWorkspaceId =
          payloadWorkspaceId ?? (terminalExplicitExactMatch ? resolvedWorkspaceId : undefined) ?? ''
        const boundEntry = bindLiveTerminalSession(
          payloadTerminalId,
          effectiveBindWorkspaceId,
          payloadSessionId,
          isExplicitListId || terminalExplicitExactMatch,
          resolvedRawAlias,
          matchedTarget?.workspaceId,
          prevOnTerminalBeforeBind
        )
        const isProvisionalBind =
          boundEntry !== undefined &&
          (boundEntry.unscopedBind === true ||
            boundEntry.rawAlias !== undefined ||
            (!boundEntry.explicitListId && (boundEntry.displacedScoped?.length ?? 0) > 0))
        if (boundEntry && !isProvisionalBind) {
          boundTerminalIdForPatch = payloadTerminalId
          boundTerminalSeqForPatch = boundEntry.seq
        }
        if (
          boundEntry &&
          isExplicitListId &&
          isActiveSessionPatchKey(sessionPatchKey(boundEntry.workspaceId, boundEntry.sessionId))
        ) {
          explicitTerminalScopeById.set(
            payloadTerminalId,
            { workspaceId: explicitWorkspaceListId, sessionId: resolvedSessionId },
            true
          )
        }
      } else if (promotedExplicitTerminal !== undefined && payloadTerminalId !== undefined) {
        boundTerminalIdForPatch = payloadTerminalId
        boundTerminalSeqForPatch = promotedExplicitTerminal.seq
        if (
          isExplicitListId &&
          isActiveSessionPatchKey(
            sessionPatchKey(promotedExplicitTerminal.workspaceId, promotedExplicitTerminal.sessionId)
          )
        ) {
          explicitTerminalScopeById.set(
            payloadTerminalId,
            { workspaceId: explicitWorkspaceListId, sessionId: resolvedSessionId },
            true
          )
        }
      }

      let patchKind: LivePatchScopeKind
      let patchWorkspaceId: string
      if (isExplicitListId) {
        patchKind = 'explicit'
        patchWorkspaceId = explicitWorkspaceListId
      } else if (terminalExplicitExactMatch && resolvedWorkspaceId !== undefined) {
        patchKind = 'explicit'
        patchWorkspaceId = resolvedWorkspaceId
      } else if (rawPayloadWorkspaceId !== undefined) {
        patchKind = 'raw'
        patchWorkspaceId = rawPayloadWorkspaceId
      } else if (resolvedFromTerminal !== undefined) {
        if (resolvedFromTerminal.workspaceId === '' || resolvedFromTerminal.unscopedBind) {
          patchKind = 'unscoped'
          patchWorkspaceId = ''
        } else if (resolvedFromTerminal.explicitListId) {
          patchKind = 'explicit'
          patchWorkspaceId = resolvedFromTerminal.workspaceId
        } else {
          patchKind = 'raw'
          patchWorkspaceId = resolvedFromTerminal.rawAlias ?? resolvedFromTerminal.workspaceId
        }
      } else {
        patchKind = 'unscoped'
        patchWorkspaceId = ''
      }
      const isUnscopedPush = patchKind === 'unscoped'
      const targetWorkspaceId = matchedTarget?.workspaceId ?? resolvedWorkspaceId
      const targetAgent = matchedTarget?.agent
      const effectiveTerminalId =
        payloadTerminalId ??
        (targetWorkspaceId !== undefined
          ? findTerminalIdForSession(targetWorkspaceId, resolvedSessionId)
          : undefined)
      const forbiddenIds = [
        matchedTarget?.sessionId,
        resolvedSessionId,
        payloadSessionId,
        payloadTerminalId,
        effectiveTerminalId,
        nonEmptyString(payload.paneKey)
      ]
      const sanitizedTitle = sanitizeLiveAgentTitle(payload.title, targetAgent, forbiddenIds)

      let supersededTerminalTitleCleared = false
      if (
        boundTerminalIdForPatch !== undefined &&
        boundTerminalSeqForPatch !== undefined &&
        terminalOnlyPatchKeysBySessionId.has(resolvedSessionId)
      ) {
        const candidateKeys = new Set<string>()
        const addIfTerminalOnly = (pKey: string): void => {
          if (terminalOnlyPatchKeys.has(pKey)) {
            candidateKeys.add(pKey)
          }
        }
        const addScopeCandidates = (wsId: string | undefined): void => {
          if (!wsId) {
            return
          }
          addIfTerminalOnly(livePatchKey('explicit', wsId, resolvedSessionId))
          addIfTerminalOnly(livePatchKey('raw', wsId, resolvedSessionId))
          forEachDelimitedAlias(wsId, (alias) => {
            addIfTerminalOnly(livePatchKey('raw', alias, resolvedSessionId))
          })
          const aliasBucket = rawLivePatchKeysByAliasKey.get(
            sessionPatchKey(wsId, resolvedSessionId)
          )
          if (aliasBucket) {
            for (const rKey of aliasBucket) {
              addIfTerminalOnly(rKey)
            }
          }
        }
        addIfTerminalOnly(livePatchKey('unscoped', '', resolvedSessionId))
        addScopeCandidates(targetWorkspaceId)
        if (resolvedWorkspaceId !== targetWorkspaceId) {
          addScopeCandidates(resolvedWorkspaceId)
        }
        for (const pKey of candidateKeys) {
          const p = liveSessionPatches.get(pKey)
          if (!p) {
            removeTerminalOnlyPatchKey(resolvedSessionId, pKey)
            continue
          }
          const pCanonical =
            p.kind === 'explicit'
              ? p.workspaceId
              : p.kind === 'unscoped'
                ? ''
                : (canonicalizeWorkspaceId(p.workspaceId) ?? p.workspaceId)
          const matchesBoundScope =
            p.kind === 'unscoped' ||
            pCanonical === targetWorkspaceId ||
            pCanonical === resolvedWorkspaceId
          if (!matchesBoundScope) {
            continue
          }
          const clearedTermIds: string[] = []
          if (
            p.stateFromTerminalId !== undefined &&
            p.stateFromTerminalId !== boundTerminalIdForPatch &&
            (p.stateFromTerminalBindSeq ?? 0) < boundTerminalSeqForPatch
          ) {
            clearedTermIds.push(p.stateFromTerminalId)
            delete p.stateFromTerminalId
            delete p.stateFromTerminalBindSeq
            if (p.sessionState !== undefined && p.sessionStateSeq !== undefined) {
              p.state = p.sessionState
              p.stateSeq = p.sessionStateSeq
              if (p.sessionStateAuthorTerminalId !== undefined) {
                p.stateAuthorTerminalId = p.sessionStateAuthorTerminalId
              } else {
                delete p.stateAuthorTerminalId
              }
              if (p.sessionStateExplicitScope !== undefined) {
                p.stateExplicitScope = p.sessionStateExplicitScope
              } else {
                delete p.stateExplicitScope
              }
            } else {
              delete p.state
              delete p.stateSeq
              delete p.stateAuthorTerminalId
              delete p.stateExplicitScope
            }
          }
          if (
            p.titleFromTerminalId !== undefined &&
            p.titleFromTerminalId !== boundTerminalIdForPatch &&
            (p.titleFromTerminalBindSeq ?? 0) < boundTerminalSeqForPatch
          ) {
            clearedTermIds.push(p.titleFromTerminalId)
            delete p.titleFromTerminalId
            delete p.titleFromTerminalBindSeq
            if (p.sessionTitle !== undefined && p.sessionTitleSeq !== undefined) {
              p.title = p.sessionTitle
              p.titleSeq = p.sessionTitleSeq
              if (p.sessionTitleAuthorTerminalId !== undefined) {
                p.titleAuthorTerminalId = p.sessionTitleAuthorTerminalId
              } else {
                delete p.titleAuthorTerminalId
              }
              if (p.sessionTitleExplicitScope !== undefined) {
                p.titleExplicitScope = p.sessionTitleExplicitScope
              } else {
                delete p.titleExplicitScope
              }
            } else {
              delete p.title
              delete p.titleSeq
              delete p.titleAuthorTerminalId
              delete p.titleExplicitScope
            }
            supersededTerminalTitleCleared = true
          }
          for (const oldTermId of clearedTermIds) {
            if (p.stateFromTerminalId !== oldTermId && p.titleFromTerminalId !== oldTermId) {
              removeFromSetMap(terminalOnlyPatchKeysByTerminalId, oldTermId, pKey)
            }
            pruneStaleRawAuthorTerminal(pKey, p, oldTermId)
          }
          if (p.state === undefined && p.title === undefined) {
            deleteLiveSessionPatch(pKey)
          } else if (
            p.stateFromTerminalId === undefined &&
            p.titleFromTerminalId === undefined
          ) {
            removeTerminalOnlyPatchKey(resolvedSessionId, pKey)
          }
        }
      }

      const patchKey = livePatchKey(patchKind, patchWorkspaceId, resolvedSessionId)
      const prevPatch = liveSessionPatches.get(patchKey)
      const manualTitleActive =
        targetWorkspaceId !== undefined &&
        (sanitizedTitle !== undefined || prevPatch?.title !== undefined) &&
        hasManualTerminalTitle(
          targetWorkspaceId,
          effectiveTerminalId,
          targetAgent,
          matchedLabel,
          rawPayloadWorkspaceId
        )
      const allowTitleUpdate = sanitizedTitle !== undefined && !manualTitleActive
      const trackLiveEntry =
        matchedTargetKeys.size > 0 || activeFetchStartSeqs.size > 0 || !initialLoaded

      if (directRevokedSessionId !== undefined && directRevokedSessionId !== resolvedSessionId) {
        const directUiBatch = createLiveUiUpdateBatch()
        reconcileSessionLiveOverlays(
          directRevokedSessionId,
          {
            affectedWorkspaces: directAffectedWorkspaces,
            affectedAliases: directAffectedAliases,
            revokedAliases: directRevokedAliases,
            revokedUnscoped: directRevokedUnscoped,
            forceRecomputeWorkspaces: directForceRecomputeWorkspaces
          },
          directUiBatch
        )
        flushLiveUiUpdateBatch(directUiBatch)
      }

      if (
        (isExplicitListId && (newlyUnlistedExplicit || newlyMultiWorkspaceExplicit)) ||
        directRevokedSessionId === resolvedSessionId
      ) {
        let revokedLiveEvidence = directRevokedSessionId === resolvedSessionId
        const affectedWorkspaces = new Set<string>(
          directRevokedSessionId === resolvedSessionId ? directAffectedWorkspaces : []
        )
        const affectedAliases = new Set<string>(
          directRevokedSessionId === resolvedSessionId ? directAffectedAliases : []
        )
        const revokedAliases = new Set<string>(
          directRevokedSessionId === resolvedSessionId ? directRevokedAliases : []
        )
        const forceRecomputeWorkspaces = new Set<string>(
          directRevokedSessionId === resolvedSessionId ? directForceRecomputeWorkspaces : []
        )
        let revokedUnscoped =
          directRevokedSessionId === resolvedSessionId ? directRevokedUnscoped : false

        if (isExplicitListId && (newlyUnlistedExplicit || newlyMultiWorkspaceExplicit)) {
          const collected = collectNewlyAmbiguousEvidenceForSession(
            resolvedSessionId,
            explicitWorkspaceListId,
            newlyUnlistedExplicit,
            newlyMultiWorkspaceExplicit,
            affectedWorkspaces,
            affectedAliases,
            revokedAliases
          )
          if (collected.revokedAny) {
            revokedLiveEvidence = true
          }
          if (collected.revokedUnscoped) {
            revokedUnscoped = true
          }
        }
        if (revokedLiveEvidence && (livePatchedOriginals.size > 0 || liveTerminalSessions.size > 0)) {
          const revokeUiBatch = createLiveUiUpdateBatch()
          reconcileSessionLiveOverlays(
            resolvedSessionId,
            {
              affectedWorkspaces,
              affectedAliases,
              revokedAliases,
              revokedUnscoped,
              forceRecomputeWorkspaces
            },
            revokeUiBatch
          )
          flushLiveUiUpdateBatch(revokeUiBatch)
        }
      }

      if (trackLiveEntry) {
        const nextSeq = ++liveStatusSeq
        const nextTitle = allowTitleUpdate
          ? sanitizedTitle
          : !manualTitleActive
            ? prevPatch?.title
            : undefined
        const nextTitleSeq = allowTitleUpdate
          ? nextSeq
          : !manualTitleActive
            ? prevPatch?.titleSeq
            : undefined
        const fromTerminalId =
          payloadSessionId === undefined && payloadTerminalId !== undefined
            ? payloadTerminalId
            : undefined
        const fromTerminalBindSeq =
          fromTerminalId !== undefined ? resolvedFromTerminal?.seq : undefined
        const nextTitleFromTerminalId = allowTitleUpdate
          ? fromTerminalId
          : !manualTitleActive
            ? prevPatch?.titleFromTerminalId
            : undefined
        const nextTitleFromTerminalBindSeq = allowTitleUpdate
          ? fromTerminalBindSeq
          : !manualTitleActive
            ? prevPatch?.titleFromTerminalBindSeq
            : undefined
        const nextSessionState = fromTerminalId === undefined ? nextState : prevPatch?.sessionState
        const nextSessionStateSeq =
          fromTerminalId === undefined ? nextSeq : prevPatch?.sessionStateSeq
        const nextSessionStateAuthorTerminalId =
          fromTerminalId === undefined ? payloadTerminalId : prevPatch?.sessionStateAuthorTerminalId
        const nextStateAuthorTerminalId =
          fromTerminalId !== undefined ? fromTerminalId : payloadTerminalId
        const currentTermExplicitWs =
          patchKind === 'raw' && nextStateAuthorTerminalId !== undefined
            ? (explicitTerminalScopeById.get(nextStateAuthorTerminalId)?.workspaceId ??
                liveTerminalSessions.get(nextStateAuthorTerminalId)?.explicitScope ??
                (prevOnTerminalBeforeBind !== undefined &&
                payloadTerminalId === nextStateAuthorTerminalId
                  ? prevOnTerminalBeforeBind.explicitScope
                  : undefined))
            : undefined
        const nextSessionStateExplicitScope =
          fromTerminalId === undefined ? currentTermExplicitWs : prevPatch?.sessionStateExplicitScope
        const nextStateExplicitScope = currentTermExplicitWs
        const nextSessionTitle =
          allowTitleUpdate && fromTerminalId === undefined
            ? sanitizedTitle
            : !manualTitleActive
              ? prevPatch?.sessionTitle
              : undefined
        const nextSessionTitleSeq =
          allowTitleUpdate && fromTerminalId === undefined
            ? nextSeq
            : !manualTitleActive
              ? prevPatch?.sessionTitleSeq
              : undefined
        const nextSessionTitleAuthorTerminalId =
          allowTitleUpdate && fromTerminalId === undefined
            ? payloadTerminalId
            : !manualTitleActive
              ? prevPatch?.sessionTitleAuthorTerminalId
              : undefined
        const nextSessionTitleExplicitScope =
          allowTitleUpdate && fromTerminalId === undefined
            ? currentTermExplicitWs
            : !manualTitleActive
              ? prevPatch?.sessionTitleExplicitScope
              : undefined
        const nextTitleAuthorTerminalId = allowTitleUpdate
          ? (fromTerminalId ?? payloadTerminalId)
          : !manualTitleActive
            ? prevPatch?.titleAuthorTerminalId
            : undefined
        const nextTitleExplicitScope = allowTitleUpdate
          ? currentTermExplicitWs
          : !manualTitleActive
            ? prevPatch?.titleExplicitScope
            : undefined
        const nextBoundTerminalId = boundTerminalIdForPatch ?? prevPatch?.boundTerminalId
        const nextBoundTerminalSeq = boundTerminalSeqForPatch ?? prevPatch?.boundTerminalSeq
        const nextPatch: LiveSessionPatch = {
          kind: patchKind,
          workspaceId: patchWorkspaceId,
          sessionId: resolvedSessionId,
          stateSeq: nextSeq,
          state: nextState,
          ...(nextStateAuthorTerminalId !== undefined
            ? { stateAuthorTerminalId: nextStateAuthorTerminalId }
            : {}),
          ...(nextStateExplicitScope !== undefined
            ? { stateExplicitScope: nextStateExplicitScope }
            : {}),
          ...(fromTerminalId !== undefined ? { stateFromTerminalId: fromTerminalId } : {}),
          ...(fromTerminalBindSeq !== undefined
            ? { stateFromTerminalBindSeq: fromTerminalBindSeq }
            : {}),
          ...(nextSessionState !== undefined && nextSessionStateSeq !== undefined
            ? {
                sessionState: nextSessionState,
                sessionStateSeq: nextSessionStateSeq,
                ...(nextSessionStateAuthorTerminalId !== undefined
                  ? { sessionStateAuthorTerminalId: nextSessionStateAuthorTerminalId }
                  : {}),
                ...(nextSessionStateExplicitScope !== undefined
                  ? { sessionStateExplicitScope: nextSessionStateExplicitScope }
                  : {})
              }
            : {}),
          ...(nextTitle !== undefined && nextTitleSeq !== undefined
            ? {
                title: nextTitle,
                titleSeq: nextTitleSeq,
                ...(nextTitleAuthorTerminalId !== undefined
                  ? { titleAuthorTerminalId: nextTitleAuthorTerminalId }
                  : {}),
                ...(nextTitleExplicitScope !== undefined
                  ? { titleExplicitScope: nextTitleExplicitScope }
                  : {}),
                ...(nextTitleFromTerminalId !== undefined
                  ? { titleFromTerminalId: nextTitleFromTerminalId }
                  : {}),
                ...(nextTitleFromTerminalBindSeq !== undefined
                  ? { titleFromTerminalBindSeq: nextTitleFromTerminalBindSeq }
                  : {})
              }
            : {}),
          ...(nextSessionTitle !== undefined && nextSessionTitleSeq !== undefined
            ? {
                sessionTitle: nextSessionTitle,
                sessionTitleSeq: nextSessionTitleSeq,
                ...(nextSessionTitleAuthorTerminalId !== undefined
                  ? { sessionTitleAuthorTerminalId: nextSessionTitleAuthorTerminalId }
                  : {}),
                ...(nextSessionTitleExplicitScope !== undefined
                  ? { sessionTitleExplicitScope: nextSessionTitleExplicitScope }
                  : {})
              }
            : {}),
          ...(nextBoundTerminalId !== undefined ? { boundTerminalId: nextBoundTerminalId } : {}),
          ...(nextBoundTerminalSeq !== undefined ? { boundTerminalSeq: nextBoundTerminalSeq } : {}),
          ...((fromTerminalId === undefined ? effectiveTerminalId : (prevPatch?.terminalId ?? effectiveTerminalId)) !== undefined
            ? {
                terminalId:
                  fromTerminalId === undefined
                    ? effectiveTerminalId
                    : (prevPatch?.terminalId ?? effectiveTerminalId)
              }
            : {})
        }
        const patchProtected =
          patchKind === 'unscoped'
            ? activeSessionTargetsById.has(resolvedSessionId)
            : activeSessionPatchKeys.has(sessionPatchKey(patchWorkspaceId, resolvedSessionId)) ||
              (targetWorkspaceId !== undefined &&
                activeSessionPatchKeys.has(sessionPatchKey(targetWorkspaceId, resolvedSessionId)))
        liveSessionPatches.set(patchKey, nextPatch, patchProtected)
        if (patchKind === 'raw') {
          addToSetMap(rawLivePatchKeysBySessionId, resolvedSessionId, patchKey)
          indexRawPatchAliases(patchKey, nextPatch)
        }
        syncTerminalOnlyPatchIndex(patchKey, nextPatch, prevPatch)
        syncRawAuthorPatchIndex(patchKey, nextPatch, prevPatch)
      }

      if (matchedRefs.length === 0) {
        return
      }

      if (sanitizedTitle === undefined) {
        scheduleTitleResync(matchedRefs, nextState, payload.title)
      } else if (allowTitleUpdate) {
        const targetKey = pinTargetKey(matchedRefs[0]!.target)
        if (matchedRefs.some((ref) => ref.scope === 'pin' && pins[ref.index]?.titleLocked)) {
          // Read the tab title again, and let a repeat of this push leave that read in place.
          queueTitleResync(matchedRefs[0]!.target, `title:${sanitizedTitle}`)
        } else {
          titleResyncTargets.delete(targetKey)
          setBoundedMapEntry(titleVersions, targetKey, ++titleVersion, MAX_LIVE_CACHE_ENTRIES)
        }
      }

      const nextLabel = allowTitleUpdate ? sanitizedTitle : undefined
      let changed = false
      let needsFullRender = false
      const statusOnlyUpdates: Array<{
        scope: 'pin' | 'focused' | 'browse'
        targetKey: string
        nextState: AgentActivityState | undefined
      }> = []

      for (const ref of matchedRefs) {
        if (ref.scope === 'pin') {
          const pin = pins[ref.index]
          if (!pin || pin.availability !== 'available') {
            continue
          }
          const targetKey = pinTargetKey(pin.target)
          const origKey = `pin|${targetKey}`
          const existingOrig = livePatchedOriginals.get(origKey)
          let effectiveLabel = nextLabel
          let labelChanged =
            !pin.titleLocked &&
            effectiveLabel !== undefined &&
            effectiveLabel !== pin.label &&
            !hasManualTerminalTitle(
              pin.target.workspaceId,
              effectiveTerminalId,
              ref.target.agent,
              pin.label,
              rawPayloadWorkspaceId
            )
          if (!pin.titleLocked && !labelChanged && supersededTerminalTitleCleared && effectiveLabel === undefined && existingOrig) {
            const recomputed = recomputeLiveFieldsFromBaseline(
              ref.target,
              existingOrig,
              isUnscopedSessionAmbiguous(ref.target.sessionId, new Set(), ref.target.workspaceId)
            )
            if (recomputed.label !== pin.label) {
              effectiveLabel = recomputed.label
              labelChanged = true
            }
          }
          const stateChanged = pin.agentState !== nextState
          if (!stateChanged && !labelChanged) {
            if (existingOrig && (isUnscopedPush || resolvedRawAlias !== undefined)) {
              const nextAliases = mergeRawAliases(existingOrig.rawAliases, [resolvedRawAlias])
              setLivePatchedOriginal(
                origKey,
                ref.target.sessionId,
                {
                  ...existingOrig,
                  ...(isUnscopedPush ? { unscoped: true } : {}),
                  ...(nextAliases !== undefined ? { rawAliases: nextAliases } : {})
                },
                true
              )
            }
            continue
          }
          changed = true
          if (labelChanged) {
            needsFullRender = true
          } else {
            statusOnlyUpdates.push({ scope: 'pin', targetKey, nextState })
          }
          const nextAliases = mergeRawAliases(existingOrig?.rawAliases, [resolvedRawAlias])
          setLivePatchedOriginal(
            origKey,
            ref.target.sessionId,
            {
              label: existingOrig?.label ?? pin.label,
              agentState: existingOrig ? existingOrig.agentState : pin.agentState,
              baselineLiveSeq: existingOrig?.baselineLiveSeq ?? pinsBaselineLiveSeq,
              ...(existingOrig?.unscoped || isUnscopedPush ? { unscoped: true } : {}),
              ...(nextAliases !== undefined ? { rawAliases: nextAliases } : {})
            },
            true
          )
          const updated: PinListItem = {
            ...pin,
            agentState: nextState,
            ...(labelChanged && effectiveLabel !== undefined ? { label: effectiveLabel } : {})
          }
          pins[ref.index] = updated
          if (labelChanged && effectiveLabel !== undefined) {
            ref.label = effectiveLabel
            updateCachedPinLabelCollision(ref.index, effectiveLabel)
          }
          const cached = lastFullPins.get(targetKey)
          if (cached && cached.availability === 'available') {
            lastFullPins.set(targetKey, {
              ...cached,
              agentState: nextState,
              ...(labelChanged && effectiveLabel !== undefined ? { label: effectiveLabel } : {})
            })
          }
          continue
        }

        const list = ref.scope === 'focused' ? focusedCandidates : candidates
        const baselineSeq = ref.scope === 'focused' ? focusedBaselineLiveSeq : browseBaselineLiveSeq
        const candidate = list[ref.index]
        if (!candidate) {
          continue
        }
        const candTargetKey = pinTargetKey(candidate.target)
        const origKey = `${ref.scope}|${candTargetKey}`
        const existingOrig = livePatchedOriginals.get(origKey)
        let effectiveLabel = nextLabel
        let labelChanged =
          !candidate.titleLocked &&
          effectiveLabel !== undefined &&
          effectiveLabel !== candidate.label &&
          !hasManualTerminalTitle(
            candidate.target.workspaceId,
            effectiveTerminalId,
            ref.target.agent,
            candidate.label,
            rawPayloadWorkspaceId
          )
        if (!candidate.titleLocked && !labelChanged && supersededTerminalTitleCleared && effectiveLabel === undefined && existingOrig) {
          const recomputed = recomputeLiveFieldsFromBaseline(
            ref.target,
            existingOrig,
            isUnscopedSessionAmbiguous(ref.target.sessionId, new Set(), ref.target.workspaceId)
          )
          if (recomputed.label !== candidate.label) {
            effectiveLabel = recomputed.label
            labelChanged = true
          }
        }
        const stateChanged = candidate.agentState !== nextState
        if (!stateChanged && !labelChanged) {
          if (existingOrig && (isUnscopedPush || resolvedRawAlias !== undefined)) {
            const nextAliases = mergeRawAliases(existingOrig.rawAliases, [resolvedRawAlias])
            setLivePatchedOriginal(
              origKey,
              ref.target.sessionId,
              {
                ...existingOrig,
                ...(isUnscopedPush ? { unscoped: true } : {}),
                ...(nextAliases !== undefined ? { rawAliases: nextAliases } : {})
              },
              true
            )
          }
          continue
        }
        changed = true
        if (labelChanged) {
          needsFullRender = true
        } else {
          statusOnlyUpdates.push({ scope: ref.scope, targetKey: candTargetKey, nextState })
        }
        const nextAliases = mergeRawAliases(existingOrig?.rawAliases, [resolvedRawAlias])
        setLivePatchedOriginal(
          origKey,
          ref.target.sessionId,
          {
            label: existingOrig?.label ?? candidate.label,
            agentState: existingOrig ? existingOrig.agentState : candidate.agentState,
            baselineLiveSeq: existingOrig?.baselineLiveSeq ?? baselineSeq,
            ...(existingOrig?.unscoped || isUnscopedPush ? { unscoped: true } : {}),
            ...(nextAliases !== undefined ? { rawAliases: nextAliases } : {})
          },
          true
        )
        const updatedCandidate: PinCandidate = {
          ...candidate,
          agentState: nextState,
          ...(labelChanged && effectiveLabel !== undefined ? { label: effectiveLabel } : {})
        }
        list[ref.index] = updatedCandidate
        if (labelChanged && effectiveLabel !== undefined) {
          ref.label = effectiveLabel
        }
        if (ref.scope === 'focused') {
          focusedCandidateViewCache.updateItem(list, ref.index, updatedCandidate, labelChanged)
        } else {
          browseCandidateViewCache.updateItem(list, ref.index, updatedCandidate, labelChanged)
        }
      }

      if (changed) {
        flushLiveUiUpdateBatch({ changed, needsFullRender, statusOnlyUpdates })
      }
    })
  )

  subscriptions.push(
    frameApi.on('workspace.changed', (payload) => {
      if (disposed || signal.aborted) {
        return
      }
      if (payload && payload.context === null) {
        lastFocusedTerminals = null
        lastContextWorkspaceId = undefined
        clearFocusedWorkspace()
        return
      }
      // A same-workspace event (terminal close/rename/add, or a tab rename whose paneTitle
      // appears stale) refreshes saved pins for that workspace and matching Browse candidates.
      const context = payload?.context
      const workspaceId: string | undefined = context?.workspaceId
      const terminalTitles = Array.isArray(context?.terminals)
        ? new Map<string, string | undefined>(
            context.terminals.map((terminal: { id: string; title?: string }) => [
              terminal.id,
              terminal.title
            ])
          )
        : null
      const previous = lastFocusedTerminals
      lastFocusedTerminals =
        workspaceId !== undefined && terminalTitles !== null
          ? { workspaceId, terminalTitles }
          : null
      const sameWorkspace =
        previous !== null && workspaceId !== undefined && previous.workspaceId === workspaceId
      const resolvedFocusedWorkspaceId =
        focusedWorkspace &&
        !focusedWorkspace.hostId?.startsWith('runtime:') &&
        matchesWorkspaceIdOrDelimited(focusedWorkspace.workspaceId, workspaceId, undefined)
          ? focusedWorkspace.workspaceId
          : undefined
      if (workspaceId !== undefined && terminalTitles !== null) {
        const wsTermIndex = buildWorkspaceTerminalIndex(terminalTitles)
        setBoundedMapEntry(
          knownWorkspaceTerminals,
          workspaceId,
          wsTermIndex,
          MAX_KNOWN_WORKSPACES
        )
        if (resolvedFocusedWorkspaceId !== undefined && resolvedFocusedWorkspaceId !== workspaceId) {
          setBoundedMapEntry(
            knownWorkspaceTerminals,
            resolvedFocusedWorkspaceId,
            wsTermIndex,
            MAX_KNOWN_WORKSPACES
          )
        }
      }
      if (sameWorkspace && terminalTitles !== null) {
        for (const prevTermId of previous.terminalTitles.keys()) {
          if (!terminalTitles.has(prevTermId)) {
            unbindLiveTerminal(prevTermId)
          }
        }
      }
      let terminalClosedOrRenamed = false
      let terminalAdded = false
      if (sameWorkspace && terminalTitles !== null) {
        for (const [id, prevTitle] of previous.terminalTitles) {
          if (!terminalTitles.has(id) || terminalTitles.get(id) !== prevTitle) {
            terminalClosedOrRenamed = true
            break
          }
        }
        if (!terminalClosedOrRenamed) {
          for (const id of terminalTitles.keys()) {
            if (!previous.terminalTitles.has(id)) {
              terminalAdded = true
              break
            }
          }
        }
      }
      if (sameWorkspace) {
        const shouldRefreshPins =
          pins.length > 0 &&
          (terminalClosedOrRenamed ||
            terminalAdded ||
            pins.some(
              (pin) =>
                !pin.target.hostId?.startsWith('runtime:') &&
                matchesWorkspaceIdOrDelimited(
                  pin.target.workspaceId,
                  workspaceId,
                  resolvedFocusedWorkspaceId
                )
            ))
        if (shouldRefreshPins) {
          void fetchPins({ clearNoticeOnSuccess: false })
        }
        const selectedWs = findSelectedWorkspace()
        if (
          selectedWs &&
          !selectedWs.hostId?.startsWith('runtime:') &&
          matchesWorkspaceIdOrDelimited(
            selectedWs.workspaceId,
            workspaceId,
            resolvedFocusedWorkspaceId
          )
        ) {
          void fetchCandidatesForWorkspace(selectedWs)
        }
      }
      const switched =
        workspaceId !== undefined &&
        lastContextWorkspaceId !== undefined &&
        workspaceId !== lastContextWorkspaceId
      lastContextWorkspaceId = workspaceId
      if (switched) {
        // Orca confirmed another focused workspace: the old candidates must not stay pinnable.
        focusedWorkspace = null
        focusedCandidates = []
        focusedPage = 0
        rebuildActiveTargetIndexes()
      }
      void fetchFocused()
    })
  )

  // Initial render (shows labeled loading indicator immediately, never flashes empty list)
  render()

  const ready = Promise.all([
    fetchPins({ clearNoticeOnSuccess: false }),
    fetchFocused(),
    fetchWorkspaces()
  ]).then(() => undefined)

  return {
    ready,
    refresh: () => handleRefresh(true),
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      clearTimeout(titleResyncTimer)
      abortController.abort()
      const dialog = activeDialog
      activeDialog = null
      dialog?.close()
      dialog?.remove()
      for (const sub of subscriptions) {
        try {
          sub.dispose()
        } catch {
          // Ignore disposal errors from already-closed frame bridges.
        }
      }
      subscriptions.length = 0
    }
  }
}

// Auto-mount when loaded as an Orca HTML panel frame.
if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  typeof orca !== 'undefined' &&
  document.body
) {
  const container = document.getElementById('app') ?? document.body
  const mounted = mountGlobalPinsPanel(container, orca)
  window.addEventListener('beforeunload', () => mounted.dispose(), { once: true })
}
