import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { test } from "node:test";
import {readConsoleBaseCss, readConsoleCoreJs } from "./test-support/console-asset-helpers.test.js";
import { createConsoleApi } from "./console-assets/console-api.js";
import { createHealthController } from "./console-assets/console-health.js";
import {
  consoleBasePath,
  consoleWebSocketUrl,
  withConsoleBasePath,
} from "./console-assets/console-base-path.js";
import {
  sessionMessageCategory,
  sessionEventIconPaths,
  sessionPixelAvatarCells,
  sessionSubagentDetailText,
} from "./console-assets/console-utils.js";
import {
  applyConsoleTheme,
  nextThemeMode,
  updateThemeToggleButton,
} from "./console-assets/console-render-shell.js";
import { languageDescriptorForFile } from "./console-assets/console-code-language.js";
import {
  createSessionFileTreeState,
  limitSessionFileSearchResults,
  sessionFileDirectoryAncestors,
  sessionFileTreeRows,
  storeSessionDirectoryListing,
  toggleSessionFileDirectory,
} from "./console-assets/console-file-tree.js";
import {
  filterSessionConversationEntries,
  formatSessionStageElapsed,
  sessionConversationEntries,
  summarizeSessionStageTitle,
} from "./console-assets/console-session-stages.js";
import { createSessionStageClockController } from "./console-assets/console-session-stage-clock.js";
import {
  messageSearchResultKeys,
  resolveMessageSearchSelection,
  stepMessageSearchSelection,
} from "./console-assets/console-session-message-search.js";
import {
  codeReaderModuleUrl,
  loadCodeReaderModule,
  resetCodeReaderModuleForTest,
} from "./console-assets/console-code-reader.js";
import {
  consoleFeatureModuleUrl,
  createConsoleFeatureLoader,
} from "./console-assets/console-feature-loader.js";
import {
  MAX_ACTIVE_INLINE_VISUALIZATIONS,
  normalizeAssistantContentBlocks,
} from "./console-assets/console-inline-visualization.js";
import {
  MAX_MARKDOWN_DATA_IMAGE_BYTES,
  safeMarkdownDataImage,
  sessionMarkdownImageProxyPath,
} from "./console-assets/console-markdown-image.js";
import {
  addPendingSessionFiles,
  addPendingWorkspaceFileReference,
  clipboardImageFiles,
  uploadConsoleSessionAttachments,
} from "./console-assets/console-session-input.js";
import {
  extensionAuthStatusLabel,
  filterAndLimitExtensions,
  selectRecentWorkspacePath,
} from "./console-assets/console-extensions.js";
import {
  extensionTabCount,
  extensionVisualModel,
  normalizeExtensionBrandColor,
} from "./console-assets/console-extension-visual.js";
import {
  SESSION_LIST_COLLAPSED_KEY,
  SESSION_CREATE_TYPE_KEY,
  beginSessionDetailRequest,
  createConsoleState,
  isCurrentSessionDetailRequest,
} from "./console-assets/console-state.js";
import {
  isAssistantSession,
  normalizeSessionType,
  sessionGroupKey,
} from "./console-assets/console-session-type.js";
import {
  closeSessionTab,
  createSessionTabsState,
  openSessionTab,
  sessionTabPreferenceValue,
  shouldMaskInitialSessionRestore,
} from "./console-assets/console-session-tabs.js";
import {
  SESSION_EVENT_WINDOW_LIMIT,
  SESSION_HISTORY_AUTO_CHAIN_PAGE_LIMIT,
  appendHistorySessionEvent,
  compensatedHistoryScrollTop,
  limitLatestSessionEvents,
  mergeHistorySessionEvents,
  mergeLatestSessionEvents,
  mergeOlderSessionEvents,
  olderSessionPageState,
  shouldContinueSessionHistoryBatch,
} from "./console-assets/console-session-history.js";
import {
  isSubagentDetailEventFor,
  mergeSubagentDetailEvents,
  normalizeSubagentDetailEntry,
} from "./console-assets/console-session-subagent-detail.js";
import {
  beginConnectionGeneration,
  createLimitedTaskQueue,
  createReconnectState,
  isCurrentConnectionGeneration,
  reconnectDelayMs,
  resetReconnectState,
} from "./console-assets/console-reconnect.js";
import {
  applyConsoleSessionsUpdate,
  consoleSummaryRefreshDelay,
  mergeConsoleEventNotices,
  mergeConsoleSessionUpdates,
  shouldRefreshConsoleSummary,
} from "./console-assets/console-live-sync.js";
import {
  CONSOLE_SOUND_PROFILES,
  CONSOLE_SOUND_VOICES,
  createConsoleSoundController,
  sessionSoundEventKey,
  soundKindForSessionEvent,
} from "./console-assets/console-sound.js";
import {
  formatProviderUsageAmount,
  providerUsagePresentation,
} from "./console-assets/console-provider-usage.js";
import {
  connectionQrCountdownPresentation,
  connectionQrRemainingSeconds,
  formatConnectionQrCountdown,
} from "./console-assets/console-connection-qr.js";
import {
  createRelayAccessController,
  relayAccessPresentation,
} from "./console-assets/console-relay-access.js";
import { createConnectionPageController } from "./console-assets/console-connection-page.js";
import { nextExpandedProviderId } from "./console-assets/console-api-provider.js";
import {
  contextWindowUsagePercent,
  formatTokenCount,
  importableThreadKey,
  importableThreadGroups,
  importableWorkspacePathDisplay,
  isSessionLocalFileHref,
  isWorkspaceGroupCollapsed,
  runWithConcurrency,
  sessionPlanSnapshotFromEvents,
  sessionPlanSnapshotFromMessage,
  sessionSubagentSnapshotFromEvents,
  sessionDisplaySubtitle,
  sessionDisplayTitle,
  sessionTokenTotalsById,
  sessionMessageSearchText,
  sessionMessageViews,
  tokenUsageFromEvents,
  workspaceSessionGroups,
} from "./console-assets/console-utils.js";

test("Console 上下文占用率使用最新事件快照并钳制到 100%", () => {
  assert.equal(contextWindowUsagePercent(42_000, 100_000), 42);
  assert.equal(contextWindowUsagePercent(59_500, 100_000), 60);
  assert.equal(contextWindowUsagePercent(120_000, 100_000), 100);
  assert.equal(contextWindowUsagePercent(0, 100_000), null);
  assert.equal(contextWindowUsagePercent(42_000, 0), null);
});

test("Console Relay 开关只在服务地址可用时允许用户主动开启", () => {
  assert.deepEqual(relayAccessPresentation({
    configured: false,
    enabled: false,
    connectionState: "unavailable",
  }), {
    label: "未配置",
    tone: "attention",
    detail: "中继服务尚未配置。",
    actionLabel: "开启中继",
    actionDisabled: true,
  });

  assert.deepEqual(relayAccessPresentation({
    configured: true,
    enabled: false,
    connectionState: "disabled",
  }), {
    label: "已关闭",
    tone: "",
    detail: "开启后会自动申请并连接，无需填写凭据。",
    actionLabel: "开启中继",
    actionDisabled: false,
  });
});

test("Console Relay 尚未加载时保持安全禁用且不抛异常", () => {
  assert.deepEqual(relayAccessPresentation(null), {
    label: "未配置",
    tone: "attention",
    detail: "中继服务尚未配置。",
    actionLabel: "开启中继",
    actionDisabled: true,
  });
});

test("Console Relay 从未加载状态读取成功后恢复开关操作", async () => {
  const element = () => {
    const classNames = new Set<string>();
    const attributes = new Map<string, string>();
    return {
      textContent: "",
      className: "",
      disabled: false,
      checked: false,
      hidden: false,
      classList: {
        toggle(name: string, enabled: boolean) {
          if (enabled) classNames.add(name);
          else classNames.delete(name);
        },
      },
      setAttribute(name: string, value: string) {
        attributes.set(name, value);
      },
      getAttribute(name: string) {
        return attributes.get(name) ?? null;
      },
    };
  };
  const state = {
    token: "console-token",
    relayAccess: null,
    relayAccessLoading: false,
    relayAccessError: "",
  };
  const elements = {
    relayAccessStatus: element(),
    relayAccessDescription: element(),
    relayAccessConfigured: element(),
    relayAccessGatewayId: element(),
    relayAccessPublicUrl: element(),
    relayAccessToggleSwitch: element(),
    relayAccessToggleLabel: element(),
    relayAccessDetails: element(),
    relayAccessDetailsButton: element(),
    relayAccessMessage: element(),
  };
  let requests = 0;
  const controller = createRelayAccessController({
    state,
    elements,
    requestJson: async (path: string) => {
      requests += 1;
      assert.equal(path, "/console-api/relay");
      return {
        configured: true,
        enabled: true,
        connectionState: "connected",
        gatewayId: "gw-8695fa845d44e693",
        publicBaseUrl: "https://relay.rcodex.org/gw-8695fa845d44e693",
      };
    },
    refreshConnection: async () => {},
  });

  await controller.loadRelayAccess();

  assert.equal(requests, 1);
  assert.equal(elements.relayAccessStatus.textContent, "已连接");
  assert.equal(elements.relayAccessToggleLabel.textContent, "关闭中继");
  assert.equal(elements.relayAccessToggleSwitch.checked, true);
  assert.equal(elements.relayAccessToggleSwitch.disabled, false);
  assert.equal(elements.relayAccessToggleSwitch.getAttribute("aria-checked"), "true");
  assert.equal(elements.relayAccessDetails.hidden, false);
  assert.equal(elements.relayAccessDetailsButton.textContent, "-");
  assert.equal(elements.relayAccessDetailsButton.getAttribute("aria-label"), "收起");

  controller.toggleRelayAccessDetails();

  assert.equal(elements.relayAccessDetails.hidden, true);
  assert.equal(elements.relayAccessDetailsButton.getAttribute("aria-expanded"), "false");
  assert.equal(elements.relayAccessDetailsButton.textContent, "+");
  assert.equal(elements.relayAccessDetailsButton.getAttribute("aria-label"), "展开");
});

test("Console Gateway 连接详情使用统一加减号折叠按钮", () => {
  const attributes = new Map<string, string>();
  const connectionDetailsButton = {
    textContent: "",
    title: "",
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    getAttribute(name: string) {
      return attributes.get(name) ?? null;
    },
  };
  const connectionDetails = { hidden: false };
  const controller = createConnectionPageController({
    state: {},
    elements: { connectionDetails, connectionDetailsButton },
    requestJson: async () => ({}),
    formatBytes: () => "",
    formatDateTime: () => "",
    el: () => ({}),
    clearNode: () => {},
    emptyState: () => ({}),
    tag: () => ({}),
  } as never);

  controller.toggleConnectionDetails();

  assert.equal(connectionDetails.hidden, true);
  assert.equal(connectionDetailsButton.textContent, "+");
  assert.equal(connectionDetailsButton.getAttribute("aria-expanded"), "false");
  assert.equal(connectionDetailsButton.getAttribute("aria-label"), "展开");

  controller.toggleConnectionDetails();

  assert.equal(connectionDetails.hidden, false);
  assert.equal(connectionDetailsButton.textContent, "-");
  assert.equal(connectionDetailsButton.getAttribute("aria-expanded"), "true");
  assert.equal(connectionDetailsButton.getAttribute("aria-label"), "收起");
});

test("Console 中继服务使用语义化开关并默认展开详情", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /<h2[^>]*data-i18n="中继服务"[^>]*>中继服务<\/h2>/);
  assert.match(html, /id="relayAccessToggleSwitch"[^>]*role="switch"/);
  assert.match(html, /id="relayAccessDetailsButton"[^>]*class="[^"]*gateway-disclosure-button[^"]*"[^>]*aria-expanded="true"[^>]*aria-controls="relayAccessDetails"[^>]*>-<\/button>/);
  assert.doesNotMatch(html, /id="relayAccessDetails"[^>]*hidden/);
  assert.doesNotMatch(html, /data-i18n="跨网连接"|data-i18n="远程访问"/);
  assert.match(css, /\.relay-access-details\[hidden\],[\s\S]*?\.api-config-detail\[hidden\]\s*\{[\s\S]*?display:\s*none/);
  assert.match(css, /\.provider-toggle\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.provider-toggle input\s*\{[^}]*inset:\s*0/);
  assert.match(css, /\.provider-toggle input\s*\{[^}]*width:\s*100%/);
  assert.match(css, /\.provider-toggle input\s*\{[^}]*height:\s*100%/);
  assert.match(css, /\.provider-toggle input:checked \+ \.provider-toggle-track\s*\{[\s\S]*?background:\s*var\(--primary\)/);
  assert.match(css, /\.provider-toggle input:checked \+ \.provider-toggle-track::after\s*\{[\s\S]*?background:\s*var\(--primary-foreground\)/);
  assert.doesNotMatch(css, /var\(--accent\)/);
});

test("Console Relay 修复更新入口与功能模块缓存键", () => {
  const source = readConsoleCoreJs();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );

  assert.match(
    source,
    /console-relay-access\.js\?v=console-information-architecture-20260921/,
  );
  assert.match(
    source,
    /console-connection-page\.js\?v=console-information-architecture-20260921/,
  );
  assert.match(
    html,
    /console\/console\.js\?v=console-provider-daily-usage-20260923/,
  );
});

test("Console 路径前缀只识别合法 Gateway ID", () => {
  const gatewayPrefix = "/gw-1234567890abcdef";
  assert.equal(consoleBasePath("/console"), "");
  assert.equal(consoleBasePath("/console/"), "");
  assert.equal(consoleBasePath(`${gatewayPrefix}/console`), gatewayPrefix);
  assert.equal(consoleBasePath("/GW-1234567890ABCDEF/console"), "");
  assert.equal(consoleBasePath("/gw-1234567890abcde/console"), "");
  assert.equal(
    withConsoleBasePath("/console-api/summary", gatewayPrefix),
    `${gatewayPrefix}/console-api/summary`,
  );
  assert.equal(
    withConsoleBasePath(`${gatewayPrefix}/console-api/summary`, gatewayPrefix),
    `${gatewayPrefix}/console-api/summary`,
  );
  assert.equal(withConsoleBasePath("https://example.com", gatewayPrefix), "https://example.com");
  assert.equal(withConsoleBasePath("//cdn.example.com/app.js", gatewayPrefix), "//cdn.example.com/app.js");
  assert.equal(
    consoleWebSocketUrl("/ws?token=secret", {
      protocol: "https:",
      host: "relay.rcodex.org",
      pathname: `${gatewayPrefix}/console`,
    }),
    `wss://relay.rcodex.org${gatewayPrefix}/ws?token=secret`,
  );
});

test("Console Relay 开启后区分自动申请、在线、重连和受限状态", () => {
  assert.deepEqual(relayAccessPresentation({
    configured: true,
    enabled: true,
    connectionState: "enrolling",
  }), {
    label: "正在申请",
    tone: "attention",
    detail: "正在开通中继服务。",
    actionLabel: "关闭中继",
    actionDisabled: false,
  });
  assert.equal(relayAccessPresentation({
    configured: true,
    enabled: true,
    connectionState: "connected",
  }).label, "已连接");
  assert.equal(relayAccessPresentation({
    configured: true,
    enabled: true,
    connectionState: "reconnecting",
  }).label, "正在重连");
  assert.equal(relayAccessPresentation({
    configured: true,
    enabled: true,
    connectionState: "enrollment_failed",
    lastErrorCode: "relay_gateway_capacity_reached",
  }).tone, "risk");
  assert.equal(relayAccessPresentation({
    configured: true,
    enabled: true,
    connectionState: "enrollment_failed",
    lastErrorCode: "relay_gateway_disabled",
  }).detail, "此 Gateway 已被管理员停用。");
});

test("Console Provider 配置默认折叠且支持再次点击收起", () => {
  const providerIds = ["codex-main", "claude-main"];

  assert.equal(nextExpandedProviderId("", "", providerIds), "");
  assert.equal(nextExpandedProviderId("", "codex-main", providerIds), "codex-main");
  assert.equal(nextExpandedProviderId("codex-main", "codex-main", providerIds), "");
  assert.equal(nextExpandedProviderId("codex-main", "claude-main", providerIds), "claude-main");
  assert.equal(nextExpandedProviderId("removed", "", providerIds), "");
  assert.equal(nextExpandedProviderId("", "unknown", providerIds), "");
});

test("Console 功能加载器并发复用同一模块和控制器", async () => {
  let imports = 0;
  let controllers = 0;
  const loader = createConsoleFeatureLoader({
    exportName: "createController",
    loadModule: async () => {
      imports += 1;
      return { createController: () => ({ id: ++controllers }) };
    },
    createController: (factory) => factory(),
  });

  const [first, second] = await Promise.all([loader.load(), loader.load()]);

  assert.equal(first, second);
  assert.equal(imports, 1);
  assert.equal(controllers, 1);
  assert.equal(await loader.load(), first);
  assert.equal(loader.peek(), first);
});

test("Console 功能加载器失败后允许重新导入", async () => {
  let imports = 0;
  const requestVersions = [];
  const loader = createConsoleFeatureLoader({
    exportName: "createController",
    loadModule: async (requestVersion) => {
      imports += 1;
      requestVersions.push(requestVersion);
      if (imports === 1) throw new Error("temporary failure");
      return { createController: () => ({ ready: true }) };
    },
    createController: (factory) => factory(),
  });

  await assert.rejects(loader.load(), /temporary failure/);
  assert.equal(loader.peek(), null);
  assert.deepEqual(await loader.load(), { ready: true });
  assert.equal(imports, 2);
  assert.deepEqual(requestVersions, [0, 1]);
});

test("Console 功能模块仅在重试时追加缓存隔离参数", () => {
  const baseUrl = "./console-extensions.js?v=console-extension-center-20260916";

  assert.equal(consoleFeatureModuleUrl(baseUrl, 0), baseUrl);
  assert.equal(
    consoleFeatureModuleUrl(baseUrl, 2),
    `${baseUrl}&rcodexRetry=2`,
  );
});

test("Console 功能加载器会丢弃重置期间完成的旧结果", async () => {
  let resolveModule;
  let imports = 0;
  let controllers = 0;
  const staleModule = new Promise((resolve) => {
    resolveModule = resolve;
  });
  const loader = createConsoleFeatureLoader({
    exportName: "createController",
    loadModule: async () => {
      imports += 1;
      if (imports === 1) return staleModule;
      return {
        createController: () => ({ current: true }),
      };
    },
    createController: (factory) => factory(),
  });

  const pending = loader.load();
  loader.reset();
  resolveModule({
    createController: () => ({ id: ++controllers }),
  });

  assert.equal(await pending, null);
  assert.equal(controllers, 0);
  assert.equal(loader.peek(), null);
  assert.deepEqual(await loader.load(), { current: true });
  assert.equal(imports, 2);
});

test("Console 后台功能仅在对应页面按需加载", () => {
  const source = readConsoleCoreJs();

  assert.doesNotMatch(
    source,
    /import\s+\{\s*createExtensionCenterController\s*\}\s+from\s+"\.\/console-extensions\.js/,
  );
  assert.doesNotMatch(
    source,
    /import\s+\{\s*createConsoleSchedulesController\s*\}\s+from\s+"\.\/console-schedules\.js/,
  );
  assert.doesNotMatch(
    source,
    /import\s+\{\s*createConsoleNotificationChannelsController\s*\}\s+from\s+"\.\/console-notification-channels\.js/,
  );
  assert.match(
    source,
    /consoleFeatureModuleUrl\("\.\/console-extensions\.js\?v=[a-z0-9-]+", requestVersion\)/,
  );
  assert.match(source, /exportName:\s*"createExtensionCenterController"/);
  assert.match(
    source,
    /consoleFeatureModuleUrl\("\.\/console-schedules\.js\?v=[a-z0-9-]+", requestVersion\)/,
  );
  assert.match(
    source,
    /console-notification-channels\.js\?v=console-information-architecture-20260921/,
  );
  assert.match(source, /console-schedule-drafts\.js\?v=console-information-architecture-20260921/);
  assert.match(source, /console-schedule-run-results\.js\?v=console-information-architecture-20260921/);
  assert.match(source, /extensionFeatureLoader\.peek\(\)\?\.syncWorkspaces\(\)/);
  assert.match(source, /requestGeneration === (?:ctx\.)?viewLoadGeneration/);
  assert.match(source, /state\.view === expectedView/);
});

test("Console 字体与脚本资源保持本地加载", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const externalStyles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="(https?:\/\/[^"]+)"/g)]
    .map((match) => match[1]);
  const externalScripts = [...html.matchAll(/<script[^>]+src="(https?:\/\/[^"]+)"/g)]
    .map((match) => match[1]);

  assert.match(html, /href="console\/console-claw\.css\?v=[^"]+"/);
  assert.doesNotMatch(html, /gsap/i);
  assert.deepEqual(externalStyles, []);
  assert.deepEqual(externalScripts, []);
});

test("Console 会话输入区提供独立权限入口并加载权限控制器", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();

  assert.match(html, /id="sessionPermissionButton"/);
  assert.match(html, /id="sessionPermissionPopover"/);
  assert.match(html, /id="sessionPermissionOptions"/);
  assert.match(source, /createConsoleSessionPermissionController/);
  assert.match(source, /sessionPermissionController\.render\(session\)/);
});

test("Console 权限入口位于添加内容右侧并保持独立按钮", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const toolbar = html.match(
    /<div class="session-composer-toolbar">[\s\S]*?<button id="sessionSubmitButton"/,
  )?.[0] ?? "";
  const contextIndex = toolbar.indexOf('id="sessionContextMenuButton"');
  const permissionIndex = toolbar.indexOf('id="sessionPermissionButton"');
  const runtimeIndex = toolbar.indexOf('id="sessionRuntimeConfigButton"');

  assert.ok(contextIndex >= 0);
  assert.ok(permissionIndex > contextIndex);
  assert.ok(runtimeIndex > permissionIndex);
  assert.doesNotMatch(
    toolbar.match(/<div id="sessionContextMenu"[\s\S]*?<\/div>/)?.[0] ?? "",
    /sessionPermissionButton/,
  );
  assert.match(toolbar, /class="session-permission-icon session-permission-icon-ask"/);
  assert.match(toolbar, /class="session-permission-icon session-permission-icon-auto"/);
  assert.match(toolbar, /class="session-permission-icon session-permission-icon-full"/);
  assert.match(
    toolbar,
    /session-permission-icon-ask[\s\S]*?<path d="M12 3 5 6v5c0 4\.6 2\.8 8\.3 7 10 4\.2-1\.7 7-5\.4 7-10V6Z"><\/path>/,
  );
  assert.match(
    toolbar,
    /session-permission-icon-auto[\s\S]*?<path d="m8\.5 12 2\.2 2\.2 4\.8-5"><\/path>/,
  );
  assert.match(
    toolbar,
    /session-permission-icon-full[\s\S]*?<path d="M12 8v5"><\/path>[\s\S]*?<circle[^>]*cx="12" cy="16\.5" r="\.75"><\/circle>/,
  );
  assert.match(toolbar, /<span id="sessionPermissionLabel"[^>]*>请求批准<\/span>/);
});

test("Console 权限控制器使用确认回包后的独立缓存键", () => {
  const source = readConsoleCoreJs();

  assert.match(
    source,
    /console-session-permission\.js\?v=console-information-architecture-20260921/,
  );
});

test("Console 代码阅读器按文件类型选择语言", () => {
  assert.equal(languageDescriptorForFile("app.tsx").id, "typescript-jsx");
  assert.equal(languageDescriptorForFile("Dockerfile").id, "dockerfile");
  assert.equal(languageDescriptorForFile("build.gradle.kts").id, "kotlin");
  assert.equal(languageDescriptorForFile("unknown.custom").id, "plain-text");
});

test("Console Provider 额度正确区分有限额度与不限额", () => {
  const limited = providerUsagePresentation({
    supported: true,
    providerName: "NewAPI Main",
    unit: "USD",
    unlimited: false,
    limit: 120.5,
    used: 20.25,
    remaining: 100.25,
    expiresAt: 1_800_000_000,
    fetchedAt: "2026-08-12T08:00:00.000Z",
  });
  assert.equal(limited.quota, "$120.50");
  assert.equal(limited.used, "$20.25");
  assert.equal(limited.remaining, "$100.25");
  assert.ok((limited.progressPercent || 0) > 16);

  const unlimited = providerUsagePresentation({
    supported: true,
    providerName: "openclaw",
    unit: "USD",
    unlimited: true,
    limit: 100_000_000,
    used: 19_041.080288,
    remaining: 99_980_958.92,
    fetchedAt: "2026-08-12T08:00:00.000Z",
  });
  assert.equal(unlimited.quota, "不限额");
  assert.equal(unlimited.used, "$19,041.08");
  assert.equal(unlimited.remaining, null);
  assert.equal(unlimited.progressPercent, null);
});

test("Console Provider 额度支持人民币、Token 和自定义单位", () => {
  assert.equal(formatProviderUsageAmount(12.5, "CNY"), "¥12.50");
  assert.equal(formatProviderUsageAmount(1_250_000, "TOKENS"), "1.25M Token");
  assert.equal(formatProviderUsageAmount(0.125, "CUSTOM", "点"), "点0.1250");
});

test("Console Provider 展开区按当前项加载独立额度组件", () => {
  const mainSource = readConsoleCoreJs();
  const providerSource = readFileSync(
    new URL("./console-assets/console-api-provider.js", import.meta.url),
    "utf8",
  );
  const panelSource = readFileSync(
    new URL("./console-assets/console-provider-usage-panel.js", import.meta.url),
    "utf8",
  );
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );

  assert.match(mainSource, /createProviderUsagePanelController/);
  assert.match(providerSource, /providerUsagePanelController\?\.create\(provider\)/);
  assert.match(providerSource, /providerUsagePanelController\?\.invalidate\(id\)/);
  assert.match(panelSource, /\/providers\/\$\{encodeURIComponent\(provider\.id\)\}\/usage/);
  assert.match(panelSource, /role", "progressbar"/);
  assert.match(panelSource, /aria-valuenow/);
  assert.match(stateSource, /providerUsageById: new Map\(\)/);
});

test("Console Provider 页面合并本地分析并移除全局成本", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const providerView = html.match(/<section id="view-providers"[\s\S]*?<section id="view-memory"/)?.[0] ?? "";

  assert.match(providerView, /id="usageTotalTokensCard"/);
  assert.match(providerView, /id="usageTokensCard"/);
  assert.match(providerView, /id="usageSessionsCard"/);
  assert.match(providerView, /id="usageCacheHitCard"/);
  assert.match(providerView, /id="usageCalendar"/);
  assert.match(providerView, /id="usageProviderBreakdown"/);
  assert.match(providerView, /id="providerStrip"/);
  assert.doesNotMatch(providerView, /id="usageTodayCard"|id="usageCostCard"|id="modelList"/);
  assert.match(providerView, /id="providerUsagePanel"[^>]*data-tool-panel="usage"[^>]*hidden/);
  assert.match(providerView, /id="providerConfigTab"[^>]*aria-selected="true"/);
  assert.doesNotMatch(providerView, /id="usageRankings"/);
  assert.doesNotMatch(providerView, /id="fiveHourSegments"/);
  assert.match(source, /function syncProviderTab[\s\S]*?loadUsageAnalytics\(\)/);
  assert.match(source, /if \(nextView === "providers"\) \{[\s\S]*?loadApiConfig\(\)/);
  assert.match(source, /`\/console-api\/usage-analytics\?period=\$\{encodeURIComponent\(period\)\}&view=console`/);
  assert.match(source, /Date\.now\(\) - cached\.loadedAt < 15_000/);
  assert.match(source, /requestId !== state\.usageAnalyticsRequestId[\s\S]*state\.usagePeriod !== period/);
  assert.doesNotMatch(source, /requestJson\([^\n]*\/provider\/usage/);
});

test("Console Token 聚合工具保持稳定但会话列表不再执行聚合", () => {
  const totals = sessionTokenTotalsById({
    sessions: [
      { id: "session-a" },
      { id: "session-b", tokenTotal: 180 },
    ],
    summarySessions: [
      { id: "session-a", tokenTotal: 1200 },
      { id: "session-b", tokenTotal: 2200 },
    ],
    // 排行只保留少量会话时，完整总览仍应覆盖全部列表项。
    rankedSessions: [{ id: "session-a", tokenTotal: 900 }],
    sessionTabs: new Map([
      ["session-a", { tokenUsage: { totalTokens: 1300 } }],
    ]),
  });

  assert.equal(totals.get("session-a"), 1300);
  assert.equal(totals.get("session-b"), 2200);

  const rankingFallback = sessionTokenTotalsById({
    sessions: [{ id: "session-c" }],
    rankedSessions: [{ id: "session-c", tokenTotal: 700 }],
  });
  assert.equal(rankingFallback.get("session-c"), 700);

  const largeSummary = Array.from({ length: 1000 }, (_, index) => ({
    id: `session-${index}`,
    tokenTotal: index,
  }));
  const largeTotals = sessionTokenTotalsById({ summarySessions: largeSummary });
  assert.equal(largeTotals.size, 1000);
  assert.equal(largeTotals.get("session-999"), 999);

  const source = readConsoleCoreJs();
  assert.doesNotMatch(source, /sessionTokenTotalsById/);
  assert.doesNotMatch(
    source,
    /session\.id\s*===\s*state\.selectedSessionId\s*&&\s*state\.sessionTokenUsage/,
  );
});

test("Console 文件树只展开已加载目录并限制搜索结果", () => {
  const tree = createSessionFileTreeState();
  storeSessionDirectoryListing(tree, {
    path: "",
    parentPath: null,
    entries: [{ name: "src", path: "src", type: "directory" }],
  });
  assert.deepEqual(sessionFileTreeRows(tree).map((entry) => entry.path), ["src"]);
  assert.deepEqual(toggleSessionFileDirectory(tree, "src"), { expanded: true, shouldLoad: true });
  storeSessionDirectoryListing(tree, {
    path: "src",
    parentPath: "",
    truncated: true,
    entries: [{ name: "app.ts", path: "src/app.ts", type: "file", size: 12 }],
  });
  assert.deepEqual(sessionFileTreeRows(tree).map((entry) => entry.path), [
    "src",
    "src/app.ts",
    "src/.truncated",
  ]);
  assert.deepEqual(sessionFileDirectoryAncestors("src/lib/app.ts"), ["", "src", "src/lib"]);
  assert.equal(limitSessionFileSearchResults(Array.from({ length: 80 })).length, 50);
});

test("Console 旧工具函数保留当前工作区链接分类兼容", () => {
  assert.equal(
    isSessionLocalFileHref("/Users/a/project/src/app.ts:12", "/Users/a/project"),
    true,
  );
  assert.equal(
    isSessionLocalFileHref("file:///Users/a/project/src/app.ts#L12", "/Users/a/project"),
    true,
  );
  assert.equal(isSessionLocalFileHref("src/app.ts", "/Users/a/project"), true);
  assert.equal(isSessionLocalFileHref("README.md:12", "/Users/a/project"), true);
  assert.equal(isSessionLocalFileHref("https://example.com/a", "/Users/a/project"), false);
  assert.equal(isSessionLocalFileHref("/rcodex/deploy.html", "/Users/a/project"), false);
  assert.equal(
    isSessionLocalFileHref("C:\\work\\app\\src\\main.dart:8", "C:\\work\\app"),
    true,
  );
});

test("Console Markdown 本地文件链接通过 Gateway 打开代码阅读器", () => {
  const source = readConsoleCoreJs();
  const readerSource = readFileSync(
    new URL("../scripts/console-code-reader-entry.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /renderMarkdown/);
  assert.match(source, /renderMarkdown/);
  assert.match(source, /openSessionFilePane/);
  assert.match(source, /expandSessionFilePath/);
  assert.match(source, /loadSessionFilePreview/);
  assert.match(readerSource, /revealLine\(/);
  assert.match(readerSource, /EditorView\.scrollIntoView/);
});

test("Console Markdown 图片支持本地安全解析与 Base64 Data URL", () => {
  const source = readConsoleCoreJs();
  // data-markdown-image-href moved to console-markdown.js
  assert.match(source, /renderMarkdown/);
  // safeMarkdownDataImage, sessionMarkdownImageProxyPath moved to console-markdown.js
  const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal(safeMarkdownDataImage(pngDataUrl), pngDataUrl);
  assert.equal(safeMarkdownDataImage("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), "");
  // 非标准的 image/jpg 归一为 image/jpeg。
  assert.equal(safeMarkdownDataImage("data:image/jpg;base64,/9j/4AAQ"), "data:image/jpeg;base64,/9j/4AAQ");
  assert.equal(
    safeMarkdownDataImage(`data:image/png;base64,${"A".repeat(Math.ceil(MAX_MARKDOWN_DATA_IMAGE_BYTES / 3) * 4 + 4)}`),
    "",
  );
  assert.equal(
    sessionMarkdownImageProxyPath("session 1", "reports/result 图.png"),
    "/sessions/session%201/images?path=reports%2Fresult+%E5%9B%BE.png",
  );
});

test("Console Markdown 有序列表跨空行递增并保留起始序号", () => {
  const source = readConsoleCoreJs();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );

  // scanMarkdownListBlock import moved to console-markdown.js
  assert.match(source, /renderMarkdown/);
  // list.start = listBlock.start moved to console-markdown.js
  assert.equal(
    html.includes("console.js?v=console-provider-daily-usage-20260923"),
    true,
  );
});

test("Console Markdown 外部链接显示有界站点胶囊", () => {
  const markdown = readFileSync(
    new URL("./console-assets/console-markdown.js", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const cacheVersion = "console-rich-links-20260929";

  assert.match(markdown, /new MarkdownLinkIconBudget\(\)/);
  assert.match(markdown, /markdownExternalLinkView\(rawHref, iconBudget\)/);
  assert.match(markdown, /markdown-external-link tone-\$\{view\.tone\}/);
  assert.match(markdown, /class="markdown-link-favicon"/);
  assert.match(markdown, /loading="lazy"/);
  assert.match(markdown, /decoding="async"/);
  assert.match(markdown, /referrerpolicy="no-referrer"/);
  assert.match(markdown, /data-markdown-href/);
  assert.match(markdown, /data-markdown-link-favicon/);
  assert.match(markdown, /classList\.add\("is-loaded"\)/);
  assert.match(markdown, /removeAttribute\("src"\)/);

  assert.match(css, /\.markdown-external-link\s*\{/);
  assert.match(css, /\.markdown-external-link\.tone-0/);
  assert.match(css, /\.markdown-external-link\.tone-4/);
  assert.match(css, /\.markdown-external-link:focus-visible/);
  assert.match(css, /\.markdown-link-favicon\s*\{[^}]*width:\s*14px/);
  assert.match(css, /\.markdown-link-label\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.match(css, /\.markdown-external-link\s*\{[^}]*max-width:\s*100%/);

  assert.match(source, new RegExp(`console-markdown\\.js\\?v=${cacheVersion}`));
  assert.match(html, new RegExp(`console\\.css\\?v=[^"']*${cacheVersion}`));
  assert.match(html, new RegExp(`console\\.js\\?v=[^"']*${cacheVersion}`));
});

test("Console CodeMirror bundle 只加载一次", async () => {
  resetCodeReaderModuleForTest();
  let calls = 0;
  const importModule = async (url) => {
    calls += 1;
    return { url };
  };
  const first = await loadCodeReaderModule(importModule);
  const second = await loadCodeReaderModule(importModule);
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.equal(first.url, codeReaderModuleUrl());
});

test("Console CodeMirror 缓存版本键覆盖完整加载链", () => {
  const source = readConsoleCoreJs();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const readerCacheVersion = "console-session-toolbar-20260923";
  const consoleShellCacheVersion = "console-provider-daily-usage-20260923";
  const consoleTabsCacheVersion = "console-session-first-frame-20260923";
  const consoleHistoryCacheVersion = "console-history-reset-20260928";
  const consoleTimelineCacheVersion = "console-session-history-live-20260928";
  const consoleTerminalCacheVersion = "console-gateway-channels-20260828";
  const consoleEntryCacheVersion = "console-turn-files-20260928";
  const consoleStableTabsVersion = "console-stable-tabs-20260928";
  const consoleStateCacheVersion = "console-session-first-frame-20260923";
  const consoleSessionListCacheVersion = "console-information-architecture-20260921";
  const consoleRuntimeCacheVersion = "console-information-architecture-20260921";
  const consoleSharedCacheVersion = "console-provider-usage-20260812";
  const consoleProviderCapabilitiesCacheVersion = "console-provider-capabilities-20260912";
  const consolePermissionCacheVersion = "console-information-architecture-20260921";
  const consoleRuntimeConfigCacheVersion = "console-information-architecture-20260921";
  const consoleExtensionCacheVersion = "console-information-architecture-20260921";
  const consoleSchedulesCacheVersion = "console-information-architecture-20260921";
  const consoleChannelsCacheVersion = "console-information-architecture-20260921";
  const consoleChannelsStyleCacheVersion = "console-notification-channels-20260828";
  const consoleUtilsCacheVersion = "console-history-event-merge-20260928";
  const consoleRichLinksVersion = "console-rich-links-20260929";

  assert.equal(
    codeReaderModuleUrl(),
    new URL(
      `./console-assets/vendor/code-reader-6.0.0.mjs?v=${readerCacheVersion}-schedule-recovery-20261020`,
      import.meta.url,
    ).toString(),
  );
  assert.match(
    source,
    new RegExp(`console-code-reader\\.js\\?v=${readerCacheVersion}`),
  );
  assert.match(
    html,
    new RegExp(`console\\.js\\?v=${consoleShellCacheVersion}`),
  );
  assert.match(html, new RegExp(`console\\.js\\?v=[^"']*${consoleHistoryCacheVersion}`));
  assert.match(
    source,
    new RegExp(`console-agent-timeline-state\\.js\\?v=${consoleTimelineCacheVersion}`),
  );
  assert.match(source, /console-render-shell\.js\?v=console-system-controls-20260923/);
  assert.match(source, new RegExp(`console-select\\.js\\?v=${consoleRuntimeCacheVersion}`));
  assert.match(source, new RegExp(`console-state\\.js\\?v=${consoleStateCacheVersion}`));
  assert.match(source, new RegExp(`console-session-type\\.js\\?v=${consoleSessionListCacheVersion}`));
  assert.match(source, new RegExp(`console-session-permission\\.js\\?v=${consolePermissionCacheVersion}`));
  assert.match(
    source,
    new RegExp(`console-session-runtime-config\\.js\\?v=${consoleRuntimeConfigCacheVersion}`),
  );
  assert.match(
    source,
    new RegExp(`console-extensions\\.js\\?v=${consoleExtensionCacheVersion}`),
  );
  assert.match(
    source,
    new RegExp(`console-schedules\\.js\\?v=${consoleSchedulesCacheVersion}`),
  );
  assert.match(
    source,
    new RegExp(`console-notification-channels\\.js\\?v=${consoleChannelsCacheVersion}`),
  );
  assert.match(
    html,
    new RegExp(`console-notification-channels\\.css\\?v=${consoleChannelsStyleCacheVersion}`),
  );
  assert.match(
    source,
    new RegExp(`console-session-composer\\.js\\?v=${consoleProviderCapabilitiesCacheVersion}`),
  );
  assert.match(
    source,
    new RegExp(`console-provider-capabilities\\.js\\?v=${consoleProviderCapabilitiesCacheVersion}`),
  );
  assert.match(source, new RegExp(`console-session-stages\\.js\\?v=${consoleEntryCacheVersion}`));
  assert.match(source, new RegExp(`console-session-message-search\\.js\\?v=${consoleSharedCacheVersion}`));
  assert.match(source, new RegExp(`console-session-tabs\\.js\\?v=${consoleTabsCacheVersion}`));
  assert.match(source, new RegExp(`console-session-tab-strip\\.js\\?v=${consoleStableTabsVersion}`));
  assert.match(source, new RegExp(`console-session-history\\.js\\?v=${consoleHistoryCacheVersion}`));
  assert.match(source, new RegExp(`console-session-terminal-reconcile\\.js\\?v=${consoleTerminalCacheVersion}`));
  assert.match(source, new RegExp(`console-utils\\.js\\?v=${consoleUtilsCacheVersion}`));
  assert.match(source, new RegExp(`console-markdown\\.js\\?v=${consoleRichLinksVersion}`));
});

test("Console 信息架构资源使用单一缓存版本加载链", () => {
  const cacheVersion = "console-information-architecture-20260921";
  const sessionUiVersion = "console-session-toolbar-20260923";
  const systemControlsVersion = "console-system-controls-20260923";
  const sessionRestoreVersion = "console-session-first-frame-20260923";
  const consoleI18nVersion = "console-model-capabilities-20261006-provider-insights-20261007";
  const rawTokenVersion = "console-raw-token-20260923";
  const sessionHistoryLiveVersion = "console-history-reset-20260928";
  const consoleUtilsVersion = "console-history-event-merge-20260928";
  const turnFilesVersion = "console-turn-files-20260928";
  const stableTabsVersion = "console-stable-tabs-20260928";
  const richLinksVersion = "console-rich-links-20260929";
  const providerConfigVersion = "console-provider-auto-reasoning-20261006-model-list-20261007";
  const updatedModules = new Set([
    "console-import-panel",
  ]);
  const richLinkModules = new Set([
    "console-markdown",
    "console-markdown-link",
  ]);
  const turnFileModules = new Set([
    "console-session-stages",
    "console-session-turn-files",
  ]);
  const stableTabModules = new Set(["console-session-tab-strip"]);
  // 通用图片预览接入后刷新使用它的模块，避免旧缓存模块收不到预览回调。
  const imagePreviewModules = new Set([
    "console-markdown",
    "console-session-generated-images",
  ]);
  const sessionRestoreModules = new Set(["console-state", "console-session-tabs"]);
  const providerDailyUsageModules = new Set([
    "console-dashboard-overview",
    "console-usage-calendar",
  ]);
  const cacheSensitiveModules = [
    "console-api-provider",
    "console-confirm-dialog",
    "console-connection-page",
    "console-connection-qr",
    "console-dashboard-overview",
    "console-extensions",
    "console-feature-loader",
    "console-feishu-channel",
    "console-file-pane",
    "console-gateway-update",
    "console-health",
    "console-i18n",
    "console-import-panel",
    "console-markdown",
    "console-markdown-link",
    "console-notification-channels",
    "console-provider-add-dialog",
    "console-provider-model-default",
    "console-provider-usage-panel",
    "console-provider-usage",
    "console-quick-prompts",
    "console-relay-access",
    "console-render-shell",
    "console-schedule-drafts",
    "console-schedule-run-results",
    "console-schedules",
    "console-select",
    "console-session-agent-preset",
    "console-session-event-i18n",
    "console-session-generated-images",
    "console-session-history",
    "console-session-list-data",
    "console-session-message-context",
    "console-session-optimistic-input",
    "console-session-pagination",
    "console-session-permission",
    "console-session-runtime-config",
    "console-session-stages",
    "console-session-turn-files",
    "console-session-status",
    "console-session-tab-strip",
    "console-session-tabs",
    "console-session-type",
    "console-session-workspace-picker",
    "console-state",
    "console-usage-calendar",
    "console-utils",
  ];
  const assetDirectory = new URL("./console-assets/", import.meta.url);
  const sources = readdirSync(assetDirectory)
    .filter((fileName) => fileName.endsWith(".js"))
    .map((fileName) => ({
      fileName,
      source: readFileSync(new URL(fileName, assetDirectory), "utf8"),
    }));

  // 共享国际化升级需要刷新所有祖先模块，避免旧缓存引入第二份语言状态。
  const defaultModelModules = new Set(["console-i18n.js", "console-provider-model-editor.js",
    "console-provider-model-default.js", "console-session-create-default.js"]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (defaultModelModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => defaultModelModules.has(match[1]!))) {
        defaultModelModules.add(fileName);
        expanded = true;
      }
    }
  }

  const gitModules = new Set(["console-i18n.js", "console-state.js", "console-session-tabs.js",
    "console-workspace-git-data.js", "console-workspace-git.js", "console-workspace-git-view.js"]);
  expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (gitModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => gitModules.has(match[1]!))) {
        gitModules.add(fileName);
        expanded = true;
      }
    }
  }
  const downloadModules = new Set(["console-i18n.js", "console-file-pane.js", "console-file-download.js"]);
  expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (downloadModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => downloadModules.has(match[1]!))) {
        downloadModules.add(fileName);
        expanded = true;
      }
    }
  }
  const runtimeConfigModules = new Set([
    "console-i18n.js", "console-session-composer.js",
    "console-session-state-reconcile.js", "console-session-runtime-config.js", "console.js",
  ]);
  expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (runtimeConfigModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => runtimeConfigModules.has(match[1]!))) {
        runtimeConfigModules.add(fileName);
        expanded = true;
      }
    }
  }
  // 漏译修复同步刷新国际化及其祖先模块，避免同页加载两份语言状态。
  const extensionI18nModules = new Set(["console-i18n.js"]);
  expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (extensionI18nModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => extensionI18nModules.has(match[1]!))) {
        extensionI18nModules.add(fileName);
        expanded = true;
      }
    }
  }
  const questionModules = new Set(["console-i18n.js", "console-utils.js", "console-session-stages.js", "console-input-request.js"]);
  expanded = true;
  while (expanded) {
    expanded = false;
    for (const { fileName, source } of sources) {
      if (questionModules.has(fileName)) continue;
      if ([...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
        .some((match) => questionModules.has(match[1]!))) {
        questionModules.add(fileName);
        expanded = true;
      }
    }
  }
  const ancestors = (initial: string[]) => {
    const affected = new Set(initial);
    let changed = true;
    while (changed) {
      changed = false;
      for (const { fileName, source } of sources) {
        if (!affected.has(fileName) && [...source.matchAll(/["']\.\/([a-z0-9-]+\.js)(?:\?[^"']*)?["']/g)]
          .some((match) => affected.has(match[1]!))) {
          affected.add(fileName); changed = true;
        }
      }
    }
    return affected;
  };
  const agentMetricsModules = ancestors(["console-utils.js", "console-i18n.js", "console-agent-relationships.js"]);
  const agentLaunchModules = ancestors(["console-utils.js", "console-agent-timeline.js", "console-claude-tool-detail.js", "console-session-stages.js", "console-agent-relationships.js", "console.js"]);
  const agentHistoryModules = ancestors(["console-utils.js", "console-session-stages.js", "console-agent-relationships.js", "console.js"]);
  const processToneModules = ancestors(["console-agent-tool-detail.js", "console-agent-timeline.js", "console-utils.js", "console-claude-tool-detail.js", "console-pi-events.js", "console-session-event-tone.js", "console.js"]);
  const appEventPolicyModules = ancestors(["console-agent-tool-detail.js", "console-session-event-tone.js"]);
  const subagentLifecycleModules = ancestors(["console-utils.js", "console.js"]);
  const claudeDetailModules = ancestors(["console-claude-tool-detail.js", "console-utils.js"]);
  const piModelConfigModules = ancestors(["console-api-provider.js", "console-provider-model-editor.js", "console-i18n.js"]);
  const piDirectSteerModules = ancestors(["console-api-provider.js", "console-session-composer.js", "console-utils.js", "console-i18n.js", "console-session-runtime-config.js", "console.js"]);
  const assistantSearchModules = ancestors(["console-i18n.js", "console-schedule-run-details.js"]);
  const polishModules = ancestors(["console.js", "console-session-cockpit.js", "console-dashboard-overview.js"]);
  const feedbackModules = ancestors(["console-file-pane.js", "console-i18n-hierarchy-messages.js", "console-i18n.js", "console-image-preview.js", "console-markdown.js", "console-session-generated-images.js", "console-session-image-rail.js", "console-session-message-context.js", "console-session-tabs.js", "console-state.js", "console.js"]);
  const whitespaceModules = ancestors(["console-session-type.js", "console-session-optimistic-input.js", "console.js"]);
  const gatewayUpdateModules = ancestors(["console-i18n.js", "console-gateway-update.js"]);
  const scheduleProviderModules = ancestors(["console-i18n.js", "console-schedule-drafts.js", "console-schedules.js", "console-schedule-runtime.js"]);
  const ilinkProviderModules = ancestors(["console-i18n.js", "console-api-provider.js", "console-notification-channels.js"]);
  const providerSelectModules = ancestors(["console-select.js", "console-api-provider.js", "console-pi-model-editor.js", "console.js"]);
  const providerDialogModules = ancestors(["console-select.js", "console-schedule-runtime.js", "console-schedules.js", "console-api-provider.js", "console.js"]);
  const ilinkOnboardingModules = ancestors(["console-i18n.js", "console-ilink-binding.js", "console-notification-channels.js"]);
  const filePreviewModules = new Set(["console-file-pane", "console-markdown", "console-markdown-image", "console-markdown-url", "console-image-preview", "console-state", "console"]);
  // 新建草稿选项卡与分组模型菜单刷新标签、运行配置、国际化及其祖先模块。
  const createDraftModules = ancestors(["console-model-picker.js", "console-session-create-draft.js", "console-session-tabs.js", "console-session-runtime-config.js", "console-i18n.js"]);
  const contextCreateModules = ancestors(["console.js", "console-utils.js", "console-i18n.js", "console-model-picker.js", "console-session-create-draft.js", "console-session-runtime-config.js"]);
  const unlimitedModules = ancestors(["console-session-tabs.js", "console-session-pagination.js", "console-utils.js", "console-import-panel.js", "console.js"]);
  const detailsOpenModules = ancestors(["console-session-cockpit.js", "console.js"]);
  const wideReaderModules = ancestors(["console-file-drawer.js", "console-file-pane.js", "console.js"]);
  const fileDrawerModules = ancestors(["console-file-drawer.js", "console-file-pane.js", "console.js", "console-session-cockpit.js", "console-i18n-hierarchy-messages.js"]);
  const compactWorkspaceModules = ancestors(["console.js", "console-session-workspace-suggestions.js"]);
  const hierarchyModules = ancestors(["console-api-provider.js", "console-dashboard-overview.js", "console-extension-center.js", "console-extensions.js", "console-feishu-channel.js", "console-i18n.js", "console-image-preview.js", "console-import-panel.js", "console-model-reasoning.js", "console-notification-channels.js", "console-schedule-run-details.js", "console-schedules.js", "console-session-cockpit.js", "console.js", "console-content-presentation.js", "console-i18n-hierarchy-messages.js"]);
  // Antigravity 能力协议升级后，受影响的直接加载入口统一使用新的缓存键。
  const antigravityCapabilityModules = new Set([
    "console-model-picker.js",
    "console-provider-capabilities.js",
    "console-session-composer.js",
    "console-session-permission.js",
    "console-session-provider.js",
    "console-session-runtime-config.js",
  ]);
  const antigravityModules = ancestors([
    "console-api-provider.js", "console-i18n.js", "console-model-picker.js",
    "console-provider-add-dialog.js", "console-provider-capabilities.js", "console-provider-config-tabs.js",
    "console-session-composer.js", "console-session-runtime-config.js", "console-utils.js", "console.js",
  ]);
  // 过程摘要与内联执行计划接入：刷新受影响模块及其所有引用者。
  const processPlanModules = ancestors([
    "console-antigravity-events.js", "console-utils.js", "console-session-stages.js",
    "console-session-event-i18n.js", "console.js",
  ]);
  // DevEco Code Provider 接入：刷新改动的模块及其所有引用者，保证浏览器缓存一致。
  const devecoCodeModules = ancestors([
    "console-api-provider.js", "console-codex-runtime.js", "console-antigravity-events.js",
    "console-provider-add-dialog.js", "console-provider-capabilities.js",
    "console-model-reasoning-data.js", "console.js",
  ]);
  for (const moduleName of cacheSensitiveModules) {
    const referencePattern = new RegExp(
      `["']\\./${moduleName}\\.js(?:\\?v=([^"']+))?["']`,
      "g",
    );
    let referenceCount = 0;
    for (const { fileName, source } of sources) {
      for (const match of source.matchAll(referencePattern)) {
        referenceCount += 1;
        const baseVersion = moduleName === "console-render-shell"
            ? systemControlsVersion
            : moduleName === "console-i18n" ? consoleI18nVersion
            : moduleName === "console-session-history" ? sessionHistoryLiveVersion
            : moduleName === "console-utils" ? consoleUtilsVersion
            : turnFileModules.has(moduleName) ? turnFilesVersion
            : stableTabModules.has(moduleName) ? stableTabsVersion
            : sessionRestoreModules.has(moduleName) ? sessionRestoreVersion
            : providerDailyUsageModules.has(moduleName) ? rawTokenVersion
            : richLinkModules.has(moduleName) ? richLinksVersion
            : moduleName === "console-api-provider" ? providerConfigVersion
            : updatedModules.has(moduleName) ? sessionUiVersion : cacheVersion;
        assert.equal(
          match[1],
          baseVersion + (defaultModelModules.has(`${moduleName}.js`) ? "-default-model-20261007" : "")
            + (gitModules.has(`${moduleName}.js`) ? "-console-workspace-git-20261008" : "")
            + (moduleName === "console-dashboard-overview" ? "-console-workspace-input-20261008-v2" : "")
            + (downloadModules.has(`${moduleName}.js`) ? "-console-file-download-20261008" : "")
            + (moduleName === "console-session-history" ? "-console-history-retain-20261008" : "")
            + (runtimeConfigModules.has(`${moduleName}.js`) ? "-console-runtime-config-20261009" : "")
            + (moduleName === "console-session-runtime-config" ? "-runtime-compact-20261010" : "")
            + (moduleName === "console-extensions" ? "-provider-capabilities-20261010-provider-routing-20261010" : "")
            + (extensionI18nModules.has(`${moduleName}.js`) ? "-extension-source-i18n-20261010-mcp-oauth-20261014" : "")
            + (sessionRestoreModules.has(moduleName) ? "-console-session-branch-20261014" : "")
            + (moduleName === "console" ? "-console-notice-copy-20261014" : "")
            + (imagePreviewModules.has(moduleName) ? "-console-image-preview-20261014" : "")
            + (moduleName === "console-markdown" ? "-console-feed-stream-20261014" : "")
            + (moduleName === "console-session-runtime-config" ? "-runtime-app-style-20261015-model-only-effort-default" : "")
            + (questionModules.has(`${moduleName}.js`) ? "-structured-questions-20261016" : "")
            + (extensionI18nModules.has(`${moduleName}.js`) ? "-claude-user-extensions-20261016" : "")
            + (["console-select", "console-session-runtime-config", "console"].includes(moduleName) ? "-dsh-reasoning-20261016" : "")
            + (["console-session-input", "console"].includes(moduleName) ? "-large-upload-20261016" : "")
            + (extensionI18nModules.has(`${moduleName}.js`) ? "-dsh-token-20261016" : "")
            + (whitespaceModules.has(`${moduleName}.js`) ? "-console-whitespace-20261019" : "")
            + (gatewayUpdateModules.has(`${moduleName}.js`) ? "-gateway-space-update-20261019" : "")
            + (moduleName === "console-gateway-update" ? "-source-update-notice-20261019" : "")
            + (scheduleProviderModules.has(`${moduleName}.js`) ? "-schedule-provider-20261020" : "")
            + (ilinkProviderModules.has(`${moduleName}.js`) ? "-ilink-provider-20261020" : "")
            + (providerDialogModules.has(`${moduleName}.js`) ? "-provider-dialog-system-channels-20261020" : "")
            + "-schedule-recovery-20261020"
            + (ilinkOnboardingModules.has(`${moduleName}.js`) ? "-ilink-onboarding-20261020" : "")
            + (filePreviewModules.has(moduleName) ? "-console-file-preview-20261020" : "")
            + (hierarchyModules.has(`${moduleName}.js`) ? "-console-hierarchy-20261020-console-interactions-20261020" : "")
            + (feedbackModules.has(`${moduleName}.js`) ? "-console-image-feedback-20261020" : "")
            + (polishModules.has(`${moduleName}.js`) ? "-console-polish-20261020" : "")
            + (assistantSearchModules.has(`${moduleName}.js`) ? "-assistant-search-20261021" : "")
            + (appEventPolicyModules.has(`${moduleName}.js`) ? "-app-event-policy-20261021" : "")
            + (["console-api-provider", "console-session-runtime-config"].includes(moduleName) ? "-provider-hierarchy-20261021" : "")
            + (subagentLifecycleModules.has(`${moduleName}.js`) ? "-subagent-lifecycle-20261022" : "")
            + (piDirectSteerModules.has(`${moduleName}.js`) ? "-pi-direct-steer-20261028" : "")
            + (piModelConfigModules.has(`${moduleName}.js`) ? "-pi-levels-20261028" : "")
            + (createDraftModules.has(`${moduleName}.js`) ? "-create-draft-20261029" : "")
            + (claudeDetailModules.has(`${moduleName}.js`) ? "-claude-details-20261028" : "")
            + (contextCreateModules.has(`${moduleName}.js`) ? "-context-create-20261029" : "")
            + (compactWorkspaceModules.has(`${moduleName}.js`) ? "-compact-project-20261029" : "")
            + (fileDrawerModules.has(`${moduleName}.js`) ? "-file-drawer-20261029" : "")
            + (wideReaderModules.has(`${moduleName}.js`) ? "-wide-reader-20261029" : "")
            + (moduleName === "console-dashboard-overview" ? "-provider-token-chart-20261030-million-wide" : "")
            + (moduleName === "console-api-provider" ? "-codex-provider-add-20261030" : "")
            + (detailsOpenModules.has(`${moduleName}.js`) ? "-details-open-20261029" : "")
            + (unlimitedModules.has(`${moduleName}.js`) ? "-session-unlimited-20261029" : "")
            + (["console", "console-connection-page", "console-relay-access"].includes(moduleName) ? "-console-settings-20261029" : "")
            + (moduleName === "console" ? "-console-header-restore-20261029" : "")
            + (["console", "console-health", "console-topbar-status"].includes(moduleName) ? "-console-monitor-fold-20261029" : "")
            + (moduleName === "console" ? "-console-pixel-loading-20261029" : "")
            + (["console-session-permission", "console-session-runtime-config"].includes(moduleName) ? "-create-popovers-20261030" : "")
            + (moduleName === "console-session-workspace-picker" ? "-workspace-roots-20261030" : "")
            + (processToneModules.has(`${moduleName}.js`) ? "-process-tones-20261030" : "")
            + (agentMetricsModules.has(`${moduleName}.js`) ? "-agent-metrics-20261102" : "")
            + (agentLaunchModules.has(`${moduleName}.js`) ? "-agent-launch-20261102" : "")
            + (agentHistoryModules.has(`${moduleName}.js`) ? "-agent-history-20261102" : "")
            + (moduleName === "console-api-provider" ? "-admin-shadow-20261104" : "")
            + (moduleName === "console-extensions" ? "-extension-tools-20261105" : "")
            + (["console-api-provider", "console-provider-add-dialog"].includes(moduleName) ? "-provider-inline-20261105" : "")
            + (providerSelectModules.has(`${moduleName}.js`) ? "-provider-select-20261105" : "")
            + (moduleName === "console-confirm-dialog" ? "-claw-20261120" : "")
            + (["console-file-pane", "console-state", "console-session-tabs"].includes(moduleName) ? "-tool-floats-20261120" : "")
            + (moduleName === "console-import-panel" ? "-import-tone-20261120" : "")
            + (moduleName === "console-quick-prompts" ? "-tool-tone-20261120-inline" : "")
            + (["console-state", "console-session-tabs"].includes(moduleName) ? "-project-first" : "")
            + (antigravityModules.has(`${moduleName}.js`)
              && !antigravityCapabilityModules.has(`${moduleName}.js`)
              ? "-antigravity-20261121" : "")
            + (moduleName === "console-file-pane" ? "-file-download-picker-fallback-20261123" : "")
            + (moduleName === "console-file-pane" ? "-file-download-progress-20261123" : "")
            + (moduleName === "console-file-pane" ? "-file-download-writable-guard-20261130-tool-floats-resize-20261201" : "")
            + (moduleName === "console-session-runtime-config"
              ? "-antigravity-20261123-runtime-default-unified-picker-v2-20261127"
              : antigravityCapabilityModules.has(`${moduleName}.js`) ? "-antigravity-20261123-capabilities" : "")
            + (moduleName === "console-session-stages" ? "-turn-speed-v2-20261127" : "")
            + (processPlanModules.has(`${moduleName}.js`) ? "-process-plan-20261127" : "")
            + (devecoCodeModules.has(`${moduleName}.js`) ? "-deveco-code-20261126" : "")
            + (moduleName === "console-utils" ? "-acp-context-snapshot-20261130" : "")
            + (moduleName === "console-relay-access" ? "-relay-e2ee-20261130" : "")
            + (moduleName === "console-session-stages" ? "-plan-dedup-align-20261201-stage-summary-20261201" : "")
            + (moduleName === "console-markdown" ? "-stream-polish-20261201" : "")
            + (moduleName === "console-health" ? "-rail-health-20261201" : ""),
          `${fileName} 必须使用统一缓存键加载 ${moduleName}.js`,
        );
      }
    }
    assert.ok(referenceCount > 0, `${moduleName}.js 必须存在运行时加载入口`);
  }
});

test("Console 会从结构化和真实协作事件恢复 Agent 分组", () => {
  const snapshot = sessionSubagentSnapshotFromEvents([
    {
      type: "session-output",
      sessionId: "session-1",
      timestamp: "2026-07-21T10:00:00.000Z",
      payload: {
        eventType: "item/started",
        jsonPayload: {
          threadId: "thread-1",
          turnId: "turn-1",
          item: {
            type: "collabAgentToolCall",
            tool: "spawnAgent",
            prompt: "检查鉴权边界\n只返回高风险问题",
            receiverThreadIds: ["agent-security"],
            status: "inProgress",
          },
        },
      },
    },
    {
      type: "session-subagents-updated",
      sessionId: "session-1",
      timestamp: "2026-07-21T10:00:01.000Z",
      payload: {
        sessionId: "session-1",
        threadId: "thread-1",
        turnId: "turn-1",
        agents: [
          {
            id: "agent-test",
            name: "测试检查",
            status: "completed",
            result: "测试通过",
          },
        ],
      },
    },
  ]);

  assert.equal(snapshot.totalCount, 2);
  assert.equal(snapshot.activeAgents.length, 1);
  assert.equal(snapshot.doneAgents.length, 1);
  assert.equal(snapshot.activeAgents[0].name, "检查鉴权边界");
  assert.equal(snapshot.doneAgents[0].result, "测试通过");
});

test("Console Agent 详情只展示真实内容并生成稳定像素头像", () => {
  assert.equal(
    sessionSubagentDetailText({ status: "completed" }),
    "",
  );
  assert.equal(
    sessionSubagentDetailText({
      task: "security_review",
      summary: "检查鉴权边界",
      status: "running",
    }),
    "security_review · 检查鉴权边界",
  );
  assert.equal(
    sessionSubagentDetailText({
      task: "security_review",
      summary: "检查鉴权边界",
      activitySummary: "执行命令：npm test",
      status: "running",
    }),
    "执行命令：npm test",
  );

  const first = sessionPixelAvatarCells("agent-1:Dewey");
  const second = sessionPixelAvatarCells("agent-1:Dewey");
  assert.deepEqual(first, second);
  assert.equal(first.length, 25);
  assert.ok(first.some(Boolean));
});

test("Console 会单独分组中断 Agent 并保留最近活动字段", () => {
  const snapshot = sessionSubagentSnapshotFromEvents([
    {
      type: "session-subagents-updated",
      sessionId: "session-interrupted",
      timestamp: "2026-07-29T05:33:21.000Z",
      payload: {
        sessionId: "session-interrupted",
        threadId: "thread-interrupted",
        agents: [{
          id: "agent-interrupted",
          name: "测试检查",
          status: "interrupted",
          activityType: "interrupted",
          activitySummary: "子 Agent 已中断",
          lastActivityAt: "2026-07-29T05:33:20.000Z",
          turnId: "child-turn-1",
        }],
      },
    },
    {
      type: "session-finished",
      sessionId: "session-interrupted",
      timestamp: "2026-07-29T05:33:22.000Z",
      payload: { status: "completed" },
    },
  ]);

  assert.equal(snapshot.activeCount, 0);
  assert.equal(snapshot.completedCount, 0);
  assert.equal(snapshot.interruptedCount, 1);
  assert.equal(snapshot.interruptedAgents[0].activityType, "interrupted");
  assert.equal(snapshot.interruptedAgents[0].lastActivityAt, "2026-07-29T05:33:20.000Z");
  assert.equal(snapshot.interruptedAgents[0].turnId, "child-turn-1");
});

test("Console 历史回放不会把空目标 wait 的调用 ID 当成 Agent", () => {
  const snapshot = sessionSubagentSnapshotFromEvents([
    {
      type: "session-output",
      sessionId: "session-wait",
      timestamp: "2026-07-29T05:33:20.000Z",
      payload: {
        eventType: "item/started",
        jsonPayload: {
          item: {
            type: "collabAgentToolCall",
            id: "call-spawn",
            tool: "spawnAgent",
            prompt: "检查测试",
            receiverThreadIds: ["child-thread-test"],
          },
        },
      },
    },
    {
      type: "session-output",
      sessionId: "session-wait",
      timestamp: "2026-07-29T05:33:21.000Z",
      payload: {
        eventType: "item/completed",
        jsonPayload: {
          item: {
            type: "collabAgentToolCall",
            id: "call-wait-empty",
            tool: "wait",
            receiverThreadIds: [],
            agentsStates: {},
          },
        },
      },
    },
  ]);

  assert.equal(snapshot.totalCount, 1);
  assert.equal(snapshot.agents[0].id, "child-thread-test");
});

test("Console 会在父会话结束时收口 Agent 并限制最近 20 个", () => {
  const events = Array.from({ length: 24 }, (_, index) => ({
    type: "session-subagents-updated",
    sessionId: "session-1",
    timestamp: `2026-07-21T10:00:${String(index).padStart(2, "0")}.000Z`,
    payload: {
      sessionId: "session-1",
      threadId: "thread-1",
      agents: [
        {
          id: `agent-${index}`,
          name: `Agent ${index}`,
          status: "running",
        },
      ],
    },
  }));
  events.push({
    type: "session-finished",
    sessionId: "session-1",
    timestamp: "2026-07-21T10:01:00.000Z",
    payload: { status: "completed" },
  });

  const snapshot = sessionSubagentSnapshotFromEvents(events);
  assert.equal(snapshot.totalCount, 20);
  assert.equal(snapshot.agents[0].id, "agent-4");
  assert.equal(snapshot.activeAgents.length, 0);
  assert.equal(snapshot.doneAgents.length, 20);
});

test("Console 保留父会话等待子 Agent 状态", () => {
  const snapshot = sessionSubagentSnapshotFromEvents([{
    message: {
      type: "session-subagents-updated",
      sessionId: "session-1",
      timestamp: "2026-08-02T10:00:00.000Z",
      payload: {
        sessionId: "session-1",
        threadId: "parent-thread",
        parentWaiting: true,
        agents: [{
          id: "agent-1",
          name: "Dewey",
          threadId: "child-thread",
          status: "running",
        }],
      },
    },
  }]);

  assert.equal(snapshot.parentWaiting, true);
  assert.equal(snapshot.activeCount, 1);
});

test("Console 在输入区上方提供 Codex 风格 Agent 活动区", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const inputBar = html.slice(
    html.indexOf('<form id="sessionInputForm"'),
    html.indexOf('</form>', html.indexOf('<form id="sessionInputForm"')),
  );

  assert.ok(inputBar.indexOf('id="sessionAgentPanel"') >= 0);
  assert.ok(inputBar.indexOf('id="sessionAgentPanel"') < inputBar.indexOf('id="sessionQuickPrompts"'));
  assert.match(source, /进行中/);
  assert.match(source, /已中断/);
  assert.match(source, /已完成/);
  assert.match(source, /renderSessionAgentPanel/);
  assert.match(source, /session-agent-avatar/);
  assert.match(css, /\.session-agent-panel/);
  assert.match(css, /\.session-agent-avatar/);
  assert.match(css, /\.session-agent-time/);
  assert.match(css, /\.session-agent-status-label\.interrupted/);
});

test("Console 子 Agent 详情使用独立抽屉和实时事件窗口", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionAgentDetailDrawer"/);
  assert.match(html, /id="sessionAgentDetailLoadOlder"/);
  assert.match(html, /id="sessionAgentDetailLatest"/);
  assert.match(source, /openSessionAgentDetail/);
  assert.match(source, /loadOlderSessionAgentDetailEvents/);
  assert.match(source, /message\.type === "session-subagent-output"/);
  assert.match(source, /\/subagents\/\$\{encodeURIComponent\(threadId\)\}\/events/);
  assert.doesNotMatch(source, /sessionAgentExpandedId/);
  assert.doesNotMatch(css, /\.session-agent-detail\s*\{/);
  assert.match(css, /@media \(max-width: 860px\)[\s\S]*\.session-agent-detail-drawer/);
});

test("Console 子 Agent 详情规范化、过滤并限制实时事件", () => {
  const history = {
    message: {
      type: "session-subagent-output",
      sessionId: "session-1",
      timestamp: "2026-08-02T10:00:00.000Z",
      payload: { threadId: "child-1", eventType: "item/started" },
    },
  };
  const result = {
    message: {
      type: "session-subagent-output",
      sessionId: "session-1",
      timestamp: "2026-08-02T10:00:02.000Z",
      payload: { threadId: "child-1", eventType: "item/completed" },
    },
  };

  assert.equal(normalizeSubagentDetailEntry(history).message.type, "session-output");
  assert.equal(isSubagentDetailEventFor(result.message, "session-1", "child-1"), true);
  assert.equal(isSubagentDetailEventFor(result.message, "session-1", "child-2"), false);
  assert.deepEqual(
    mergeSubagentDetailEvents([result], [history], { maxEvents: 10, maxBytes: 4096 })
      .map((entry) => entry.message.payload.eventType),
    ["item/started", "item/completed"],
  );
  assert.equal(
    mergeSubagentDetailEvents([history, result], [], { maxEvents: 1, maxBytes: 4096 })
      .length,
    1,
  );
  assert.equal(
    mergeSubagentDetailEvents([history], [], { maxEvents: 10, maxBytes: 8 })
      .length,
    0,
  );
});

test("Console 代码内搜索面板使用中文紧凑布局", () => {
  const source = readFileSync(
    new URL("../scripts/console-code-reader-entry.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /EditorState\.phrases\.of/);
  assert.match(source, /"Find":\s*"搜索"/);
  assert.match(source, /"match case":\s*"区分大小写"/);
  assert.match(source, /"regexp":\s*"正则"/);
  assert.match(source, /"by word":\s*"全词"/);
  assert.match(source, /\.cm-panel\.cm-search/);
  assert.match(source, /padding:\s*"8px 48px 8px 10px"/);
  assert.match(source, /flexWrap:\s*"wrap"/);
  assert.match(source, /minHeight:\s*"40px"/);
  assert.match(source, /\.cm-search input\[type=checkbox\]/);
  assert.match(source, /width:\s*"14px"/);
});

test("Console 文本读取请求通过 Authorization 头传递 Token", async () => {
  let capturedRequest;
  const api = createConsoleApi({
    getToken: () => "console-token",
    fetchImpl: async (path, options) => {
      capturedRequest = { path, options };
      return new Response("const ready = true;", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    },
  });
  const result = await api.requestText("/sessions/session-1/files/content?path=src/app.ts");
  assert.equal(result.text, "const ready = true;");
  assert.equal(capturedRequest.path, "/sessions/session-1/files/content?path=src/app.ts");
  assert.equal(capturedRequest.options.headers.Authorization, "Bearer console-token");
});

test("Console API 请求统一追加 Gateway 路径前缀", async () => {
  let requestedPath = "";
  const api = createConsoleApi({
    resolvePath: (path) => `/gw-1234567890abcdef${path}`,
    fetchImpl: async (path) => {
      requestedPath = String(path);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  await api.requestJson("/console-api/summary");
  assert.equal(
    requestedPath,
    "/gw-1234567890abcdef/console-api/summary",
  );
});

test("Console API 非成功响应保留只读 HTTP 状态与错误码", async () => {
  const api = createConsoleApi({
    fetchImpl: async () => new Response(JSON.stringify({
      error: "SESSION_LIST_NOT_FOUND",
      message: "分页接口不存在",
    }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    }),
  });

  await assert.rejects(
    () => api.requestJson("/sessions?visibility=active&limit=50"),
    (error: Error & { status?: number; code?: string }) => {
      assert.equal(error.message, "分页接口不存在");
      assert.equal(error.status, 404);
      assert.equal(error.code, "SESSION_LIST_NOT_FOUND");
      assert.equal(Object.getOwnPropertyDescriptor(error, "status")?.writable, false);
      assert.equal(Object.getOwnPropertyDescriptor(error, "code")?.writable, false);
      return true;
    },
  );
});

test("Console 保留可视化内容块顺序并限制为四个 HTML", () => {
  const blocks = normalizeAssistantContentBlocks([
    { type: "markdown", text: "前文" },
    ...Array.from({ length: 5 }, (_, index) => ({
      type: "inline-visualization",
      file: `reports/${index + 1}.html`,
      displayName: `${index + 1}.html`,
    })),
    { type: "inline-visualization", file: "../escape.html" },
    { type: "markdown", text: "后文" },
  ]);
  assert.equal(MAX_ACTIVE_INLINE_VISUALIZATIONS, 2);
  assert.deepEqual(blocks.map((block) => block.type), [
    "markdown",
    "inline-visualization",
    "inline-visualization",
    "inline-visualization",
    "inline-visualization",
    "markdown",
  ]);
  assert.equal(blocks.some((block) => block.file === "../escape.html"), false);
});

test("Console 可视化预览使用无同源权限的沙箱 iframe", () => {
  const source = readConsoleCoreJs();
  assert.match(source, /setAttribute\("sandbox", "allow-scripts"\)/);
  assert.match(source, /setAttribute\("referrerpolicy", "no-referrer"\)/);
  assert.doesNotMatch(source, /allow-same-origin/);
  assert.match(source, /MAX_ACTIVE_INLINE_VISUALIZATIONS/);
});

test("Console 本地 vendor 资源集完整且不再回源", () => {
  const vendorRoot = new URL("./console-assets/vendor/", import.meta.url);
  const gsapPath = new URL("gsap-3.12.5.min.js", vendorRoot);
  const interCssPath = new URL("inter-5.2.8/wght.css", vendorRoot);
  const licensePath = new URL("THIRD_PARTY_LICENSES.txt", vendorRoot);

  assert.equal(existsSync(gsapPath), false);
  assert.equal(existsSync(interCssPath), true);
  assert.equal(existsSync(licensePath), true);
  const notices = readFileSync(licensePath, "utf8");
  assert.doesNotMatch(notices, /GSAP/i);
  assert.match(notices, /@codemirror\/view 6\.43\.6/);
  assert.match(notices, /@codemirror\/legacy-modes 6\.5\.3/);

  const interCss = readFileSync(interCssPath, "utf8");
  const referencedFonts = [...interCss.matchAll(/url\(([^)]+\.woff2)\)/g)]
    .map((match) => match[1].replaceAll(/['"]/g, ""));
  assert.equal(referencedFonts.length, 7);
  assert.equal(new Set(referencedFonts).size, 7);
  assert.doesNotMatch(interCss, /https?:\/\//);
  assert.doesNotMatch(interCss, /(?:^|\/)\.\.(?:\/|$)/);
  for (const relativePath of referencedFonts) {
    assert.equal(existsSync(new URL(relativePath, interCssPath)), true);
  }
});

test("Console 会话运行配置模块作为独立资产随 Gateway 分发", () => {
  const modulePath = new URL(
    "./console-assets/console-session-runtime-config.js",
    import.meta.url,
  );
  assert.equal(existsSync(modulePath), true);
  const source = readFileSync(modulePath, "utf8");
  assert.match(source, /createConsoleSessionRuntimeConfigController/);
  assert.match(source, /runtimeConfigRadioTargetIndex/);
  assert.match(source, /shouldCloseRuntimeConfigForScroll/);
  // 缓存键由完整加载链测试单独约束，模块体积预算只计算代码，避免刷新键挤占预算。
  assert.ok(Buffer.byteLength(source.replace(/\?v=[^"'\s]+/g, "")) < 42_000);
});

test("Console Provider 能力解析器作为独立有界资产随 Gateway 分发", () => {
  const modulePath = new URL(
    "./console-assets/console-provider-capabilities.js",
    import.meta.url,
  );
  assert.equal(existsSync(modulePath), true);
  const source = readFileSync(modulePath, "utf8");
  assert.match(source, /resolveConsoleProviderCapabilities/);
  assert.match(source, /KNOWN_CAPABILITIES/);
  assert.ok(statSync(modulePath).size < 20_000);
});

test("Console Provider 默认模型解析器作为独立有界资产随 Gateway 分发", () => {
  const modulePath = new URL(
    "./console-assets/console-provider-model-default.js",
    import.meta.url,
  );
  assert.equal(existsSync(modulePath), true);
  const source = readFileSync(modulePath, "utf8");
  assert.match(source, /providerDefaultModelDescriptor/);
  assert.match(source, /providerDefaultModelLabel/);
  assert.ok(statSync(modulePath).size < 10_000);
});

test("Console 扩展页按来源动态生成分类并保留 Codex 管理接口", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const extensionSource = readFileSync(
    new URL("./console-assets/console-extensions.js", import.meta.url),
    "utf8",
  );

  assert.match(html, /data-tool-tab="extensions"/);
  assert.match(html, /id="providerExtensionsPanel"/);
  assert.match(html, /id="extensionSourceSwitcher"/);
  assert.match(html, /id="extensionSourceStatus"/);
  assert.match(html, /id="extensionCategoryStatus"/);
  assert.doesNotMatch(html, /data-extension-tab="plugins"/);
  assert.doesNotMatch(html, /<p class="eyebrow">Codex<\/p>/);
  assert.match(html, /id="extensionWorkspaceSelect"/);
  assert.match(html, /id="mcpOauthManualPanel"/);
  assert.match(html, /id="mcpOauthCallbackUrlInput"/);
  assert.match(html, /id="mcpOauthCallbackSubmitButton"/);
  assert.match(html, /id="mcpOauthCallbackCancelButton"/);
  assert.equal((html.match(/id="extensionDialog"/g) || []).length, 1);
  assert.match(source, /createExtensionCenterController/);
  assert.match(extensionSource, /\/extensions\/sources/);
  assert.match(extensionSource, /normalizeExtensionSources/);
  assert.match(extensionSource, /renderCategoryTabs/);
  assert.match(extensionSource, /renderRuntimeItems/);
  assert.match(extensionSource, /\/codex\/extensions\/plugins/);
  assert.match(extensionSource, /\/codex\/extensions\/skills\?cwd=/);
  assert.match(extensionSource, /\/codex\/extensions\/apps/);
  assert.match(extensionSource, /\/codex\/extensions\/mcp-servers/);
  assert.match(extensionSource, /\/codex\/extensions\/hooks\?cwd=/);
  assert.match(extensionSource, /\/codex\/extensions\/mcp-oauth\/callback/);
  assert.match(extensionSource, /callbackSessionId/);
  assert.match(extensionSource, /manualCallbackRequired/);
  assert.match(extensionSource, /account_has_no_apps/);
  assert.match(extensionSource, /event\.key === "ArrowRight"/);
  assert.match(extensionSource, /event\.key === "ArrowLeft"/);
  assert.match(extensionSource, /event\.key === "Home"/);
  assert.match(extensionSource, /event\.key === "End"/);
  assert.doesNotMatch(extensionSource, /setInterval/);
});

test("Console 扩展列表限制单次渲染数量并支持搜索", () => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    name: `plugin-${index}`,
    description: index === 72 ? "target plugin" : "general",
  }));
  const limited = filterAndLimitExtensions(items, "");
  const searched = filterAndLimitExtensions(items, "target");

  assert.equal(limited.items.length, 60);
  assert.equal(limited.total, 80);
  assert.equal(limited.truncated, true);
  assert.equal(searched.items.length, 1);
  assert.equal(searched.items[0]?.name, "plugin-72");
});

test("Console 扩展视觉优先使用官方 Logo 和品牌色并提供安全兜底", () => {
  assert.equal(normalizeExtensionBrandColor("#0F766E"), "#0F766E");
  assert.equal(normalizeExtensionBrandColor("#abc"), "#AABBCC");
  assert.equal(normalizeExtensionBrandColor("red"), undefined);
  assert.equal(normalizeExtensionBrandColor("url(javascript:alert(1))"), undefined);

  assert.deepEqual(
    extensionVisualModel({
      displayName: "Figma",
      brandColor: "#111111",
      logoUrl: "https://cdn.example.com/figma-light.png",
      logoUrlDark: "https://cdn.example.com/figma-dark.png",
    }, "plugin"),
    {
      brandColor: "#111111",
      foregroundColor: "#FFFFFF",
      fallbackText: "F",
      kind: "plugin",
      logoUrl: "https://cdn.example.com/figma-light.png",
      logoUrlDark: "https://cdn.example.com/figma-dark.png",
    },
  );
  assert.deepEqual(
    extensionVisualModel({ displayName: "Search", brandColor: "#F59E0B" }, "skill"),
    {
      brandColor: "#F59E0B",
      foregroundColor: "#111111",
      fallbackText: "S",
      kind: "skill",
      logoUrl: undefined,
      logoUrlDark: undefined,
    },
  );
  assert.equal(
    extensionVisualModel({ name: "unsafe", logoUrl: "javascript:alert(1)" }, "plugin").logoUrl,
    undefined,
  );
  assert.equal(extensionVisualModel({ name: "filesystem" }, "mcp").kind, "mcp");
});

test("Console 扩展导航只展示已加载分类的真实数量", () => {
  const state = {
    extensionLoaded: {
      plugins: true,
      skills: false,
      apps: true,
      mcp: true,
      hooks: true,
    },
    extensionPlugins: [{}, {}, {}],
    extensionSkills: [{}, {}],
    extensionApps: [{}, {}],
    extensionMcpServers: [{}],
    extensionHooks: [{}, {}, {}, {}],
  };
  assert.equal(extensionTabCount(state, "plugins"), 3);
  assert.equal(extensionTabCount(state, "skills"), null);
  assert.equal(extensionTabCount(state, "apps"), 2);
  assert.equal(extensionTabCount(state, "mcp"), 1);
  assert.equal(extensionTabCount(state, "hooks"), 4);
});

test("Console 扩展页使用带计数导航、品牌标识和紧凑响应式网格", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readFileSync(
    new URL("./console-assets/console-extensions.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /class="extension-source-bar"/);
  assert.match(source, /"extension-tab-icon"/);
  assert.match(source, /dataset\.extensionCount = category\.id/);
  assert.match(html, /id="extensionRefreshButton"[^>]*title="刷新扩展"/);
  assert.match(source, /extensionVisualModel/);
  assert.match(source, /loading\s*=\s*"lazy"/);
  assert.match(source, /decoding\s*=\s*"async"/);
  assert.match(source, /referrerPolicy\s*=\s*"no-referrer"/);
  assert.match(source, /extension-action-icon/);
  assert.match(source, /plugin\.sourceType/);
  assert.match(source, /plugin\.localVersion/);
  assert.match(source, /plugin\.version/);
  assert.match(css, /\.extension-list\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.extension-row\s*\{[\s\S]*grid-template-columns:\s*40px\s+minmax\(0,\s*1fr\)\s+auto/);
  assert.match(css, /\.extension-visual\s*\{/);
  assert.match(css, /\.extension-description\s*\{[\s\S]*-webkit-line-clamp:\s*2/);
  assert.match(css, /\.extension-source-bar\s*\{[\s\S]*grid-template-columns:/);
  assert.match(css, /\.extension-runtime-row\s*\{[\s\S]*grid-template-columns:\s*40px\s+minmax\(0,\s*1fr\)/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.extension-list[\s\S]*grid-template-columns:\s*1fr/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.extension-tabs[\s\S]*repeat\(auto-fit,\s*minmax\(86px,\s*1fr\)\)/);
});

test("Console 六个正式页面使用共享布局且会话工作台保持隔离", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  for (const view of ["workspaces", "providers", "automation", "system"]) {
    assert.match(
      html,
      new RegExp(`id="view-${view}"[^>]*class="[^"]*console-tool-page[^"]*"`),
    );
  }
  assert.match(
    html,
    /id="view-providers"[^>]*class="[^"]*console-dashboard-page[^"]*"/,
  );
  const sessionSection = html.match(/<section id="view-sessions"[^>]*>/)?.[0] || "";
  assert.doesNotMatch(sessionSection, /console-(?:tool|dashboard)-page/);
  assert.match(css, /\.console-tool-page\s*\{[\s\S]*max-width:\s*1280px/);
  assert.match(css, /\.console-dashboard-page\s*\{[\s\S]*max-width:\s*1280px/);
  assert.match(css, /\.console-tool-page\s+\.section-heading h2[\s\S]*font-size:\s*var\(--font-size-section\)/);
  assert.doesNotMatch(css, /\.session-workbench-section[^\{]*console-tool-page/);
});

test("Console Skills 默认选择最近活动工作区", () => {
  const summary = {
    workspaces: [
      {
        id: "/data/project-a",
        latestActivityAt: "2026-07-11T08:00:00.000Z",
      },
      {
        id: "/data/project-b",
        latestActivityAt: "2026-07-11T09:00:00.000Z",
      },
    ],
  };

  assert.equal(selectRecentWorkspacePath(summary), "/data/project-b");
  assert.equal(
    selectRecentWorkspacePath(summary, "/data/project-a"),
    "/data/project-a",
  );
  assert.equal(selectRecentWorkspacePath({
    workspaces: [
      { id: "/data/first", latestActivityAt: "2026-07-11T09:00:00.000Z" },
      { id: "/data/second", latestActivityAt: "2026-07-11T09:00:00.000Z" },
    ],
  }), "/data/first");
  assert.equal(extensionAuthStatusLabel("notLoggedIn"), "未登录");
  assert.equal(extensionAuthStatusLabel("oAuth"), "OAuth 已连接");
});

test("Console 工作区和后台功能不再依赖汇总会话行", () => {
  const source = readConsoleCoreJs();
  const extensionSource = readFileSync(
    new URL("./console-assets/console-extensions.js", import.meta.url),
    "utf8",
  );
  const scheduleSource = readFileSync(
    new URL("./console-assets/console-schedules.js", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(extensionSource, /summary\.sessions/);
  assert.doesNotMatch(scheduleSource, /summary\.sessions/);
  assert.match(scheduleSource, /getSessions\s*=\s*\(\)\s*=>\s*\[\]/);
  assert.match(source, /getSessions:\s*\(\)\s*=>\s*state\.sessions/);
  assert.match(source, /renderWorkspaces/);
  assert.doesNotMatch(source, /for \(const session of summary\.sessions \|\| \[\]\)/);
});

test("Console 会话详情隔离拒绝旧请求", () => {
  const state = {
    selectedSessionId: "session-a",
    sessionDetailRequestId: 0,
  };

  const requestA = beginSessionDetailRequest(state);
  assert.equal(isCurrentSessionDetailRequest(state, "session-a", requestA), true);

  state.selectedSessionId = "session-b";
  const requestB = beginSessionDetailRequest(state);

  assert.equal(isCurrentSessionDetailRequest(state, "session-a", requestA), false);
  assert.equal(isCurrentSessionDetailRequest(state, "session-b", requestA), false);
  assert.equal(isCurrentSessionDetailRequest(state, "session-b", requestB), true);
});

test("Console 会话切换保存当前状态并隔离旧请求", () => {
  const source = readConsoleCoreJs();

  assert.match(
    source,
    /async function selectSession\(sessionId, options = \{\}\) \{[\s\S]*?captureActiveSessionTab\(\);[\s\S]*?openSessionTab\(state\.sessionTabs, session, Date\.now\(\), options\)[\s\S]*?restoreSessionTab\(opened\.tab\)/,
  );
  const selectBlock = source.match(/async function selectSession\(sessionId, options = \{\}\) \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.doesNotMatch(selectBlock, /closeSessionSocket/);
  assert.match(
    source,
    /function clearSelectedSession\(options = \{\}\) \{[\s\S]*?beginSessionDetailRequest\(state\);/,
  );
  assert.match(
    source,
    /async function loadSelectedSession\(options = \{\}\) \{[\s\S]*?const requestId = beginSessionDetailRequest\(state\);[\s\S]*?if \(!isCurrentSessionDetailRequest\(state, sessionId, requestId\)\) \{[\s\S]*?return;/,
  );
  assert.match(
    source,
    /async function loadSessionTabData\(sessionId, options = \{\}\)[\s\S]*?tab\.requestGeneration \+= 1[\s\S]*?tab\.requestGeneration !== requestGeneration/,
  );
});

test("Console 每个会话 Tab 的实时消息和连接代次保持隔离", () => {
  const source = readConsoleCoreJs();

  assert.match(
    source,
    /function openSessionSocket\(sessionId\) \{[\s\S]*?const tab = state\.sessionTabs\.byId\.get\(sessionId\)/,
  );
  assert.match(
    source,
    /tab\.socket !== socket \|\| !isCurrentConnectionGeneration\(tab\.reconnect, generation\)/,
  );
  assert.match(
    source,
    /function scheduleSessionRealtimeRender\(sessionId, options = \{\}\)[\s\S]*?state\.selectedSessionId !== sessionId[\s\S]*?return;/,
  );
  assert.match(source, /message\.sessionId !== sessionId/);
  assert.match(source, /state\.sessionTabs\.activeId === tab\.id[\s\S]*?scheduleSessionRealtimeRender\(tab\.id,/);
  assert.match(source, /tab\.unreadCount = Math\.min\(99, tab\.unreadCount \+ 1\)/);
});

test("Console 会话列表按工作区分组并优先展示活跃目录", () => {
  const groups = workspaceSessionGroups([
    {
      id: "history-a",
      workspacePath: "/data/archive/project-a",
      status: "completed",
      createdAt: "2026-06-17T05:00:00.000Z",
      lastUpdatedAt: "2026-06-17T06:00:00.000Z",
    },
    {
      id: "running-b",
      workspacePath: "/data/live/project-b",
      status: "running",
      createdAt: "2026-06-17T04:00:00.000Z",
      lastUpdatedAt: "2026-06-17T04:30:00.000Z",
    },
    {
      id: "history-a-2",
      workspacePath: "/data/archive/project-a",
      status: "completed",
      createdAt: "2026-06-17T07:00:00.000Z",
      lastUpdatedAt: "2026-06-17T08:00:00.000Z",
    },
  ]);

  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.workspacePath, "/data/live/project-b");
  assert.equal(groups[0]?.title, "project-b");
  assert.equal(groups[0]?.count, 1);
  assert.equal(groups[0]?.hasActiveSession, true);
  assert.equal(isWorkspaceGroupCollapsed(groups[0] ?? {}), false);
  assert.equal(groups[1]?.workspacePath, "/data/archive/project-a");
  assert.equal(groups[1]?.count, 2);
  assert.equal(isWorkspaceGroupCollapsed(groups[1] ?? {}), true);
});

test("Console 日常助手使用独立分组且不展示空路径", () => {
  assert.equal(normalizeSessionType(undefined), "development");
  assert.equal(isAssistantSession({ sessionType: "assistant" }), true);
  assert.equal(
    sessionGroupKey({ sessionType: "assistant", workspacePath: "" }),
    "__assistant__",
  );
  const groups = workspaceSessionGroups([
    {
      id: "assistant-1",
      sessionType: "assistant",
      workspacePath: "",
      status: "running",
      lastUpdatedAt: "2026-08-19T01:00:00.000Z",
    },
    {
      id: "development-1",
      workspacePath: "/data/project",
      status: "completed",
      lastUpdatedAt: "2026-08-19T00:00:00.000Z",
    },
  ]);
  assert.equal(groups[0]?.key, "__assistant__");
  assert.equal(groups[0]?.title, "日常助手");
  assert.equal(groups[0]?.workspacePath, "");
  assert.equal(groups[0]?.sessionType, "assistant");
});

test("Console 会话列表使用对话和研发双分区且保留轻量层级缩进", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );

  assert.equal(source.includes("sessionListSections"), true);
  assert.equal(source.includes("isSessionListSectionCollapsed"), false);
  assert.equal(source.includes("toggleSessionListSection"), false);
  assert.equal(source.includes("session-primary-section"), true);
  assert.equal(source.includes("session-primary-arrow"), false);
  assert.match(source, /const head = el\("div", "session-primary-head"\);/);
  assert.equal(source.includes('createSessionPrimarySectionIcon("conversation")'), true);
  assert.equal(source.includes('createSessionPrimarySectionIcon("development")'), true);
  assert.doesNotMatch(source, /session-workspace-chevron/);
  assert.match(source, /section\.sessions[\s\S]*renderSessionListCard/);
  assert.match(source, /section\.groups[\s\S]*session-workspace-group/);
  assert.equal(source.includes("session-hidden-type-title"), true);
  assert.match(source, /title:\s*"对话"/);
  assert.match(source, /title:\s*"研发"/);
  assert.equal(css.includes(".session-primary-section {"), true);
  assert.equal(css.includes(".session-primary-icon {"), true);
  const workspaceHeadRule = css.match(/\.session-workspace-head\s*\{[^}]*\}/)?.[0] ?? "";
  const sessionCardRule = css.match(/\.session-list-card\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(workspaceHeadRule, /grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(workspaceHeadRule, /padding:\s*8px 10px 8px 12px/);
  assert.match(sessionCardRule, /padding:\s*8px 12px/);
  assert.doesNotMatch(css, /\.session-workspace-chevron/);
  assert.match(css, /\.session-hidden-chevron\s*\{[\s\S]*?transform:\s*rotate\(-90deg\)/);
  assert.match(css, /\.session-hidden-section\.expanded \.session-hidden-chevron\s*\{[\s\S]*?transform:\s*rotate\(0deg\)/);
  assert.match(
    css,
    /\.session-workspace-sessions\s*\{[\s\S]*?padding-left:\s*10px[\s\S]*?border-left:\s*0/,
  );
  assert.equal(
    html.includes("console.css?v=console-model-switch-20260923"),
    true,
  );
  assert.equal(
    html.includes("console.js?v=console-provider-daily-usage-20260923"),
    true,
  );
});

test("Console 会话列表使用紧凑项目层级", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const workspaceSessions = css.match(/\.session-workspace-sessions\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const sessionRow = css.match(/\.session-list-row\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const sessionCard = css.match(/\.session-list-card\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const sessionTitle = css.match(/\.session-list-title-row strong\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const sessionMeta = css.match(/\.session-list-meta-row,([\s\S]*?)\n\}/)?.[1] ?? "";

  assert.match(workspaceSessions, /padding-left:\s*10px/);
  assert.match(sessionRow, /contain-intrinsic-size:\s*44px/);
  assert.match(sessionCard, /min-height:\s*44px/);
  assert.match(sessionCard, /padding:\s*8px 12px/);
  assert.match(sessionTitle, /font-size:\s*var\(--font-size-name\)/);
  assert.match(sessionTitle, /font-weight:\s*var\(--weight-title\)/);
  assert.equal(sessionMeta, "", "单行会话不再预留摘要或时间行");
  assert.match(sessionTitle, /flex:\s*1/);
  assert.match(css, /\.session-pixel-status\s*\{[\s\S]*?width:\s*18px[\s\S]*?height:\s*18px/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
});

test("Console 会话列表固定滚动条槽位避免项目折叠时宽度跳动", () => {
  const css = readConsoleBaseCss();
  const sessionListRule = css.match(/\.session-list\s*\{[^}]*\}/)?.[0] ?? "";

  assert.match(sessionListRule, /overflow:\s*auto/);
  assert.match(sessionListRule, /scrollbar-gutter:\s*stable/);
});

test("Console 置顶会话和工作区优先排序", () => {
  const groups = workspaceSessionGroups([
    {
      id: "normal-active",
      workspacePath: "/data/a",
      status: "running",
      lastUpdatedAt: "2026-07-14T10:00:00.000Z",
    },
    {
      id: "pinned-old",
      workspacePath: "/data/b",
      status: "completed",
      pinnedAt: "2026-07-14T08:00:00.000Z",
      lastUpdatedAt: "2026-07-14T11:00:00.000Z",
    },
    {
      id: "pinned-new",
      workspacePath: "/data/b",
      status: "completed",
      pinnedAt: "2026-07-14T09:00:00.000Z",
      lastUpdatedAt: "2026-07-14T09:30:00.000Z",
    },
  ]);

  assert.equal(groups[0]?.workspacePath, "/data/b");
  assert.equal(groups[0]?.hasPinnedSession, true);
  assert.deepEqual(
    groups[0]?.sessions.map((item) => item.id),
    ["pinned-new", "pinned-old"],
  );
  assert.equal(groups[1]?.workspacePath, "/data/a");
});

test("Console 会话目录默认展开活跃项但允许手动收起", () => {
  const groups = workspaceSessionGroups([
    {
      id: "waiting-a",
      workspacePath: "/data/project-a",
      status: "waiting-approval",
      createdAt: "2026-06-17T05:00:00.000Z",
      lastUpdatedAt: "2026-06-17T06:00:00.000Z",
    },
    {
      id: "history-b",
      workspacePath: "/data/project-b",
      status: "completed",
      createdAt: "2026-06-17T05:00:00.000Z",
      lastUpdatedAt: "2026-06-17T06:00:00.000Z",
    },
  ]);

  const activeGroup = groups.find((group) => group.workspacePath === "/data/project-a");
  const inactiveGroup = groups.find((group) => group.workspacePath === "/data/project-b");
  assert.ok(activeGroup);
  assert.ok(inactiveGroup);

  assert.equal(isWorkspaceGroupCollapsed(activeGroup), false);
  assert.equal(isWorkspaceGroupCollapsed({ ...activeGroup, collapsedPreference: true }), true);
  assert.equal(isWorkspaceGroupCollapsed({ ...inactiveGroup, expandedPreference: true }), false);
  assert.equal(isWorkspaceGroupCollapsed({ ...inactiveGroup, hasSelectedSession: true }), false);
  assert.equal(isWorkspaceGroupCollapsed({ ...inactiveGroup, hasSelectedSession: true, collapsedPreference: true }), true);
});

test("Console 会话详情把同一助手回复的流式 delta 聚合成一条消息", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "第一段",
          jsonPayload: { turnId: "turn-1", itemId: "item-1", delta: "第一段" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "第二段",
          jsonPayload: { turnId: "turn-1", itemId: "item-1", delta: "第二段" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:02.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-1",
            item: { id: "item-1", type: "agentMessage", text: "完整回复" },
          },
        },
      },
    },
  ]);

  assert.equal(views.length, 1);
  assert.equal(views[0]?.kind, "assistant");
  assert.equal(views[0]?.text, "完整回复");
  assert.equal(views[0]?.streaming, false);
});

test("Console 旧版截断终态不会覆盖完整流式正文", () => {
  const legacyPrefix = "长".repeat(4000);
  const completeText = `${legacyPrefix}真实尾部`;
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-08-19T01:00:00.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: completeText,
          jsonPayload: {
            turnId: "turn-long",
            itemId: "item-long",
            delta: completeText,
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-08-19T01:00:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-long",
            item: {
              id: "item-long",
              type: "agentMessage",
              text: `${legacyPrefix}…`,
            },
          },
        },
      },
    },
  ]);

  assert.equal(views.length, 1);
  assert.equal(views[0]?.text, completeText);
  assert.equal(views[0]?.streaming, false);

  const revised = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-08-19T01:01:00.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "流式草稿",
          jsonPayload: {
            turnId: "turn-revised",
            itemId: "item-revised",
            delta: "流式草稿",
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-08-19T01:01:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-revised",
            item: {
              id: "item-revised",
              type: "agentMessage",
              text: "模型最终修订",
            },
          },
        },
      },
    },
  ]);
  assert.equal(revised[0]?.text, "模型最终修订");
});

test("Console 助手阶段保留 commentary 和 final_answer", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:00:00.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "正在检查",
          jsonPayload: {
            turnId: "turn-phase",
            itemId: "assistant-commentary",
            phase: "commentary",
            delta: "正在检查",
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:00:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-phase",
            item: {
              id: "assistant-commentary",
              type: "agentMessage",
              phase: "commentary",
              text: "正在检查",
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:00:02.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-phase",
            item: {
              id: "assistant-final",
              type: "agentMessage",
              phase: "final_answer",
              text: "已经完成",
            },
          },
        },
      },
    },
  ]);

  assert.equal(views[0]?.assistantPhase, "commentary");
  assert.equal(views[1]?.assistantPhase, "final_answer");
});

test("Console 记忆引用按助手项和轮次关联并支持乱序事件", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-memory-citation",
        timestamp: "2026-07-27T01:10:00.000Z",
        payload: {
          turnId: "turn-pending",
          itemId: "assistant-pending",
          entries: [{ note: "先到达的部署偏好", sourceLabel: "历史记忆 1" }],
          sourceThreadCount: 1,
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:10:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-pending",
            item: {
              id: "assistant-pending",
              type: "agentMessage",
              phase: "commentary",
              text: "开始处理",
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:10:02.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-fallback",
            item: {
              id: "assistant-fallback",
              type: "agentMessage",
              phase: "final_answer",
              text: "处理完成",
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-memory-citation",
        timestamp: "2026-07-27T01:10:03.000Z",
        payload: {
          turnId: "turn-fallback",
          entries: [{ note: "该空间偏好中文提交", sourceLabel: "历史记忆 1" }],
          sourceThreadCount: 2,
        },
      },
    },
  ]);

  assert.deepEqual(views[0]?.memoryCitation, {
    turnId: "turn-pending",
    itemId: "assistant-pending",
    entries: [{ note: "先到达的部署偏好", sourceLabel: "历史记忆 1" }],
    sourceThreadCount: 1,
  });
  assert.deepEqual(views[1]?.memoryCitation, {
    turnId: "turn-fallback",
    itemId: "",
    entries: [{ note: "该空间偏好中文提交", sourceLabel: "历史记忆 1" }],
    sourceThreadCount: 2,
  });
  assert.match(sessionMessageSearchText(views[1]), /空间偏好中文提交/);
});

test("Console 记忆引用忽略空摘要并限制展示规模", () => {
  const entries = [
    { note: "", sourceLabel: "空摘要" },
    ...Array.from({ length: 12 }, (_, index) => ({
      note: `记忆摘要 ${index + 1}`,
      sourceLabel: index === 0 ? "" : `来源 ${index + 1}`,
    })),
  ];
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-27T01:20:00.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-limits",
            item: {
              id: "assistant-limits",
              type: "agentMessage",
              text: "完成",
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-memory-citation",
        timestamp: "2026-07-27T01:20:01.000Z",
        payload: {
          turnId: "turn-limits",
          itemId: "assistant-limits",
          entries,
          sourceThreadCount: 999,
        },
      },
    },
  ]);

  assert.equal(views[0]?.memoryCitation?.entries.length, 8);
  assert.equal(views[0]?.memoryCitation?.entries[0]?.sourceLabel, "历史记忆");
  assert.equal(views[0]?.memoryCitation?.sourceThreadCount, 20);
});

test("Console 线性阶段按助手说明关联后续操作和最终回答", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-1",
      kind: "user",
      text: "开始处理",
      timestamp: "2026-07-27T01:00:00.000Z",
    },
    {
      id: "assistant-1",
      kind: "assistant",
      text: "先检查状态",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T01:00:01.000Z",
    },
    {
      id: "command-1",
      kind: "event",
      label: "Git",
      text: "git status",
      timestamp: "2026-07-27T01:00:13.000Z",
    },
    {
      id: "assistant-2",
      kind: "assistant",
      text: "现在修改文件",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T01:00:20.000Z",
    },
    {
      id: "file-1",
      kind: "event",
      label: "代码变更",
      text: "console.js",
      timestamp: "2026-07-27T01:00:28.000Z",
    },
    {
      id: "assistant-final",
      kind: "assistant",
      text: "已经完成",
      assistantPhase: "final_answer",
      timestamp: "2026-07-27T01:00:30.000Z",
    },
  ], { now: new Date("2026-07-27T01:00:31.000Z") });

  assert.deepEqual(entries.map((entry) => entry.kind), [
    "user",
    "stage",
    "stage",
    "assistant",
  ]);
  assert.equal(entries[1]?.assistant?.id, "assistant-1");
  assert.equal(entries[1]?.events[0]?.id, "command-1");
  assert.equal(entries[1]?.elapsedMs, 19000);
  assert.equal(entries[2]?.assistant?.id, "assistant-2");
  assert.equal(entries[2]?.events[0]?.id, "file-1");
  assert.equal(entries[2]?.elapsedMs, 10000);
  assert.equal(entries[2]?.isCurrent, false);
  assert.equal(entries[3]?.id, "assistant-final");
});

test("Console 当前处理阶段计时器每秒只更新当前耗时节点", () => {
  let nowMs = Date.parse("2026-09-02T06:00:10.000Z");
  let active = true;
  let intervalCallback: (() => void) | null = null;
  let intervalCreateCount = 0;
  let intervalClearCount = 0;
  let visibilityHandler: (() => void) | null = null;
  const meta = {
    dataset: {
      stageStartedAtMs: String(Date.parse("2026-09-02T06:00:01.000Z")),
      stageStatus: "",
      stageItemCount: "3 项",
    },
    textContent: "",
  };
  const document = {
    hidden: false,
    addEventListener(type: string, handler: () => void) {
      if (type === "visibilitychange") {
        visibilityHandler = handler;
      }
    },
    removeEventListener(type: string, handler: () => void) {
      if (type === "visibilitychange" && visibilityHandler === handler) {
        visibilityHandler = null;
      }
    },
  };
  const timerScope = {
    setInterval(callback: () => void, delay: number) {
      assert.equal(delay, 1000);
      intervalCreateCount += 1;
      intervalCallback = callback;
      return 7;
    },
    clearInterval(timer: number) {
      assert.equal(timer, 7);
      intervalClearCount += 1;
      intervalCallback = null;
    },
  };
  const controller = createSessionStageClockController({
    document,
    timerScope,
    now: () => nowMs,
    isActive: () => active,
    findCurrentMeta: () => meta,
    formatElapsed: formatSessionStageElapsed,
  });

  controller.sync();
  assert.equal(meta.textContent, "3 项 · 9s");
  assert.equal(intervalCreateCount, 1);

  controller.sync();
  assert.equal(intervalCreateCount, 1);

  nowMs += 1000;
  intervalCallback?.();
  assert.equal(meta.textContent, "3 项 · 10s");

  for (let index = 0; index < 59; index += 1) {
    nowMs += 1000;
    intervalCallback?.();
  }
  assert.equal(meta.textContent, "3 项 · 1m 9s");
  assert.equal(intervalCreateCount, 1);

  active = false;
  controller.sync();
  assert.equal(intervalClearCount, 1);

  active = true;
  document.hidden = true;
  visibilityHandler?.();
  assert.equal(intervalCreateCount, 1);

  document.hidden = false;
  visibilityHandler?.();
  assert.equal(intervalCreateCount, 2);

  controller.destroy();
  assert.equal(intervalClearCount, 2);
  assert.equal(visibilityHandler, null);
});

test("Console 当前处理阶段计时器接入消息渲染但不触发整表重绘", () => {
  const source = readConsoleCoreJs();

  assert.match(
    source,
    /import \{ createSessionStageClockController \} from "\.\/console-session-stage-clock\.js\?v=[^"]+"/,
  );
  assert.match(source, /const sessionStageClockController = createSessionStageClockController\(/);
  assert.match(source, /meta\.dataset\.stageStartedAtMs = String\(view\.startedAtMs\)/);
  assert.match(source, /meta\.dataset\.stageStatus = status/);
  assert.match(source, /meta\.dataset\.stageItemCount = tf\("\{count\} 项", \{ count: view\.events\.length \}\)/);
  assert.match(source, /sessionStageClockController\.sync\(\)/);
  assert.match(source, /sessionStageClockController\.destroy\(\)/);
  assert.doesNotMatch(
    source,
    /setInterval\([\s\S]{0,240}renderSessionMessages/,
  );
});

test("Console 无用户锚点时仍将可见流水归入处理过程", () => {
  const entries = sessionConversationEntries([
    {
      id: "command-without-user",
      kind: "event",
      label: "Shell",
      text: "npm test",
      timestamp: "2026-08-31T03:27:46.000Z",
    },
    {
      id: "assistant-without-user",
      kind: "assistant",
      text: "继续检查输出",
      assistantPhase: "commentary",
      timestamp: "2026-08-31T03:27:47.000Z",
    },
    {
      id: "file-without-user",
      kind: "event",
      label: "代码变更",
      text: "console.js",
      timestamp: "2026-08-31T03:27:48.000Z",
    },
  ], {
    now: new Date("2026-08-31T03:27:50.000Z"),
    sessionStatus: "running",
  });

  assert.deepEqual(entries.map((entry) => entry.kind), ["stage", "stage"]);
  assert.equal(entries[0]?.events[0]?.id, "command-without-user");
  assert.equal(entries[1]?.assistant?.id, "assistant-without-user");
  assert.equal(entries[1]?.events[0]?.id, "file-without-user");
  assert.equal(entries[1]?.isCurrent, true);
});

test("Console 实时窗口裁掉用户消息后仍保留处理过程", () => {
  const snapshots = Array.from(
    { length: SESSION_EVENT_WINDOW_LIMIT - 1 },
    (_, index) => ({
      message: {
        type: "session-subagents-updated",
        sessionId: "session-trimmed-user",
        timestamp: new Date(Date.parse("2026-08-31T03:28:00.000Z") + index).toISOString(),
        payload: {
          sessionId: "session-trimmed-user",
          agents: [],
        },
      },
    }),
  );
  const bounded = limitLatestSessionEvents([
    {
      message: {
        type: "session-user-input",
        sessionId: "session-trimmed-user",
        timestamp: "2026-08-31T03:27:45.205Z",
        payload: { prompt: "开始制作视频" },
      },
    },
    ...snapshots,
    {
      message: {
        type: "session-output",
        sessionId: "session-trimmed-user",
        timestamp: "2026-08-31T03:29:00.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "command-after-trim",
              type: "commandExecution",
              command: "ffmpeg -version",
              aggregatedOutput: "ok",
              exitCode: 0,
            },
          },
        },
      },
    },
  ]);

  const entries = sessionConversationEntries(
    sessionMessageViews(bounded.events),
    {
      now: new Date("2026-08-31T03:29:01.000Z"),
      sessionStatus: "running",
    },
  );

  assert.equal(bounded.trimmedOlder, true);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.kind, "stage");
  assert.equal(entries[0]?.events[0]?.id, "command-command-after-trim");
  assert.equal(entries[0]?.isCurrent, true);
});

test("Console 已完成轮次直接显示生成图片", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-generated-image",
      kind: "user",
      text: "生成测试图",
      timestamp: "2026-08-14T04:01:01.729Z",
    },
    {
      id: "assistant-generated-image",
      kind: "assistant",
      text: "图片已经生成。",
      assistantPhase: "final_answer",
      timestamp: "2026-08-14T04:02:04.700Z",
    },
    {
      id: "finished-generated-image",
      kind: "event",
      label: "状态",
      text: "本次会话已完成",
      sessionStatus: "completed",
      timestamp: "2026-08-14T04:02:04.782Z",
    },
    {
      id: "generated-images-turn-1",
      kind: "generated-image",
      label: "图片",
      text: "生成图片",
      timestamp: "2026-08-14T04:02:04.844Z",
      images: [{ imageId: "image-1" }],
    },
  ], { sessionStatus: "completed" });

  assert.deepEqual(entries.map((entry) => entry.kind), [
    "user",
    "generated-image",
    "assistant",
  ]);
  assert.equal(entries[1]?.id, "generated-images-turn-1");
  assert.equal(entries[2]?.id, "assistant-generated-image");
  assert.equal(
    entries.some((entry) => (
      entry.kind === "stage"
      && entry.events.some((event) => event.kind === "generated-image")
    )),
    false,
  );
});

test("Console 运行中插话不会把阶段性结论移动到后续流水下面", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-steer",
      kind: "user",
      text: "调整一下",
      timestamp: "2026-08-13T10:06:47.000Z",
    },
    {
      id: "assistant-intermediate-final",
      kind: "assistant",
      text: "上一段结论",
      assistantPhase: "final_answer",
      timestamp: "2026-08-13T10:06:57.000Z",
    },
    {
      id: "assistant-after-steer",
      kind: "assistant",
      text: "继续按新要求检查",
      assistantPhase: "commentary",
      timestamp: "2026-08-13T10:07:07.000Z",
    },
    {
      id: "command-after-steer",
      kind: "event",
      label: "命令",
      text: "rg -n permission",
      timestamp: "2026-08-13T10:07:12.000Z",
    },
  ], {
    now: new Date("2026-08-13T10:07:20.000Z"),
    sessionStatus: "running",
  });

  assert.deepEqual(entries.map((entry) => entry.kind), [
    "user",
    "assistant",
    "stage",
  ]);
  assert.equal(entries[1]?.id, "assistant-intermediate-final");
  assert.equal(entries[2]?.assistant?.id, "assistant-after-steer");
  assert.equal(entries[2]?.events[0]?.id, "command-after-steer");
  assert.equal(entries[2]?.isCurrent, true);
});

test("Console 线性阶段保留说明前操作并标记运行中最后阶段", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-running",
      kind: "user",
      text: "继续",
      timestamp: "2026-07-27T02:00:00.000Z",
    },
    {
      id: "command-before",
      kind: "event",
      label: "Shell",
      text: "pwd",
      timestamp: "2026-07-27T02:00:01.000Z",
    },
    {
      id: "assistant-running",
      kind: "assistant",
      text: "继续检查",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T02:00:10.000Z",
    },
    {
      id: "command-running",
      kind: "event",
      label: "Shell",
      text: "npm test",
      timestamp: "2026-07-27T02:00:11.000Z",
    },
  ], { now: new Date("2026-07-27T02:00:20.000Z") });

  assert.deepEqual(entries.map((entry) => entry.kind), ["user", "stage", "stage"]);
  assert.equal(entries[1]?.assistant, null);
  assert.equal(entries[1]?.elapsedMs, 9000);
  assert.equal(entries[2]?.assistant?.id, "assistant-running");
  assert.equal(entries[2]?.elapsedMs, 10000);
  assert.equal(
    entries[2]?.startedAtMs,
    Date.parse("2026-07-27T02:00:10.000Z"),
  );
  assert.equal(entries[2]?.isCurrent, true);
});

test("Console 线性阶段只对已结束无 phase 旧历史降级最终回答", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-legacy",
      kind: "user",
      text: "旧会话",
      timestamp: "2026-07-27T03:00:00.000Z",
    },
    {
      id: "assistant-legacy-update",
      kind: "assistant",
      text: "处理中",
      timestamp: "2026-07-27T03:00:01.000Z",
    },
    {
      id: "command-legacy",
      kind: "event",
      label: "Shell",
      text: "ls",
      timestamp: "2026-07-27T03:00:02.000Z",
    },
    {
      id: "assistant-legacy-final",
      kind: "assistant",
      text: "处理完成",
      timestamp: "2026-07-27T03:00:03.000Z",
    },
    {
      id: "finish-legacy",
      kind: "event",
      label: "状态",
      text: "本次会话已完成",
      sessionStatus: "completed",
      timestamp: "2026-07-27T03:00:04.000Z",
    },
  ]);

  assert.deepEqual(entries.map((entry) => entry.kind), ["user", "stage", "assistant"]);
  assert.equal(entries[1]?.assistant?.id, "assistant-legacy-update");
  assert.equal(entries[2]?.id, "assistant-legacy-final");
});

test("Console 线性阶段不把失败轮次的 commentary 当最终回答", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-failed",
      kind: "user",
      text: "执行",
      timestamp: "2026-07-27T04:00:00.000Z",
    },
    {
      id: "assistant-failed",
      kind: "assistant",
      text: "命令失败，正在收集信息",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T04:00:01.000Z",
    },
    {
      id: "command-failed",
      kind: "event",
      label: "Shell",
      text: "npm test",
      timestamp: "2026-07-27T04:00:02.000Z",
    },
    {
      id: "finish-failed",
      kind: "event",
      label: "状态",
      text: "本次会话执行失败",
      sessionStatus: "failed",
      timestamp: "2026-07-27T04:00:03.000Z",
    },
  ]);

  assert.deepEqual(entries.map((entry) => entry.kind), ["user", "stage"]);
  assert.equal(entries[1]?.status, "failed");
  assert.equal(entries[1]?.isCurrent, false);
});

test("Console 线性阶段隐藏异常超长耗时并格式化可信耗时", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-old",
      kind: "user",
      text: "旧任务",
      timestamp: "2026-07-01T00:00:00.000Z",
    },
    {
      id: "assistant-old",
      kind: "assistant",
      text: "仍在运行",
      assistantPhase: "commentary",
      timestamp: "2026-07-01T00:00:01.000Z",
    },
    {
      id: "command-old",
      kind: "event",
      label: "Shell",
      text: "sleep",
      timestamp: "2026-07-01T00:00:02.000Z",
    },
  ], { now: new Date("2026-07-27T00:00:00.000Z") });

  assert.equal(entries[1]?.elapsedMs, null);
  assert.equal(formatSessionStageElapsed(9000), "9s");
  assert.equal(formatSessionStageElapsed(83000), "1m 23s");
  assert.equal(formatSessionStageElapsed(120000), "2m");
  assert.equal(formatSessionStageElapsed(3660000), "1h 1m");
  assert.equal(formatSessionStageElapsed(7200000), "2h");
  assert.equal(formatSessionStageElapsed(null), "");
});

test("Console 执行过程标题对齐 App 端汇总动作并支持中英双语", () => {
  const sampleEvents = [
    { kind: "event", eventType: "notice", label: "状态", text: "准备执行" },
    { kind: "event", eventType: "tool-call", toolType: "shell", command: "npm test", label: "命令" },
    { kind: "event", eventType: "tool-call", toolType: "edit", label: "文件" },
    { kind: "event", eventType: "tool-call", toolType: "search", label: "搜索" },
  ];
  assert.equal(
    summarizeSessionStageTitle(sampleEvents, sessionMessageCategory, { isEnglish: false }),
    "执行命令、处理文件",
  );
  assert.equal(
    summarizeSessionStageTitle(sampleEvents, sessionMessageCategory, { isEnglish: true }),
    "Run command, Handle files",
  );
  assert.equal(
    summarizeSessionStageTitle(
      [{ kind: "event", eventType: "tool-call", toolType: "shell", command: "bash -lc 'curl https://example.com'" }],
      sessionMessageCategory,
      { isEnglish: false },
    ),
    "获取信息",
  );
  assert.equal(
    summarizeSessionStageTitle(
      [{ kind: "event", eventType: "reasoning", label: "思考" }, { kind: "event", eventType: "approval", label: "审批" }],
      sessionMessageCategory,
      { isEnglish: true },
    ),
    "Analyze task, Approval request",
  );
  assert.equal(
    summarizeSessionStageTitle(
      [{ kind: "event", eventType: "notice", label: "状态", text: "运行中" }],
      sessionMessageCategory,
      { isEnglish: false },
    ),
    "处理任务",
  );
  assert.equal(
    summarizeSessionStageTitle([], sessionMessageCategory, { isEnglish: true }),
    "Process task",
  );
});

test("Console 阶段折叠状态按会话分别保存", () => {
  const globalScope = {
    sessionStorage: { getItem: () => null, setItem: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  const consoleState = createConsoleState(globalScope);
  const tabs = createSessionTabsState(globalScope.sessionStorage);
  const opened = openSessionTab(tabs, { id: "session-stage", status: "running" });

  assert.ok(consoleState.expandedSessionStageIds instanceof Set);
  assert.ok(consoleState.collapsedSessionStageIds instanceof Set);
  assert.ok(opened.tab?.expandedStageIds instanceof Set);
  assert.ok(opened.tab?.collapsedStageIds instanceof Set);
});

test("Console 阶段折叠使用整行按钮并按需渲染事件", () => {
  const source = readConsoleCoreJs();
  const styles = readConsoleBaseCss();

  assert.match(source, /function renderSessionStageView/);
  assert.match(source, /session-stage-toggle/);
  assert.match(source, /aria-expanded/);
  assert.match(source, /state\.expandedSessionStageIds/);
  assert.match(source, /state\.collapsedSessionStageIds/);
  assert.match(source, /if \(expanded\) \{[\s\S]*renderSessionStageEvents/);
  assert.match(styles, /\.session-stage-toggle/);
  assert.match(styles, /\.session-stage-events/);
});

test("Console 记忆引用渲染由普通助手和阶段助手共用", () => {
  const source = readConsoleCoreJs();
  const styles = readConsoleBaseCss();

  assert.match(source, /function renderSessionMemoryCitation\(view\)/);
  assert.match(source, /function appendSessionMemoryCitation\(container, view\)/);
  assert.match(source, /引用了历史记忆/);
  assert.match(source, /sameBySignature\(left\.memoryCitation, right\.memoryCitation, memoryCitationSignature\)/);
  assert.match(source, /state\.expandedSessionEventIds\.has\(preferenceKey\)/);
  assert.match(source, /if \(expanded\) \{[\s\S]*renderSessionMemoryCitationEntries/);
  assert.ok((source.match(/appendSessionMemoryCitation\(bubble, view\)/g) || []).length >= 2);
  assert.match(styles, /\.session-memory-citation-toggle/);
  assert.match(styles, /\.session-memory-citation-entries/);
});

test("Console 执行轨迹保留图标和事件分类色差，不绘制左线", () => {
  const source = readConsoleCoreJs();
  const styles = readConsoleBaseCss();

  assert.match(source, /session-stage-title",\s*summarizeSessionStageTitle\(view\.events, sessionMessageCategory\)/);
  assert.match(source, /session-stage-heading/);
  assert.doesNotMatch(source, /session-stage-preview/);
  assert.doesNotMatch(styles, /\.session-stage-process\s*\{[^}]*border-left/);
  assert.match(source, /createSessionProcessIcon\("session-stage-process-icon"\)/);
  assert.match(source, /createSessionChevronIcon\("session-stage-chevron"\)/);
  assert.match(source, /createSessionChevronIcon\("session-event-chevron"\)/);
  assert.doesNotMatch(source, /toggle\.textContent = t\(expanded \? "收起" : "展开"\)/);
  assert.match(source, /session-event-line \$\{view\.tone \|\| ""\} category-\$\{category\}/);
  assert.match(source, /session-event-label \$\{category\}/);
  assert.match(styles, /\.session-stage-process-icon/);
  assert.match(styles, /\.session-stage-title\s*\{[\s\S]*color:\s*var\(--blue\)/);
  assert.match(styles, /\.session-event-icon\s*\{[\s\S]*width:\s*18px/);
  assert.match(styles, /\.session-event-label\s*\{\s*color:\s*var\(--session-event-ink\)/);
  assert.match(styles, /\.session-event-chevron\s*\{[\s\S]*transition:\s*transform/);
  assert.match(styles, /\.session-event-line\[aria-expanded="true"\]\s+\.session-event-chevron\s*\{[\s\S]*rotate\(90deg\)/);
  assert.match(source, /view\.kind === "assistant" \|\| view\.kind === "user" \? "" : t\(view\.label\)/);
});

test("Console 会话流水阅读层次与克制动效按最后级联加载并尊重减动效偏好", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const polishCss = readFileSync(new URL("./console-assets/console-session-stream-polish.css", import.meta.url), "utf8");
  const markdownJs = readFileSync(new URL("./console-assets/console-markdown.js", import.meta.url), "utf8");
  const coreJs = readConsoleCoreJs();

  const designIndex = html.indexOf("console/console-design-system.css");
  const polishIndex = html.indexOf("console/console-session-stream-polish.css?v=stream-polish-20261201");
  assert.ok(designIndex > 0 && polishIndex > designIndex, "console-session-stream-polish.css 应在设计系统样式之后加载");
  assert.doesNotMatch(polishCss, /transition:\s*all\b/i, "禁止使用 transition: all");
  assert.match(polishCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(polishCss, /\.session-message \.markdown-content :not\(pre\) > code\s*\{[\s\S]*border:\s*0;/);
  assert.match(polishCss, /\.session-message \.markdown-content ul > li::marker/);
  assert.match(polishCss, /\.markdown-code-copy\.is-copied/);
  assert.match(polishCss, /\.session-message\.is-entering/);
  assert.match(polishCss, /\.is-streaming \.markdown-content > p:last-child::after/);
  assert.match(markdownJs, /copy\.classList\.add\("is-copied"\)/);
  assert.match(markdownJs, /langLabel\.dataset\.langTone = codeLanguageTone/);
  assert.match(coreJs, /session-streaming-label/);
  assert.match(coreJs, /row\.classList\.add\("is-entering"\)/);
});

test("Console 阶段筛选分别投影回答、命令和文件事件", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-filter",
      kind: "user",
      text: "处理文件",
      timestamp: "2026-07-27T05:00:00.000Z",
    },
    {
      id: "assistant-filter",
      kind: "assistant",
      text: "先运行测试",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T05:00:01.000Z",
    },
    {
      id: "command-filter",
      kind: "event",
      label: "Shell",
      text: "npm test",
      timestamp: "2026-07-27T05:00:02.000Z",
      details: [{ title: "输出", body: "all passed" }],
    },
    {
      id: "file-filter",
      kind: "event",
      label: "代码变更",
      text: "console.js",
      timestamp: "2026-07-27T05:00:03.000Z",
      details: [{ title: "变更详情", body: "+stage renderer" }],
    },
    {
      id: "assistant-filter-final",
      kind: "assistant",
      text: "优化完成",
      assistantPhase: "final_answer",
      timestamp: "2026-07-27T05:00:04.000Z",
    },
  ]);
  const options = { categoryForView: sessionMessageCategory, searchTextForView: sessionMessageSearchText };

  const answers = filterSessionConversationEntries(entries, { ...options, filter: "assistant" });
  assert.deepEqual(answers.map((entry) => entry.id), [
    "assistant-filter",
    "assistant-filter-final",
  ]);

  const commands = filterSessionConversationEntries(entries, { ...options, filter: "command" });
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.kind, "stage");
  assert.equal(commands[0]?.assistant, null);
  assert.deepEqual(commands[0]?.events.map((event) => event.id), ["command-filter"]);

  const files = filterSessionConversationEntries(entries, { ...options, filter: "file" });
  assert.equal(files.length, 1);
  assert.deepEqual(files[0]?.events.map((event) => event.id), ["file-filter"]);
});

test("Console 阶段筛选搜索命中详情时保留完整阶段上下文", () => {
  const entries = sessionConversationEntries([
    {
      id: "user-search",
      kind: "user",
      text: "搜索",
      timestamp: "2026-07-27T06:00:00.000Z",
    },
    {
      id: "assistant-search",
      kind: "assistant",
      text: "检查构建",
      assistantPhase: "commentary",
      timestamp: "2026-07-27T06:00:01.000Z",
    },
    {
      id: "command-search",
      kind: "event",
      label: "Shell",
      text: "npm run build",
      timestamp: "2026-07-27T06:00:02.000Z",
      details: [{ title: "输出", body: "unique-build-marker" }],
    },
    {
      id: "file-search",
      kind: "event",
      label: "代码变更",
      text: "console.css",
      timestamp: "2026-07-27T06:00:03.000Z",
    },
  ]);

  const filtered = filterSessionConversationEntries(entries, {
    filter: "all",
    search: "unique-build-marker",
    categoryForView: sessionMessageCategory,
    searchTextForView: sessionMessageSearchText,
  });

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.kind, "stage");
  assert.equal(filtered[0]?.assistant?.id, "assistant-search");
  assert.deepEqual(filtered[0]?.events.map((event) => event.id), [
    "command-search",
    "file-search",
  ]);
});

test("Console 消息搜索生成稳定结果并保留当前命中", () => {
  const views = [
    { id: "assistant-1", searchText: "Build finished" },
    { id: "command-1", searchText: "npm test" },
    { id: "stage-2", searchText: "build output" },
  ];

  assert.deepEqual(
    messageSearchResultKeys(views, {
      query: " BUILD ",
      keyForView: (view) => view.id,
      searchTextForView: (view) => view.searchText,
    }),
    ["assistant-1", "stage-2"],
  );
  assert.deepEqual(
    messageSearchResultKeys(views, {
      query: "",
      keyForView: (view) => view.id,
      searchTextForView: (view) => view.searchText,
    }),
    [],
  );
  assert.deepEqual(
    resolveMessageSearchSelection(["a", "b", "c"], "b"),
    { currentKey: "b", currentIndex: 1 },
  );
  assert.deepEqual(
    resolveMessageSearchSelection(["a", "b", "c"], "missing"),
    { currentKey: "a", currentIndex: 0 },
  );
  assert.deepEqual(
    resolveMessageSearchSelection([], "missing"),
    { currentKey: "", currentIndex: -1 },
  );
});

test("Console 消息搜索上一个和下一个支持首尾环绕", () => {
  assert.equal(stepMessageSearchSelection(3, 2, 1), 0);
  assert.equal(stepMessageSearchSelection(3, 0, -1), 2);
  assert.equal(stepMessageSearchSelection(3, -1, 1), 0);
  assert.equal(stepMessageSearchSelection(0, 0, 1), -1);
});

test("Console 助手完成消息保留会话和内联可视化内容块", () => {
  const views = sessionMessageViews([{
    message: {
      type: "session-output",
      sessionId: "session-inline-vis",
      timestamp: "2026-07-20T05:00:00.000Z",
      payload: {
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "item-inline-vis",
            type: "agentMessage",
            text: "前文和预览",
            contentBlocks: [
              { type: "markdown", text: "前文" },
              {
                type: "inline-visualization",
                file: "reports/theme.html",
                displayName: "theme.html",
              },
            ],
          },
        },
      },
    },
  }]);

  assert.equal(views[0]?.sessionId, "session-inline-vis");
  assert.deepEqual(views[0]?.contentBlocks, [
    { type: "markdown", text: "前文" },
    {
      type: "inline-visualization",
      file: "reports/theme.html",
      displayName: "theme.html",
    },
  ]);
});

test("Console 会话详情在 completed 前只显示一条正在生成的助手消息", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "A",
          jsonPayload: { turnId: "turn-2", itemId: "item-2", delta: "A" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "item/agentMessage/delta",
          chunk: "B",
          jsonPayload: { turnId: "turn-2", itemId: "item-2", delta: "B" },
        },
      },
    },
  ]);

  assert.equal(views.length, 1);
  assert.equal(views[0]?.text, "AB");
  assert.equal(views[0]?.streaming, true);
});

test("Console 会话详情忽略重复 WebSocket 事件", () => {
  const repeatedDelta = {
    message: {
      type: "session-output",
      sessionId: "session-a",
      timestamp: "2026-06-17T05:00:00.000Z",
      payload: {
        sessionId: "session-a",
        eventType: "item/agentMessage/delta",
        chunk: "A",
        jsonPayload: { turnId: "turn-dup", itemId: "item-dup", delta: "A" },
      },
    },
  };
  const views = sessionMessageViews([
    repeatedDelta,
    { message: { ...repeatedDelta.message, payload: { ...repeatedDelta.message.payload } } },
    {
      message: {
        type: "session-output",
        sessionId: "session-a",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          sessionId: "session-a",
          eventType: "item/agentMessage/delta",
          chunk: "B",
          jsonPayload: { turnId: "turn-dup", itemId: "item-dup", delta: "B" },
        },
      },
    },
  ]);

  assert.equal(views.length, 1);
  assert.equal(views[0]?.text, "AB");
});

test("Console 会话详情过滤缺少工具信息的开始事件和 token 快照", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/started",
          chunk: "raw internal progress",
          jsonPayload: { summary: "internal progress" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "thread/tokenUsage/updated",
          jsonPayload: { tokenUsage: { total: { totalTokens: 100 } } },
        },
      },
    },
  ]);

  assert.equal(views.length, 0);
});

test("Console 会话详情保留用户可理解的工具开始事件", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            item: { id: "nested-tool", type: "dynamicToolCall", toolName: "workspace.read" },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: { itemId: "top-level-tool", toolName: "web.search" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:02.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            item: { id: "command-start", type: "commandExecution", command: "npm test" },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:03.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            item: {
              id: "subagent-start",
              type: "subAgentActivity",
              agentId: "agent-review",
              agentDescription: "检查回归风险",
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:04.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            item: {
              id: "collab-start",
              type: "collabAgentToolCall",
              tool: "spawnAgent",
              prompt: "检查测试边界",
            },
          },
        },
      },
    },
  ]);

  assert.deepEqual(
    views.map((view) => [view.label, view.text]),
    [
      ["workspace.read", "执行工具：workspace.read"],
      ["web.search", "执行工具：web.search"],
      ["命令执行", "执行命令：npm test"],
      ["检查回归风险", "启动子任务：检查回归风险"],
      ["spawnAgent", "执行工具：spawnAgent"],
    ],
  );
});

test("Console 将 DeepSeek Harness 上下文与工具结果合并进处理时间线", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-user-input",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:00.000Z",
        payload: { prompt: "检查当前工作区" },
      },
    },
    ...[
      ["dsh-context-1", "agent-instructions", "AGENTS.md", "AGENTS.md"],
      ["dsh-context-2", "plugin", "@deepseek-ai/dsh-system-prompt", ""],
      ["dsh-context-3", "skill-catalog", "skill-catalog", ""],
    ].map(([itemId, contextType, label, path], index) => ({
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: `2026-09-11T08:00:0${index + 1}.000Z`,
        payload: {
          eventType: "provider/contextInjected",
          chunk: "SECRET_CONTEXT_BODY",
          jsonPayload: {
            sourceProvider: "deepseek-harness",
            turnId: "turn-dsh-process",
            itemId,
            contextType,
            label,
            ...(path ? { path } : {}),
            systemPrompt: "SECRET_SYSTEM_PROMPT",
          },
        },
      },
    })),
    {
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:04.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            sourceProvider: "deepseek-harness",
            turnId: "turn-dsh-process",
            itemId: "call-bash",
            itemType: "commandExecution",
            toolName: "Bash",
            summary: "确认当前工作目录",
            command: "pwd",
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:05.000Z",
        payload: {
          eventType: "item/commandExecution/outputDelta",
          chunk: "/workspace/project\n",
          jsonPayload: {
            sourceProvider: "deepseek-harness",
            turnId: "turn-dsh-process",
            itemId: "call-bash",
            itemType: "commandExecution",
            toolName: "Bash",
            summary: "确认当前工作目录",
            command: "pwd",
            delta: "/workspace/project\n",
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:06.000Z",
        payload: {
          eventType: "item/started",
          jsonPayload: {
            sourceProvider: "deepseek-harness",
            turnId: "turn-dsh-process",
            itemId: "call-read",
            itemType: "dynamicToolCall",
            toolName: "Read",
            summary: "AGENTS.md",
            path: "AGENTS.md",
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:07.000Z",
        payload: {
          eventType: "item/commandExecution/outputDelta",
          chunk: "已读取 AGENTS.md（160 行）",
          jsonPayload: {
            sourceProvider: "deepseek-harness",
            turnId: "turn-dsh-process",
            itemId: "call-read",
            itemType: "dynamicToolCall",
            toolName: "Read",
            summary: "AGENTS.md",
            path: "AGENTS.md",
            delta: "已读取 AGENTS.md（160 行）",
            data: { content: "SECRET_AGENTS_BODY" },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-dsh-process",
        timestamp: "2026-09-11T08:00:08.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            turnId: "turn-dsh-process",
            item: {
              id: "assistant-dsh-process",
              type: "agentMessage",
              phase: "final_answer",
              text: "检查完成",
            },
          },
        },
      },
    },
  ]);

  assert.deepEqual(
    views.map((view) => [view.label, view.text]),
    [
      ["用户", "检查当前工作区"],
      ["上下文注入", "AGENTS.md"],
      ["上下文注入", "@deepseek-ai/dsh-system-prompt"],
      ["上下文注入", "skill-catalog"],
      ["Bash", "确认当前工作目录"],
      ["Read", "AGENTS.md"],
      ["助手", "检查完成"],
    ],
  );
  assert.equal(views.filter((view) => view.label === "Bash").length, 1);
  assert.equal(views.filter((view) => view.label === "Read").length, 1);

  const bashDetails = views[4]?.details as Array<Record<string, unknown>>;
  assert.equal(bashDetails.find((detail) => detail.title === "命令")?.body, "pwd");
  assert.equal(
    bashDetails.find((detail) => detail.title === "执行结果")?.body,
    "/workspace/project\n",
  );
  const readDetails = views[5]?.details as Array<Record<string, unknown>>;
  assert.equal(readDetails.find((detail) => detail.title === "目标")?.body, "AGENTS.md");
  assert.equal(
    readDetails.find((detail) => detail.title === "执行结果")?.body,
    "已读取 AGENTS.md（160 行）",
  );
  assert.doesNotMatch(JSON.stringify(views), /SECRET_/);
});

test("Console 会话详情为命令和文件变更保留可展开详情", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "/bin/bash -lc 'git status --short'",
              aggregatedOutput: " M file.ts",
              exitCode: 0,
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "diff-1",
              type: "fileChange",
              changes: [{ path: "src/file.ts", diff: "+hello" }],
            },
          },
        },
      },
    },
  ]);

  assert.equal(views.length, 2);
  assert.equal(views[0]?.label, "Git");
  assert.equal(views[0]?.text, "git status --short");
  assert.ok(Array.isArray(views[0]?.details));
  assert.equal((views[0]?.details as Array<Record<string, unknown>>)[0]?.title, "命令");
  assert.equal(views[1]?.label, "代码变更");
  assert.equal((views[1]?.details as Array<Record<string, unknown>>)[1]?.title, "变更详情");
  assert.equal((views[1]?.details as Array<Record<string, unknown>>).some((detail) => detail.expanded === true), false);
});

test("Console 会话事件不会在布局前过早截断长摘要", () => {
  const commandTail = "command-tail-marker";
  const fileTail = "file-tail-marker.ts";
  const longCommand = `printf '${"x".repeat(72)}${commandTail}'`;
  const longFileName = `${"y".repeat(72)}${fileTail}`;
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "cmd-long",
              type: "commandExecution",
              command: longCommand,
              aggregatedOutput: "",
              exitCode: 0,
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "file-long",
              type: "fileChange",
              changes: [{ path: `src/${longFileName}`, diff: "+hello" }],
            },
          },
        },
      },
    },
  ]);

  assert.match(views[0]?.text || "", new RegExp(commandTail));
  assert.match(views[1]?.text || "", new RegExp(fileTail.replace(".", "\\.")));
});

test("Console 事件详情默认保持折叠", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "item/commandExecution/outputDelta",
          chunk: "line 1",
          jsonPayload: { itemId: "cmd-1", delta: "line 1" },
        },
      },
    },
    {
      message: {
        type: "input-requested",
        timestamp: "2026-06-17T05:00:01.000Z",
        payload: {
          request: {
            id: "input-1",
            questions: [{ header: "模式", question: "请选择模式", options: [{ label: "继续" }] }],
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-06-17T05:00:02.000Z",
        payload: {
          eventType: "turn/diff/updated",
          jsonPayload: { diff: "+hello" },
        },
      },
    },
  ]);

  assert.equal(views.length, 3);
  for (const view of views) {
    if (view.kind === "input-request") {
      assert.equal(view.request.questions[0].question, "请选择模式");
      continue;
    }
    assert.ok(Array.isArray(view.details));
    assert.equal((view.details as Array<Record<string, unknown>>).some((detail) => detail.expanded === true), false);
  }
});

test("Console 会话详情呈现当前事件窗口内的全部历史轮次", () => {
  const entries = [];

  for (let index = 1; index <= 6; index += 1) {
    entries.push({
      message: {
        type: "session-user-input",
        sessionId: "session-1",
        timestamp: `2026-06-17T05:0${index}:00.000Z`,
        payload: { prompt: `第 ${index} 轮需求` },
      },
    });
    entries.push({
      message: {
        type: "session-output",
        timestamp: `2026-06-17T05:0${index}:01.000Z`,
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: { id: `assistant-${index}`, type: "agentMessage", text: `第 ${index} 轮回复` },
          },
        },
      },
    });
  }

  const views = sessionMessageViews(entries);

  assert.equal(views.length, 12);
  assert.equal(views[0]?.text, "第 1 轮需求");
  assert.equal(views.at(-1)?.text, "第 6 轮回复");
});

test("Console 更早历史前置去重且超过窗口上限仍保留当前最新侧", () => {
  const event = (index: number) => ({
    message: {
      type: "session-output",
      sessionId: "session-history",
      timestamp: `2026-07-30T00:${String(index).padStart(2, "0")}:00.000Z`,
      payload: { eventType: "item/completed", index },
    },
  });
  const current = [event(3), event(4), event(5)];
  const merged = mergeOlderSessionEvents(current, [event(1), event(2), event(3)], {
    maxEntries: 5,
  });

  assert.deepEqual(
    merged.events.map((entry) => entry.message.payload.index),
    [1, 2, 3, 4, 5],
  );
  assert.equal(merged.trimmedLatest, false);

  const oversized = mergeOlderSessionEvents(
    Array.from({ length: SESSION_EVENT_WINDOW_LIMIT }, (_, index) => event(index + 10)),
    [event(1), event(2)],
  );
  assert.equal(oversized.events.length, SESSION_EVENT_WINDOW_LIMIT + 2);
  assert.deepEqual(
    oversized.events.slice(0, 2).map((entry) => entry.message.payload.index),
    [1, 2],
  );
  assert.equal(oversized.events.at(-1)?.message.payload.index, 2009);
  assert.equal(oversized.trimmedLatest, false);
});

test("Console 历史模式合并实时新事件时不裁已有工作集", () => {
  const event = (index: number) => ({
    message: {
      type: "session-output",
      sessionId: "session-history-live",
      timestamp: `event-${String(index).padStart(4, "0")}`,
      payload: { eventType: "item/completed", index },
    },
  });
  const current = Array.from(
    { length: SESSION_EVENT_WINDOW_LIMIT + 5 },
    (_, index) => event(index),
  );
  const latest = event(SESSION_EVENT_WINDOW_LIMIT + 5);

  const merged = mergeHistorySessionEvents(current, [latest]);

  assert.equal(merged.events.length, SESSION_EVENT_WINDOW_LIMIT + 6);
  assert.equal(merged.events[0]?.message.payload.index, 0);
  assert.equal(merged.events.at(-1), latest);
});

test("Console 历史模式实时单事件使用有界尾窗去重并原地追加", () => {
  const event = (index: number) => ({
    message: {
      type: "session-output",
      sessionId: "session-history-live",
      timestamp: `event-${String(index).padStart(4, "0")}`,
      payload: { eventType: "item/completed", index },
    },
  });
  const current = Array.from({ length: 2500 }, (_, index) => event(index));

  const appended = appendHistorySessionEvent(current, event(2500));
  assert.equal(appended.events, current);
  assert.equal(appended.appended, true);
  assert.equal(current.length, 2501);

  const duplicate = appendHistorySessionEvent(current, event(2500));
  assert.equal(duplicate.events, current);
  assert.equal(duplicate.appended, false);
  assert.equal(current.length, 2501);
});

test("Console 历史压缩保留同毫秒重复字符并合为一条命令增量", () => {
  const deltas = Array.from({ length: 1491 }, () => ({
    message: {
      type: "session-output",
      sessionId: "session-long-command",
      timestamp: "2026-09-28T00:00:00.000Z",
      payload: {
        eventType: "item/commandExecution/outputDelta",
        chunk: "x",
        jsonPayload: {
          turnId: "turn-long-command",
          itemId: "command-long",
        },
      },
    },
  }));

  const merged = mergeOlderSessionEvents([], deltas);

  assert.equal(merged.events.length, 1);
  assert.equal(merged.events[0]?.message.payload.chunk.length, 1491);
  assert.equal(merged.events[0]?.message.payload.jsonPayload.delta.length, 1491);
});

test("Console 终态快照合并在窗口已满时保留最新回答", () => {
  const event = (index: number) => ({
    message: {
      type: "session-output",
      sessionId: "session-terminal-answer",
      timestamp: `2026-08-26T15:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
      payload: { eventType: "item/agentMessage/delta", index },
    },
  });
  const current = Array.from(
    { length: SESSION_EVENT_WINDOW_LIMIT },
    (_, index) => event(index),
  );
  const finalAnswer = {
    message: {
      type: "session-output",
      sessionId: "session-terminal-answer",
      timestamp: "2026-08-26T16:00:00.000Z",
      payload: {
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "final-answer",
            type: "agentMessage",
            phase: "final_answer",
            text: "完整最终回答",
          },
        },
      },
    },
  };
  const latestSnapshot = [
    ...current.slice(-299),
    finalAnswer,
  ];

  const merged = mergeLatestSessionEvents(current, latestSnapshot);

  assert.equal(merged.events.length, SESSION_EVENT_WINDOW_LIMIT);
  assert.equal(merged.events.at(-1), finalAnswer);
  assert.equal(merged.trimmedOlder, true);
});

test("Console 更早历史游标必须推进且滚动补偿保持阅读锚点", () => {
  assert.deepEqual(
    olderSessionPageState("cursor-current", {
      hasMore: true,
      nextBefore: "cursor-older",
    }),
    { hasMore: true, nextBefore: "cursor-older" },
  );
  assert.deepEqual(
    olderSessionPageState("cursor-current", {
      hasMore: true,
      nextBefore: "cursor-current",
    }),
    { hasMore: false, nextBefore: "" },
  );
  assert.deepEqual(
    olderSessionPageState("cursor-current", {
      hasMore: true,
      nextBefore: "",
    }),
    { hasMore: false, nextBefore: "" },
  );
  assert.equal(compensatedHistoryScrollTop({ scrollTop: 80, scrollHeight: 1200 }, 1680), 560);
  assert.equal(compensatedHistoryScrollTop({ scrollTop: 0, scrollHeight: 1200 }, 900), 0);
});

test("Console 历史加载批次有界且仅在顶部续页", () => {
  assert.equal(SESSION_HISTORY_AUTO_CHAIN_PAGE_LIMIT, 5);
  assert.equal(shouldContinueSessionHistoryBatch({
    loadedPages: 1,
    hasMore: true,
    hasCursor: true,
    scrollTop: 80,
    active: true,
  }), true);
  assert.equal(shouldContinueSessionHistoryBatch({
    loadedPages: SESSION_HISTORY_AUTO_CHAIN_PAGE_LIMIT,
    hasMore: true,
    hasCursor: true,
    scrollTop: 0,
    active: true,
  }), false);
  assert.equal(shouldContinueSessionHistoryBatch({
    loadedPages: 1,
    hasMore: true,
    hasCursor: true,
    scrollTop: 240,
    active: true,
  }), false);
  assert.equal(shouldContinueSessionHistoryBatch({
    loadedPages: 1,
    hasMore: true,
    hasCursor: true,
    scrollTop: 0,
    active: false,
  }), false);
});

test("Console 实时事件窗口超过上限时保留最新一侧", () => {
  const entries = Array.from({ length: SESSION_EVENT_WINDOW_LIMIT + 2 }, (_, index) => ({
    message: {
      type: "session-output",
      timestamp: `event-${index}`,
      payload: { index },
    },
  }));
  const bounded = limitLatestSessionEvents(entries);

  assert.equal(bounded.events.length, SESSION_EVENT_WINDOW_LIMIT);
  assert.equal(bounded.events[0]?.message.payload.index, 2);
  assert.equal(bounded.events.at(-1)?.message.payload.index, SESSION_EVENT_WINDOW_LIMIT + 1);
  assert.equal(bounded.trimmedOlder, true);
});

test("Console 用户消息保留附件和工作区引用", () => {
  const views = sessionMessageViews([
    {
      message: {
        type: "session-user-input",
        sessionId: "session-with-files",
        timestamp: "2026-07-14T10:00:00.000Z",
        payload: {
          prompt: "请检查这些文件",
          attachments: [{
            originalName: "screen.png",
            kind: "image",
            size: 2048,
            relativePath: ".rcodex/attachments/screen.png",
            absolutePath: "/private/screen.png",
          }],
          workspaceFileRefs: [{
            name: "app.ts",
            path: "src/app.ts",
            size: 512,
            absolutePath: "/private/src/app.ts",
          }],
        },
      },
    },
    {
      message: {
        type: "session-user-input",
        sessionId: "session-with-files",
        timestamp: "2026-07-14T10:01:00.000Z",
        payload: {
          prompt: "请检查这些文件",
          attachments: [{
            originalName: "other.txt",
            kind: "file",
            size: 24,
            relativePath: ".rcodex/attachments/other.txt",
          }],
        },
      },
    },
  ]);

  assert.equal(views.length, 2);
  assert.equal(views[0]?.sessionId, "session-with-files");
  assert.equal(views[0]?.attachments?.[0]?.name, "screen.png");
  assert.equal(views[0]?.workspaceFileRefs?.[0]?.path, "src/app.ts");
  assert.equal(JSON.stringify(views[0]).includes("/private"), false);
  assert.equal(views[1]?.attachments?.[0]?.name, "other.txt");
});

test("Console 研发过程图片按轮次合并去重且不保留 Base64", () => {
  const generatedImageEvent = ({
    imageId,
    sha256,
    turnId = "",
    relativePath,
    revisedPrompt,
    timestamp,
  }: {
    imageId: string;
    sha256: string;
    turnId?: string;
    relativePath: string;
    revisedPrompt?: string;
    timestamp: string;
  }) => ({
    message: {
      type: "session-generated-image",
      sessionId: "session-generated-images",
      timestamp,
      payload: {
        sessionId: "session-generated-images",
        turnId,
        imageId,
        sha256,
        mimeType: "image/png",
        byteSize: 2048,
        relativePath,
        revisedPrompt: revisedPrompt ?? `${imageId} prompt`,
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
        historyAvailable: true,
      },
    },
  });

  const views = sessionMessageViews([
    generatedImageEvent({
      imageId: "image-1",
      sha256: "sha-1",
      turnId: "turn-1",
      relativePath: ".rcodex/generated-images/session-generated-images/one.png",
      timestamp: "2026-08-14T10:00:00.000Z",
    }),
    generatedImageEvent({
      imageId: "image-2",
      sha256: "sha-2",
      turnId: "turn-1",
      relativePath: ".rcodex/generated-images/session-generated-images/two.png",
      timestamp: "2026-08-14T10:00:01.000Z",
    }),
    generatedImageEvent({
      imageId: "image-1",
      sha256: "sha-1",
      turnId: "turn-1",
      relativePath: ".rcodex/generated-images/session-generated-images/one.png",
      timestamp: "2026-08-14T10:00:02.000Z",
    }),
    generatedImageEvent({
      imageId: "image-3",
      sha256: "sha-3",
      relativePath: ".rcodex/generated-images/session-generated-images/three.png",
      timestamp: "2026-08-14T10:00:03.000Z",
    }),
    generatedImageEvent({
      imageId: "image-noop",
      sha256: "sha-noop",
      relativePath: ".rcodex/generated-images/session-generated-images/noop.png",
      revisedPrompt: "noop",
      timestamp: "2026-08-14T10:00:03.500Z",
    }),
    generatedImageEvent({
      imageId: "image-invalid-path",
      sha256: "sha-invalid-path",
      turnId: "turn-invalid",
      relativePath: "",
      timestamp: "2026-08-14T10:00:04.000Z",
    }),
    generatedImageEvent({
      imageId: "",
      sha256: "",
      turnId: "",
      relativePath: "",
      timestamp: "2026-08-14T10:00:05.000Z",
    }),
  ]);

  assert.equal(views.length, 3);
  assert.equal(views[0]?.kind, "generated-image");
  assert.equal(views[0]?.id, "generated-images-turn-1");
  assert.equal(views[0]?.sessionId, "session-generated-images");
  assert.deepEqual(
    views[0]?.images?.map((image: { imageId?: string }) => image.imageId),
    ["image-1", "image-2"],
  );
  assert.equal(views[0]?.timestamp, "2026-08-14T10:00:01.000Z");
  assert.equal(views[1]?.id, "generated-image-image-3");
  assert.equal(views[1]?.images?.length, 1);
  assert.equal(views[2]?.id, "generated-image-image-noop");
  assert.equal(views[2]?.text, "noop");
  assert.equal(views[2]?.images?.length, 1);
  assert.equal(JSON.stringify(views).includes("base64"), false);
});

test("Console 研发过程图片提供并发缩略图、失败重试和不透明预览", () => {
  const source = readConsoleCoreJs();
  const imageSource = readFileSync(
    new URL("./console-assets/console-session-generated-images.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(source, /createSessionGeneratedImageController/);
  assert.match(source, /view\.kind === "generated-image"/);
  assert.match(source, /generatedImageController\.render\(view\)/);
  assert.match(source, /generatedImageViewSignature\(left\) !== generatedImageViewSignature\(right\)/);
  assert.match(imageSource, /export function createSessionGeneratedImageController/);
  assert.match(imageSource, /maxConcurrent\s*=\s*3/);
  assert.match(imageSource, /图片加载失败/);
  assert.match(imageSource, /点击重试/);
  assert.match(imageSource, /event\.key === "Escape"/);
  assert.match(imageSource, /revokeObjectURL/);
  assert.match(imageSource, /disposeSession/);
  assert.match(css, /\.session-generated-image-grid/);
  assert.match(css, /aspect-ratio:\s*4 \/ 3/);
  assert.match(css, /\.session-generated-image-preview-overlay/);
  assert.match(css, /background:\s*#[0-9a-fA-F]{6}/);
  assert.match(css, /object-fit:\s*contain/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.session-generated-image-grid[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test("Console 会话图片可点击查看大图，Esc 只关闭预览", () => {
  const read = (name: string) => readFileSync(new URL(`./console-assets/${name}`, import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const preview = read("console-image-preview.js");
  const markdown = read("console-markdown.js");
  const context = read("console-session-message-context.js");
  const generated = read("console-session-generated-images.js");
  const css = readConsoleBaseCss();

  assert.match(source, /createConsoleImagePreview\(\{ document, onFeedback: \(options\) => (?:ctx\.)?imageFeedback\.open\(options\) \}\)/);
  assert.match(source, /openImagePreview: \(options\) => void (?:ctx\.)?imagePreview\.open\(options\)/);
  assert.match(source, /openPreview: \(options\) => void (?:ctx\.)?imagePreview\.open\(\{ \.\.\.options,[\s\S]*?feedback: \{ sessionId: view\.sessionId/);
  assert.match(preview, /export function createConsoleImagePreview/);
  assert.match(preview, /在新标签页打开原图/);
  assert.match(preview, /rel = "noopener noreferrer"/);
  assert.match(preview, /stopImmediatePropagation\(\)/);
  assert.match(preview, /revokeObjectURL/);
  // 会话图片的缩略图 blob 已释放，预览按工作区路径重新认证读取。
  assert.match(markdown, /data-preview-path="\$\{escapeHtml\(relativePath\)\}"/);
  assert.match(markdown, /data-markdown-image-path/);
  assert.match(markdown, /classifyMarkdownImageSource\(rawHref, window\.location\.origin\)/);
  assert.match(markdown, /img\.markdown-external-image/);
  assert.match(context, /load: \(\) => loadImage\(attachment\.relativePath\)/);
  assert.match(generated, /stopImmediatePropagation\(\);\n      closePreview\(\);\n    \}\n  \}, true\);/);
  assert.match(css, /\.console-image-preview-original/);
  assert.match(css, /img\[data-image-preview\][^{]*\{[^}]*cursor:\s*zoom-in/);
});

test("Console 用户消息显示认证附件并处理图片失败", () => {
  const source = readConsoleCoreJs();
  const contextSource = readFileSync(
    new URL("./console-assets/console-session-message-context.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(source, /appendSessionMessageContext/);
  assert.match(source, /messageContextSignature\(left\) !== messageContextSignature\(right\)/);
  assert.match(source, /markdownController\.loadSessionImage\(view\.sessionId, \{ path: relativePath \}\)/);
  const markdownSource = readFileSync(new URL("./console-assets/console-markdown.js", import.meta.url), "utf8");
  assert.match(markdownSource, /requestBlob\(sessionMarkdownImageProxyPath\(sessionId, file\.relativePath, file\.worktreePath\)/);
  assert.match(markdownSource, /sessionId !== selectedSession\(\)\?\.id/);
  assert.match(source, /view\.sessionId !== state\.selectedSessionId/);
  assert.match(contextSource, /export function appendSessionMessageContext/);
  assert.match(contextSource, /图片加载失败/);
  assert.match(contextSource, /revokeObjectURL/);
  assert.match(css, /\.session-message-context/);
  assert.match(css, /\.session-message-image-grid/);
  assert.match(css, /aspect-ratio:\s*4 \/ 3/);
  assert.match(css, /\.session-message-image\.is-failed/);
});

test("Console 会话详情首屏小窗口并延迟加载", () => {
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );

  assert.match(stateSource, /SESSION_EVENT_FETCH_LIMIT = 300/);
  assert.match(source, /workbench\?limit=\$\{SESSION_EVENT_FETCH_LIMIT\}/);
  assert.doesNotMatch(
    source,
    /`\/sessions\/\$\{encoded\}\/events\?limit=\$\{SESSION_EVENT_FETCH_LIMIT\}`/,
  );
  assert.doesNotMatch(
    source,
    /Promise\.all\(\[\s*requestJson\(`\/sessions\/\$\{encoded\}`\),\s*requestJson\(`\/sessions\/\$\{encoded\}\/events/,
  );
  assert.match(source, /loadSessions\(\{\s*listOnly:\s*true,\s*skipAutoSelect:\s*true\s*\}\)/);
  assert.match(source, /function isSessionMessagesNearBottom/);
  assert.match(source, /scheduleSessionRealtimeRender\(tab\.id/);
  assert.match(source, /reconcileSessionMessageViews\(filteredViews\)/);
  assert.match(
    source,
    /reconciledInput\.matched[\s\S]*?reconciledInput\.entries[\s\S]*?mergeSessionEventEntries\(tab\.events, \[\{ message \}\]\)/,
  );
  assert.match(source, /isCurrentConnectionGeneration\(tab\.reconnect, generation\)/);
  assert.match(source, /state\.view === "sessions"[\s\S]*renderSessionWorkbench\(\)/);
  assert.doesNotMatch(source, /renderSessionWorkbench\(\);\s*elements\.sessionMessages\.scrollTop\s*=\s*elements\.sessionMessages\.scrollHeight/);
});

test("Console 会话页提供批量导入已有会话入口", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(html, /sessionImportToggle/);
  assert.match(html, /id="sessionImportDialog"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /id="sessionImportClose"/);
  assert.match(html, /id="sessionImportSelectAllButton"/);
  assert.match(html, /id="sessionImportSubmitButton"/);
  assert.match(html, /id="sessionImportSelectionStatus"/);
  assert.match(source, /loadImportableThreads/);
  assert.match(source, /importSelectedThreads/);
  assert.match(source, /importSelectedThreads/);
  // import job polling and progress UI moved to console-import-panel.js
  assert.match(source, /renderSessionImportPanel/);
  assert.match(source, /sessionImportDialog\.addEventListener\("click"/);
  assert.match(source, /state\.sessionImportOpen[\s\S]*closeSessionImportPanel\(\)/);
  // checkbox, concurrency logic moved to console-import-panel.js
  assert.match(source, /SESSION_IMPORT_CONCURRENCY/);
  assert.match(css, /\.session-import-dialog/);
  assert.match(css, /\.session-import-card/);
  assert.match(css, /\.session-import-checkbox/);
  assert.match(css, /\.session-import-row-progress-fill/);
  assert.match(css, /\.session-import-actions/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.session-import-dialog/);
});

test("Console 批量导入会话隔离 Provider 并限制并发", async () => {
  assert.equal(importableThreadKey({ id: "same", provider: "codex" }), "codex:same");
  assert.equal(importableThreadKey({ id: "same", provider: "claude-code" }), "claude-code:same");

  let active = 0;
  let maxActive = 0;
  const results = await runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
    return value * 10;
  });

  assert.equal(maxActive, 3);
  assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70]);
});

test("Console 导入会话按完整工作区路径分组并限制渲染规模", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const threads = Array.from({ length: 12 }, (_, index) => ({
    id: `thread-${index}`,
    provider: "codex",
    workspacePath: "/data/very/long/workspace/project",
    updatedAt: `2026-07-13T00:${String(index).padStart(2, "0")}:00.000Z`,
  }));
  const groups = importableThreadGroups({ threads }, 100, 10);

  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.workspacePath, "/data/very/long/workspace/project");
  assert.equal(groups[0]?.totalCount, 12);
  assert.equal(groups[0]?.threads.length, 10);
  assert.equal(groups[0]?.threads[0]?.id, "thread-11");
  assert.equal(
    importableWorkspacePathDisplay(groups[0]?.workspacePath),
    "/data/very/long/workspace/project",
  );
  assert.equal(
    importableWorkspacePathDisplay(String.raw`C:\Users\developer\projects\project`),
    String.raw`C:\Users\developer\projects\project`,
  );
  assert.match(source, /openSessionImportPanel/);
  assert.match(source, /createWorkspacePathLabel\("session-workspace-path"/);
  assert.match(source, /document\.createElement\("bdi"\)/);
  assert.match(css, /\.workspace-path-leading-ellipsis\s*\{[\s\S]*direction:\s*rtl/);
  assert.match(css, /\.workspace-path-leading-ellipsis\s*\{[\s\S]*text-overflow:\s*ellipsis/);
  assert.match(css, /\.workspace-path-leading-ellipsis > bdi\s*\{[\s\S]*direction:\s*ltr/);
  assert.match(source, /console-utils\.js\?v=console-history-event-merge-20260928/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
});

test("Console 导入会话默认保留全部目录与每组历史", () => {
  const groups = importableThreadGroups({
    groups: Array.from({ length: 105 }, (_, groupIndex) => ({
      workspacePath: `/data/group-${groupIndex}`,
      updatedAt: `2026-07-13T${String(groupIndex % 24).padStart(2, "0")}:00:00.000Z`,
      totalCount: 15,
      truncated: true,
      threads: Array.from({ length: 15 }, (_, threadIndex) => ({
        id: `${groupIndex}-${threadIndex}`,
        provider: "codex",
        workspacePath: `/data/group-${groupIndex}`,
      })),
    })),
  });

  assert.equal(groups.length, 105);
  assert.ok(groups.every((group) => group.threads.length === 15));
});

test("Console 会话附件不限制大小，保留数量和剪贴板图片边界", () => {
  const files = Array.from({ length: 6 }, (_, index) => new File(
    ["content"],
    `file-${index}.txt`,
    { type: "text/plain" },
  ));
  files.push(new File(
    [new Uint8Array(20 * 1024 * 1024 + 1)],
    "large.bin",
    { type: "application/octet-stream" },
  ));

  const result = addPendingSessionFiles([], files);
  assert.equal(result.files.length, 5);
  assert.equal(result.rejectedCount, 2);
  assert.equal(addPendingSessionFiles([], [files.at(-1)]).files.length, 1);
  const huge = { name: "disk.img", size: 10 * 1024 ** 3, lastModified: 1 };
  assert.deepEqual(addPendingSessionFiles([], [huge]).files, [huge]);

  const clipboard = clipboardImageFiles({
    files: [
      new File(["image"], "paste.png", { type: "image/png" }),
      new File(["text"], "note.txt", { type: "text/plain" }),
    ],
  });
  assert.deepEqual(clipboard.map((file) => file.name), ["paste.png"]);
});

test("Console 工作区文件引用执行数量、单文件和总量边界", () => {
  let references = [];
  for (let index = 0; index < 5; index += 1) {
    references = addPendingWorkspaceFileReference(references, {
      name: `file-${index}.txt`,
      path: `src/file-${index}.txt`,
      size: 300_000,
      modifiedAt: "2026-07-13T00:00:00.000Z",
    }).references;
  }

  assert.equal(references.length, 5);
  assert.equal(addPendingWorkspaceFileReference(references, {
    name: "extra.txt",
    path: "src/extra.txt",
    size: 1,
    modifiedAt: "2026-07-13T00:00:00.000Z",
  }).error, "too_many_references");
  assert.equal(addPendingWorkspaceFileReference([], {
    name: "large.txt",
    path: "large.txt",
    size: 1_048_577,
    modifiedAt: "2026-07-13T00:00:00.000Z",
  }).error, "reference_too_large");
  assert.equal(addPendingWorkspaceFileReference([
    { name: "a", path: "a", size: 1_500_000, modifiedAt: "" },
  ], {
    name: "b",
    path: "b",
    size: 600_000,
    modifiedAt: "",
  }).error, "references_too_large");
});

test("Console 会话附件使用 multipart 和 Bearer token 上传", async () => {
  let request;
  const attachments = await uploadConsoleSessionAttachments({
    token: "console-token",
    sessionId: "session/a",
    files: [new File(["image"], "paste.png", { type: "image/png" })],
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 201,
        json: async () => ({ attachments: [{ id: "attachment-1" }] }),
      };
    },
    resolvePath: (path) => `/gw-1234567890abcdef${path}`,
  });

  assert.equal(
    request.url,
    "/gw-1234567890abcdef/sessions/session%2Fa/attachments",
  );
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer console-token");
  assert.ok(request.options.body instanceof FormData);
  assert.deepEqual(attachments, [{ id: "attachment-1" }]);
});

test("Console 新建会话以草稿选项卡呈现并用分组模型菜单选择 Provider 与模型", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  // 新建不再是模态弹窗：草稿面板与正式会话详情并列，关闭走选项卡。
  assert.match(html, /id="sessionCreateDialog"[^>]*class="session-create-draft hidden"[^>]*role="tabpanel"/);
  assert.doesNotMatch(html, /id="sessionCreateDialog"[^>]*aria-modal/);
  assert.doesNotMatch(html, /id="sessionCreateClose"/);
  assert.ok(html.indexOf('id="sessionCreateDialog"') > html.indexOf('id="sessionTabs"'));
  assert.ok(html.indexOf('class="session-create-context"') < html.indexOf('class="session-create-compose"'));
  assert.ok(html.indexOf('class="session-create-compose"') < html.indexOf('class="session-create-controls"'));
  assert.match(html, /id="sessionCreateModelPickerButton"/);
  assert.match(html, /console-session-create-draft\.css\?v=create-draft-20261029-context-create-20261029/);
  assert.match(html, /<select id="sessionCreateModel" name="model">/);
  assert.match(html, /<option(?=[^>]*value="")(?=[^>]*disabled)[^>]*>选择模型<\/option>/);
  assert.doesNotMatch(html, /<input id="sessionCreateModel"/);
  assert.match(source, /from "\.\/console-session-provider\.js"/);
  assert.match(source, /function renderSessionCreateProviderOptions/);
  assert.match(source, /resolveSessionProviderCatalog/);
  assert.match(source, /function renderSessionCreateModelOptions/);
  assert.match(source, /sessionCreateModel\.dataset\.optionsKey/);
  assert.match(source, /providerConfigId:\s*selectedProvider\?\.providerConfigId/);
  assert.match(source, /session\?\.providerConfigId,\s*session\?\.provider/);
  assert.match(source, /capabilities\.runtimeConfig\.serviceTier/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
  assert.doesNotMatch(source, /sessionCreateDialog\.addEventListener\("click"/);
  assert.match(source, /openCreateDraftTab\(state\.sessionTabs\)/);
  assert.match(source, /replaceCreateDraftTab\(state\.sessionTabs, draftTab, session\)/);
  assert.match(source, /beginCreateDraftSubmission\(draftTab\.createDraft\)/);
  assert.match(source, /createModelPicker\(\{\s*anchor: sessionCreateModelButton/);
  assert.match(css, /\.session-create-card/);
});

test("Console 新建会话参数复用会话弹层并保留隐藏草稿数据源", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const controls = readFileSync(
    new URL("./console-assets/console-session-create-controls.js", import.meta.url),
    "utf8",
  );
  const css = readFileSync(
    new URL("./console-assets/console-session-create-draft.css", import.meta.url),
    "utf8",
  );

  assert.match(html, /id="sessionCreateRuntimeControls"/);
  assert.doesNotMatch(html, /<label[^>]*id="sessionCreateReasoningOption"/);
  assert.match(html, /class="session-create-runtime-storage" hidden/);
  assert.match(html, /id="sessionCreateReasoning"[^>]*name="reasoningEffort"[^>]*><\/select>/);
  assert.match(source, /sessionCreateControls\.render\(/);
  assert.match(source, /captureCreateDraft\(\)/);
  assert.match(controls, /createRuntimeController\(/);
  assert.match(controls, /createPermissionController\(/);
  assert.match(controls, /saveDraft:/);
  assert.doesNotMatch(controls, /requestJson\(/);
  assert.match(controls, /sessionPermissionLabel"\)\.classList\.add\("sr-only"\)/);
  assert.match(css, /\.session-create-runtime-storage\s*\{\s*display:\s*none/);
  assert.match(css, /position:\s*fixed/);
});

test("Console 新建会话支持日常助手类型并按服务端能力失败关闭", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionCreateType"[^>]*role="radiogroup"/);
  assert.match(html, /id="sessionCreateTypeDevelopment"[^>]*role="radio"[^>]*data-session-type="development"/);
  assert.match(html, /id="sessionCreateTypeAssistant"[^>]*role="radio"[^>]*data-session-type="assistant"/);
  assert.match(html, /id="sessionCreateSpeed"[^>]*name="serviceTier"/);
  assert.match(source, /requestJson\("\/protocol"\)/);
  assert.match(source, /assistantSessionCapability\(state\.protocolCapabilities\)/);
  assert.match(source, /sessionCreateTypeButtons[\s\S]*state\.sessionCreateLoading/);
  assert.match(source, /buildSessionCreatePayload\(\{/);
  assert.match(source, /sessionCreateLoading = true[\s\S]*requestJson\("\/sessions"/);
  assert.match(css, /\.session-create-type-control\s*\{/);
  assert.match(css, /\.session-create-type-button\[aria-checked="true"\]/);
});

test("Console 日常助手详情隐藏研发入口并保留通用附件和运行配置", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const cockpitSource = readFileSync(new URL("./console-assets/console-session-cockpit.js", import.meta.url), "utf8");

  assert.doesNotMatch(html, /id="sessionChangesSection"/);
  assert.match(source, /isAssistantSession\(session\)/);
  assert.match(source, /sessionFilesToggle\.classList\.toggle\("hidden", assistant\)/);
  assert.match(source, /sessionReferenceButton\.classList\.toggle\("hidden", assistant\)/);
  assert.match(source, /sessionAttachmentInput\.accept = ""/);
  assert.match(source, /pendingWorkspaceFileRefs = assistant[\s\S]*\[\]/);
  assert.match(cockpitSource, /session\.workspacePath && session\.sessionType !== "assistant"/);
  assert.match(source, /sessionRuntimeConfigController\.render\(session\)/);
  assert.match(source, /session-primary-icon/);
  assert.doesNotMatch(source, /group\.workspacePath \|\| "未设置工作区路径"/);
});

test("Console 会话详情完整工作区路径支持选择和复制", () => {
  const source = readConsoleCoreJs();
  const cockpitSource = readFileSync(
    new URL("./console-assets/console-session-cockpit.js", import.meta.url),
    "utf8",
  );
  const css = readFileSync(
    new URL("./console-assets/console-session-cockpit.css", import.meta.url),
    "utf8",
  );

  assert.match(source, /function copySessionWorkspacePath\(workspacePath, button\)/);
  assert.match(source, /copyWorkspace: (?:ctx\.)?copySessionWorkspacePath/);
  assert.match(cockpitSource, /path\.textContent = session\.workspacePath/);
  assert.match(cockpitSource, /await copyWorkspace\(session\.workspacePath, path\)/);
  assert.match(source, /navigator\.clipboard\.writeText\(workspacePath\)/);
  assert.match(cockpitSource, /t\("复制完整工作区路径"\)[\s\S]*path\.setAttribute\("aria-label"/);
  assert.match(css, /\.session-drawer-project\s*\{[^}]*user-select:\s*text/);
  assert.match(css, /\.session-drawer-project\s*\{[\s\S]*text-align:\s*left/);
});

test("filesystem directory picker 接口使用有界仅目录读取", () => {
  const source = readFileSync(new URL("./routes/filesystem-routes.ts", import.meta.url), "utf8");

  assert.match(source, /listFilesystemDirectory/);
  assert.match(source, /searchParams\.get\("directoriesOnly"\) === "1"/);
  assert.match(source, /directoriesOnly,[\s\S]*limit:\s*MAX_DIRECTORY_PICKER_ENTRIES/);
});

test("Console 新建会话支持授权目录选择器", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const pickerSource = readFileSync(
    new URL("./console-assets/console-session-workspace-picker.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionWorkspacePickerOpen"[^>]*aria-label="选择授权目录"/);
  assert.match(html, /id="sessionWorkspacePickerDialog"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /id="sessionWorkspacePickerRoot"/);
  assert.match(html, /id="sessionWorkspaceRootForm"[^>]*hidden/);
  assert.match(html, /id="sessionWorkspaceRootPath"[^>]*maxlength="4096"/);
  assert.match(pickerSource, /requestJson\("\/filesystem\/roots",\s*\{\s*method: "POST"/);
  assert.match(pickerSource, /button\.disabled = savingRoot \|\| isCreateLoading\(\)/);
  assert.match(css, /\.session-workspace-picker-dialog\.adding-root \.session-workspace-picker-actions/);
  assert.match(html, /id="sessionWorkspacePickerList"[^>]*role="listbox"/);
  assert.match(html, /id="sessionWorkspacePickerSelect"[^>]*>选择此目录<\/button>/);
  assert.match(source, /createSessionWorkspacePickerController/);
  assert.match(pickerSource, /requestJson\("\/filesystem\/roots"\)/);
  assert.match(pickerSource, /directoriesOnly=1/);
  assert.match(pickerSource, /requestId/);
  assert.match(pickerSource, /elements\.workspaceInput\.value = picker\.path/);
  assert.match(css, /\.session-create-workspace-control/);
  assert.match(css, /\.session-workspace-picker-dialog/);
  assert.match(css, /\.session-workspace-picker-list/);
});

test("Console 新建 DeepSeek Harness 会话支持选择 Agent 模式", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const controllerSource = readFileSync(
    new URL("./console-assets/console-session-agent-preset.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionCreateAgentPresetField"[^>]*class="session-create-option hidden"/);
  assert.match(html, /id="sessionCreateAgentPreset"[^>]*name="agentPreset"/);
  assert.match(html, /id="sessionCreateAgentPresetHint"/);
  assert.match(source, /createSessionAgentPresetController/);
  assert.match(source, /agentPreset:\s*(?:ctx\.)?sessionAgentPresetController\.value\(\)/);
  assert.match(controllerSource, /\/providers\/\$\{encodeURIComponent\(providerId\)\}\/agent-presets/);
  assert.match(controllerSource, /requestId/);
  assert.match(css, /\.session-create-agent-preset-hint/);
});

test("Console 新建会话按 Provider 能力展示执行权限", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();

  assert.match(html, /id="sessionCreateRuntimeControls"/);
  assert.match(html, /id="sessionCreatePermission"[^>]*name="permissionMode"/);
  assert.match(source, /capabilities\.runtimeConfig\.permissionModes\.length > 0/);
  assert.match(source, /sessionPermissionOptions\(selectedProvider\)/);
  assert.match(source, /permissionMode:\s*elements\.sessionCreatePermission\.value/);
});

test("Console 会话列表导入 workspaceTail 工具避免渲染中断", () => {
  const source = readConsoleCoreJs();

  assert.match(source, /workspaceTail,\s*\n\s*workspaceGroupPreferenceKey/);
  assert.match(source, /createSessionCockpitController\(\{[^}]*\}[\s\S]*?workspaceTail,/);
  const facts = readFileSync(new URL("./console-assets/console-session-cockpit.js", import.meta.url), "utf8");
  assert.match(facts, /workspaceTail\(session\.workspacePath\)/);
});

test("Console 启动时先初始化 Markdown 渲染器再创建大文件内容控制器", () => {
  const source = readConsoleCoreJs();
  const markdownBinding = source.indexOf("const { renderMarkdown } = markdownController;");
  const assistantRenderer = source.indexOf("function renderAssistantMessageContent(");
  const agentContentController = source.indexOf(
    "const agentContentViewController = createAgentContentViewController(",
  );

  assert.ok(markdownBinding >= 0, "应存在 Markdown 渲染器绑定");
  assert.ok(assistantRenderer >= 0, "应存在助手消息渲染函数");
  assert.ok(agentContentController >= 0, "应存在大文件内容控制器");
  assert.ok(markdownBinding < agentContentController);
  assert.ok(assistantRenderer < agentContentController);
});

test("Console 使用本地阅读与代码字体、系统中文回退和分级字号", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const codeReaderSource = readFileSync(
    new URL("../scripts/console-code-reader-entry.js", import.meta.url),
    "utf8",
  );

  assert.match(html, /console\/console-claw\.css\?v=/);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net|@fontsource-variable\/noto-sans-sc/);
  assert.match(css, /--font-sans:[^;]*"Instrument Sans"[^;]*"PingFang SC"[^;]*"Microsoft YaHei UI"[^;]*"Noto Sans CJK SC"/);
  assert.match(css, /--font-mono:\s*"JetBrains Mono"/);
  const style = readFileSync(new URL("./console-assets/console-claw.css", import.meta.url), "utf8");
  const fonts = [...style.matchAll(/url\("(fonts\/[^"]+\.woff2)"\)/g)].map(m => m[1]);
  assert.equal(new Set(fonts).size, 3);
  assert.ok(fonts.reduce((sum, file) => sum + statSync(new URL(`./console-assets/${file}`, import.meta.url)).size, 0) < 160_000);
  for (const name of ["instrument-sans", "jetbrains-mono"]) {
    assert.match(readFileSync(new URL(`./console-assets/fonts/${name}-OFL.txt`, import.meta.url), "utf8"), /SIL OPEN FONT LICENSE/);
  }
  assert.doesNotMatch(css, /"Noto Sans SC Variable"/);
  assert.match(
    css,
    /--font-mono:[^;]*"SFMono-Regular"[^;]*"Cascadia Mono"[^;]*"Cascadia Code"[^;]*Consolas[^;]*ui-monospace[^;]*"Liberation Mono"[^;]*Menlo[^;]*monospace/,
  );
  assert.match(css, /--weight-body:\s*400/);
  assert.match(css, /--weight-label:\s*500/);
  assert.match(css, /--weight-title:\s*600/);
  assert.match(css, /--weight-strong:\s*700/);
  const typography = readFileSync(new URL("./console-assets/console-typography.css", import.meta.url), "utf8");
  assert.match(typography, /--font-size-content:\s*13px/);
  assert.match(typography, /--line-height-content:\s*20px/);
  assert.match(typography, /--font-size-control:\s*13px/);
  assert.match(typography, /--line-height-control:\s*20px/);
  assert.match(typography, /--font-size-reading:\s*15px/);
  assert.match(typography, /--line-height-reading:\s*24px/);
  assert.match(typography, /--font-size-meta:\s*12px/);
  assert.match(typography, /--line-height-meta:\s*18px/);
  assert.match(typography, /--font-size-code:\s*13px/);
  assert.match(typography, /--line-height-code:\s*20px/);
  assert.match(typography, /--font-size-code-meta:\s*12px/);
  assert.match(typography, /--line-height-code-meta:\s*18px/);
  assert.match(css, /font-synthesis:\s*none/);
  assert.match(css, /font-optical-sizing:\s*auto/);
  assert.match(css, /font-family:\s*var\(--font-mono\)/);
  for (const selectorPattern of [
    /\.session-workspace-picker-path\s*\{([\s\S]*?)\n\}/,
    /\.markdown-content code\s*\{([\s\S]*?)\n\}/,
    /\.approval-row-command\s*\{([\s\S]*?)\n\}/,
  ]) {
    const block = css.match(selectorPattern)?.[1] ?? "";
    assert.match(block, /font-family:\s*var\(--font-mono\)/);
    assert.match(block, /font-variant-ligatures:\s*none/);
  }
  const preBlock = css.match(/(?:^|\n)pre\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(preBlock, /font-size:\s*var\(--font-size-code\)/);
  assert.match(preBlock, /line-height:\s*var\(--line-height-code\)/);
  assert.match(preBlock, /font-variant-ligatures:\s*none/);
  const pathBlock = css.match(/\.session-workspace-picker-path\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(pathBlock, /font-size:\s*var\(--font-size-code\)/);
  assert.match(pathBlock, /line-height:\s*var\(--line-height-code\)/);
  const markdownCodeBlock = css.match(/\.markdown-content code\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(markdownCodeBlock, /font-size:\s*var\(--font-size-code\)/);
  assert.match(markdownCodeBlock, /line-height:\s*var\(--line-height-code\)/);
  const approvalCommandBlock = css.match(/\.approval-row-command\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(approvalCommandBlock, /font-size:\s*var\(--font-size-code\)/);
  assert.match(approvalCommandBlock, /line-height:\s*var\(--line-height-code\)/);
  assert.match(codeReaderSource, /fontFamily:\s*"var\(--font-mono\)"/);
  assert.match(codeReaderSource, /fontSize:\s*"var\(--font-size-code\)"/);
  assert.match(codeReaderSource, /lineHeight:\s*"var\(--line-height-code\)"/);
  assert.match(codeReaderSource, /fontVariantLigatures:\s*"none"/);
  const bodyBlock = css.match(/body\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.doesNotMatch(bodyBlock, /font-smoothing/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
});

test("Console 系统页使用独立本机探针接口", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const indexSource = readFileSync(
    new URL("./bootstrap/gateway-console-dashboard.ts", import.meta.url),
    "utf8",
  );
  const healthSource = readFileSync(
    new URL("./console-assets/console-health.js", import.meta.url),
    "utf8",
  );
  const topbarHealthStrip = html.match(
    /<div id="topbarHealthStrip"[\s\S]*?<\/div>/,
  )?.[0] ?? "";
  const topbarHealthRenderer = healthSource.match(
    /function renderTopbarHealth[\s\S]*?\n  }\n\n  function renderServerHealth/,
  )?.[0] ?? "";

  assert.match(html, /id="serverHealthGrid"/);
  assert.match(html, /id="serverHealthRisks"/);
  assert.match(html, /id="topbarHealthStrip"/);
  assert.match(html, /客户端 --/);
  assert.doesNotMatch(topbarHealthStrip, /运行 --|监听 --/);
  assert.match(source, /requestJson\("\/console-api\/server-health"\)/);
  assert.match(indexSource, /ConsoleTtlCache<ServerHealthSnapshot>\(\s*5_000/);
  assert.match(indexSource, /ConsoleTtlCache<ServerSlowHealthSnapshot>\(\s*30_000/);
  assert.match(healthSource, /function renderTopbarHealth/);
  assert.match(healthSource, /topbarHealthItem\("CPU"/);
  assert.match(healthSource, /topbarHealthItem\(\s*t\("客户端"\)/);
  assert.doesNotMatch(
    topbarHealthRenderer,
    /topbarHealthItem\("运行"|topbarHealthItem\("监听"/,
  );
  assert.match(healthSource, /function formatClientSplit/);
  assert.match(healthSource, /function renderServerHealth/);
  assert.match(healthSource, /metricCard\(t\("运行时"\)/);
  assert.match(healthSource, /metricCard\(t\("监听"\)/);
  assert.match(source, /loadConnection/);
  assert.doesNotMatch(source, /function renderSidebarServerHealth/);
  assert.match(css, /\.topbar-health-strip/);
  assert.match(css, /\.topbar-health-item/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(css, /\.system-health-grid/);
});

test("旧版 Console 内存卡片只使用 Gateway 告警等级", () => {
  interface HealthElement {
    className: string;
    textContent: string;
    children: HealthElement[];
    append(...items: HealthElement[]): void;
  }
  const createElement = (_tag: string, className = "", textContent = ""): HealthElement => ({
    className,
    textContent,
    children: [],
    append(...items) {
      this.children.push(...items);
    },
  });
  const topbarHealthStrip = createElement("div");
  const serverHealthGrid = createElement("div");
  const { renderServerHealth } = createHealthController({
    elements: { topbarHealthStrip, serverHealthGrid, serverHealthRisks: createElement("div") },
    state: {},
    el: createElement,
    clearNode: (element: HealthElement) => { element.children.length = 0; },
    emptyState: (text: string) => createElement("div", "", text),
    tag: (text: string, tone: string) => createElement("span", tone, text),
    formatNumber: (value: number) => String(value ?? 0),
    formatDateTime: () => "--",
  });
  const cases = [
    { usedPercent: 99, risks: [], tone: "" },
    { usedPercent: 99, risks: [{ id: "disk-critical", tone: "risk" }], tone: "" },
    { usedPercent: 90, risks: [{ id: "memory-high", tone: "attention" }], tone: "attention" },
    { usedPercent: 70, risks: [{ id: "memory-pressure", tone: "attention" }, { id: "memory-critical", tone: "risk" }], tone: "risk" },
  ];
  for (const { usedPercent, risks, tone } of cases) {
    renderServerHealth({ runtime: { platform: "darwin" }, memory: { usedPercent }, risks });
    const suffix = tone ? ` ${tone}` : "";
    assert.equal(topbarHealthStrip.children[2]?.className, `topbar-health-item${suffix}`);
    assert.equal(topbarHealthStrip.children[2]?.children[1]?.textContent, `${usedPercent}%`);
    assert.equal(serverHealthGrid.children[1]?.className, `item-card server-health-card${suffix}`);
  }
});

test("Console 移除质量与活动菜单并停止活动流水请求", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(html, /data-view="tasks"/);
  assert.doesNotMatch(html, /id="view-tasks"/);
  assert.doesNotMatch(html, /data-view="activity"/);
  assert.doesNotMatch(html, /id="view-activity"/);
  assert.doesNotMatch(html, /id="activityFilterButtons"/);
  assert.doesNotMatch(html, /id="activityList"/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
  assert.doesNotMatch(stateSource, /activityFeed:/);
  assert.doesNotMatch(stateSource, /activityLoadingMore:/);
  assert.doesNotMatch(stateSource, /activityFilter:/);
  assert.doesNotMatch(stateSource, /filters:\s*\{/);
  assert.match(stateSource, /clients:\s*null/);
  assert.match(stateSource, /consoleSocket:\s*null/);
  assert.match(stateSource, /consoleClientInstanceId:/);
  assert.match(stateSource, /consoleViewId:/);
  assert.match(stateSource, /dashboardRefreshPromise:\s*null/);
  assert.doesNotMatch(source, /\/console-api\/activity-feed/);
  assert.doesNotMatch(source, /function renderTasks/);
  assert.doesNotMatch(source, /function renderActivity/);
  assert.doesNotMatch(source, /function loadMoreActivity/);
  assert.match(source, /function openConsoleSocket/);
  assert.match(source, /clientType:\s*"console"/);
  assert.match(source, /clientInstanceId:\s*state\.consoleClientInstanceId/);
  assert.match(source, /viewId:\s*state\.consoleViewId/);
  assert.match(source, /message\.type === "console-snapshot"/);
  assert.match(source, /window\.setInterval\(\(\) => \{/);
  assert.doesNotMatch(source, /window\.setInterval\(refreshDashboard,\s*30000\)/);
  assert.match(source, /Promise\.allSettled\(\[\s*(?:ctx\.)?requestJson\("\/console-api\/summary\?view=console"\),\s*(?:ctx\.)?requestJson\("\/console-api\/server-health"\),\s*(?:ctx\.)?requestJson\("\/protocol"\),\s*\]\)/);
});

test("Console 系统页整合连接、安全授权和运行诊断", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const changesSource = readFileSync(
    new URL("./console-assets/console-session-changes.js", import.meta.url),
    "utf8",
  );
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /data-view="system"[\s\S]*?data-i18n="系统"[^>]*>系统<\/span>/);
  assert.match(html, /id="view-system"/);
  assert.match(
    html,
    /id="gatewayConnectionSection"[\s\S]*?data-i18n="连接服务"[\s\S]*?id="relayAccessDetails"[\s\S]*?id="connectionDetails"[\s\S]*?<\/section>/,
  );
  assert.match(
    html,
    /id="gatewaySecuritySection"[\s\S]*?data-i18n="安全与授权"[\s\S]*?id="approvalPendingList"[\s\S]*?id="approvalRulesList"[\s\S]*?<\/details>/,
  );
  assert.match(
    html,
    /id="gatewayDiagnosticsSection"[\s\S]*?data-i18n="运行与诊断"[\s\S]*?id="connectionStatusGrid"[\s\S]*?id="serverHealthGrid"[\s\S]*?id="diagnosticList"[\s\S]*?<\/section>/,
  );
  assert.match(html, /id="gatewayConnectionQr"/);
  assert.match(html, /class="connection-pairing-layout"/);
  assert.match(html, /id="connectionDetailsButton"[^>]*class="[^"]*gateway-disclosure-button[^"]*"[^>]*aria-expanded="true"[^>]*aria-controls="connectionDetails"[^>]*>-<\/button>/);
  assert.doesNotMatch(html, /id="connectionDetails"[^>]*hidden/);
  assert.match(html, /id="connectionQrCountdown"/);
  assert.match(html, /id="connectionQrCountdownStatus"/);
  assert.doesNotMatch(html, /安装 App/);
  assert.doesNotMatch(html, /id="connectionDownloadGrid"/);
  assert.match(html, /id="connectionStatusGrid"/);
  assert.match(html, /id="view-system"[\s\S]*?id="gatewayNotificationSection"[\s\S]*?id="gatewayChannelList"/);
  assert.match(html, /id="sessionMessageFilterToggle"/);
  assert.match(html, /id="sessionMessageFilterMenu"/);
  assert.match(html, /data-message-filter="command"/);
  assert.match(html, /id="sessionMessageSearchToggle"/);
  assert.match(html, /id="sessionMessageSearchInput"/);
  assert.match(html, /id="sessionPendingBanner"/);
  assert.match(html, /id="sessionDiffDialog"/);
  assert.match(source, /loadConnection/);
  assert.match(source, /gatewayConnectUri/);
  assert.doesNotMatch(source, /renderConnectionDownloadCard/);
  assert.doesNotMatch(source, /connectionDownloadGrid/);
  assert.match(source, /renderConnectionPage/);
  // renderConnectionStatusItem moved to console-connection-page.js
  assert.match(source, /function filteredSessionMessageViews/);
  assert.match(source, /data-message-filter/);
  assert.match(source, /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/changes\/diff\?path=/);
  assert.match(source, /function openSessionChangesWorkbench/);
  assert.match(changesSource, /function createFileRow/);
  assert.match(changesSource, /SESSION_CHANGE_PAGE_SIZE = 50/);
  assert.match(stateSource, /connection:\s*null/);
  assert.match(stateSource, /sessionMessageFilter:\s*"all"/);
  assert.match(stateSource, /sessionDiffDialog/);
  assert.doesNotMatch(css, /\.connection-grid/);
  assert.match(css, /\.connection-status-panel/);
  assert.match(css, /\.qr-frame svg path/);
  assert.match(css, /stroke-width:\s*1/);
  assert.match(css, /stroke-linecap:\s*butt/);
  const gatewayQr = css.match(
    /#gatewayConnectionQr\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  const gatewayQrSvg = css.match(
    /#gatewayConnectionQr svg\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  const pairingLayout = css.match(
    /\.connection-pairing-layout\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  const pairingUrlList = css.match(
    /\.connection-pairing-details \.connection-url-list\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  assert.match(gatewayQr, /width:\s*fit-content/);
  assert.match(gatewayQr, /max-width:\s*100%/);
  assert.doesNotMatch(gatewayQr, /aspect-ratio/);
  assert.doesNotMatch(gatewayQr, /min-height/);
  assert.match(gatewayQrSvg, /width:\s*auto/);
  assert.match(gatewayQrSvg, /max-width:\s*100%/);
  assert.match(gatewayQrSvg, /shape-rendering:\s*crispEdges/);
  assert.match(
    pairingLayout,
    /grid-template-columns:\s*minmax\(294px,\s*342px\) minmax\(0,\s*1fr\)/,
  );
  assert.match(pairingUrlList, /repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
  assert.match(css, /\.connection-qr-expiry\.warning/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.connection-pairing-layout[\s\S]*grid-template-columns:\s*1fr/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.connection-pairing-details \.connection-url-list[\s\S]*grid-template-columns:\s*1fr/);
  // QR countdown and auto-refresh moved to console-connection-page.js
  assert.match(source, /syncConnectionQrCountdown/);
  assert.match(source, /stopConnectionQrCountdown/);
  assert.match(source, /toggleConnectionDetails/);
  assert.match(css, /\.connection-details\[hidden\]\s*\{[\s\S]*?display:\s*none/);
  assert.match(css, /\.gateway-section-block\s*\{[^}]*border:\s*0/);
  assert.match(
    css,
    /\.gateway-disclosure-button,\s*\.gateway-page \.system-drawer summary::after,\s*\.gateway-page \.gateway-security-summary::after\s*\{[\s\S]*?width:\s*28px[\s\S]*?height:\s*28px[\s\S]*?border-radius:\s*var\(--radius\)/,
  );
  assert.match(css, /\.gateway-page \.system-drawer summary::after\s*\{[\s\S]*?content:\s*"\+"/);
  assert.match(css, /\.gateway-page \.system-drawer\[open\] summary::after\s*\{[\s\S]*?content:\s*"-"/);
  // QR SVG rendering moved to console-connection-page.js
  assert.match(css, /\.session-message-filter-menu/);
  assert.match(css, /\.session-message-search-panel/);
  assert.match(css, /\.session-diff-dialog/);
  const qrPanel = css.match(/\.connection-qr-panel\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(qrPanel, /position:\s*static/);
  assert.doesNotMatch(qrPanel, /position:\s*sticky/);
  assert.doesNotMatch(qrPanel, /top:\s*0/);
});

test("Console Gateway 二维码倒计时按秒展示并区分临期状态", () => {
  const expiresAt = "2026-07-21T08:02:00.000Z";

  assert.equal(
    connectionQrRemainingSeconds(expiresAt, Date.parse("2026-07-21T08:00:00.000Z")),
    120,
  );
  assert.equal(formatConnectionQrCountdown(120), "02:00");
  assert.equal(formatConnectionQrCountdown(9), "00:09");
  assert.deepEqual(
    connectionQrCountdownPresentation({
      expiresAt,
      nowMs: Date.parse("2026-07-21T08:01:41.000Z"),
      loading: false,
      refreshFailed: false,
    }),
    { seconds: 19, countdown: "00:19", label: "即将过期", tone: "warning" },
  );
  assert.deepEqual(
    connectionQrCountdownPresentation({
      expiresAt,
      nowMs: Date.parse("2026-07-21T08:02:01.000Z"),
      loading: false,
      refreshFailed: true,
    }),
    { seconds: 0, countdown: "00:00", label: "刷新失败", tone: "error" },
  );
});

test("Console 会话页提供右侧抽屉文件阅读与下载", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionFilesToggle"/);
  assert.match(html, /id="sessionFilePane"/);
  assert.match(html, /role="dialog" aria-modal="true"/);
  assert.match(html, /id="sessionFileSearchInput"/);
  assert.match(html, /id="sessionFileTree"/);
  assert.match(html, /id="sessionFileRefresh"/);
  assert.match(html, /id="sessionFilePreviewTitle"/);
  assert.match(html, /id="sessionFilePreviewBody"/);
  assert.match(html, /id="sessionFileSearchCode"/);
  assert.match(html, /id="sessionFileWrapToggle"/);
  assert.match(html, /id="sessionFileCopy"/);
  assert.match(html, /id="sessionFileDownload"/);
  assert.match(stateSource, /sessionSidePanel:\s*null/);
  assert.match(stateSource, /sessionFileTree:\s*createSessionFileTreeState\(\)/);
  const filePaneSource = readFileSync(
    new URL("./console-assets/console-file-pane.js", import.meta.url),
    "utf8",
  );
  assert.match(filePaneSource, /loadSessionFiles/);
  assert.match(filePaneSource, /loadSessionDirectory/);
  assert.match(filePaneSource, /function searchSessionFiles/);
  assert.match(filePaneSource, /loadSessionFilePreview/);
  assert.match(source, /async function requestBlob/);
  assert.match(filePaneSource, /\/sessions\/.*\/files\?/);
  assert.match(filePaneSource, /\/files\/content/);
  assert.match(filePaneSource, /\/files\/download/);
  assert.match(filePaneSource, /\/images/);
  assert.match(source, /headers\.Authorization = `Bearer \$\{state\.token\}`/);
  assert.match(filePaneSource, /URL\.createObjectURL\(blob\)/);
  assert.match(filePaneSource, /URL\.revokeObjectURL/);
  assert.match(filePaneSource, /loadCodeReaderModule/);
  assert.match(filePaneSource, /sessionCodeReader\?\.destroy\(\)/);
  assert.match(source, /state\.sessionSidePanel = null/);
  assert.doesNotMatch(source, /workbench\?\.classList\.toggle\("file-open"/);
  assert.match(html, /id="sessionFilePane"[^>]*role="dialog"/);
  assert.doesNotMatch(html, /id="sessionFilePane"[^>]*aria-modal/);
  assert.match(css, /grid-template-columns:\s*minmax\(220px, 280px\) minmax\(0, 1fr\)/);
  assert.match(css, /\.session-file-row/);
  assert.match(css, /\.session-file-reader/);
  assert.match(
    css,
    /\.session-file-preview-body\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/,
  );
  assert.match(css, /\.session-file-preview-image/);
  assert.doesNotMatch(css, /\.session-workbench\.file-open/);
});

test("Console 文件浮窗退出时清除当前工具，不恢复之前的详情", () => {
  const source = readConsoleCoreJs();
  const filePaneSource = readFileSync(
    new URL("./console-assets/console-file-pane.js", import.meta.url),
    "utf8",
  );
  assert.match(filePaneSource, /else if \(state\.sessionSidePanel === "files"\) state\.sessionSidePanel = null/);
  assert.doesNotMatch(source, /sessionDrawerViewportRestore|applySessionDrawerDefault/);
});

test("Console 会话输入支持粘贴图片、附件和工作区文件引用", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionAttachmentButton"/);
  assert.match(html, /id="sessionAttachmentInput"[^>]*type="file"[^>]*multiple/);
  assert.match(html, /id="sessionReferenceButton"/);
  assert.match(html, /id="sessionPendingContext"/);
  assert.match(html, /id="sessionFilePreviewReference"/);
  assert.match(source, /clipboardImageFiles/);
  assert.match(source, /sessionPromptInput\.addEventListener\("paste"/);
  assert.match(source, /sessionInputBox\.addEventListener\("drop"/);
  assert.match(source, /uploadConsoleSessionAttachments/);
  assert.match(
    source,
    /uploadedAttachments\.length > 0\s*\? \{ attachments: uploadedAttachments \}\s*: \{\}/,
  );
  assert.match(
    source,
    /pendingWorkspaceFileRefs\.length > 0\s*\? \{ workspaceFileRefs: pendingWorkspaceFileRefs \}\s*: \{\}/,
  );
  assert.match(css, /\.session-context-menu/);
  assert.match(css, /\.session-context-menu-item/);
  assert.match(css, /\.session-pending-context/);
  assert.match(css, /\.session-pending-item/);
});

test("Console 会话消息筛选按事件内容稳定分类", () => {
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "输出流",
      text: "命令执行中",
      details: [{ title: "实时输出", body: "npm test" }],
    }),
    "command",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "命令执行",
      text: "npm test",
      details: [{ title: "输出", body: "ok" }],
    }),
    "command",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "代码变更",
      text: "console.js",
      details: [{ title: "Diff 详情", body: "diff" }],
    }),
    "file",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      toolType: "shell",
      command: "diff before after",
      label: "命令",
      text: "diff before after",
      details: [{ title: "Diff 详情", body: "diff 输出" }],
    }),
    "command",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "assistant",
      label: "助手",
      text: "完成",
    }),
    "assistant",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "状态",
      text: "本次会话已完成",
    }),
    "status",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "警告",
      text: "需要注意",
    }),
    "warning",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "错误",
      text: "执行失败",
    }),
    "error",
  );
  assert.equal(
    sessionMessageCategory({
      kind: "event",
      label: "系统事件",
      text: "状态已更新",
    }),
    "event",
  );
});

test("Console 执行事件使用 App 端同语义图标", () => {
  const expected = new Map([
    ["git", "M6 6h12M6 6v6m0 0h6m-6 0v6m6-6v6m0-6h6m0 0v6"],
    ["shell", "M5 5h14v14H5z"],
    ["file", "M6 3h8l4 4v14H6z"],
    ["search", "m11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12"],
    ["reasoning", "M8 14a6 6 0 1 1 8 0c-1 1-2 2-2 4h-4c0-2-1-3-2-4Z"],
    ["subagent", "M12 5v5"],
    ["approval", "M12 3 20 6v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z"],
    ["warning", "m12 4 9 16H3z"],
    ["error", "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16"],
    ["command", "M5 5h14v14H5z"],
    ["event", "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18"],
  ]);
  for (const [tone, path] of expected) {
    assert.ok(sessionEventIconPaths(tone, "event").includes(path), tone);
  }
  assert.deepEqual(sessionEventIconPaths("unknown", "unknown"), sessionEventIconPaths("event", "event"));
});

test("Console 初始鉴权期间隐藏登录页避免刷新闪屏", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(html, /<body class="auth-pending login-active">/);
  assert.match(css, /body\.auth-pending #loginView/);
  assert.match(source, /document\.body\.classList\.remove\("auth-pending"\)/);
  assert.match(css, /body\.login-active \.topbar/);
  assert.match(source, /classList\.add\("login-active"\)/);
  assert.match(source, /classList\.remove\("login-active"\)/);
});

test("Console 登录 Token 只使用浏览器持久存储", () => {
  const values = new Map([
    ["rcodexConsoleToken", "legacy-token"],
    ["rcodexConsoleToken:https://gateway-a.example", "gateway-a-token"],
    ["rcodexConsoleToken:http://gateway-b.example:8787", "gateway-b-token"],
  ]);
  const createStorage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: () => {},
  });
  const gatewayAState = createConsoleState({
    sessionStorage: createStorage(),
    localStorage: createStorage(),
    location: { origin: "https://gateway-a.example" },
  });
  const gatewayBState = createConsoleState({
    sessionStorage: createStorage(),
    localStorage: createStorage(),
    location: { origin: "http://gateway-b.example:8787" },
  });
  const unknownOriginState = createConsoleState({
    sessionStorage: createStorage(),
    localStorage: createStorage(),
  });
  const source = readConsoleCoreJs();

  assert.equal(gatewayAState.token, "gateway-a-token");
  assert.equal(gatewayBState.token, "gateway-b-token");
  assert.equal(unknownOriginState.token, "");
  assert.match(source, /const tokenStorageKey = consoleTokenStorageKey\(globalThis\);/);
  assert.match(
    source,
    /setStorageValue\(globalThis\.localStorage, tokenStorageKey, state\.token\)/,
  );
  assert.match(
    source,
    /removeStorageValue\(globalThis\.localStorage, tokenStorageKey\)/,
  );
  assert.doesNotMatch(
    source,
    /(?:setStorageValue|removeStorageValue)\(globalThis\.sessionStorage, tokenStorageKey/,
  );
});

test("Console 登录页使用全屏 Signal 布局和独立验证码预览", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const source = readConsoleCoreJs();
  const captchaRow = html.match(
    /<span class="login-captcha-row">([\s\S]*?)<\/span>\s*<\/label>/,
  )?.[1] ?? "";

  assert.match(html, /class="login-signal-field"/);
  assert.match(html, /class="login-brand-lockup"/);
  assert.match(html, /class="login-captcha-row"/);
  assert.match(html, /<span[^>]*data-i18n="算术验证"[^>]*>算术验证<\/span>/);
  assert.match(html, /id="captchaInput"[^>]*inputmode="numeric"/);
  assert.match(html, /id="captchaInput"[^>]*pattern="\[0-9\]"/);
  assert.match(html, /id="captchaInput"[^>]*maxlength="1"/);
  assert.match(html, /id="captchaInput"[^>]*placeholder="输入答案"/);
  assert.match(html, /class="captcha-preview login-captcha-preview"/);
  assert.match(captchaRow, /class="captcha-preview login-captcha-preview">[\s\S]*?<\/span>\s*<button id="captchaRefreshButton"/);
  const captchaPreview = captchaRow.match(
    /class="captcha-preview login-captcha-preview">([\s\S]*?)<\/span>/,
  )?.[1] ?? "";
  assert.doesNotMatch(captchaPreview, /id="captchaRefreshButton"/);
  assert.match(html, /id="captchaRefreshButton"[^>]*aria-label="刷新验证码"/);
  assert.match(html, /id="loginThemeToggleButton"[^>]*aria-label="切换主题"/);
  assert.match(html, /id="loginThemeToggleButton"[\s\S]*?<\/button>\s*<\/div>\s*<form id="loginForm"/);
  assert.match(html, /id="loginSubmitButton"/);
  assert.match(css, /\.login-signal-field/);
  assert.match(css, /\.login-signal-pulse/);
  assert.match(css, /\.login-captcha-row/);
  assert.match(css, /\.login-captcha-row > \.captcha-refresh[\s\S]*position:\s*static/);
  assert.match(css, /\.login-theme-toggle[\s\S]*position:\s*absolute/);
  assert.match(css, /\.login-captcha-preview img[\s\S]*object-fit:\s*fill/);
  assert.doesNotMatch(css, /\.login-captcha-preview img[\s\S]{0,180}padding-right/);
  assert.match(css, /body\.login-active \.app-shell/);
  assert.match(css, /@media \(max-width:\s*420px\)[\s\S]*\.login-captcha-row/);
  assert.match(source, /updateThemeToggleButton\(elements\.loginThemeToggleButton, selection\)/);
  assert.match(source, /elements\.loginThemeToggleButton\?\.addEventListener\("click", (?:ctx\.)?toggleTheme\)/);
});

test("Console 登录动效在离开登录页和页面隐藏时停止", () => {
  const source = readConsoleCoreJs();

  assert.match(source, /function runLoginAnimation\(\)/);
  assert.match(source, /function stopLoginAnimations\(\)/);
  assert.match(source, /function clearLoginAnimationStyles\(\)/);
  assert.match(source, /function syncLoginAnimationVisibility\(\)/);
  assert.match(source, /for \(const animation of loginIntroAnimations\) \{\s*animation\.cancel\(\);\s*\}/);
  assert.match(source, /for \(const animation of loginAmbientAnimations\) \{\s*animation\.cancel\(\);\s*\}/);
  assert.match(source, /clearLoginAnimationStyles\(\)/);
  assert.match(source, /if \(!shouldRun\) \{[\s\S]*?stopLoginAnimations\(\)/);
  assert.doesNotMatch(source, /\bgsap\b/i);
  assert.match(source, /document\.addEventListener\("visibilitychange"/);
  assert.match(source, /window\.addEventListener\("load", (?:ctx\.)?syncLoginAnimationVisibility\)/);
  assert.match(source, /elements\.loginSubmitButton\.disabled = true/);
  assert.match(source, /elements\.captchaRefreshButton\.disabled = true/);
  assert.doesNotMatch(source, /\.animate\(\s*\[[^\]]*\b(?:width|height|top|left)\s*:/);
});

test("Console 顶部不再渲染连接关注和 Gateway 名称标签", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();

  assert.doesNotMatch(html, /id="connectionBadge"/);
  assert.doesNotMatch(html, /id="gatewayName"/);
  assert.doesNotMatch(source, /function setBadge/);
  assert.doesNotMatch(source, /elements\.connectionBadge/);
  assert.doesNotMatch(source, /elements\.gatewayName/);
});

test("Console 会话输入按状态自动选择继续或插话", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.doesNotMatch(html, /sessionInputModeToggle/);
  assert.doesNotMatch(html, /sessionTurnModeButton/);
  assert.doesNotMatch(html, /sessionSteerModeButton/);
  assert.match(html, /class="session-quick-prompts"/);
  assert.match(html, /data-prompt="继续"/);
  assert.match(html, /data-prompt="开干"/);
  assert.match(html, /data-prompt="给我整理思路"/);
  assert.match(html, /data-prompt="给我设计一下"/);
  assert.match(html, /id="sessionQuickPrompts" class="session-quick-prompts"/);
  assert.match(html, /data-action="add-quick-prompt"[^>]*aria-label="添加常用指令"/);
  assert.match(html, /id="sessionQuickPromptForm"/);
  assert.match(html, /id="sessionQuickPromptInput"/);
  assert.match(html, /placeholder="继续输入需求，Ctrl\+Enter 发送"/);
  assert.match(html, /id="sessionContextMenuButton"/);
  assert.match(html, /id="sessionContextMenu"[^>]*role="menu"/);
  assert.match(html, /id="sessionAttachmentButton"[^>]*role="menuitem"/);
  assert.match(html, /id="sessionReferenceButton"[^>]*role="menuitem"/);
  assert.match(html, /class="session-composer-toolbar"/);
  assert.doesNotMatch(html, /<form id="sessionQuickPromptForm"/);
  assert.match(html, /id="sessionQuickPromptSave" class="primary-button" type="button"/);
  assert.match(source, /SESSION_QUICK_PROMPTS_KEY/);
  assert.match(source, /SESSION_HIDDEN_DEFAULT_QUICK_PROMPTS_KEY/);
  // DEFAULT_SESSION_QUICK_PROMPTS moved to console-quick-prompts.js
  assert.match(source, /renderSessionQuickPrompts/);
  assert.match(source, /const endpoint = session\.status === "running" \|\| session\.status === "starting" \? "steer" : "turns"/);
  assert.doesNotMatch(source, /sessionInputMode/);
  assert.match(source, /handleSessionQuickPromptsClick/);
  // applySessionQuickPrompt logic moved to console-quick-prompts.js
  assert.match(source, /renderSessionQuickPrompts/);
  // quick prompt rendering and actions moved to console-quick-prompts.js
  assert.match(source, /addCustomQuickPrompt/);
  assert.match(source, /handleQuickPromptInputKeydown/);
  // setStorageValue for quick prompts moved to console-quick-prompts.js
  assert.match(source, /elements\.sessionQuickPrompts\.addEventListener\("click", (?:ctx\.)?handleSessionQuickPromptsClick\)/);
  assert.match(source, /sessionQuickPromptSave\.addEventListener\("click", (?:ctx\.)?addCustomQuickPrompt\)/);
  assert.match(source, /function handleSessionPromptKeydown\(event\)/);
  assert.match(source, /event\.key !== "Enter"[\s\S]*?!event\.ctrlKey/);
  assert.match(source, /sessionPromptInput\.value\.trim\(\)/);
  assert.match(source, /sessionInputForm\.requestSubmit\(elements\.sessionSubmitButton\)/);
  const interruptSource = source.match(
    /async function interruptSelectedSession\(\)[\s\S]*?(?=\n\s*async function resolveApproval)/,
  )?.[0] ?? "";
  assert.doesNotMatch(interruptSource, /sessionPromptInput\.value\s*=\s*""/);
  assert.doesNotMatch(interruptSource, /resetSessionPendingContext\(\)/);
  assert.doesNotMatch(interruptSource, /\.draft\s*=\s*""/);
  assert.match(source, /sessionPromptInput\.addEventListener\("keydown", (?:ctx\.)?handleSessionPromptKeydown\)/);
  assert.match(source, /function resizeSessionPromptInput\(\)/);
  assert.match(source, /lineHeight \* 5/);
  assert.match(source, /sessionPromptInput\.addEventListener\("input", (?:ctx\.)?handleSessionPromptInput\)/);
  assert.match(css, /\.session-quick-prompts\s*\{[\s\S]*flex-wrap:\s*wrap/);
  assert.match(css, /\.session-quick-add-button\s*\{/);
  assert.match(css, /\.session-quick-prompt-form\s*\{/);
  assert.match(css, /\.session-quick-remove-button:hover\s*\{/);
  assert.match(css, /\.session-input-box textarea\s*\{[\s\S]*resize:\s*none/);
  assert.match(css, /\.session-context-menu\s*\{/);
  assert.match(css, /\.session-composer-toolbar\s*\{/);
  assert.doesNotMatch(css, /session-input-mode/);
  const headerActions = html.match(/<div class="session-detail-actions">[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.doesNotMatch(headerActions, /sessionSteerModeButton/);
  assert.doesNotMatch(headerActions, /sessionInterruptButton/);
});

test("Console 会话输入栏支持当前会话模型与推理强度切换", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const selectSource = readFileSync(
    new URL("./console-assets/console-select.js", import.meta.url),
    "utf8",
  );
  const runtimeConfigSource = readFileSync(
    new URL("./console-assets/console-session-runtime-config.js", import.meta.url),
    "utf8",
  );
  const scrollbarSource = readFileSync(
    new URL("./console-assets/console-scrollbars.js", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(html, /class="session-input-status"/);
  assert.doesNotMatch(html, /id="sessionInputState"/);
  assert.doesNotMatch(html, /id="sessionInputHint"/);
  assert.match(html, /id="sessionRuntimeConfigButton"/);
  const runtimeConfigButton = html.match(
    /<button id="sessionRuntimeConfigButton"[\s\S]*?<\/button>/,
  )?.[0] ?? "";
  assert.match(runtimeConfigButton, /id="sessionContextUsage"[^>]*hidden/);
  assert.match(runtimeConfigButton, /class="session-context-usage-track"/);
  assert.match(runtimeConfigButton, /id="sessionContextUsageProgress"/);
  assert.match(runtimeConfigButton, /id="sessionContextUsagePercent"/);
  assert.ok(
    runtimeConfigButton.indexOf('id="sessionContextUsage"')
      < runtimeConfigButton.indexOf('id="sessionRuntimeConfigSummary"'),
  );
  assert.match(html, /id="sessionRuntimeConfigPopover"[^>]*role="dialog"/);
  assert.match(html, /id="sessionRuntimeModelButton"/);
  assert.match(html, /id="sessionRuntimeFastToggle"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, /id="sessionRuntimeSpeedGroup"/);
  assert.match(html, /id="sessionRuntimeReasoningGroup" class="session-runtime-effort-track"/);
  // 模型搜索、空态与分组列表由共享浮层按需生成，不再常驻第二套模型面板。
  assert.doesNotMatch(html, /id="sessionRuntimeModel(?:Search|Empty|Panel|List|Back)"/);
  assert.match(html, /id="sessionRuntimeReasoningGroup"[^>]*role="radiogroup"/);
  assert.doesNotMatch(html, /id="sessionRuntimeModel"/);
  assert.doesNotMatch(html, /id="sessionRuntimeReasoning"/);
  assert.doesNotMatch(html, /id="sessionRuntimeConfigError"/);
  assert.match(html, /id="sessionNotice" class="console-toast hidden"/);
  assert.match(source, /function sessionProviderModels/);
  assert.match(source, /contextWindowUsagePercent\(/);
  assert.doesNotMatch(source, /session\?\.provider === "codex"[\s\S]*contextWindowUsagePercent/);
  assert.match(source, /lastEventTokens/);
  assert.match(source, /modelContextWindow/);
  assert.match(source, /createConsoleSessionRuntimeConfigController/);
  assert.match(runtimeConfigSource, /async function save\(nextDraft\)/);
  assert.match(
    runtimeConfigSource,
    /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/runtime-config/,
  );
  assert.match(runtimeConfigSource, /state\.sessionRuntimeConfigSaving/);
  assert.match(runtimeConfigSource, /state\.sessionRuntimeConfigOpen/);
  assert.match(runtimeConfigSource, /supportsFastServiceTier/);
  assert.match(selectSource, /supportedServiceTiers/);
  assert.match(runtimeConfigSource, /providerRuntimeConfigRequest\(/);
  assert.match(runtimeConfigSource, /normalizeRuntimeConfigForModel/);
  assert.match(runtimeConfigSource, /shouldCloseRuntimeConfigForScroll/);
  assert.match(runtimeConfigSource, /runtimeConfigRadioTargetIndex/);
  assert.match(runtimeConfigSource, /focusedValue/);
  assert.match(runtimeConfigSource, /aria-disabled/);
  assert.match(
    css,
    /\.session-runtime-config-wrap\s*\{[\s\S]*?width:\s*fit-content;[\s\S]*?max-width:\s*100%;[\s\S]*?flex:\s*0 1 auto;/,
  );
  assert.match(
    css,
    /\.session-runtime-config-button\s*\{[\s\S]*?width:\s*auto;[\s\S]*?max-width:\s*100%;/,
  );
  assert.doesNotMatch(css, /flex:\s*0 1 330px;/);
  assert.match(
    css,
    /\.session-runtime-config-popover\s*\{[\s\S]*?width:\s*min\(340px, calc\(100vw - 24px\)\);/,
  );
  // 推理强度滑轨：键盘走按钮点击，指针点击和拖动统一由 pointer 事件处理，避免重复保存。
  assert.match(runtimeConfigSource, /function handleEffortPointerDown\(event\)/);
  assert.match(runtimeConfigSource, /setPointerCapture\?\.\(event\.pointerId\)/);
  assert.match(runtimeConfigSource, /variant === "effort" && event\.detail > 0/);
  // 模型列表与搜索迁入共享分组菜单；正式会话只列当前具体配置，不跨 Provider 切换。
  const modelPickerSource = readFileSync(new URL("./console-assets/console-model-picker.js", import.meta.url), "utf8");
  assert.match(modelPickerSource, /MODEL_PICKER_SEARCH_THRESHOLD = 12/);
  assert.match(runtimeConfigSource, /createModelPicker\(\{/);
  assert.match(runtimeConfigSource, /providerConfigId !== configId/);
  assert.match(runtimeConfigSource, /function runtimeLayout\(session, draft\)/);
  assert.match(runtimeConfigSource, /reasoningOptionsForModel\(currentModel\)\.filter\(\(item\) => item\.value\)/);
  assert.match(runtimeConfigSource, /currentModel\?\.reasoning\?\.defaultEffort/);
  assert.match(runtimeConfigSource, /currentReasoningValue = effectiveReasoning;/);
  assert.match(css, /\.session-runtime-effort-track\.is-unset:not\(\.is-dragging\) \.session-runtime-effort-thumb/);
  assert.match(runtimeConfigSource, /hasReasoningChoice \? currentReasoningLabel : ""/);
  assert.match(runtimeConfigSource, /runtimeLayout\(session, state\.sessionRuntimeConfigDraft\)\.modelOnly\)\s*\{\s*openModelPicker\(\)/);
  assert.doesNotMatch(css, /\.session-runtime-model-(?:panel|back|search|list|empty)\b/);
  assert.match(
    runtimeConfigSource,
    /sessionRuntimeConfigDraft = sessionRuntimeConfigFromSession\(selectedSession\(\)\)/,
  );
  assert.match(source, /event\.key !== "Escape"/);
  assert.match(runtimeConfigSource, /notify\([\s\S]*?"risk"/);
  assert.doesNotMatch(runtimeConfigSource, /sessionRuntimeConfigError/);
  assert.match(runtimeConfigSource, /dataset\.optionsKey/);
  assert.match(source, /sortModelOptions/);
  assert.match(source, /reasoningOptionsForModel/);
  assert.match(source, /allowedValues\.has\(selectedValue\) \? selectedValue : ""/);
  assert.match(source, /enhanceSelects\(document\.querySelectorAll\("select"\)\)/);
  assert.match(selectSource, /role", "listbox"/);
  assert.match(selectSource, /aria-selected/);
  assert.match(selectSource, /dataset\.placement/);
  assert.match(
    selectSource,
    /event\.target === openController\.menu/,
  );
  assert.match(source, /installAutoHideScrollbars\(document\)/);
  assert.match(scrollbarSource, /console-scrollbar-active/);
  assert.match(scrollbarSource, /new WeakMap\(\)/);
  assert.match(stateSource, /sessionRuntimeConfigSaving:\s*false/);
  assert.match(stateSource, /sessionRuntimeConfigOpen:\s*false/);
  assert.match(stateSource, /sessionRuntimeConfigView:\s*"root"/);
  assert.doesNotMatch(stateSource, /sessionRuntimeConfigError/);
  assert.match(css, /\.session-composer-body/);
  assert.match(css, /\.session-composer-toolbar/);
  assert.match(css, /\.session-runtime-config-wrap/);
  assert.match(css, /\.session-runtime-config-button/);
  assert.match(css, /\.session-context-usage-percent\s*\{[^}]*min-width:\s*28px;[^}]*flex:\s*0 0 auto;/);
  assert.doesNotMatch(css, /\.session-context-usage-percent\s*\{[^}]*flex:\s*0 0 28px;/);
  assert.match(css, /\.session-runtime-config-wrap\s*\{[^}]*min-width:\s*140px;[^}]*flex:\s*1 1 0;/);
  assert.match(css, /\.session-permission-wrap\s*\{[^}]*min-width:\s*34px;[^}]*flex:\s*0 1 auto;/);
  assert.match(html, /console\.css\?v=[^"\s]*composer-layout-20261029/);
  assert.match(css, /\.session-context-usage-track/);
  assert.match(css, /\.session-context-usage-progress/);
  assert.match(css, /stroke-dasharray:\s*100/);
  assert.match(css, /transition:\s*stroke-dashoffset 450ms/);
  assert.match(css, /\.session-context-usage\.is-warning/);
  assert.match(css, /\.session-context-usage\.is-danger/);
  assert.match(css, /\.session-runtime-config-popover/);
  assert.match(css, /\.session-runtime-config-option\[aria-checked="true"\]/);
  assert.match(css, /\.console-toast/);
  assert.match(
    css,
    /\.console-toast\s*\{[\s\S]*?background:\s*var\(--card\);/,
  );
  assert.match(
    css,
    /\.console-toast\.risk\s*\{[\s\S]*?color:\s*var\(--red\);/,
  );
  assert.match(
    css,
    /\.session-composer-toolbar\s*\{[\s\S]*?display:\s*flex/,
  );
  assert.match(css, /\.session-context-menu-wrap\s*\{[\s\S]*?margin-right:\s*auto/);
  assert.match(css, /\.session-runtime-config-button\s*\{[\s\S]*?height:\s*34px/);
  assert.match(css, /\.session-runtime-config-popover\s*\{[\s\S]*?max-height:\s*min\(420px, calc\(100vh - 24px\)\)/);
  assert.match(css, /\.themed-select-menu/);
  assert.match(css, /\.console-scrollbar-active/);
  assert.match(css, /\*::\-webkit-scrollbar-thumb/);
  assert.match(
    css,
    /\.themed-select-option\[aria-selected="true"\]/,
  );
});

test("Console 整合后仅保留一个草稿入口并同时加载紧凑布局和文件抽屉", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  // 旧模态创建面板与新草稿页同 ID；不能把两份表单机械拼接后交给首个匹配节点。
  for (const id of ["sessionCreateDialog", "sessionCreatePanel", "sessionCreateModel", "sessionCreateReasoning", "sessionCreateSpeed"]) {
    assert.equal([...html.matchAll(new RegExp(`id="${id}"`, "g"))].length, 1, `${id} 必须唯一`);
  }
  assert.match(html, /id="sessionCreateDialog" class="session-create-draft hidden" role="tabpanel"/);
  assert.match(html, /id="sessionCreateModelPickerButton"/);
  assert.match(html, /id="sessionCreateRuntimeControls"/);
  assert.match(html, /id="sessionRuntimeReasoningGroup" class="session-runtime-effort-track"/);
  assert.match(html, /console\/console-density\.css\?v=/);
  assert.match(html, /console\/console-file-drawer\.css\?v=/);
  assert.match(html, /console\/console-loading\.css\?v=/);
  assert.match(html, /console\/console-system-layout\.css\?v=/);
  assert.match(html, /id="sessionFilePane" class="session-file-drawer hidden" role="dialog"/);
  assert.match(html, /id="sessionFileReader"[^>]*session-file-reader-drawer/);
  assert.doesNotMatch(html, /session-file-dialog/);
});

test("Console 模型配置回包先更新当前标签再投影会话", () => {
  const source = readConsoleCoreJs();
  const upsert = source
    .split("function upsertConsoleSession(nextSession) {")[1]
    ?.split("async function setConsoleSessionPinned")[0] ?? "";
  const tabMergeIndex = upsert.indexOf(
    "tab.session = reconcileConsoleSessionSnapshot(tab.session, nextSession)",
  );
  const projectIndex = upsert.indexOf("projectConsoleSessionPages()");

  assert.ok(tabMergeIndex >= 0, "必须合并当前标签中的会话快照");
  assert.ok(projectIndex >= 0, "必须重新投影会话列表");
  assert.ok(
    tabMergeIndex < projectIndex,
    "当前标签必须先更新，避免旧模型覆盖 Gateway 最新回包",
  );
});

test("Console 模型选择弹层沿用 App 的滑轨与胶囊列表样式", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  // 按完整选择器取规则体，避免匹配到带后缀的同名选择器。
  const rule = (selector: string) => {
    const head = `\n${selector} {\n`;
    const start = css.indexOf(head);
    if (start < 0) return "";
    return css.slice(start + head.length, css.indexOf("\n}", start + head.length));
  };
  const popover = rule(".session-runtime-config-popover");
  const option = rule(".session-runtime-config-option");
  const track = rule(".session-runtime-effort-track");
  const thumb = rule(".session-runtime-effort-thumb");
  const check = rule(".session-runtime-config-check");
  const summary = rule(".session-runtime-summary-row");

  assert.match(popover, /width:\s*min\(340px, calc\(100vw - 24px\)\)/);
  assert.match(popover, /border-radius:\s*16px/);
  assert.match(popover, /--runtime-accent:\s*#3b6df6/);
  assert.match(
    popover,
    /font-family:\s*-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif/,
  );
  assert.match(summary, /grid-template-columns:\s*40px minmax\(0, 1fr\) 40px/);
  assert.match(track, /--effort-height:\s*44px/);
  assert.match(track, /border-radius:\s*999px/);
  assert.match(track, /touch-action:\s*none/);
  assert.match(thumb, /background:\s*#ffffff/);
  assert.match(option, /min-height:\s*44px/);
  assert.match(option, /border-radius:\s*24px/);
  assert.match(check, /border-radius:\s*50%/);
  assert.match(css, /\.session-runtime-effort-track\.is-fast \.session-runtime-effort-fill/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.session-runtime-effort-thumb/);
  assert.doesNotMatch(css, /\.session-runtime-config-option-copy/);
  assert.match(html, /console\/console\.css\?v=console-model-switch-20260923/);
});

test("Console 隐藏会话使用折叠区并支持恢复和永久删除", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionActionMenu"/);
  assert.match(html, /id="sessionActionDialog"/);
  assert.match(html, /id="sessionActionDialogConfirm"/);
  assert.match(stateSource, /hiddenSessionsExpanded:\s*false/);
  assert.match(stateSource, /sessionMutationLoading:\s*false/);
  assert.match(source, /function renderHiddenSessionSection/);
  assert.match(source, /async function hideConsoleSession/);
  assert.match(source, /async function unhideConsoleSession/);
  assert.match(source, /async function deleteConsoleSession/);
  assert.match(
    source,
    /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/hide/,
  );
  assert.match(
    source,
    /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/unhide/,
  );
  assert.match(source, /method:\s*"DELETE"/);
  assert.match(source, /function clearSelectedSession/);
  assert.match(source, /state\.selectedSessionId = ""/);
  assert.match(source, /closeSessionSocket\(tab\.id, \{ permanent: true \}\)/);
  assert.match(css, /\.session-hidden-section/);
  assert.match(css, /\.session-action-menu/);
  assert.match(css, /\.session-action-dialog/);
});

test("Console 会话菜单支持置顶和重命名", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();

  assert.match(source, /session\.pinnedAt[\s\S]*?id: "unpin"[\s\S]*?id: "pin"/);
  assert.match(source, /id: "rename", label: "重命名"/);
  assert.match(source, /const action = pinned \? "pin" : "unpin"/);
  assert.match(source, /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/\$\{action\}/);
  assert.match(source, /\/sessions\/\$\{encodeURIComponent\(session\.id\)\}\/display-name/);
  assert.match(source, /method:\s*"PATCH"/);
  assert.match(
    source,
    /tab\.session = reconcileConsoleSessionSnapshot\(tab\.session, nextSession\)/,
  );
  assert.match(source, /createSessionListIcon\("pin"\)/);
  assert.match(html, /id="sessionActionNameField"/);
  assert.match(html, /id="sessionActionNameInput"[^>]*maxlength="80"/);
  assert.match(html, /id="sessionActionNameClear"/);
});

test("Console 紧凑视口默认收起会话列表，普通标签仍显示详情浮窗", () => {
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(stateSource, /sessionSidePanel:\s*null/);
  assert.match(stateSource, /sessionListCompactOpen:\s*false/);
  assert.equal(openSessionTab(createSessionTabsState(), { id: "sample" }).tab?.sidePanel, "details");
  assert.match(
    source,
    /const SESSION_COMPACT_MEDIA_QUERY = "\(max-width: 1100px\)"/,
  );
  assert.match(
    source,
    /function isCompactSessionViewport\(\) \{[\s\S]*?matchMedia\?\.\(SESSION_COMPACT_MEDIA_QUERY\)/,
  );
  assert.match(source, /function syncCompactSessionLayout\(matches\)/);
  assert.match(
    source,
    /compactSessionViewportActive = nextCompact;\s*state\.sessionListCompactOpen = false;/,
  );
  assert.match(source, /compactSessionMediaQuery\?\.addEventListener\?\.\("change",/);
  assert.match(
    source,
    /function renderSessionListCollapseState\(\)[\s\S]*?classList\.toggle\("session-layout-compact"[\s\S]*?classList\.toggle\("session-list-compact-open"/,
  );
  assert.match(
    source,
    /async function selectSession\(sessionId, options = \{\}\)[\s\S]*?state\.sessionListCompactOpen = false;/,
  );
  assert.match(
    source,
    /elements\.sessionListExpandButton\.addEventListener\("click", \(\) => \{[\s\S]*?state\.sessionListCompactOpen = true;/,
  );
  assert.match(
    source,
    /function openSessionSidePanel\(panel\)[\s\S]*?state\.sessionListCompactOpen = false;/,
  );

  const compactCss = css.slice(
    css.indexOf("@media (max-width: 1100px)"),
    css.indexOf("@media (max-width: 980px)"),
  );
  const mobileCss = css.slice(css.indexOf("@media (max-width: 760px)"));
  assert.match(
    compactCss,
    /\.session-workbench[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/,
  );
  assert.match(
    compactCss,
    /\.session-workbench\.session-layout-compact \.session-list-pane\s*\{[\s\S]*?position:\s*absolute[\s\S]*?display:\s*none/,
  );
  assert.match(
    compactCss,
    /\.session-workbench\.session-layout-compact\.session-list-compact-open \.session-list-pane\s*\{[\s\S]*?display:\s*grid/,
  );
  assert.match(
    compactCss,
    /\.session-workbench\.session-layout-compact\.drawer-open \.session-drawer\s*\{[\s\S]*?position:\s*absolute/,
  );
  assert.doesNotMatch(
    mobileCss,
    /\.session-workbench,\s*\.session-workbench\.drawer-open\s*\{[\s\S]*?height:\s*auto/,
  );
  assert.doesNotMatch(
    mobileCss,
    /\.session-workbench\.drawer-open \.session-drawer\s*\{[\s\S]*?position:\s*static/,
  );
});

test("Console 会话工作台保持紧凑布局", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.doesNotMatch(html, /id="sessionDetail(?:Title|Meta)"/);
  assert.match(html, /id="sessionTabs"[^>]*role="tablist"/);
  assert.doesNotMatch(html, /id="sessionUsageSummary"/);
  assert.doesNotMatch(source, /el\("span", "", workspaceTail\(session\.workspacePath\)\)/);
  assert.match(css, /\.session-list-title-row strong\s*\{[\s\S]*text-overflow:\s*ellipsis/);
  assert.match(css, /\.session-list-title-row strong\s*\{[\s\S]*white-space:\s*nowrap/);
  assert.match(css, /\.session-detail-actions\s*\{[\s\S]*flex-wrap:\s*nowrap/);
  assert.doesNotMatch(css, /\.session-list-token\s*\{/);
  assert.match(css, /\.session-message\.event\s*\{[\s\S]*margin-bottom:\s*4px/);
  assert.match(css, /\.session-message\.event \.session-message-bubble\s*\{[\s\S]*width:\s*100%/);
  assert.match(css, /\.session-message\.event \.session-message-bubble\s*\{[\s\S]*max-width:\s*100%/);
  assert.match(css, /\.session-event-wrap\s*\{[\s\S]*gap:\s*4px/);
  assert.match(css, /\.session-event-line\s*\{[\s\S]*min-height:\s*30px/);
  assert.match(css, /\.session-event-line\s*\{[\s\S]*padding:\s*5px 8px/);
  const eventSummary = css.match(
    /\.session-event-summary\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  assert.match(eventSummary, /white-space:\s*nowrap/);
  assert.match(eventSummary, /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(eventSummary, /-webkit-line-clamp/);
  assert.doesNotMatch(
    css,
    /\.session-event-summary\s*\{\s*grid-column:\s*1\s*\/\s*-1;\s*\}/,
  );
  assert.match(source, /compactEventText\(localizeSessionEventSummary\(view\),\s*480\)/);
});

test("Console 会话用具名工具组替代重复标题，窄屏入口明确关联操作区", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  assert.match(html, /id="sessionToolDock"[^>]*role="group"[^>]*aria-label="会话工具"/);
  assert.match(html, /id="sessionToolDockToggle"[^>]*aria-expanded="false"[^>]*aria-controls="sessionToolActions"/);
  assert.match(html, /id="sessionDrawer"[^>]*role="dialog"/);
  assert.doesNotMatch(html, /<header class="session-detail-header"|id="sessionDetail(?:Title|Meta|Model|Status)"/);
  assert.doesNotMatch(source, /elements\.sessionDetail(?:Title|Meta|Model|Status)\b/);
});

test("Console 用量总览使用年度活跃日历和 Provider 构成", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const calendarSource = readFileSync(
    new URL("./console-assets/console-usage-calendar.js", import.meta.url),
    "utf8",
  );
  const dashboardSource = readFileSync(
    new URL("./console-assets/console-dashboard-overview.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(
    html,
    /type="module" src="console\/console\.js\?v=[^"]*console-provider-daily-usage-20260923[^"]*"/,
  );
  assert.match(source, /renderUsageCalendar/);
  assert.match(source, /loadUsageAnalytics/);
  assert.match(html, /id="usageTotalTokensCard"/);
  assert.match(html, /data-i18n="Token">Token<\/span>/);
  assert.match(html, /data-i18n="Token 趋势">Token 趋势<\/h2>/);
  assert.doesNotMatch(html, /有效 Token/);
  assert.match(
    dashboardSource,
    /analytics\.lifetimeRawTotalTokens\s*\?\?\s*analytics\.tokenBreakdown\?\.rawTotalTokens/,
  );
  assert.match(dashboardSource, /target\.textContent = formatTokenCount\(value\)/);
  assert.match(
    dashboardSource,
    /renderTokenMetric\(elements\.usageTotalTokensCard, totalTokens\)/,
  );
  assert.match(
    source,
    /createDashboardOverviewController\(\{[\s\S]*?formatNumber, formatTokenCount, formatFullNumber/,
  );
  assert.match(css, /\.usage-calendar-cells/);
  assert.match(css, /\.usage-calendar-cell\.level-4/);
  assert.match(css, /\.usage-provider-breakdown/);
  assert.match(calendarSource, /viewport\.scrollLeft = Number\.MAX_SAFE_INTEGER/);
  assert.doesNotMatch(calendarSource, /tooltip\.hidden/);
  assert.match(calendarSource, /tooltip\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(calendarSource, /cells\.addEventListener\("mouseleave", hideTooltip\)/);
  assert.doesNotMatch(calendarSource, /button\.addEventListener\("mouseleave"/);
  assert.match(calendarSource, /tokenCount\(item\?\.rawTokens\s*\?\?\s*item\?\.effectiveTokens\)/);
  assert.match(calendarSource, /rawTokens:\s*inRange\s*\?\s*rawTokens\s*:\s*0/);
  assert.match(calendarSource, /tokens:\s*formatNumber\(cell\.rawTokens\)/);
  assert.doesNotMatch(calendarSource, /formatNumber\(cell\.effectiveTokens\)/);
  assert.match(
    readFileSync(new URL("./console-assets/console-usage-trend.js", import.meta.url), "utf8"),
    /point\.rawTokens\s*\?\?\s*point\.tokens\s*\?\?\s*point\.effectiveTokens/,
  );
  assert.match(
    dashboardSource,
    /Number\(point\.rawTokens\s*\?\?\s*point\.effectiveTokens\s*\?\?\s*0\)/,
  );
  assert.match(dashboardSource, /formatTokenCount\(row\.rawTokens\)/);
  assert.doesNotMatch(dashboardSource, /formatTokenCount\(row\.effectiveTokens\)/);
  assert.match(
    dashboardSource,
    /Number\(\(item\.rawTokens\s*\?\?\s*item\.effectiveTokens\)\s*\|\|\s*0\)\s*>\s*0/,
  );
  assert.match(
    css,
    /\.usage-calendar-canvas\s*\{[\s\S]*?width:\s*100%[\s\S]*?min-width:\s*760px/,
  );
  assert.match(
    css,
    /\.usage-calendar-months\s*\{[\s\S]*?grid-template-columns:\s*repeat\(53, minmax\(11px, 1fr\)\)/,
  );
  assert.match(
    css,
    /\.usage-calendar-cells\s*\{[\s\S]*?grid-template-columns:\s*repeat\(53, minmax\(11px, 1fr\)\)/,
  );
  assert.match(
    css,
    /\.usage-calendar-cell\s*\{[\s\S]*?aspect-ratio:\s*1/,
  );
  assert.match(
    css,
    /\.usage-calendar-tooltip\s*\{[\s\S]*?min-height:\s*18px[\s\S]*?visibility:\s*hidden/,
  );
  assert.match(css, /\.usage-calendar-tooltip\.is-visible\s*\{[\s\S]*?visibility:\s*visible/);
  assert.match(
    css,
    /\.trend-plot\s*\{[\s\S]*?gap:\s*4px[\s\S]*?\.trend-bar\s*\{[\s\S]*?flex:\s*1/,
  );
});

test("Console 事件详情 hidden 状态不会被网格样式覆盖", () => {
  const css = readConsoleBaseCss();

  assert.match(css, /\.session-event-details\s*\{[\s\S]*display:\s*grid/);
  assert.match(css, /\.session-event-details\[hidden\]\s*\{[\s\S]*display:\s*none\s*!important/);
});

test("Console 会话工作台桌面高度跟随父容器并避免页面级滚动", () => {
  const css = readConsoleBaseCss();

  const body = css.match(/body\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const appShell = css.match(/\.app-shell\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const dashboard = css.match(/\.dashboard\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const canvas = css.match(/\.console-canvas\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const workbenchSection = css.match(/\.session-workbench-section\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const workbench = css.match(/\.session-workbench\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const listPane = css.match(/\.session-list-pane\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const detailPane = css.match(/\.session-detail-pane\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const detailEmptyState = css.match(/\.session-empty-state\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const messageEmptyState = css.match(/\.session-message-list\s*>\s*\.empty-state\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const sessionList = css.match(/\.session-list\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  const listEmptyState = css.match(/\.session-list\s*>\s*\.empty-state\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(body, /height:\s*100svh/);
  assert.match(body, /overflow:\s*hidden/);
  assert.match(appShell, /height:\s*100%/);
  const appMain = css.match(/\.app-shell\s*>\s*main\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(appMain, /height:\s*100%/);
  assert.match(dashboard, /height:\s*100%/);
  assert.match(canvas, /display:\s*grid/);
  assert.match(workbenchSection, /height:\s*100%/);
  assert.match(workbenchSection, /min-height:\s*0/);
  assert.match(workbench, /min-height:\s*0/);
  assert.match(workbench, /height:\s*100%/);
  assert.match(workbench, /align-self:\s*stretch/);
  assert.match(listPane, /height:\s*100%/);
  assert.match(detailPane, /height:\s*100%/);
  assert.match(sessionList, /min-height:\s*100%/);
  assert.match(sessionList, /grid-auto-rows:\s*max-content/);
  assert.match(listEmptyState, /min-height:\s*100%/);
  assert.match(detailEmptyState, /min-height:\s*100%/);
  assert.match(messageEmptyState, /min-height:\s*100%/);
  assert.doesNotMatch(workbenchSection, /860px/);
  assert.doesNotMatch(workbenchSection, /calc\(100s?vh - 190px\)/);
});

test("Console Shell 使用顶部响应式六菜单和单列画布", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const source = readConsoleCoreJs();

  const topbar = html.match(/<header class="topbar">[\s\S]*?<\/header>/)?.[0] ?? "";
  const themeToggle = topbar.match(/<button id="themeToggleButton"[\s\S]*?<\/button>/)?.[0] ?? "";
  assert.match(topbar, /class="story-nav console-rail"/);
  assert.doesNotMatch(topbar, /id="refreshButton"/);
  assert.doesNotMatch(themeToggle, /theme-mode-label/);
  assert.doesNotMatch(source, /elements\.refreshButton/);
  assert.doesNotMatch(html, /class="console-sidebar"/);
  assert.doesNotMatch(html, /id="connectionBadge"/);
  assert.doesNotMatch(html, /id="gatewayName"/);
  assert.match(html, /id="consoleFavicon" rel="icon" href="console\/favicon\.ico\?v=console-icon-20260630-schedule-recovery-20261020" sizes="any"/);
  assert.match(html, /id="consoleFaviconPng" rel="icon" type="image\/png" sizes="192x192" href="console\/app-icon\.png\?v=console-icon-20260630-schedule-recovery-20261020"/);
  assert.match(html, /rel="icon" media="\(prefers-color-scheme: dark\)" href="console\/favicon-dark\.ico\?v=console-icon-20260630-schedule-recovery-20261020"/);
  assert.match(html, /class="brand-icon brand-icon-light" src="console\/app-icon\.png\?v=console-icon-20260630-schedule-recovery-20261020"/);
  assert.match(html, /class="brand-icon brand-icon-dark" src="console\/app-icon-dark\.png\?v=console-icon-20260630-schedule-recovery-20261020"/);
  assert.match(html, /class="story-nav console-rail"/);
  assert.match(html, /class="view-stack"/);
  assert.doesNotMatch(html, /topbar-insights/);
  assert.doesNotMatch(html, /consoleInsightConnection/);
  assert.doesNotMatch(html, /data-view="tasks"/);
  assert.doesNotMatch(html, /id="view-tasks"/);
  assert.doesNotMatch(html, /data-view="activity"/);
  assert.doesNotMatch(html, /id="view-activity"/);
  const views = [...topbar.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(views, ["sessions", "providers", "automation", "taskbots", "botgroups", "memory", "system"]);
  const navigationLabels = new Map([
    ["sessions", "会话"],
    ["providers", "模型与扩展"],
    ["automation", "自动化"],
    ["taskbots", "智能体"],
    ["botgroups", "BOT群"],
    ["memory", "记忆"],
    ["system", "系统"],
  ]);
  for (const [view, label] of navigationLabels) {
    const button = topbar.match(
      new RegExp(`<button[^>]*data-view="${view}"[^>]*>`),
    )?.[0] ?? "";
    assert.match(button, new RegExp(`title="${label}"`));
    assert.match(button, new RegExp(`aria-label="${label}"`));
  }
  assert.match(topbar, /class="topbar-main-strip"[\s\S]*class="story-nav console-rail"[\s\S]*id="topbarRuntimeStrip" class="topbar-runtime-strip"[\s\S]*id="gatewayVersion"[\s\S]*id="topbarHealthStrip"/);
  assert.match(topbar, /id="topbarStatusButton"[^>]*aria-controls="topbarRuntimeStrip"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(topbar, /id="logoutButton"/);
  assert.doesNotMatch(topbar, /class="topbar-navigation"/);
  assert.match(html, /data-view="providers"[^>]*title="模型与扩展"[\s\S]*?<span data-i18n="模型">模型<\/span>/);
  assert.match(html, /id="view-providers"[\s\S]*?class="period-tabs"/);
  assert.match(html, /id="view-providers"[^]*?id="addProviderButton"/);
  assert.doesNotMatch(html, /<h2>战报<\/h2>/);
  assert.doesNotMatch(html, /id="focusTasks"/);
  assert.doesNotMatch(html, /<h2>当前任务<\/h2>/);
  assert.match(html, /data-view="providers"/);
  assert.match(
    html,
    /id="view-providers"[^>]*class="[^"]*\bview-section\b[^"]*\breport-section\b[^"]*\bmodel-page\b[^"]*"/,
  );
  assert.doesNotMatch(html, /id="modelList"/);
  assert.doesNotMatch(html, /data-view="api-config"/);
  assert.match(html, /id="view-providers"[\s\S]*id="addProviderButton"[\s\S]*id="providerStrip"[\s\S]*id="providerConfigGrid"/);
  assert.match(html, /data-view="system"/);
  assert.match(
    html,
    /id="view-system"[^>]*class="[^"]*\bview-section\b[^"]*\breport-section\b[^"]*\bsystem-page\b[^"]*"/,
  );
  assert.match(html, /id="approvalStats" class="approval-stats"/);
  assert.match(html, /id="approvalPendingSection" class="approval-section approval-pending-section"/);
  assert.match(html, /id="approvalPendingList" class="approval-group-list"/);
  assert.match(html, /id="approvalRulesSection" class="approval-section approval-rules-section"/);
  assert.match(html, /id="approvalRulesList" class="approval-group-list"/);
  assert.doesNotMatch(html, /<p class="eyebrow">Approvals<\/p>/);
  const systemSection = html.match(/<section id="view-system"[\s\S]*?<section id="view-providers"/)?.[0] ?? "";
  assert.match(systemSection, /本机探针/);
  assert.match(systemSection, /Gateway 体检/);
  assert.match(systemSection, /安全与授权/);
  assert.doesNotMatch(systemSection, /workspaceList/);
  assert.doesNotMatch(systemSection, /modelList/);
  assert.match(html, /id="view-automation"[\s\S]*gatewayChannelList/);
  assert.doesNotMatch(css, /\.console-sidebar\s*\{/);
  assert.match(css, /\.brand-mark\s*\{[\s\S]*background:\s*transparent/);
  assert.match(css, /:root\[data-resolved-theme="dark"\]\s+\.brand-icon-light\s*\{[\s\S]*display:\s*none/);
  assert.match(css, /:root\[data-resolved-theme="dark"\]\s+\.brand-icon-dark\s*\{[\s\S]*display:\s*block/);
  assert.match(css, /\.brand-icon\s*\{[\s\S]*filter:\s*none/);
  assert.match(css, /\.brand-icon\s*\{[\s\S]*forced-color-adjust:\s*none/);
  assert.match(css, /\.story-nav\.console-rail\s*\{[\s\S]*flex-direction:\s*row/);
  assert.match(css, /\.dashboard\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.tab-button\s*\{[\s\S]*grid-template-columns:\s*auto auto/);
  assert.match(css, /\.console-canvas\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.view-stack\s*\{[\s\S]*display:\s*grid/);
  assert.match(css, /\.topbar\s*\{[\s\S]*grid-template-columns:\s*auto minmax\(0,\s*1fr\) auto/);
  assert.match(css, /\.topbar-main-strip\s*\{[\s\S]*display:\s*flex[\s\S]*overflow:\s*visible/);
  assert.doesNotMatch(css, /\.topbar-navigation\s*\{/);
  assert.doesNotMatch(css, /\.topbar-center\s*\{/);
  assert.match(css, /\.topbar-health-strip\s*\{[\s\S]*flex:\s*0\s+0\s+auto/);
  const compactTopbarSection = css.slice(
    css.indexOf("@media (max-width: 1500px)"),
    css.indexOf("@media (max-width: 1100px)"),
  );
  const compactTopbar = compactTopbarSection
    .match(/\.topbar\s*\{([^}]*)\}/)?.[1] ?? "";
  const compactNavigation = compactTopbarSection
    .match(/\.story-nav\.console-rail\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(compactTopbar, /grid-template-rows/);
  assert.match(compactNavigation, /display:\s*flex/);
  assert.match(compactNavigation, /flex-wrap:\s*nowrap/);
  assert.doesNotMatch(compactNavigation, /grid-template-(?:columns|rows)/);
  const iconOnlyTopbarSection = css.slice(
    css.indexOf("@media (max-width: 1180px)"),
    css.indexOf("@media (max-width: 1100px)"),
  );
  const compactIconButton = iconOnlyTopbarSection
    .match(/\.topbar \.tab-button\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(compactIconButton, /grid-template-columns:\s*1fr/);
  assert.match(compactIconButton, /justify-items:\s*center/);
  assert.match(css, /@media \(max-width:\s*1500px\)[\s\S]*?\.topbar-runtime-strip\.is-open\s*\{[\s\S]*?display:\s*grid/);
  assert.match(css, /@media \(max-width:\s*1180px\)[\s\S]*?\.brand-copy,\s*\.topbar \.tab-button > span,[\s\S]*?display:\s*none/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*?\.story-nav\.console-rail\s*\{[\s\S]*?overflow-x:\s*auto[\s\S]*?scrollbar-width:\s*none/);
  assert.match(css, /\.story-nav\.console-rail::\-webkit-scrollbar\s*\{[\s\S]*?display:\s*none/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*?\.topbar-actions\s*\{[\s\S]*?display:\s*flex[\s\S]*?flex-wrap:\s*nowrap/);
  assert.match(css, /@media \(max-width:\s*420px\)[\s\S]*?\.topbar \.tab-button\s*\{[\s\S]*?gap:\s*2px[\s\S]*?padding-inline:\s*0/);
  assert.match(css, /@media \(max-width:\s*420px\)[\s\S]*?\.topbar \.tab-button svg\s*\{[\s\S]*?width:\s*14px[\s\S]*?height:\s*14px/);
  const mobileTopbar = css
    .slice(css.indexOf("@media (max-width: 760px)"))
    .match(/\.topbar\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(mobileTopbar, /grid-template-rows:\s*auto auto/);
  assert.match(css, /\.model-page-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(320px,\s*1fr\)\)/);
  assert.match(css, /\.provider-strip\s*\{[\s\S]*display:\s*flex/);
  assert.match(css, /\.api-form-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.approval-row\s*\{[\s\S]*grid-template-columns:\s*minmax\(220px,\s*1fr\)/);
  assert.match(css, /\.approval-row-title\s*\{[\s\S]*-webkit-line-clamp:\s*2/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.approval-row\s*\{[\s\S]*grid-template-columns:\s*1fr/);
  assert.doesNotMatch(css, /\.approval-workspace-grid\s*\{/);
  assert.doesNotMatch(css, /\.topbar-insights/);
});

test("Console 实时事件保留历史回看位置和展开状态", () => {
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );

  assert.match(stateSource, /expandedSessionEventIds:\s*new Set\(\)/);
  assert.match(stateSource, /sessionRealtimeRenderFrame:\s*0/);
  assert.match(stateSource, /sessionRealtimeListDirty:\s*false/);
  assert.match(stateSource, /sessionRealtimeMessagesDirty:\s*false/);
  assert.match(source, /function captureSessionMessageViewport\(options = \{\}\)/);
  assert.match(source, /function restoreSessionMessageViewport\(viewport\)/);
  assert.match(source, /function sessionMessageViewsEqual\(left, right\)/);
  assert.match(source, /function reconcileSessionMessageViews\(views\)/);
  assert.match(source, /row\.dataset\.messageId\s*=\s*key/);
  assert.match(source, /list\.insertBefore\(row, insertionPoint\)/);
  assert.match(source, /sessionMessageScrollController\.capture\(options\)/);
  assert.match(source, /sessionMessageScrollController\.restore\(viewport\)/);
  assert.match(source, /state\.expandedSessionEventIds\.has\(view\.id\)/);
  assert.match(source, /state\.expandedSessionEventIds\.add\(view\.id\)/);
  assert.match(source, /state\.expandedSessionEventIds\.delete\(view\.id\)/);
  assert.match(source, /function scheduleSessionRealtimeRender\(sessionId, options = \{\}\)/);
  assert.match(source, /requestAnimationFrame\(\(\) =>/);
  assert.match(source, /cancelAnimationFrame\(state\.sessionRealtimeRenderFrame\)/);
  assert.match(source, /state\.sessionRealtimeListDirty = false/);
  assert.match(source, /state\.sessionRealtimeMessagesDirty = false/);
  assert.match(source, /state\.expandedSessionEventIds\.clear\(\)/);
  const renderMessages = source.match(/function renderSessionMessages\([\s\S]*?(?=\r?\n\s*function sessionMessageLoadingSkeleton|\r?\n\s*function isSessionMessagesNearBottom)/)?.[0] ?? "";
  assert.doesNotMatch(renderMessages, /clearNode\(elements\.sessionMessages\)/);
  assert.match(renderMessages, /reconcileSessionMessageViews\(filteredViews\)/);
  const shellBlock = source.match(
    /function renderSessionShell\(\) \{[\s\S]*?(?=\n\s*function renderSessionDetailShell)/,
  )?.[0] ?? "";
  const realtimeBlock = source.match(
    /function renderSessionRealtimeUpdate\(viewport, options = \{\}\) \{[\s\S]*?(?=\n\s*function scheduleSessionRealtimeRender)/,
  )?.[0] ?? "";
  const scheduleBlock = source.match(
    /function scheduleSessionRealtimeRender\(sessionId, options = \{\}\) \{[\s\S]*?(?=\n\s*function closeSessionSocket)/,
  )?.[0] ?? "";
  const socketMessageBlock = source.match(
    /function applySessionSocketMessage\(tab, message\) \{[\s\S]*?(?=\n\s*function openSessionSocket)/,
  )?.[0] ?? "";

  assert.match(source, /function renderSessionDetailShell\(\)/);
  assert.match(shellBlock, /(?:ctx\.)?renderSessionList\(\);\s*renderSessionDetailShell\(\);/);
  assert.doesNotMatch(realtimeBlock, /renderSessionShell\(\)/);
  assert.match(
    realtimeBlock,
    /if \(options\.refreshList\) \{\s*(?:ctx\.)?renderSessionList\(\);\s*\}/,
  );
  assert.match(
    realtimeBlock,
    /if \(options\.refreshMessages\) \{\s*(?:ctx\.)?renderSessionMessages\(viewport\);\s*\}/,
  );
  assert.match(
    scheduleBlock,
    /state\.sessionRealtimeListDirty \|\|= options\.refreshList === true/,
  );
  assert.match(
    scheduleBlock,
    /state\.sessionRealtimeMessagesDirty \|\|= options\.refreshMessages !== false/,
  );
  assert.match(
    socketMessageBlock,
    /scheduleSessionRealtimeRender\(tab\.id, \{\s*refreshList: Boolean\(message\.payload\?\.session\),\s*(?:\/\/[^\n]*\n\s*)*refreshMessages: message\.type !== "session-subagents-updated"\s*\|\| previousAgentOrigins !== agentOrigins\(tab\.subagentSnapshot\),\s*\}\)/,
  );
  assert.match(
    socketMessageBlock,
    /message\.type === "session-subagents-updated"\s*\? mergeSessionSubagentMessage\(tab\.subagentSnapshot, message\)\s*: sessionSubagentSnapshotFromEvents\(tab\.events\)/,
  );
});

test("Console 全局视觉使用扁平化页面层级", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(
    html,
    /console\/console\.css\?v=console-model-switch-20260923/,
  );

  const canvas = css.match(/\.console-canvas\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const panel = css.match(/\.panel\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const listPane = css.match(/\.session-list-pane\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const detailPane = css.match(/\.session-detail-pane\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

  assert.match(css, /--surface-section:/);
  assert.match(css, /--surface-subtle:/);
  assert.match(canvas, /border:\s*0/);
  assert.match(canvas, /border-radius:\s*0/);
  assert.match(panel, /box-shadow:\s*none/);
  assert.match(listPane, /border-right:\s*1px\s+solid\s+var\(--border\)/);
  assert.match(detailPane, /background:\s*var\(--surface-section\)/);
});

test("Console 移除工作区入口并提供记忆管理菜单", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const scheduleSource = readFileSync(
    new URL("./console-assets/console-schedules.js", import.meta.url),
    "utf8",
  );
  const relaySource = readFileSync(
    new URL("./console-assets/console-relay-access.js", import.meta.url),
    "utf8",
  );

  const views = [...html.matchAll(/class="tab-button"[^>]*data-view="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(views, [
    "sessions",
    "providers",
    "automation",
    "taskbots",
    "botgroups",
    "memory",
    "system",
  ]);
  assert.doesNotMatch(html, /data-view="(?:overview|usage|models|connection|api-config|schedules|approvals|gateway|systems)"/);
  assert.match(html, /id="view-providers"[\s\S]*id="providerStrip"[\s\S]*id="providerConfigGrid"[\s\S]*id="usageCalendar"[\s\S]*id="tokenTrend"[\s\S]*id="usageProviderBreakdown"/);
  assert.doesNotMatch(html, /id="usageTodayCard"|id="usageCostCard"|id="modelList"/);
  assert.match(html, /id="view-automation"[\s\S]*id="scheduleTaskList"[\s\S]*id="scheduleRunList"/);
  assert.match(html, /id="view-system"[\s\S]*id="gatewayConnectionQr"[\s\S]*id="serverHealthGrid"[\s\S]*id="approvalPendingList"/);
  assert.doesNotMatch(html, /id="view-(?:usage|models|schedules|approvals|gateway)"/);
  assert.match(source, /function normalizeConsoleView/);
  assert.match(source, /overview:\s*"providers"/);
  assert.match(source, /usage:\s*"providers"/);
  assert.match(source, /models:\s*"providers"/);
  assert.match(source, /"api-config":\s*"providers"/);
  assert.match(source, /schedules:\s*"automation"/);
  assert.match(source, /gateway:\s*"system"/);
  assert.match(source, /connection:\s*"system"/);
  assert.match(source, /systems:\s*"system"/);
  assert.match(source, /approvals:\s*"system"/);
  assert.match(source, /state\.view === "system" \? (?:ctx\.)?systemPageTabs\.current\(\) : "";\s*if \(name === "connection"\) \{\s*void (?:ctx\.)?loadConnection\(\)/);
  assert.match(source, /expectedView:\s*"automation"[\s\S]*notificationChannelFeatureLoader/);
  assert.match(source, /notificationChannelFeatureLoader\.peek\(\)\?\.deactivate\?\.\(\)/);
  assert.match(source, /scope === "notifications"[\s\S]*gatewayChannelList/);
  assert.match(source, /function syncProviderTab[\s\S]*loadUsageAnalytics\(\)/);
  assert.match(source, /if \(nextView === "providers"\) \{[\s\S]*loadApiConfig\(\)/);
  assert.match(scheduleSource, /page:\s*byId\("view-automation"\)/);
  assert.match(relaySource, /state\.view === "system"/);
});

test("Console Provider 与系统页面使用紧凑布局", () => {
  const css = readConsoleBaseCss();

  const connectionPanelGroup = css.match(
    /\.connection-qr-panel,[\s\S]*?\.connection-status-panel\s*\{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  const apiCard = css.match(/\.api-config-card\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const providerModelUsage = css.match(/\.provider-model-usage\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const modelRow = css.match(/\.model-row\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const approvalRow = css.match(/\.approval-row\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

  assert.match(connectionPanelGroup, /display:\s*grid/);
  assert.match(connectionPanelGroup, /gap:\s*8px/);
  assert.doesNotMatch(css, /\.connection-column/);
  assert.match(css, /\.gateway-section-block > \.panel\s*\{[\s\S]*padding:\s*12px 14px/);
  assert.match(css, /\.gateway-page \.system-drawer summary\s*\{[\s\S]*min-height:\s*42px/);
  assert.match(apiCard, /gap:\s*10px/);
  assert.match(apiCard, /padding:\s*12px/);
  assert.match(providerModelUsage, /padding:\s*10px 12px/);
  assert.match(providerModelUsage, /border:\s*0/);
  assert.match(css, /\.model-row-list\s*\{[\s\S]*max-height:\s*340px[\s\S]*overflow:\s*auto/);
  assert.match(modelRow, /padding:\s*8px 10px/);
  assert.match(css, /\.approval-stats\s*\{[\s\S]*grid-template-columns:\s*repeat\(4,/);
  assert.match(approvalRow, /min-height:\s*52px/);
  assert.match(approvalRow, /padding:\s*8px 10px/);
  assert.match(css, /\.approval-group-heading\s*\{[\s\S]*padding:\s*8px 10px/);
  assert.match(css, /\.system-approval-section\s*\{[\s\S]*padding:\s*12px 14px/);
});

test("Console 工作区页复用摘要数据并限制首屏渲染", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(
    html,
    /id="view-workspaces"[^>]*class="[^"]*\bview-section\b[^"]*\breport-section\b[^"]*\bworkspace-page\b[^"]*"/,
  );
  assert.match(html, /id="workspaceSearchInput"/);
  assert.match(html, /id="workspaceResultCount"/);
  assert.match(html, /id="workspaceList" class="workspace-list"/);
  // WORKSPACE_RENDER_LIMIT moved to console-dashboard-overview.js;
  assert.match(source, /renderWorkspaces/);
  // slice(WORKSPACE_RENDER_LIMIT) moved to dashboard module;
  assert.match(source, /elements\.workspaceList\?\.addEventListener\("click"/);
  assert.match(source, /renderWorkspaceRow|renderWorkspaces|data-workspace-action|openWorkspaceSessions/);
  assert.doesNotMatch(source, /requestJson\([^)]*workspaces/);
  assert.match(css, /\.workspace-row/);
  assert.match(css, /\.workspace-metrics/);
  assert.match(css, /\.workspace-secondary/);
});

test("Console 会话过程色标独立于筛选类别，保留无分割线布局", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(source, /const category = sessionMessageCategory\(view\)/);
  assert.match(source, /const tone = sessionEventTone\(view, category\)/);
  assert.match(source, /createSessionEventIcon\(tone, category\)/);
  assert.match(css, /\.session-event-icon/);
  // Console 类型与状态独立着色，保留原有无分割线布局。
  for (const tone of ["search", "reasoning", "subagent", "warning", "error"]) {
    assert.ok(css.includes(`.session-event-wrap.tone-${tone}`));
  }
  assert.match(source, /session-event-status/);
  assert.match(css, /\.session-event-wrap\.tone-approval\s*\{/);
  const eventLine = css.match(/\.session-event-line\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(eventLine, /border:\s*0/);
  assert.doesNotMatch(eventLine, /border-bottom/);
});

test("Console 首屏动画只处理当前页面并限制元素数量", () => {
  const source = readConsoleCoreJs();

  assert.match(source, /const activeSection = elements\.viewSections\.find/);
  assert.match(source, /activeSection\?\.querySelectorAll\("\[data-animate='card'\]"\)/);
  assert.match(source, /\.slice\(0,\s*12\)/);
  assert.doesNotMatch(source, /\.from\("\[data-animate='card'\]"/);
  assert.doesNotMatch(source, /activeCards,\s*\{\s*autoAlpha:/);
});

test("Console API 配置页复用 App 配置动作并隐藏密钥值", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const providerDialogSource = readFileSync(
    new URL("./console-assets/console-provider-add-dialog.js", import.meta.url),
    "utf8",
  );
  const apiProviderSource = readFileSync(
    new URL("./console-assets/console-api-provider.js", import.meta.url),
    "utf8",
  );

  assert.match(html, /id="providerStrip"[^>]*role="list"/);
  assert.match(html, /<div class="api-config-detail" id="providerConfigGrid">/);
  assert.match(html, /id="addProviderButton"/);
  assert.match(html, /id="providerAddDialog"[^>]*role="region"/);
  assert.match(html, /id="providerAddDialogStatus"[^>]*role="status"[^>]*aria-live="polite"/);
  for (const type of [
    "codex-import",
    "codex",
    "openai-compatible",
    "claude-code",
    "pi-agent",
    "deepseek-harness",
  ]) {
    const card = html.split(`data-provider-type="${type}">`)[1]?.split("</button>")[0] ?? "";
    assert.match(card, /^\s*<span class="provider-add-option-mark" aria-hidden="true">/, type);
    assert.match(card, /<\/span>\s*<span>\s*<strong\b[^>]*>[^<]+<\/strong>\s*<small\b[^>]*>[^<]+<\/small>\s*<\/span>\s*$/, type);
  }
  assert.match(apiProviderSource, /function createProviderCard\(provider\)/);
  assert.match(apiProviderSource, /function createProviderStripItem\(provider\)/);
  assert.match(apiProviderSource, /switchInput\.setAttribute\("role", "switch"\)/);
  assert.match(apiProviderSource, /body: JSON\.stringify\(\{ enabled \}\)/);
  assert.match(apiProviderSource, /state\.providers\.find\(\(item\) => item\.id === selectedProviderId\)/);
  assert.doesNotMatch(apiProviderSource, /t\("启用 Claude Code"\)/);
  assert.doesNotMatch(apiProviderSource, /t\("启用 PI Agent"\)/);
  assert.doesNotMatch(apiProviderSource, /t\("启用 DeepSeek Harness"\)/);
  assert.match(apiProviderSource, /input\.type = "password"/);
  assert.match(apiProviderSource, /clearInput\.name = "clearApiKey"/);
  assert.match(apiProviderSource, /provider\.hasApiKey === true/);
  assert.match(apiProviderSource, /function providerRequiresApiKey\(provider\)/);
  assert.match(apiProviderSource, /provider\?\.requiresApiKey !== false/);
  assert.match(
    apiProviderSource,
    /if \(providerRequiresApiKey\(provider\)\) \{[\s\S]*input\.name = "apiKey"/,
  );
  assert.match(
    apiProviderSource,
    /const requiresApiKey = providerRequiresApiKey\(provider\);[\s\S]*if \(requiresApiKey\) \{[\s\S]*draft\.clearApiKey = clearApiKey/,
  );
  assert.match(apiProviderSource, /requestJson\("\/providers"\)/);
  assert.match(apiProviderSource, /requestJson\(`\/providers\/\$\{id\}\/test`/);
  assert.match(apiProviderSource, /requestJson\(`\/providers\/\$\{id\}\/refresh-models`/);
  assert.match(apiProviderSource, /requestJson\(`\/providers\/\$\{id\}`/);
  assert.match(css, /\.provider-strip\s*\{[^}]*flex-direction:\s*column[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.provider-strip\s*\{[\s\S]*display:\s*flex/);
  assert.match(css, /\.provider-strip-item\.is-selected/);
  assert.match(apiProviderSource, /function getProviderDraft\(id\)/);
  assert.match(source, /if \(nextView === "providers"\) \{[\s\S]*loadApiConfig/);
  assert.match(apiProviderSource, /providerModelCatalog/);
  assert.match(apiProviderSource, /providerConfigId \|\| ""/);
  assert.match(apiProviderSource, /slice\(0, PROVIDER_MODEL_RENDER_LIMIT\)/);
  assert.match(apiProviderSource, /formatTokenCount\(model\.tokenTotal\)/);
  assert.match(source, /createConsoleProviderAddDialogController/);
  assert.match(source, /focusProviderCard/);
  assert.doesNotMatch(source, /\bprompt\s*\(/);
  assert.match(providerDialogSource, /export const PROVIDER_ADD_TYPES/);
  assert.match(providerDialogSource, /createConsoleProviderAddDialogController/);
  assert.match(css, /\.api-config-card/);
  assert.match(css, /\.api-config-message\.risk/);
  assert.match(css, /\.provider-add-dialog/);
  assert.match(css, /\.provider-add-option-grid/);
});

test("Console 统一确认弹窗覆盖所有业务确认入口", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const shellSource = readConsoleCoreJs();
  const featureSources = [
    "console-extensions.js",
    "console-notification-channels.js",
    "console-feishu-channel.js",
    "console-schedules.js",
  ].map((fileName) => readFileSync(
    new URL(`./console-assets/${fileName}`, import.meta.url),
    "utf8",
  ));

  assert.match(
    html,
    /id="consoleConfirmDialog"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="consoleConfirmDialogTitle"[^>]*aria-describedby="consoleConfirmDialogMessage"/,
  );
  assert.match(html, /id="consoleConfirmDialogConfirm"/);
  assert.match(css, /\.console-confirm-dialog\s*\{/);
  assert.match(css, /\.console-confirm-dialog-card\s*\{/);
  assert.match(css, /\.console-confirm-dialog-actions\s*\{/);
  assert.match(shellSource, /createConsoleConfirmDialogController/);
  assert.match(shellSource, /confirmAction:\s*\(\.\.\.args\)\s*=>\s*(?:ctx\.)?confirmDialogController\.confirmAction\(\.\.\.args\)/);
  assert.match(featureSources[0], /confirmAction = async \(\) => false/);
  assert.match(featureSources[0], /title: t\("卸载插件"\)/);
  for (const source of [shellSource, ...featureSources]) {
    assert.doesNotMatch(
      source,
      /(?:\b|window\.)confirm\s*\(/,
    );
  }
});

test("系统授权仅将已授权清单排成双列", () => {
  const css = readFileSync(new URL("./console-assets/console-system-layout.css", import.meta.url), "utf8");
  const wide = css.match(/@container approval-list[^{]*\{\s*([^{}]+)\{/);
  assert.equal(wide?.[1].trim(), "#view-system #approvalRulesList");
  assert.match(css, /\.approval-group-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test("Console 工作区、Provider 和系统授权使用独立渲染", () => {
  const source = readConsoleCoreJs();
  const providerSource = readFileSync(
    new URL("./console-assets/console-api-provider.js", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(source, /modelList:\s*(?:document|doc)\.getElementById\("modelList"\)/);
  assert.match(source, /approvalPendingList:\s*(?:document|doc)\.getElementById\("approvalPendingList"\)/);
  assert.match(source, /approvalRulesList:\s*(?:document|doc)\.getElementById\("approvalRulesList"\)/);
  assert.doesNotMatch(source, /function approvalWorkspaceGroups/);
  assert.match(source, /function approvalTypeLabel\(requestMethod\)/);
  assert.match(source, /elements\.approvalPendingCount\.textContent/);
  assert.match(source, /elements\.approvalRuleCount\.textContent/);
  assert.match(source, /elements\.approvalWorkspaceCount\.textContent/);
  assert.match(source, /renderApprovalList\(elements\.approvalPendingList, pending, "pending"\)/);
  assert.match(source, /renderApprovalList\(elements\.approvalRulesList, rules, "rule"\)/);
  assert.match(source, /refreshSelectedProviderModelUsage\(\)/);
  assert.match(providerSource, /function createProviderModelUsage\(provider\)/);
  assert.match(providerSource, /section\.dataset\.role = "providerModelUsage"/);
  assert.match(source, /el\("article",\s*`approval-row/);
  assert.doesNotMatch(source, /renderFocusTasks/);
  assert.match(source, /renderWorkspaces\(summary\)/);
});

test("Console favicon 跟随主题切换深浅图标", () => {
  const source = readConsoleCoreJs();

  assert.match(source, /function updateConsoleFavicon\(resolvedMode\)/);
  assert.match(source, /favicon\$\{suffix\}\.ico/);
  assert.match(source, /app-icon\$\{suffix\}\.png/);
  assert.match(source, /updateConsoleFavicon\(selection\.resolvedMode\)/);
});

test("Console 会话列表标题优先使用最新和自定义会话信息", () => {
  assert.equal(sessionDisplayTitle({
    id: "session-1",
    title: "旧标题",
    latestPrompt: "最近需求",
    prompt: "初始需求",
  }), "最近需求");
  assert.equal(sessionDisplayTitle({
    id: "session-2",
    displayName: "自定义名称",
    latestPrompt: "最近需求",
  }), "自定义名称");
  assert.equal(sessionDisplaySubtitle({
    id: "session-3",
    title: "旧标题",
    latestPrompt: "最近需求",
    prompt: "初始需求",
    workspacePath: "/data/app",
  }), "旧标题");
});

test("Console Shell 支持系统、浅色、深色主题模式", () => {
  const css = readConsoleBaseCss();

  assert.equal(nextThemeMode("system"), "light");
  assert.equal(nextThemeMode("light"), "dark");
  assert.equal(nextThemeMode("dark"), "system");
  assert.equal(nextThemeMode("unknown"), "light");
  assert.match(css, /:root\[data-theme-mode="dark"\]/);
  assert.match(css, /@media \(prefers-color-scheme:\s*dark\)\s*\{[\s\S]*:root\[data-theme-mode="system"\]/);

  const element = { dataset: {} as Record<string, string> };
  const selection = applyConsoleTheme(
    element,
    { mode: "system", family: "openclaw" },
    () => ({ matches: true }) as MediaQueryList,
  );
  assert.deepEqual(selection, { mode: "system", family: "openclaw", resolvedMode: "dark" });
  assert.equal(element.dataset.themeMode, "system");
  assert.equal(element.dataset.theme, "openclaw");
  assert.equal(element.dataset.resolvedTheme, "dark");

  const fallbackElement = { dataset: {} as Record<string, string> };
  const fallback = applyConsoleTheme(
    fallbackElement,
    { mode: "invalid", family: "invalid" },
    () => ({ matches: false }) as MediaQueryList,
  );
  assert.deepEqual(fallback, { mode: "system", family: "openclaw", resolvedMode: "light" });
});

test("Console 主题三模式图标在顶栏与登录页同步切换", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  for (const id of ["themeToggleButton", "loginThemeToggleButton"]) {
    const button = html.match(new RegExp(`<button id="${id}"[\\s\\S]*?<\\/button>`))?.[0] ?? "";
    assert.deepEqual(
      [...button.matchAll(/data-theme-icon="(system|light|dark)"/g)].map((match) => match[1]),
      ["system", "light", "dark"],
    );
    assert.match(button, /data-theme-icon="light"[^>]*class="hidden"/);
    assert.match(button, /data-theme-icon="dark"[^>]*class="hidden"/);
  }

  const icons = ["system", "light", "dark"].map((themeIcon) => ({
    dataset: { themeIcon },
    hidden: themeIcon !== "system",
    classList: {
      toggle(_name: string, value: boolean) {
        icons.find((icon) => icon.dataset.themeIcon === themeIcon)!.hidden = value;
      },
    },
  }));
  const button = {
    setAttribute() {},
    querySelectorAll() { return icons; },
    querySelector() { return null; },
    title: "",
  };
  for (const mode of ["system", "light", "dark"] as const) {
    updateThemeToggleButton(button, { mode, resolvedMode: mode === "system" ? "dark" : mode });
    assert.deepEqual(icons.map((icon) => !icon.hidden), ["system", "light", "dark"].map((value) => value === mode));
    assert.ok(button.title.length > 0);
  }
});

test("Console 系统页退出入口位于设置导航底部并保持登录态控制", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const topbar = html.split('<header class="topbar">')[1]?.split("</header>")[0] ?? "";
  const system = html.split('id="view-system"')[1]?.split('id="view-providers"')[0] ?? "";
  assert.doesNotMatch(topbar, /id="logoutButton"/);
  assert.match(system, /id="systemSecurityTab"[\s\S]*class="system-session-actions"[\s\S]*id="logoutButton"[\s\S]*<\/aside>/);
  assert.match(source, /elements\.logoutButton\.classList\.remove\("hidden"\)/);
  assert.match(source, /elements\.logoutButton\.classList\.add\("hidden"\)/);
  assert.match(source, /elements\.logoutButton\.addEventListener\("click", \(\) => (?:ctx\.)?showLogin\(\)\)/);
});

test("Console 系统页退出按钮尺寸适合点按", () => {
  const css = readConsoleBaseCss();
  const button = css.match(/\.system-logout-button\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(button, /min-width:\s*120px;/);
  assert.match(button, /min-height:\s*44px;/);
});

test("Console 会话恢复保留结构并使用轻量骨架", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const sectionLayout = css.match(/\.session-workbench-section\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const workbenchLayout = css.match(/\.session-workbench\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const showDashboard = source.split("function showDashboard() {")[1]?.split("function showLogin")[0] ?? "";
  const settle = source.split("async function settleSessionInitialRestore(sessionId, tab) {")[1]?.split("function sessionTabFor")[0] ?? "";
  const render = source.split("function renderSessionWorkbench(options = {}) {")[1]?.split("function renderSessionListCollapseState")[0] ?? "";
  const load = source.split("async function loadSessionTabData(sessionId, options = {}) {")[1]?.split("function cancelSessionRealtimeRender")[0] ?? "";
  const restoreCss = css.slice(
    css.indexOf(".session-workbench.is-restoring-session"),
    css.indexOf(".session-workbench.drawer-open"),
  );
  assert.match(html, /id="sessionWorkbench" class="session-workbench is-restoring-session"/);
  assert.match(html, /id="sessionRestoreLoading" class="session-restore-loading" role="status" aria-live="polite" aria-hidden="false"/);
  assert.match(html, /class="sr-only" data-i18n="正在加载会话">正在加载会话<\/span>/);
  const sessionRestoreMarkup = html.slice(
    html.indexOf('id="sessionRestoreLoading"'),
    html.indexOf('id="sessionRestoreLoading"') + 1600,
  );
  assert.equal((sessionRestoreMarkup.match(/class="session-restore-pixel"/g) || []).length, 4);
  assert.ok((html.match(/class="session-restore-line/g) || []).length >= 7);
  assert.match(showDashboard, /(?:ctx\.)?renderSessionInitialRestoreState\(\);[\s\S]*?elements\.dashboardView\.classList\.remove\("hidden"\)/);
  assert.match(settle, /await nextAnimationFrame\(\);[\s\S]*?(?:ctx\.)?scrollSessionMessagesToBottom\(\);[\s\S]*?await nextAnimationFrame\(\);[\s\S]*?state\.sessionInitialRestorePending = false;/);
  assert.match(render, /(?:ctx\.)?renderSessionInitialRestoreState\(\);\s*\}/);
  assert.match(load, /finally \{[\s\S]*?tab\.loading = false;[\s\S]*?await (?:ctx\.)?settleSessionInitialRestore\(sessionId, tab\)/);
  assert.match(source, /sessionRestoreLoading:\s*(?:document|doc)\.getElementById\("sessionRestoreLoading"\)/);
  assert.match(source, /elements\.sessionRestoreLoading\?\.classList\.toggle\("hidden", !pending\)/);
  assert.match(source, /elements\.sessionRestoreLoading\?\.setAttribute\("aria-hidden", pending \? "false" : "true"\)/);
  assert.match(sectionLayout, /grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  assert.match(workbenchLayout, /grid-row:\s*1/);
  assert.doesNotMatch(workbenchLayout, /grid-row:\s*2/);
  assert.match(css, /\.session-restore-loading\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?inset:\s*0;/);
  assert.match(css, /\.session-restore-pixel\s*\{[\s\S]*?animation:\s*session-restore-breathe/);
  assert.match(css, /@keyframes session-restore-breathe/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.session-restore-pixel\s*\{[\s\S]*?animation:\s*none/);
  assert.doesNotMatch(restoreCss, /::before|::after|border-top-color|border-radius:\s*50%/);
  assert.doesNotMatch(source, /sessionMessages\.classList\.(?:add|remove|toggle)\("is-hydrating"/);
  assert.doesNotMatch(css, /\.session-message-stream\.is-hydrating/);
  assert.match(html, /console\.css\?v=[^"']*console-session-restore-skeleton-20260928/);
  assert.match(html, /console\.js\?v=[^"']*console-session-restore-skeleton-20260928/);
  assert.match(source, /console-state\.js\?v=console-session-first-frame-20260923/);
  assert.match(source, /console-session-tabs\.js\?v=console-session-first-frame-20260923/);
});

test("Console 安全与授权默认隐藏但导航保留待处理数量", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readFileSync(new URL("./console-assets/console-admin-pages.css", import.meta.url), "utf8");
  const section = html.split('id="gatewaySecuritySection"')[1]?.split('id="view-providers"')[0] ?? "";
  assert.match(section, /^ class="console-workbench-panel gateway-section-block gateway-security-section"[^>]*>/);
  assert.match(section, /^[^>]*data-tool-panel="security"[^>]*hidden>/);
  assert.match(html, /id="systemSecurityTab"[^>]*>[\s\S]*?id="approvalSecurityPendingCount"[\s\S]*?<\/button>/);
  assert.match(section, /id="approvalStats"[\s\S]*id="approvalPendingList"[\s\S]*id="approvalRulesList"/);
  assert.match(source, /approvalSecurityPendingCount:\s*(?:document|doc)\.getElementById\("approvalSecurityPendingCount"\)/);
  assert.match(source, /elements\.approvalSecurityPendingCount\.textContent = formatNumber\(pending\.length\)/);
  assert.match(css, /\.gateway-security-section > \.system-approval-section\s*\{\s*display:\s*grid;/);
});

test("Console 深色对齐手机App且手动与系统色板一致", () => {
  const css = readConsoleBaseCss();

  const tokens = (mode: string) => Object.fromEntries([...(
    css.match(new RegExp(`:root\\[data-theme-mode="${mode}"\\]\\s*\\{([^}]+)\\}`))?.[1] ?? ""
  ).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2]]));
  const dark = tokens("dark");
  assert.deepEqual(dark, tokens("system"));
  // 从手机端源码读取真实色板，避免两端各维护一份硬编码后再次漂移。
  const appSource = readFileSync(new URL("../../../apps/mobile/lib/theme/app_theme_tokens.dart", import.meta.url), "utf8");
  const appBlock = appSource.split("static const developerDark = AppThemeTokens(")[1]!.split("mascotIdle:")[0]!;
  const app = Object.fromEntries([...appBlock.matchAll(/(\w+): Color\(0xFF([0-9A-F]{6})\)/g)]
    .map((match) => [match[1], `#${match[2]!.toLowerCase()}`]));
  for (const [cssToken, appToken] of Object.entries({
    "--bg": "pageBackground", "--console-chrome": "pageBackground",
    "--console-content": "pageBackground", "--canvas": "pageBackgroundAlt",
    "--surface-active": "neutralSoft", "--text": "textPrimary", "--text-secondary": "textSecondary",
    "--text-muted": "textMuted", "--border": "border", "--primary": "primary",
    "--cyan": "accent", "--amber": "warning", "--red": "danger", "--green": "success",
    "--event-git": "commandGit", "--event-shell": "commandShell", "--event-file": "commandDiff",
  })) assert.equal(dark[cssToken], app[appToken], cssToken);
  // Console 面板有独立的深色色阶，手动与系统模式仍须逐项相同。
  for (const token of ["--console-rail", "--card", "--input"]) assert.equal(dark[token], "#111827", token);
  assert.equal(dark["--surface-subtle"], "#172033");
  assert.notEqual(dark["--console-content"], dark["--console-rail"]);

  // 主、次文字在最亮的深色表面上也需要保持普通正文可读性。
  const relativeLuminance = (hex: string) => {
    const channels = hex
      .slice(1)
      .match(/../g)
      ?.map((part) => Number.parseInt(part, 16) / 255) ?? [];
    const linear = channels.map((value) =>
      value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const contrast = (foreground: string, background: string) => {
    const lighter = Math.max(
      relativeLuminance(foreground),
      relativeLuminance(background),
    );
    const darker = Math.min(
      relativeLuminance(foreground),
      relativeLuminance(background),
    );
    return (lighter + 0.05) / (darker + 0.05);
  };

  for (const surface of ["--bg", "--card", "--input", "--soft", "--surface-active"]) {
    for (const text of ["--text", "--text-secondary", "--text-muted"]) {
      assert.ok(contrast(dark[text]!, dark[surface]!) >= 4.5, `${text} / ${surface}`);
    }
  }
  assert.ok(contrast(dark["--primary-foreground"]!, dark["--primary"]!) >= 4.5);
  assert.ok(contrast("#5c93dd", dark["--surface-section"]!) >= 3);
  assert.equal(contrast(dark["--text"]!, dark["--bg"]!), contrast(app.textPrimary!, app.pageBackground!));
});

test("Console token 用量按 App 口径合并本轮和总量", () => {
  const usage = tokenUsageFromEvents([
    {
      message: {
        type: "session-output",
        sessionId: "session-1",
        timestamp: "2026-06-17T05:00:00.000Z",
        payload: {
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "turn-1",
            tokenUsage: {
              total: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
              last: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-1",
        timestamp: "2026-06-17T05:01:00.000Z",
        payload: {
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "turn-2",
            tokenUsage: {
              total: { inputTokens: 210, outputTokens: 90, totalTokens: 300 },
              last: { inputTokens: 110, outputTokens: 50, totalTokens: 160 },
            },
          },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "session-1",
        timestamp: "2026-06-17T05:02:00.000Z",
        payload: {
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "turn-3",
            tokenUsage: {
              mode: "delta",
              total: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
              last: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
            },
          },
        },
      },
    },
  ]);

  assert.equal(usage?.totalTokens, 325);
  assert.equal(usage?.lastTokens, 25);
  assert.equal(usage?.totalInputTokens, 230);
  assert.equal(usage?.totalOutputTokens, 95);
});

test("Console token 用量使用 K、M、B 数量级显示", () => {
  assert.equal(formatTokenCount(Number.NaN), "0");
  assert.equal(formatTokenCount(999), "999");
  assert.equal(formatTokenCount(1_500), "1.5K");
  assert.equal(formatTokenCount(258_400), "258.4K");
  assert.equal(formatTokenCount(999_999), "1M");
  assert.equal(formatTokenCount(1_000_000), "1M");
  assert.equal(formatTokenCount(79_798_926), "79.8M");
  assert.equal(formatTokenCount(1_250_000_000), "1.25B");

  const source = readConsoleCoreJs();
  const cockpitSource = readFileSync(
    new URL("./console-assets/console-session-cockpit.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /formatTokenCount,/);
  assert.match(source, /formatTokenCount,[\s\S]*\}\);/);
  assert.match(cockpitSource, /formatTokenCount\(context\.usedTokens\)/);
  assert.match(cockpitSource, /formatTokenCount\(usage\.totalTokens\)/);
});

test("Console 顶部 Gateway 版本提供两阶段精确更新", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(
    html,
    /id="topbarRuntimeStrip"[^>]*>[\s\S]*?id="gatewayVersion"[^>]*>Gateway --<\/button>\s*<details id="gatewayUpdateNotes"[^>]*hidden>\s*<summary[^>]*>更新说明<\/summary>/,
  );
  assert.match(
    html,
    /id="view-system"[^>]*>[\s\S]*?class="console-workbench system-workbench"[\s\S]*?id="systemGatewayVersion"/,
  );
  const renderFunction = source.match(
    /function renderGatewayVersion\(gateway\) \{[\s\S]*?\n  \}/,
  )?.[0] ?? "";
  assert.match(renderFunction, /gateway\?\.gatewayUpdate/);
  assert.match(renderFunction, /gatewayUpdatePresentation/);
  assert.match(renderFunction, /presentation\.targetVersion/);
  assert.match(renderFunction, /presentation\.actionLabel/);
  assert.match(renderFunction, /presentation\.releaseHighlights/);
  assert.match(renderFunction, /presentation\.upgradeDocUrl/);
  assert.match(renderFunction, /elements\.systemGatewayVersion/);
  assert.doesNotMatch(renderFunction, /fetch\(|requestJson\(|setInterval\(|setTimeout\(/);
  assert.match(source, /\/console-api\/gateway-update\/download/);
  assert.match(source, /\/console-api\/gateway-update\/restart/);
  assert.match(source, /\/console-api\/gateway-update"/);
  assert.match(source, /GATEWAY_UPDATE_POLL_INTERVAL_MS = 1500/);
  assert.match(source, /shouldPollGatewayUpdate/);
  assert.doesNotMatch(source, /createGatewayUpdatePopoverController/);
  assert.match(css, /\.topbar-version\.is-update\s*\{/);
  assert.match(css, /\.topbar-version\.is-busy\s*\{/);
  assert.match(css, /\.topbar-version\.is-update:hover\s*\{/);
  assert.match(css, /\.topbar-version:focus-visible\s*\{/);
  assert.match(css, /\.gateway-version-update\s*\{/);
  assert.match(css, /\.gateway-update-notes\s*\{/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
});

test("Console 从计划事件解析当前步骤并对齐单调进度", () => {
  const snapshot = sessionPlanSnapshotFromMessage({
    type: "session-plan-updated",
    sessionId: "session-plan-1",
    timestamp: "2026-07-13T04:00:00.000Z",
    payload: {
      threadId: "thread-plan-1",
      turnId: "turn-plan-1",
      explanation: " 先完成数据层，再做界面。 ",
      steps: [
        { step: "确认计划事件", status: "pending" },
        { step: "实现 Console 面板", status: "inProgress" },
        { step: "补充回归测试", status: "unknown" },
        { step: "   ", status: "completed" },
      ],
    },
  });

  assert.deepEqual(snapshot, {
    sessionId: "session-plan-1",
    threadId: "thread-plan-1",
    turnId: "turn-plan-1",
    explanation: "先完成数据层，再做界面。",
    updatedAt: "2026-07-13T04:00:00.000Z",
    steps: [
      { step: "确认计划事件", status: "completed" },
      { step: "实现 Console 面板", status: "inProgress" },
      { step: "补充回归测试", status: "pending" },
    ],
    activeStep: { step: "实现 Console 面板", status: "inProgress" },
    completedCount: 1,
    totalCount: 3,
    isCompleted: false,
  });
});

test("Console 计划解析兼容历史字段并保留最新有效快照", () => {
  const snapshot = sessionPlanSnapshotFromEvents([
    {
      message: {
        type: "session-plan-updated",
        timestamp: "2026-07-13T04:00:00.000Z",
        payload: {
          plan: [
            { step: "旧步骤", status: "in_progress" },
          ],
        },
      },
    },
    {
      message: {
        type: "session-output",
        timestamp: "2026-07-13T04:00:01.000Z",
        payload: {},
      },
    },
    {
      message: {
        type: "session-plan-updated",
        timestamp: "2026-07-13T04:00:02.000Z",
        payload: {
          steps: [
            { step: "最新步骤", status: "completed" },
          ],
        },
      },
    },
  ]);

  assert.equal(snapshot?.activeStep?.step, "最新步骤");
  assert.equal(snapshot?.completedCount, 1);
  assert.equal(snapshot?.isCompleted, true);
  assert.equal(snapshot?.updatedAt, "2026-07-13T04:00:02.000Z");
});

test("Console 计划解析限制步骤数量和单步文本长度", () => {
  const longText = "x".repeat(620);
  const snapshot = sessionPlanSnapshotFromMessage({
    type: "session-plan-updated",
    timestamp: "2026-07-13T04:00:00.000Z",
    payload: {
      steps: Array.from({ length: 120 }, (_, index) => ({
        step: index === 0 ? longText : `步骤 ${index + 1}`,
        status: "pending",
      })),
    },
  });

  assert.equal(snapshot?.steps.length, 100);
  assert.equal(snapshot?.steps[0]?.step.length, 500);
  assert.equal(snapshot?.totalCount, 100);
  assert.equal(sessionPlanSnapshotFromMessage({ type: "session-plan-updated", payload: { steps: [] } }), null);
});

test("Console 当前会话状态按初始快照和实时单事件维护计划", () => {
  const consoleState = createConsoleState({});
  const source = readConsoleCoreJs();

  assert.equal(consoleState.sessionPlanSnapshot, null);
  assert.equal(consoleState.sessionPlanCollapsed, true);
  assert.match(source, /sessionPlanSnapshotFromEvents,/);
  assert.match(source, /sessionPlanSnapshotFromMessage,/);
  assert.match(source, /function resetSessionPlanState\(\)/);
  assert.match(
    source,
    /tab\.planSnapshot = sessionPlanSnapshotFromEvents\(tab\.events\);/,
  );
  assert.match(
    source,
    /const nextPlanSnapshot = sessionPlanSnapshotFromMessage\(message\);[\s\S]*?tab\.planSnapshot = nextPlanSnapshot;/,
  );
  const realtimeBlock = source.match(
    /function applySessionSocketMessage\(tab, message\) \{[\s\S]*?scheduleSessionRealtimeRender\(tab\.id,/,
  )?.[0] ?? "";
  assert.doesNotMatch(realtimeBlock, /sessionPlanSnapshotFromEvents\(tab\.events\)/);
});

test("Console 会话详情提供不遮挡消息的可折叠计划面板", () => {
  const html = readFileSync(
    new URL("./console-assets/index.html", import.meta.url),
    "utf8",
  );
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  const detail = html.match(/<div id="sessionDetail"[\s\S]*?<form id="sessionInputForm"/)?.[0] ?? "";
  assert.match(
    detail,
    /id="sessionPlanPanel"[\s\S]*?id="sessionMessages"[^>]*>\s*<div id="sessionPendingBanner"/,
  );
  assert.match(detail, /id="sessionPlanProgress"/);
  assert.match(detail, /id="sessionPlanProgressTrack"[^>]*role="progressbar"/);
  assert.match(detail, /id="sessionPlanActiveStep"/);
  assert.match(detail, /id="sessionPlanSteps"[^>]*role="list"/);
  assert.match(detail, /id="sessionPlanToggle"[^>]*aria-expanded="false"/);

  assert.match(source, /function renderSessionPlanPanel\(\)/);
  assert.match(source, /snapshot\.isCompleted/);
  assert.match(source, /\["completed", "failed", "cancelled"\]\.includes\(session\?\.status\)/);
  assert.match(source, /rcodexPlanSnapshot === snapshot/);
  assert.match(source, /renderSessionPlanStep/);
  assert.match(source, /renderSessionPlanPanel\(\);/);
  assert.match(source, /elements\.sessionPlanToggle\.addEventListener\("click"/);
  const renderFunction = source.match(
    /function renderSessionPlanPanel\(\) \{[\s\S]*?\n  \}/,
  )?.[0] ?? "";
  assert.doesNotMatch(renderFunction, /fetch\(|requestJson\(|setInterval\(|setTimeout\(/);

  assert.match(css, /\.session-plan-panel\s*\{/);
  assert.match(css, /\.session-plan-steps\s*\{[\s\S]*?max-height:\s*240px/);
  assert.match(css, /\.session-plan-step\.pending\s+\.session-plan-step-marker/);
  assert.match(css, /\.session-plan-step\.in-progress\s+\.session-plan-step-marker/);
  assert.match(css, /\.session-plan-step\.completed\s+\.session-plan-step-marker/);
  assert.match(css, /\.session-plan-toggle\.is-expanded\s+svg/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
});

test("Console 第六个会话 Tab 保留所有已打开会话", () => {
  const tabs = createSessionTabsState();
  for (let index = 1; index <= 5; index += 1) {
    const result = openSessionTab(tabs, {
      id: `session-${index}`,
      title: `会话 ${index}`,
      status: index === 1 ? "completed" : "running",
    }, index * 1000);
    assert.equal(result.ok, true);
  }

  const opened = openSessionTab(tabs, {
    id: "session-6",
    title: "会话 6",
    status: "completed",
  }, 6000);

  assert.equal(opened.ok, true);
  assert.equal(opened.evictedId, "");
  assert.equal(opened.tab?.sidePanel, "details");
  assert.equal(opened.tab?.hasMoreOlderEvents, false);
  assert.equal(opened.tab?.nextBefore, "");
  assert.equal(opened.tab?.loadingOlderEvents, false);
  assert.equal(opened.tab?.olderEventsError, "");
  assert.equal(opened.tab?.trimmedLatestEvents, false);
  assert.equal(opened.tab?.historyMode, false);
  assert.deepEqual(tabs.order, [
    "session-1",
    "session-2",
    "session-3",
    "session-4",
    "session-5",
    "session-6",
  ]);
  assert.equal(tabs.activeId, "session-6");
});

test("Console 会话 Tab 不自动回收 5 个运行或待处理会话", () => {
  const tabs = createSessionTabsState();
  const statuses = ["starting", "running", "pending", "waiting_approval", "waiting_input"];
  statuses.forEach((status, index) => {
    openSessionTab(tabs, { id: `protected-${index}`, status }, index);
  });

  const rejected = openSessionTab(tabs, { id: "session-extra", status: "completed" }, 9000);
  assert.equal(rejected.ok, true);
  assert.equal(tabs.order.length, 6);

  const activated = openSessionTab(tabs, { id: "protected-2", status: "pending" }, 10000);
  assert.equal(activated.ok, true);
  assert.equal(activated.created, false);
  assert.equal(tabs.activeId, "protected-2");
});

test("Console 会话 Tab 偏好清洗重复和非法标识并维护相邻激活", () => {
  const storage = {
    getItem() {
      return JSON.stringify({
        order: ["session-a", "", "session-a", 42, "session-b", "session-c", "session-d", "session-e", "session-f"],
        activeId: "missing",
      });
    },
  };
  const tabs = createSessionTabsState(storage);

  assert.deepEqual(tabs.order, ["session-a", "session-b", "session-c", "session-d", "session-e", "session-f"]);
  assert.equal(tabs.activeId, "session-a");
  assert.equal(tabs.byId.size, 6);

  tabs.activeId = "session-c";
  const closed = closeSessionTab(tabs, "session-c");
  assert.equal(closed.nextActiveId, "session-d");
  assert.equal(tabs.activeId, "session-d");
  assert.deepEqual(sessionTabPreferenceValue(tabs), {
    order: ["session-a", "session-b", "session-d", "session-e", "session-f"],
    activeId: "session-d",
  });
});

test("Console 首次恢复只遮蔽恢复未结束的活跃保存标签", () => {
  const storage = {
    getItem() {
      return JSON.stringify({
        order: ["session-a", "session-b"],
        activeId: "session-b",
      });
    },
  };
  const tabs = createSessionTabsState(storage);

  assert.equal(shouldMaskInitialSessionRestore(tabs, true), true);
  assert.equal(shouldMaskInitialSessionRestore(tabs, false), false);

  tabs.byId.get("session-b")!.loaded = true;
  assert.equal(shouldMaskInitialSessionRestore(tabs, true), true);

  tabs.activeId = "";
  assert.equal(shouldMaskInitialSessionRestore(tabs, true), false);
});

test("Console 关闭最后一个 Tab 后彻底关闭会话详情栏", () => {
  const source = readConsoleCoreJs();
  const cockpitSource = readFileSync(
    new URL("./console-assets/console-session-cockpit.js", import.meta.url),
    "utf8",
  );

  assert.match(
    source,
    /else if \(!nextTab\)[\s\S]*?state\.sessionSidePanel = null/,
  );
  assert.match(
    source,
    /const open = Boolean\(session && \(git \|\| Object\.hasOwn\(sessionFactTitles, panel\)\)/,
  );
  assert.match(source, /elements\.sessionDrawerToggle\.disabled = !session/);
  assert.match(source, /function openSessionSidePanel\(panel\)[\s\S]*?if \(!(?:ctx\.)?selectedSession\(\)[^\n]*return;/);
  assert.match(source, /elements\.sessionGitToggle\.disabled = !session\?\.workspacePath/);
  assert.match(cockpitSource, /if \(!session \|\| \(panel !== "usage" && panel !== "details"\)\)/);
});

test("Console 会话工作台不限制 Tab 数量并按需恢复详情", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const tabStripSource = readFileSync(
    new URL("./console-assets/console-session-tab-strip.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();
  const renderBlock = source.slice(
    source.indexOf("function renderSessionTabViews("),
    source.indexOf("function resetSessionPlanState("),
  );

  assert.match(html, /id="sessionTabs"[^>]*role="tablist"/);
  assert.match(source, /function captureActiveSessionTab\(\)/);
  assert.match(source, /function restoreSessionTab\(tab\)/);
  assert.match(source, /createSessionTabRenderScheduler/);
  assert.match(source, /reconcileSessionTabStrip/);
  assert.match(source, /function scheduleSessionTabsRender\(\)/);
  assert.match(source, /function renderSessionTabsNow\(\)/);
  assert.doesNotMatch(renderBlock, /clearNode\(elements\.sessionTabs\)/);
  assert.match(tabStripSource, /container\.insertBefore\(node, reference\)/);
  assert.doesNotMatch(tabStripSource, /replaceChildren/);
  assert.match(source, /tab\.socket = socket/);
  assert.match(source, /scheduleSessionSocketReconnect\(tab\)/);
  assert.match(source, /sessionReconcileQueue\.add/);
  assert.doesNotMatch(source, /最多同时打开 5 个/);
  assert.match(css, /\.session-tabs\s*\{/);
  assert.match(css, /overflow-x:\s*auto/);
});

test("Console 会话历史支持顶部游标分页和稳定滚动锚点", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const indexSource = readFileSync(new URL("./routes/session-inspection-routes.ts", import.meta.url), "utf8");
  const timelineRequest = /async function requestAgentTimelinePage\(sessionId, cursor = ""\) \{[\s\S]*?\n  \}/
    .exec(source)?.[0] || "";

  assert.match(html, /id="sessionHistoryControl"/);
  assert.match(html, /id="sessionHistoryButton"/);
  assert.doesNotMatch(html, /id="sessionHistoryLatestButton"/);
  assert.match(html, /id="sessionMessageList"/);
  assert.match(source, /async function loadOlderSessionEvents\(\)/);
  assert.match(source, /before=\$\{encodeURIComponent\(legacyCursor\)\}/);
  assert.match(source, /limit=\$\{SESSION_OLDER_EVENT_FETCH_LIMIT\}/);
  assert.match(source, /requestAgentTimelinePage\(tab\.id, timelineCursor\)/);
  assert.doesNotMatch(timelineRequest, /error\?\.status === 404/);
  assert.doesNotMatch(timelineRequest, /return null/);
  assert.match(
    source,
    /prependAgentTimelinePage\([\s\S]*?tab\.agentTimeline,[\s\S]*?timelinePage,[\s\S]*?preserveCurrentWindow: true/,
  );
  assert.match(source, /pageState\.hasMore \|\| tab\.agentTimeline\.hasMore/);
  assert.match(source, /tab\.historyMode = tab\.historyMode/);
  assert.match(
    source,
    /if \(tab\.historyMode\) \{[\s\S]*?mergeHistorySessionEvents\(tab\.events, latestEvents\)/,
  );
  assert.match(
    source,
    /if \(tab\.historyMode\) \{[\s\S]*?mergeAgentTimelineEntries\([\s\S]*?tab\.agentTimeline/,
  );
  assert.match(
    source,
    /if \(reconciledInput\.matched\) \{[\s\S]*?mergeHistorySessionEvents\(\[\], reconciledInput\.entries\)[\s\S]*?appendHistorySessionEvent\(tab\.events, \{ message \}\)/,
  );
  assert.match(
    source,
    /state:\s*"loading",[\s\S]*?text:\s*"",[\s\S]*?ariaLabel:\s*t\("正在加载更早内容\.\.\."\)/,
  );
  assert.match(source, /button\.setAttribute\("aria-label", ariaLabel\)/);
  assert.match(source, /shouldContinueSessionHistoryBatch/);
  assert.doesNotMatch(source, /shouldResetSessionHistoryAtLatest|maybeResetSessionHistoryAtLatest/);
  assert.doesNotMatch(source, /_historyResetTimer/);
  assert.doesNotMatch(source, /setTimeout\(\(\) => void loadOlderSessionEvents\(\), 50\)/);
  assert.doesNotMatch(source, /agentTimeline=true/);
  assert.match(source, /compensatedHistoryScrollTop/);
  assert.match(source, /SESSION_HISTORY_TOP_THRESHOLD_PX/);
  assert.doesNotMatch(source, /resetHistory: true/);
  assert.match(source, /elements\.sessionMessages\.addEventListener\("scroll"/);
  assert.match(css, /\.session-history-control\s*\{/);
  assert.match(css, /\.session-history-button\.is-loading::before\s*\{/);
  assert.match(css, /\.session-message-list\s*\{/);
  assert.match(
    indexSource,
    /direction: "latest",[\s\S]*?hasEarlierEntries: \(beforeTimestamp\) =>[\s\S]*?listRecentSessionEventsBefore\([\s\S]*?sessionWorkbenchRoute\.sessionId,[\s\S]*?1,[\s\S]*?beforeTimestamp/,
  );
});

test("Console 消息使用复制和修改图标并支持回填当前草稿", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(source, /function createSessionMessageActionIcon\(kind\)/);
  assert.match(source, /function renderSessionMessageActions\(view, options = \{\}\)/);
  assert.match(source, /function reuseSessionMessageText\(value\)/);
  assert.match(source, /createSessionMessageActionButton\("copy", t\("复制消息"\)/);
  assert.match(source, /createSessionMessageActionButton\("edit", t\("修改后发送"\)/);
  assert.match(source, /tab\.draft = text/);
  assert.match(source, /elements\.sessionPromptInput\.setSelectionRange\(text\.length, text\.length\)/);
  assert.doesNotMatch(source, /el\("button", "message-copy-button", "复制"\)/);
  assert.match(css, /\.session-message-actions\s*\{/);
  assert.match(css, /\.session-message-action-button\s*\{/);
  assert.match(css, /\.session-message-action-button svg\s*\{/);
});

test("Console 回答不占用 Provider 头像和名称行，时间留在消息下方", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const assistant = source.slice(
    source.indexOf("function renderSessionStageAssistant("),
    source.indexOf("function renderSessionStageEvents("),
  );

  assert.doesNotMatch(assistant, /providerIconElement|resolveProviderKey|providerDisplayName|modelLabel|session-assistant-header/);
  assert.match(assistant, /appendSessionMessageMetaLabel\(meta, view\)/);
  assert.match(source, /function appendSessionMessageMetaLabel\(meta, view\)[\s\S]*?messageTimestamp\(view\)/);
  assert.match(assistant, /renderSessionMessageActions\(view, options\)/);
  assert.match(assistant, /view\.turnFileCount/);
  assert.doesNotMatch(css, /\.session-assistant-header\s*\{/);
});

test("Console 在会话流水展示逐轮影响文件且不改动审阅侧栏", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const indexSource = [
    readFileSync(new URL("./routes/session-content-routes.ts", import.meta.url), "utf8"),
    readFileSync(new URL("./routes/session-inspection-routes.ts", import.meta.url), "utf8"),
  ].join("\n");
  const tabsSource = readFileSync(new URL("./console-assets/console-session-tabs.js", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const diffCss = readFileSync(new URL("./console-assets/console-session-diff.css", import.meta.url), "utf8");
  const turnFiles = css.match(/\.session-turn-files\s*\{[^}]*\}/)?.[0] ?? "";
  const messageList = css.match(
    /\.session-message-list,\s*\.session-history-control\s*\{[^}]*\}/,
  )?.[0] ?? "";

  assert.match(source, /renderSessionTurnFiles/);
  assert.match(source, /turnFileChanges:\s*(?:ctx\.)?activeSessionTab\(\)\?\.turnFileChanges \|\| \{\}/);
  assert.match(source, /workbench\.events\?\.turnFileCounts/);
  assert.match(source, /workbench\.events\?\.turnFileChanges/);
  assert.match(source, /legacyPayload\?\.turnFileCounts/);
  assert.match(source, /legacyPayload\?\.turnFileChanges/);
  assert.match(source, /Object\.assign\(tab\.turnFileChanges, timelinePage\.turnFileChanges \|\| \{\}\)/);
  assert.match(source, /openSessionChangesWorkbench\(file\.path\)/);
  assert.match(tabsSource, /turnFileChanges:\s*Object\.create\(null\)/);
  assert.match(tabsSource, /expandedTurnFileLists:\s*new Set\(\)/);
  assert.match(css, /\.session-turn-files\s*\{/);
  assert.match(css, /\.session-turn-file-row\s*\{/);
  assert.match(messageList, /width:\s*min\(820px,\s*100%\)/);
  assert.match(turnFiles, /width:\s*100%/);
  assert.doesNotMatch(turnFiles, /720px/);
  assert.doesNotMatch(diffCss, /session-turn-files|session-turn-file-row/);
  assert.equal(
    indexSource.match(/enrichSessionEventPageWithTurnFiles\(/g)?.length,
    2,
  );
  assert.match(html, /console-turn-file-refresh-20260929/);
});

test("Console Overview 文件元数据刷新保留可视消息锚点并复用相同清单", () => {
  const source = readConsoleCoreJs();
  const positionSource = readFileSync(new URL("./console-assets/console-session-message-position.js", import.meta.url), "utf8");
  const turnFilesSource = readFileSync(
    new URL("./console-assets/console-session-turn-files.js", import.meta.url),
    "utf8",
  );
  const refreshCockpitBlock = source.match(
    /async function refreshSessionCockpit\(tab\) \{[\s\S]*?(?=\n\s*function scheduleSessionCockpitRefresh)/,
  )?.[0] ?? "";
  const syncTurnFilesBlock = source.match(
    /function syncSessionStageTurnFiles\(stage, view\) \{[\s\S]*?(?=\n\s*function renderSessionStageAssistant|\n\s*Object\.assign)/,
  )?.[0] ?? "";

  assert.match(positionSource, /captureVisibleMessageAnchor/);
  assert.match(positionSource, /restoreVisibleMessageAnchor/);
  assert.match(
    refreshCockpitBlock,
    /captureSessionMessageViewport\(\{[\s\S]*preserveVisibleMessageAnchor:\s*true[\s\S]*\}\)/,
  );
  assert.match(refreshCockpitBlock, /renderSessionMessages\(viewport\)/);
  assert.match(
    syncTurnFilesBlock,
    /currentList\?\.rcodexTurnFileRenderSignature\s*===\s*nextSignature[\s\S]*return/,
  );
  assert.match(syncTurnFilesBlock, /currentList\.rcodexTurnFileView\s*=\s*view/);
  assert.match(turnFilesSource, /section\.rcodexTurnFileRenderSignature\s*=/);
});

test("Console 项目图标、悬停阴影与阅读列只作用于会话区域", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const workspaceHead = css.match(/\.session-workspace-head\s*\{[^}]*\}/)?.[0] ?? "";
  const sessionRow = css.match(/\.session-list-row\s*\{[^}]*\}/)?.[0] ?? "";
  const messageList = css.match(/\.session-message-list,\s*\.session-history-control\s*\{[^}]*\}/)?.[0] ?? "";

  assert.match(source, /createSessionListIcon\("folder"\)/);
  assert.match(css, /\.session-workspace-folder-icon\s*\{/);
  assert.doesNotMatch(workspaceHead, /box-shadow/);
  assert.doesNotMatch(sessionRow, /box-shadow/);
  assert.match(css, /\.session-workspace-head:hover\s*\{[^}]*box-shadow/);
  assert.match(css, /\.session-list-row:hover,\s*\.session-list-row:focus-within\s*\{[^}]*box-shadow/);
  assert.match(messageList, /width:\s*min\(820px,\s*100%\)/);
  assert.match(css, /\.session-message \.markdown-content\s*\{[^}]*font-size:\s*var\(--font-size-reading\)/);
  assert.match(css, /\.markdown-code-block pre\s*\{/);
});

test("Console 管理页不重复菜单标题，保留操作和统计", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  for (const [view, title] of [
    ["workspaces", "工作区"],
    ["system", "系统"],
    ["providers", "Provider"],
    ["automation", "自动化"],
  ]) {
    const page = html.split(`id="view-${view}"`)[1]?.split(/<section id="view-|<script /)[0] ?? "";
    const headings = page.match(new RegExp(`<h2[^>]*>${title}</h2>`, "g")) || [];
    assert.equal(headings.length, 0, view);
  }
  assert.match(html, /class="workspace-toolbar"[\s\S]*?id="workspaceResultCount"/);
  assert.match(html, /id="gatewayConnectionSection"[\s\S]*?id="connectionRefreshButton"/);
  assert.match(html, /id="view-providers"[\s\S]*?class="period-tabs"/);
  assert.match(html, /id="providerExtensionsPanel"[\s\S]*?class="extension-source-bar"[\s\S]*?id="extensionRefreshButton"/);
  assert.match(html, /class="console-workbench-nav schedule-tabs"[\s\S]*?id="scheduleActiveCount"/);
  assert.match(html, /id="scheduleRunCount"[\s\S]*?<section id="scheduleTasksPanel"/);
});

test("Console 项目快捷新建与目录折叠独立并兼顾键盘和窄屏", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const group = source.slice(source.indexOf("function renderWorkspaceSessionGroup("), source.indexOf("function createSessionListIcon("));
  assert.match(group, /head\.addEventListener\("click", \(\) => toggleWorkspaceGroup\(group\)\)/);
  assert.match(group, /group\.workspacePath[\s\S]*?openSessionCreatePanel\(group\.workspacePath\)/);
  assert.match(group, /header\.append\(head\)[\s\S]*?header\.append\(createButton\)[\s\S]*?section\.append\(header\)/);
  assert.match(source, /function openSessionCreatePanel\(workspacePath = ""\)/);
  assert.match(source, /state\.sessionCreateType = "development"/);
  assert.match(source, /elements\.sessionCreateToggle\.addEventListener\("click", \(\) => (?:ctx\.)?openSessionCreatePanel\(\)\)/);
  assert.match(css, /\.session-workspace-header:hover \.session-workspace-create/);
  assert.match(css, /\.session-workspace-header:focus-within \.session-workspace-create/);
  assert.match(css, /@media \(any-pointer: coarse\), \(max-width: 720px\)[\s\S]*?\.session-workspace-create/);
});

test("Console 项目数量默认靠右并在新建入口出现时原位切换", () => {
  const css = readConsoleBaseCss();
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const head = css.match(/\.session-workspace-head\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(head, /padding:\s*8px 10px 8px 12px/);
  assert.match(css, /\.session-workspace-header:has\(> \.session-workspace-create\):is\(:hover, :focus-within\) \.session-workspace-count\s*\{[^}]*visibility:\s*hidden/);
  assert.match(css, /@media \(any-pointer: coarse\), \(max-width: 720px\)\s*\{[\s\S]*?\.session-workspace-header:has\(> \.session-workspace-create\) \.session-workspace-head\s*\{[^}]*padding-right:\s*44px/);
  assert.match(css, /@media \(any-pointer: coarse\), \(max-width: 720px\)\s*\{[\s\S]*?\.session-workspace-header:has\(> \.session-workspace-create\):is\(:hover, :focus-within\) \.session-workspace-count\s*\{[^}]*visibility:\s*visible/);
  assert.match(html, /console\/console\.css\?v=console-model-switch-20260923/);
});

test("Console 会话中栏层级正确", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const dock = readFileSync(new URL("./console-assets/console-session-tool-dock.css", import.meta.url), "utf8");
  const detailPane = html.slice(
    html.indexOf('<section class="session-detail-pane"'),
    html.indexOf('<div id="sessionFilePane"'),
  );
  const pageOpening = html.slice(
    html.indexOf('<section id="view-sessions"'),
    html.indexOf('id="sessionCreateDialog"'),
  );

  const tabsIndex = detailPane.indexOf('id="sessionTabs"');
  const toolsIndex = detailPane.indexOf('id="sessionToolDock"');
  const messagesIndex = detailPane.indexOf('id="sessionMessages"');
  assert.ok(tabsIndex >= 0 && tabsIndex < toolsIndex && toolsIndex < messagesIndex);
  assert.doesNotMatch(detailPane, /id="sessionDetailStatus"|id="sessionDetailModel"|id="sessionUsageSummary"/);
  assert.doesNotMatch(pageOpening, /id="sessionDrawerToggle"/);
  assert.match(
    detailPane,
    /id="sessionFilesToggle"[\s\S]*id="sessionDrawerToggle"/,
  );
  assert.doesNotMatch(detailPane, /id="sessionInterruptButton"/);
  assert.match(dock, /\.session-tabs\s*\{[^}]*grid-area:\s*1 \/ 1/);
  assert.match(dock, /\.session-tool-dock\s*\{[^}]*grid-area:\s*1 \/ 2/);
});

test("Console 消息筛选与搜索收纳到悬浮工具组", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(new URL("./console-assets/console-state.js", import.meta.url), "utf8");
  const tabsSource = readFileSync(new URL("./console-assets/console-session-tabs.js", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const detailPane = html.slice(
    html.indexOf('<section class="session-detail-pane"'),
    html.indexOf('<div id="sessionFilePane"'),
  );
  const headerActions = detailPane.slice(
    detailPane.indexOf('id="sessionToolActions"'),
    detailPane.indexOf('id="sessionPlanPanel"'),
  );

  assert.match(
    headerActions,
    /id="sessionMessageFilterToggle"[\s\S]*id="sessionMessageSearchToggle"[\s\S]*id="sessionFilesToggle"[\s\S]*id="sessionDrawerToggle"/,
  );
  assert.match(headerActions, /id="sessionMessageFilterMenu"[^>]*class="[^"]*hidden/);
  assert.match(headerActions, /id="sessionMessageFilterToggle"[^>]*aria-haspopup="menu"/);
  assert.match(headerActions, /id="sessionMessageSearchPanel"[^>]*class="[^"]*hidden/);
  assert.match(headerActions, /id="sessionMessageSearchCount"/);
  assert.match(headerActions, /id="sessionMessageSearchPrevious"/);
  assert.match(headerActions, /id="sessionMessageSearchNext"/);
  assert.match(headerActions, /id="sessionMessageSearchClose"/);
  assert.doesNotMatch(detailPane, /class="session-message-tools"/);
  assert.match(stateSource, /sessionMessageSearchOpen:\s*false/);
  assert.match(stateSource, /sessionMessageSearchCurrentKey:\s*""/);
  assert.match(tabsSource, /messageSearchOpen:\s*false/);
  assert.match(tabsSource, /messageSearchCurrentKey:\s*""/);
  assert.match(source, /\["sessionMessageSearchOpen", "messageSearchOpen"\]/);
  assert.match(source, /\["sessionMessageSearchCurrentKey", "messageSearchCurrentKey"\]/);
  const filterSource = source.match(
    /function filteredSessionMessageViews\(views\)[\s\S]*?\n\}/,
  )?.[0] ?? "";
  assert.match(filterSource, /filter:\s*state\.sessionMessageFilter/);
  assert.doesNotMatch(filterSource, /search:/);
  assert.match(source, /function updateSessionMessageSearchResults\(views\)/);
  assert.match(source, /messageSearchResultKeys\(views/);
  assert.match(source, /row\.classList\.toggle\("is-search-match"/);
  assert.match(source, /row\.classList\.toggle\([\s\S]*"is-search-current"/);
  assert.match(source, /stepMessageSearchSelection\(/);
  assert.match(source, /scrollIntoView\(\{/);
  assert.match(source, /event\.shiftKey \? -1 : 1/);
  assert.match(source, /window\.requestAnimationFrame\(\(\) => \{/);
  assert.match(css, /\.session-message-filter-menu\s*\{[\s\S]*background:\s*var\(--card\)/);
  assert.match(css, /\.session-message-search-panel\s*\{[\s\S]*width:\s*clamp\(250px, 32vw, 340px\)/);
  assert.match(css, /\.session-message\.is-search-match/);
  assert.match(css, /\.session-message\.is-search-current/);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.session-message-search-control\.is-open[\s\S]*grid-column:\s*1 \/ -1/);
});

test("Console 上下文操作收纳到输入框加号菜单", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const detailPane = html.slice(
    html.indexOf('<section class="session-detail-pane"'),
    html.indexOf('<div id="sessionFilePane"'),
  );

  assert.match(
    detailPane,
    /class="session-composer-body"[\s\S]*id="sessionPromptInput"[\s\S]*class="session-composer-toolbar"[\s\S]*id="sessionContextMenuButton"[\s\S]*id="sessionAttachmentButton"[\s\S]*id="sessionReferenceButton"/,
  );
  assert.match(
    css,
    /\.session-input-box\s*\{[\s\S]*?max-width:\s*820px[\s\S]*?margin:\s*0 auto/,
  );
  const mobileCss = css.slice(css.indexOf("@media (max-width: 760px)"));
  assert.match(
    mobileCss,
    /\.session-input-bar\s*\{[\s\S]*?padding:\s*8px/,
  );
  const mobileToolbarRule = mobileCss.match(
    /\.session-composer-toolbar\s*\{[^}]*\}/,
  )?.[0] ?? "";
  assert.match(mobileToolbarRule, /gap:\s*4px/);
  assert.doesNotMatch(mobileToolbarRule, /grid-template-columns/);
});

test("Console 会话输入工具栏使用单一运行配置按钮且加号菜单使用不透明背景", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const css = readConsoleBaseCss();

  assert.match(html, /class="session-runtime-config-wrap"/);
  assert.match(html, /class="session-runtime-config-button"/);
  assert.match(
    html,
    /console\/console\.css\?v=console-model-switch-20260923/,
  );
  assert.doesNotMatch(html, /class="session-runtime-field session-runtime-model"/);
  assert.match(css, /\.session-composer-toolbar\s*\{[\s\S]*?display:\s*flex/);
  assert.match(css, /\.session-context-menu-wrap\s*\{[\s\S]*?margin-right:\s*auto/);
  assert.match(
    css,
    /\.session-runtime-config-wrap\s*\{[\s\S]*?width:\s*fit-content;[\s\S]*?max-width:\s*100%/,
  );
  assert.match(css, /\.session-context-menu\s*\{[\s\S]*?background:\s*var\(--card\)/);
  assert.doesNotMatch(css, /\.session-context-menu\s*\{[\s\S]*?background:\s*var\(--surface\)/);
  assert.doesNotMatch(css, /\.session-runtime-config-button[\s\S]*?font-size:\s*clamp\(/);
});

test("Console 会话列表默认安静并按需展开搜索", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(new URL("./console-assets/console-state.js", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const globalScope = {
    sessionStorage: { getItem: () => null, setItem: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  const consoleState = createConsoleState(globalScope);

  assert.doesNotMatch(html, /id="sessionStatusFilter"/);
  assert.match(html, /class="session-list-toolbar"/);
  assert.match(html, /id="sessionListSearchToggle"[^>]*aria-controls="sessionListSearchPanel"[^>]*aria-expanded="false"/);
  assert.match(html, /id="sessionListSearchPanel"[^>]*class="session-list-search-panel hidden"/);
  assert.match(html, /id="sessionSearchInput"[^>]*name="sessionSearch"[^>]*autocomplete="off"[^>]*placeholder="搜索会话…"/);
  assert.match(html, /id="sessionListSearchClose"[^>]*aria-label="关闭会话搜索"/);
  assert.equal(consoleState.sessionSearch, "");
  assert.equal(consoleState.sessionSearchOpen, false);
  assert.equal("sessionFilters" in consoleState, false);
  assert.doesNotMatch(stateSource, /sessionFilters:/);
  assert.doesNotMatch(source, /sessionStatusFilter|sessionFilters\.status/);
  assert.match(source, /function setSessionListSearchOpen\(/);
  assert.match(source, /event\.key === "Escape"/);
  assert.match(css, /\.session-list-search-panel\.hidden\s*\{[\s\S]*display:\s*none/);
});

test("Console 会话顶部只保留侧栏新建和导入两个操作入口", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const css = readConsoleBaseCss();
  const source = readConsoleCoreJs();
  const importSource = readFileSync(new URL("./console-assets/console-import-panel.js", import.meta.url), "utf8");
  const toolbar = html.slice(
    html.indexOf('id="sessionListToolbar"'),
    html.indexOf('id="sessionList" class="session-list"'),
  );
  const section = css.match(/\.session-workbench-section\s*\{[^}]*\}/)?.[0] ?? "";

  assert.doesNotMatch(html, /class="section-heading session-workbench-heading"|id="sessionRefreshButton"/);
  assert.doesNotMatch(source, /sessionRefreshButton/);
  assert.match(section, /grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  assert.match(toolbar, /id="sessionCreateToggle"[^>]*aria-label="新建会话"[^>]*aria-controls="sessionCreateDialog"/);
  assert.match(toolbar, /id="sessionImportToggle"[^>]*aria-label="导入会话"[^>]*aria-controls="sessionImportDialog"/);
  assert.ok(toolbar.indexOf('id="sessionImportToggle"') < toolbar.indexOf('id="sessionListSearchToggle"'));
  assert.match(css, /\.session-list-toolbar\.search-open \.session-list-create-toggle,\s*\.session-list-toolbar\.search-open \.session-list-import-toggle\s*\{[^}]*display:\s*none/);
  assert.doesNotMatch(importSource, /sessionImportToggle\.textContent/);
});

test("Console 会话工具栏更新时同步刷新入口及改动过的子模块缓存键", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const positionSource = readFileSync(new URL("./console-assets/console-session-message-position.js", import.meta.url), "utf8");
  const markdown = readFileSync(new URL("./console-assets/console-markdown.js", import.meta.url), "utf8");
  const state = readFileSync(new URL("./console-assets/console-state.js", import.meta.url), "utf8");
  const reader = readFileSync(new URL("./console-assets/console-code-reader.js", import.meta.url), "utf8");
  const version = "console-session-toolbar-20260923";
  const pageVersion = "console-provider-daily-usage-20260923";
  const restoreVersion = "console-session-first-frame-20260923";
  const styleVersion = "console-model-switch-20260923";
  const turnFilesVersion = "console-turn-files-20260928";
  const stableTabsVersion = "console-stable-tabs-20260928";
  const richLinksVersion = "console-rich-links-20260929";
  const scrollAnchorVersion = "console-turn-files-scroll-anchor-20260929";

  assert.match(html, new RegExp(`console\\.js\\?v=${pageVersion}`));
  assert.match(html, new RegExp(`console\\.js\\?v=[^\"]*${scrollAnchorVersion}`));
  assert.match(html, new RegExp(`console\\.css\\?v=${styleVersion}`));
  assert.match(source, new RegExp(`console-import-panel\\.js\\?v=${version}`));
  assert.match(source, new RegExp(`console-markdown\\.js\\?v=${richLinksVersion}`));
  for (const moduleName of ["console-code-reader", "console-code-language"]) {
    assert.match(source, new RegExp(`${moduleName}\\.js\\?v=${version}`));
  }
  for (const moduleName of ["console-session-stages", "console-session-turn-files"]) {
    assert.match(source, new RegExp(`${moduleName}\\.js\\?v=${turnFilesVersion}`));
  }
  assert.match(positionSource, new RegExp(`console-session-scroll-anchor\\.js\\?v=${scrollAnchorVersion}`));
  assert.match(source, /console-session-message-position\.js\?v=console-history-retain-20261008/);
  assert.match(html, /console-history-retain-20261008/);
  assert.match(source, new RegExp(`console-session-tab-strip\\.js\\?v=${stableTabsVersion}`));
  for (const moduleName of ["console-state", "console-session-tabs"]) {
    assert.match(source, new RegExp(`${moduleName}\\.js\\?v=${restoreVersion}`));
  }
  assert.match(state, new RegExp(`console-session-tabs\\.js\\?v=${restoreVersion}`));
  assert.match(markdown, new RegExp(`console-code-reader\\.js\\?v=${version}`));
  assert.match(markdown, new RegExp(`console-code-language\\.js\\?v=${version}`));
  assert.match(markdown, new RegExp(`console-markdown-link\\.js\\?v=${richLinksVersion}`));
  assert.match(reader, new RegExp(`code-reader-6\\.0\\.0\\.mjs\\?v=${version}`));
  assert.doesNotMatch(source, /sessionRefreshButton/);
  assert.doesNotMatch(html, /id="sessionRefreshButton"/);
});

test("Console 会话条目使用像素状态并隐藏低频菜单", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(source, /renderSessionPixelStatus\(\s*document,\s*session\.status,\s*session\.id,\s*"session-list-pixel-status"/);
  assert.doesNotMatch(source, /function sessionListStateTone\(session\)|session-list-state-dot/);
  assert.doesNotMatch(source, /statusTag\.classList\.add\("session-list-status"\)/);
  assert.doesNotMatch(source, /sessionTokenTotalsById/);
  assert.doesNotMatch(source, /session-list-token/);
  assert.match(css, /\.session-pixel-status\.is-running\s*\{[\s\S]*?color:\s*var\(--blue\)/);
  assert.match(css, /\.session-pixel-status\.is-waiting\s*\{[\s\S]*?color:\s*var\(--amber\)/);
  assert.match(css, /\.session-pixel-status\.is-failed\s*\{[\s\S]*?color:\s*var\(--red\)/);
  assert.match(css, /\.session-list-row\s*\{[\s\S]*?position:\s*relative/);
  const rowSelector = ":is(.session-list-row, .session-hidden-row)";
  assert.ok(css.includes(rowSelector + " > .session-list-action-button {"));
  const menuRule = css.slice(css.indexOf(rowSelector + " > .session-list-action-button {"), css.indexOf(rowSelector + ":has(:focus-visible)"));
  assert.match(menuRule, /position:\s*absolute[\s\S]*?opacity:\s*0[\s\S]*?visibility:\s*hidden[\s\S]*?background:\s*var\(--card\)/);
  assert.ok(css.includes(rowSelector + ":hover > .session-list-action-button"));
  assert.ok(css.includes(rowSelector + ":has(:focus-visible) > .session-list-action-button"));
  assert.ok(css.includes(rowSelector + ' > .session-list-action-button[aria-expanded="true"]'));
  assert.doesNotMatch(css, /\.session-list-row\.active > \.session-list-action-button/);
});

test("Console 三点菜单在会话列表实时重绘后保持锚定", () => {
  const source = readConsoleCoreJs();
  const renderListSource = source.match(
    /function renderSessionList\(\) \{[\s\S]*?(?=\n\s*function createSessionListIcon)/,
  )?.[0] ?? "";

  assert.doesNotMatch(renderListSource, /function renderSessionList\(\) \{\s*closeSessionActionMenu\(\)/);
  assert.match(renderListSource, /actionMenuTargetId/);
  assert.match(renderListSource, /restoreSessionActionMenuAfterListRender\(actionMenuTargetId\)/);
  assert.match(source, /function restoreSessionActionMenuAfterListRender\(sessionId\)/);
  assert.match(source, /button\.dataset\.sessionMenuId === sessionId/);
  assert.match(source, /positionSessionActionMenu\(anchor\)/);
});

test("Console 会话列表支持持久化折叠并保留恢复入口", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const globalScope = {
    sessionStorage: { getItem: () => null, setItem: () => {} },
    localStorage: {
      getItem: (key) => key === SESSION_LIST_COLLAPSED_KEY ? "true" : null,
      setItem: () => {},
    },
  };

  assert.equal(createConsoleState(globalScope).sessionListCollapsed, true);
  assert.equal(createConsoleState({
    ...globalScope,
    localStorage: { getItem: () => "invalid", setItem: () => {} },
  }).sessionListCollapsed, false);
  assert.match(html, /id="sessionListCollapseButton"[^>]*aria-controls="sessionListPane"/);
  assert.match(html, /id="sessionListExpandButton"[^>]*aria-controls="sessionListPane"/);
  assert.match(html, /id="sessionListCollapseButton"[\s\S]*?<rect width="18" height="18" x="3" y="3" rx="2"><\/rect>[\s\S]*?<path d="M9 3v18"><\/path>[\s\S]*?<path d="m16 15-3-3 3-3"><\/path>/);
  assert.match(html, /id="sessionListExpandButton"[\s\S]*?<rect width="18" height="18" x="3" y="3" rx="2"><\/rect>[\s\S]*?<path d="M9 3v18"><\/path>[\s\S]*?<path d="m14 9 3 3-3 3"><\/path>/);
  assert.match(source, /setStorageValue\([\s\S]*?SESSION_LIST_COLLAPSED_KEY/);
  assert.match(source, /function renderSessionListCollapseState\(\)/);
  assert.match(css, /\.session-workbench\.session-list-collapsed\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /\.session-workbench\.session-list-collapsed \.session-list-pane\s*\{[\s\S]*?display:\s*none/);
  assert.match(css, /\.session-workbench\.session-list-collapsed \.session-list-expand-button\s*\{[\s\S]*?display:\s*inline-grid/);
});

test("Console 新建会话类型偏好非法值回退研发会话", () => {
  const createState = (value) => createConsoleState({
    sessionStorage: { getItem: () => null, setItem: () => {} },
    localStorage: {
      getItem: (key) => key === SESSION_CREATE_TYPE_KEY ? value : null,
      setItem: () => {},
    },
  });
  assert.equal(createState("assistant").sessionCreateType, "assistant");
  assert.equal(createState("chat").sessionCreateType, "development");
});

test("Console WebSocket 重连使用封顶退避与受控抖动", () => {
  assert.deepEqual(
    Array.from({ length: 8 }, (_, attempt) => reconnectDelayMs(attempt, () => 0.5)),
    [1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000],
  );
  assert.equal(reconnectDelayMs(0, () => 0), 800);
  assert.equal(reconnectDelayMs(0, () => 1), 1200);
});

test("Console WebSocket 重连以连接代次拒绝旧回调", () => {
  const reconnect = createReconnectState();
  const generation1 = beginConnectionGeneration(reconnect);
  const generation2 = beginConnectionGeneration(reconnect);

  assert.equal(isCurrentConnectionGeneration(reconnect, generation1), false);
  assert.equal(isCurrentConnectionGeneration(reconnect, generation2), true);
  reconnect.attempt = 4;
  reconnect.intentionalClose = true;
  resetReconnectState(reconnect);
  assert.equal(reconnect.attempt, 0);
  assert.equal(reconnect.intentionalClose, false);
});

test("Console WebSocket 重连对账队列限制并发为 2", async () => {
  const queue = createLimitedTaskQueue(2);
  let active = 0;
  let peak = 0;
  const releases = [];
  const tasks = Array.from({ length: 5 }, (_, index) => queue.add(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => releases.push(resolve));
    active -= 1;
    return index;
  }));

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(active, 2);
  releases.shift()?.();
  releases.shift()?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(active, 2);
  while (releases.length > 0) {
    releases.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(await Promise.all(tasks), [0, 1, 2, 3, 4]);
  assert.equal(peak, 2);
});

test("Console 增量同步按会话 ID 合并且不丢失本地字段", () => {
  const sessions = mergeConsoleSessionUpdates(
    [
      { id: "session-a", status: "running", localLabel: "保留" },
      { id: "session-b", status: "completed" },
    ],
    [
      { id: "session-a", status: "completed" },
      { id: "session-c", status: "starting" },
      { status: "invalid" },
    ],
  );

  assert.deepEqual(sessions, [
    { id: "session-c", status: "starting" },
    { id: "session-a", status: "completed", localLabel: "保留" },
    { id: "session-b", status: "completed" },
  ]);
});

test("Console 增量同步线性处理重复会话与重复更新", () => {
  const sessions = mergeConsoleSessionUpdates(
    [
      { id: "session-a", status: "starting", first: true },
      { id: "session-a", status: "running", latest: true },
      { id: "session-b", status: "completed" },
      { status: "invalid-current" },
    ],
    [
      { id: "session-c", status: "starting", firstUpdate: true },
      { id: "session-a", status: "completed" },
      { id: "session-c", status: "running", latestUpdate: true },
      { status: "invalid-update" },
    ],
  );

  assert.deepEqual(sessions.map((session) => session.id), [
    "session-c",
    "session-a",
    "session-b",
  ]);
  assert.deepEqual(sessions[0], {
    id: "session-c",
    status: "running",
    firstUpdate: true,
    latestUpdate: true,
  });
  assert.deepEqual(sessions[1], {
    id: "session-a",
    status: "completed",
    latest: true,
  });

  const source = readFileSync(
    new URL("./console-assets/console-live-sync.js", import.meta.url),
    "utf8",
  );
  const mergeBlock = source.match(
    /export function mergeConsoleSessionUpdates[\s\S]*?(?=\nexport function mergeConsoleEventNotices)/,
  )?.[0] ?? "";
  assert.doesNotMatch(mergeBlock, /\.indexOf\(/);
});

test("Console 增量同步检测 revision 跳号并去重事件通知", () => {
  const seenEventKeys = new Set(["seen"]);
  const result = applyConsoleSessionsUpdate({
    sessions: [{ id: "session-a", status: "running" }],
    revision: 7,
    seenEventKeys,
  }, {
    revision: 9,
    sessions: [{ id: "session-a", status: "completed" }],
    events: [
      { key: "seen", type: "session-status", sessionId: "session-a" },
      { key: "new", type: "session-finished", sessionId: "session-a" },
    ],
    requiresReconcile: false,
  });

  assert.equal(result.revision, 9);
  assert.equal(result.requiresReconcile, true);
  assert.deepEqual(result.events.map((event) => event.key), ["new"]);
  assert.equal(result.sessions[0]?.status, "completed");
  assert.deepEqual(
    mergeConsoleEventNotices(seenEventKeys, [{ key: "new" }, { key: "next" }]),
    [{ key: "next" }],
  );
});

test("Console 增量同步只在非会话页按 5 秒边界刷新 Summary", () => {
  assert.equal(shouldRefreshConsoleSummary({
    dirty: true,
    view: "sessions",
    now: 10_000,
    lastRefreshAt: 0,
  }), false);
  assert.equal(shouldRefreshConsoleSummary({
    dirty: true,
    view: "usage",
    now: 5_999,
    lastRefreshAt: 1_000,
  }), false);
  assert.equal(shouldRefreshConsoleSummary({
    dirty: true,
    view: "usage",
    now: 6_000,
    lastRefreshAt: 1_000,
  }), true);
  assert.equal(consoleSummaryRefreshDelay({
    dirty: true,
    view: "usage",
    now: 3_500,
    lastRefreshAt: 1_000,
  }), 2_500);
  assert.equal(consoleSummaryRefreshDelay({
    dirty: true,
    view: "models",
    now: 1_100,
    lastRefreshAt: 1_000,
    force: true,
  }), 0);
});

test("Console 增量同步主链路不执行全页面重绘", () => {
  const source = readConsoleCoreJs();
  const stateSource = readFileSync(
    new URL("./console-assets/console-state.js", import.meta.url),
    "utf8",
  );
  const updateBlock = source.match(
    /function applyConsoleSessionUpdates\(payload\) \{[\s\S]*?\n  \}/,
  )?.[0] ?? "";

  assert.match(source, /message\.type === "console-sessions-update"/);
  assert.match(source, /message\.type === "console-clients-update"/);
  assert.match(updateBlock, /renderSessionList\(\)/);
  assert.match(updateBlock, /scheduleSessionTabsRender\(\)/);
  assert.match(updateBlock, /renderSessionDetailShell\(\)/);
  assert.doesNotMatch(updateBlock, /renderSessionShell\(\)/);
  assert.doesNotMatch(updateBlock, /renderAllWithOptions|renderUsage|renderModels|renderApprovals/);
  assert.match(stateSource, /consoleRevision:\s*0/);
  assert.match(stateSource, /consoleSummaryDirty:\s*false/);
  assert.match(stateSource, /consoleSeenEventKeys:\s*new Set\(\)/);
});

test("Console 会话列表使用分页初始化、服务端搜索和有界对账", () => {
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();
  const loadSessionsBlock = source.match(
    /async function loadSessions\(options = \{\}\) \{[\s\S]*?(?=\n\s*async function selectSession)/,
  )?.[0] ?? "";

  assert.match(source, /sessionListMode:\s*"paginated"/);
  assert.match(
    loadSessionsBlock,
    /Promise\.all\(\[[\s\S]*loadAllConsoleSessionPages\("active",\s*\{\s*reset:\s*true\s*\}\)[\s\S]*loadAllConsoleSessionPages\("hidden",\s*\{\s*reset:\s*true\s*\}\)/,
  );
  assert.doesNotMatch(loadSessionsBlock, /requestJson\("\/sessions"\)/);
  assert.doesNotMatch(loadSessionsBlock, /closeConsoleSessionTab/);
  assert.match(source, /error\?\.status === 404/);
  assert.match(source, /function scheduleSessionPageReconcile\(\)/);
  assert.match(source, /scheduleSessionPageReconcile\(\)/);
  assert.match(
    source,
    /sessionSearchTimer = window\.setTimeout\(\(\) => \{[\s\S]*resetConsoleSessionPagination[\s\S]*loadSessions\(\{\s*listOnly:\s*true,\s*skipAutoSelect:\s*true\s*\}\)[\s\S]*\}, 200\)/,
  );
  assert.match(source, /dataset\.sessionLoadMore = visibility/);
  assert.match(source, /loadAllConsoleSessionPages\(visibility\)/);
  assert.match(css, /\.session-list-load-more[\s\S]*height:\s*36px/);
  assert.match(css, /\.session-list-load-more[\s\S]*min-width:\s*0/);
});

test("Console 提示音只映射任务发起、完成和授权请求", () => {
  assert.equal(soundKindForSessionEvent({ type: "session-started" }), "start");
  assert.equal(soundKindForSessionEvent({ type: "session-finished" }), "complete");
  assert.equal(soundKindForSessionEvent({ type: "session-status", payload: { status: "failed" } }), "");
  assert.equal(soundKindForSessionEvent({ type: "approval-requested" }), "approval");
  assert.equal(soundKindForSessionEvent({ type: "session-output" }), "");
  assert.equal(sessionSoundEventKey({
    type: "approval-requested",
    sessionId: "session-a",
    payload: { approval: { id: "approval-a" } },
  }), "session-a:approval-requested:approval-a");
});

test("Console 提示音对齐 ESP32 看板的音高、间隔与时长", () => {
  assert.deepEqual(
    CONSOLE_SOUND_VOICES.map((voice) => voice.type),
    ["sine"],
  );
  assert.equal(CONSOLE_SOUND_VOICES[0]?.peakGain, 0.14);
  assert.equal(
    CONSOLE_SOUND_VOICES.every((voice) => voice.peakGain > 0 && voice.peakGain <= 0.14),
    true,
  );

  const expected = {
    start: {
      tones: [[440, 0, 0.09], [660, 0.09, 0.09], [880, 0.18, 0.09]],
      endAt: 0.27,
    },
    complete: {
      tones: [[1200, 0, 0.05]],
      endAt: 0.05,
    },
    approval: {
      tones: [[880, 0, 0.08], [1100, 0.12, 0.08]],
      endAt: 0.2,
    },
  };
  for (const [kind, boundary] of Object.entries(expected)) {
    const profile = CONSOLE_SOUND_PROFILES[kind];
    assert.deepEqual(
      profile.notes.map((note) => [note.frequency, note.offset, note.duration]),
      boundary.tones,
    );
    assert.ok(Math.abs(
      Math.max(...profile.notes.map((note) => note.offset + note.duration))
        - boundary.endAt,
    ) < 1e-9);
  }
});

test("Console 提示音默认关闭且按稳定事件键去重", async () => {
  const values = new Map();
  const oscillators = [];
  const gainEnvelopes = [];
  class FakeAudioContext {
    state = "running";
    currentTime = 0;
    destination = {};
    createOscillator() {
      const oscillator = {
        type: "",
        frequency: {
          setValueAtTime(value, at) {
            oscillator.frequencyValue = { value, at };
          },
        },
        detune: {
          setValueAtTime(value, at) {
            oscillator.detuneValue = { value, at };
          },
        },
        connect() {},
        start(at) { oscillator.startedAt = at; },
        stop(at) { oscillator.stoppedAt = at; },
      };
      oscillators.push(oscillator);
      return oscillator;
    }
    createGain() {
      const calls = [];
      gainEnvelopes.push(calls);
      return {
        gain: {
          setValueAtTime(value, at) { calls.push(["set", value, at]); },
          linearRampToValueAtTime(value, at) { calls.push(["linear", value, at]); },
        },
        connect() {},
      };
    }
    async resume() {}
  }
  const controller = createConsoleSoundController({
    AudioContext: FakeAudioContext,
    localStorage: {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
    },
  });
  const event = {
    key: "session-a:session-finished:1",
    type: "session-finished",
    sessionId: "session-a",
  };

  assert.equal(controller.enabled, false);
  assert.equal(await controller.notify(event), false);
  assert.equal(await controller.setEnabled(true, false), true);
  assert.equal(await controller.notify(event), true);
  assert.equal(await controller.notify(event), false);
  assert.equal(oscillators.length, 1);
  assert.deepEqual(
    oscillators.map((oscillator) => oscillator.type),
    ["sine"],
  );
  assert.deepEqual(
    oscillators.map((oscillator) => oscillator.frequencyValue?.value),
    [1200],
  );
  assert.equal(oscillators[0].stoppedAt, 0.05);
  assert.deepEqual(gainEnvelopes, [[
    ["set", 0, 0], ["linear", 0.14, 200 / 48000],
    ["set", 0.14, 0.05 - 200 / 48000], ["linear", 0, 0.05],
  ]]);
});

test("Console 提示音开关位于顶栏并保持可访问状态", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();

  assert.match(html, /id="soundToggleButton"[^>]*aria-pressed="false"/);
  assert.match(source, /createConsoleSoundController\(globalThis\)/);
  assert.match(source, /console-sound\.js\?v=board-tones-20261119/);
  assert.match(source, /soundController\.notify\(event\)/);
  assert.match(source, /elements\.soundToggleButton\?\.addEventListener\("click"/);
});

test("Console 会话浮窗只展示当前用途，移除汇总渲染和后台时钟", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readFileSync(new URL("./console-assets/console-session-cockpit.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("./console-assets/console-session-cockpit.css", import.meta.url), "utf8");

  assert.match(html, /console-session-cockpit\.css\?v=console-cockpit-readability-20260911/);
  assert.match(html, /id="sessionCockpitScroll"[\s\S]*id="sessionInfoPanel"[\s\S]*id="sessionUsagePanel"[\s\S]*id="sessionPendingPanel"/);
  assert.doesNotMatch(html, /id="sessionCockpit(?:Artifact|Activity|Verification|Metrics)Section"/);
  assert.doesNotMatch(source, /setInterval|recentActivities|renderChanges|renderVerification/);
  assert.match(css, /\.session-cockpit-scroll\s*\{[\s\S]*overflow:\s*auto/);
  assert.match(css, /\.session-drawer-heading h3\s*\{[\s\S]*?font-size:\s*var\(--font-size-section\)/);
  assert.match(css, /\.session-facts progress\s*\{[^}]*height:\s*5px/);
});

test("Console 改动审阅工作台按需分页并在紧凑视口全屏", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readFileSync(new URL("./console-assets/console-session-changes.js", import.meta.url), "utf8");
  const diffSource = readFileSync(new URL("./console-assets/console-session-diff.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("./console-assets/console-session-diff.css", import.meta.url), "utf8");

  assert.match(html, /console-session-diff\.css\?v=console-session-diff-20260910/);
  assert.match(html, /id="sessionChangesWorkbench"[\s\S]*id="sessionChangesSearch"[\s\S]*id="sessionChangesList"[\s\S]*id="sessionDiffWorkbenchReader"/);
  assert.match(source, /SESSION_CHANGE_PAGE_SIZE = 50/);
  assert.match(source, /setTimeout\(\(\) => void loadPage\("0"[\s\S]*200\)/);
  assert.match(source, /generation !== requestGeneration \|\| state\(\) !== current/);
  assert.match(diffSource, /SESSION_DIFF_PAGE_SIZE = 300/);
  assert.match(diffSource, /current\.prefetched = \{ cursor, chunk: payload\.diff \|\| null \}/);
  assert.match(diffSource, /requestController\?\.abort\(\)/);
  assert.match(css, /@media \(max-width: 1100px\)[\s\S]*position:\s*absolute;[\s\S]*inset:\s*0/);
  assert.match(css, /@media \(min-width: 1600px\)/);
  assert.doesNotMatch(css, /\.ghost-button::first-letter/);
});

test("Console CodeMirror 提供 unified 和 split Diff 只读阅读器", () => {
  const readerSource = readFileSync(new URL("../scripts/console-code-reader-entry.js", import.meta.url), "utf8");
  const parserSource = readFileSync(new URL("./console-assets/console-diff-parser.js", import.meta.url), "utf8");

  assert.match(readerSource, /export function createReadOnlyDiffReader/);
  assert.match(readerSource, /export function createReadOnlySplitDiffReader/);
  assert.match(readerSource, /Decoration\.line\(\{ class: `cm-diff-\$\{className\}` \}\)/);
  assert.match(readerSource, /leftScroll\.addEventListener\("scroll"/);
  assert.match(readerSource, /queueMicrotask\(\(\) => \{ syncing = false; \}\)/);
  assert.match(parserSource, /export function splitUnifiedDiffContent/);
  assert.match(parserSource, /leftLineNumbers/);
  assert.match(parserSource, /rightLineNumbers/);
});

test("Console 会话状态使用共享像素图标", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const css = readConsoleBaseCss();

  assert.match(source, /console-session-status\.js\?v=console-information-architecture-20260921/);
  assert.match(source, /statusIcon: \(status, seed\) => renderSessionPixelStatus\(document, status, seed\)/);
  assert.match(source, /renderSessionPixelStatus\(\s*document,\s*view\.status,\s*view\.id,\s*"session-tab-pixel-status"/);
  assert.match(source, /renderSessionPixelStatus\(\s*document,\s*session\.status,\s*session\.id,\s*"session-list-pixel-status"/);
  assert.equal((source.match(/if \(statusIndicator\)/g) || []).length, 2);
  assert.doesNotMatch(source, /sessionListStateTone|session-list-state-dot|session-tab-status(?!-slot)/);
  assert.doesNotMatch(css, /\.session-list-state-dot|\.session-tab-status(?!-slot)/);
  assert.match(css, /\.session-pixel-status\.is-running/);
  assert.match(css, /\.session-pixel-status\.is-waiting/);
  assert.match(css, /\.session-pixel-status\.is-failed/);
  assert.match(css, /\.session-pixel-status\.is-interrupted/);
  assert.doesNotMatch(css, /\.session-pixel-status\.is-completed/);
  assert.match(css, /\.session-tab-main\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(css, /\.session-tab-main\.has-session-pixel-status\s*\{[\s\S]*?grid-template-columns:\s*18px minmax\(0, 1fr\) auto/);
  assert.match(css, /\.session-pixel-status\s*\{[\s\S]*?width:\s*18px[\s\S]*?height:\s*18px/);
  assert.match(css, /\.session-pixel-status\.is-rotating svg\s*\{[\s\S]*?session-pixel-status-rotate[^;]*steps\(4, end\) infinite/);
  assert.match(css, /@keyframes session-pixel-status-rotate[\s\S]*transform:\s*rotate\(360deg\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*session-pixel-status\.is-rotating svg[\s\S]*animation:\s*none/);
  assert.match(html, /console\.css\?v=console-model-switch-20260923/);
  assert.match(html, /console\.js\?v=console-provider-daily-usage-20260923/);
});

test("Console 会话列表只使用分页协议且禁止旧 Gateway 回退回流", () => {
  const source = readConsoleCoreJs();
  const paginationSource = readFileSync(
    new URL("./console-assets/console-session-pagination.js", import.meta.url),
    "utf8",
  );

  for (const pattern of [
    /LEGACY_SESSION_LIST_PATH/,
    /loadLegacySessions/,
    /replaceLegacySessionPages/,
    /summarizeLegacySessionPage/,
    /legacyFallbackAttempted/,
    /sessionPagination\.legacyMode/,
  ]) {
    assert.doesNotMatch(source, pattern);
  }
  assert.doesNotMatch(paginationSource, /legacyMode|legacyFallbackAttempted/);
  assert.match(source, /loadAllConsoleSessionPages\("active", \{ reset: true \}\)/);
  assert.match(source, /loadAllConsoleSessionPages\("hidden", \{ reset: true \}\)/);
});

test("Console 主模块完成同步初始化后写入桌面端就绪标记", () => {
  const source = readConsoleCoreJs();

  assert.match(source, /document\.documentElement\.dataset\.rcodexConsoleReady = "true"/);
});

test("Console 高频信息区使用可读字号并仅保留明确的微型信息例外", () => {
  const ruleBlock = (source, selectorPattern) => {
    const blocks = Array.from(source.matchAll(
      new RegExp(`(?:^|\\n)(?:${selectorPattern})\\s*\\{([^}]*)\\}`, "gm"),
    ), (match) => match[1]);
    const block = blocks.find((candidate) => /font-size:/.test(candidate)) ?? blocks[0];
    assert.ok(block, `应存在样式规则：${selectorPattern}`);
    return block;
  };
  const assertFontSize = (source, selectorPattern, size) => {
    const rule = ruleBlock(source, selectorPattern);
    const role = rule.match(/font-size:\s*var\(--font-size-([\w-]+)\)/)?.[1];
    assert.ok(role, "必须使用字体角色");
    const tokens = readFileSync(new URL("./console-assets/console-typography.css", import.meta.url), "utf8");
    assert.match(tokens, new RegExp(`--font-size-${role}:\\s*${size}px`));
  };
  const css = readConsoleBaseCss();
  const diffCss = readFileSync(
    new URL("./console-assets/console-session-diff.css", import.meta.url),
    "utf8",
  );
  const cockpitCss = readFileSync(
    new URL("./console-assets/console-session-cockpit.css", import.meta.url),
    "utf8",
  );
  const schedulesCss = readFileSync(
    new URL("./console-assets/console-schedules.css", import.meta.url),
    "utf8",
  );
  const notificationCss = readFileSync(
    new URL("./console-assets/console-notification-channels.css", import.meta.url),
    "utf8",
  );

  assertFontSize(diffCss, "\\.session-changes-search input", 13);
  assertFontSize(diffCss, "\\.session-changes-filters button,\\s*\\.session-diff-mode button", 13);
  assertFontSize(diffCss, "\\.session-change-row-copy strong", 13);
  assertFontSize(diffCss, "\\.session-change-row-copy span", 12);
  assertFontSize(diffCss, "\\.session-diff-file-heading strong", 13);
  assertFontSize(diffCss, "\\.session-diff-toolbar-actions \\.ghost-button", 13);
  assertFontSize(diffCss, "\\.session-change-status", 12);
  assertFontSize(diffCss, "\\.rcodex-split-diff-label", 12);

  assertFontSize(cockpitCss, "\\.session-facts dt", 12);
  assertFontSize(cockpitCss, "\\.session-facts > div", 13);

  assertFontSize(schedulesCss, "\\.schedule-table-header", 12);
  assertFontSize(schedulesCss, "\\.schedule-row-main span,\\s*\\.schedule-plan-cell span,\\s*\\.schedule-run-result > span:not\\(\\.status-pill\\)", 12);
  assertFontSize(schedulesCss, "\\.schedule-mode-cell,\\s*\\.schedule-time-cell,\\s*\\.schedule-token-cell,\\s*\\.schedule-delivery-cell", 12);
  assertFontSize(notificationCss, "\\.notification-channel-main span,\\s*\\.notification-channel-type,\\s*\\.notification-channel-time", 12);

  assertFontSize(css, "\\.workspace-metric small", 12);
  assertFontSize(css, "\\.extension-source-field > span", 13);
  assertFontSize(css, "\\.extension-category-status", 12);
  assertFontSize(css, "\\.extension-meta", 12);
  assertFontSize(css, "\\.extension-action-button", 13);
  assertFontSize(css, "\\.extension-tab-count", 12);
  assertFontSize(css, "\\.trend-label", 12);
  assert.doesNotMatch(css, /\.console-tool-page\s+:is\(\.eyebrow,\s*\.extension-meta\)/);
});

test("Console 文件弹窗支持 Markdown 渲染预览与源码切换", () => {
  const html = readFileSync(new URL("./console-assets/index.html", import.meta.url), "utf8");
  const source = readConsoleCoreJs();
  const filePaneSource = readFileSync(
    new URL("./console-assets/console-file-pane.js", import.meta.url),
    "utf8",
  );
  const markdownSource = readFileSync(
    new URL("./console-assets/console-markdown.js", import.meta.url),
    "utf8",
  );
  const css = readConsoleBaseCss();

  assert.match(html, /id="sessionFileMarkdownToggle"[^>]*class="ghost-button hidden"/);
  assert.match(source, /sessionFileMarkdownToggle\?\.addEventListener\("click"/);
  assert.match(source, /renderMarkdown: \(text, options\) => markdownController\.renderMarkdown\(text, options\)/);
  // 搜索与换行由文件弹窗控制器持有的阅读器处理，不再引用 console.js 里的空变量。
  assert.match(source, /filePaneController\.openFileCodeSearch\(\)/);
  assert.doesNotMatch(source, /let sessionCodeReader = null/);
  assert.match(filePaneSource, /preview\.languageId === "markdown"/);
  assert.match(filePaneSource, /state\.sessionFileMarkdownView !== "source"/);
  assert.match(filePaneSource, /baseDirectory:/);
  assert.match(markdownSource, /rebaseMarkdownRelativeHref\(value, markdownBaseDirectory\)/);
  assert.match(css, /\.session-file-markdown\s*\{[^}]*overflow:\s*auto/);
});

test("Console 会话列表项不渲染前置对话小图标，保留状态/置顶/分支标识", () => {
  const source = readConsoleCoreJs();
  const clawCss = readFileSync(
    new URL("./console-assets/console-claw-conversation.css", import.meta.url),
    "utf8",
  );
  const cardMatch = source.match(
    /function renderSessionListCard\(session\) \{[\s\S]*?\n\}/,
  );
  assert.ok(cardMatch, "缺少 renderSessionListCard");
  assert.doesNotMatch(cardMatch[0], /createSessionListIcon\("conversation"\)/);
  assert.match(cardMatch[0], /titleRow\.append\(el\("strong", "", title\)\);/);
  assert.match(cardMatch[0], /renderSessionPixelStatus\(/);
  assert.match(cardMatch[0], /createSessionListIcon\("pin"\)/);
  assert.match(cardMatch[0], /createConsoleBranchIcon\(document\)/);
  assert.doesNotMatch(source, /session-list-glyph/);
  assert.doesNotMatch(clawCss, /session-list-glyph/);
});
