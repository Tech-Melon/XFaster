/**
 * XFaster service worker
 */
import { ALARM_NAMES, MSG } from "../shared/constants.js";
import {
  clearDebugLog,
  debugLog,
  getDebugLog,
  invalidateDebugCache,
} from "../shared/debug.js";
import {
  applyWarmupProfile,
  getSettings,
  migrateSettingsIfNeeded,
  saveSettings,
} from "../shared/settings.js";
import { openXHome, openXUrl } from "./open-router.js";
import {
  clearWarmState,
  ensureWarmTab,
  getWarmState,
  getWarmStatus,
  onWarmExpireAlarm,
  onWarmTabUpdated,
  prenavWarmTab,
  releaseWarmTab,
} from "./warm-manager.js";
import { isXTabUrl, normalizeXUrl } from "../shared/url-utils.js";
import { installNavCapture, setOpenHandler } from "./nav-capture.js";
import {
  hasOptionalAllHosts,
  injectContentScriptsIntoOpenTabs,
  installPermissionListeners,
  requestOptionalAllHosts,
} from "../shared/permissions.js";
import {
  installImageSearchContextMenu,
  installImageSearchWindowListener,
  openImageSearch,
  syncImageSearchContextMenu,
} from "./image-search.js";

let lastAutoWarmAt = 0;
const AUTO_WARM_DEBOUNCE_MS = 8000;

// 捕获外站 window.open / 非 <a> 打开的 X 标签
setOpenHandler((opts) => openXUrl(opts));
installNavCapture();
// 用户授权全站/单站后，自动给已开标签补注入 content 脚本
installPermissionListeners();
// 识图小窗关闭时清理单例状态
installImageSearchWindowListener();
// 系统右键「谷歌识图」菜单项（不拦截原生「另存为」等）
installImageSearchContextMenu(getSettings);

async function refreshImageSearchMenuFromSettings() {
  try {
    const s = await getSettings();
    await syncImageSearchContextMenu(
      Boolean(s.enableImageSearch),
      s.uiLang === "en" ? "en" : "zh",
    );
  } catch {
    // ignore
  }
}

/**
 * 首次安装 / 版本升级时打开更新说明页；开发态同版本「重新加载」不打开
 * @param {chrome.runtime.InstalledDetails} details
 */
function openUpdatePageIfNeeded(details) {
  const version = chrome.runtime.getManifest().version;
  const isInstall = details.reason === "install";
  const isUpgrade =
    details.reason === "update" &&
    Boolean(details.previousVersion) &&
    details.previousVersion !== version;
  if (!isInstall && !isUpgrade) return;
  const qs = new URLSearchParams({ reason: details.reason });
  if (isUpgrade) qs.set("from", String(details.previousVersion));
  chrome.tabs
    .create({ url: chrome.runtime.getURL(`ui/update.html?${qs}`) })
    .catch(() => {});
}

/**
 * 安装 / 升级时给已打开的 X 标签补注入 X 页内脚本（0.5.38）。
 * manifest 的 content_scripts 只对之后加载的页面生效，不补注入的话
 * 升级前就开着的 X 标签（含热壳）要刷新才有浏览量。各脚本按 build 去重，重复注入无副作用。
 */
async function injectXScriptsIntoOpenTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({
      url: ["*://x.com/*", "*://*.x.com/*", "*://twitter.com/*", "*://*.twitter.com/*"],
    });
  } catch {
    return { ok: 0, fail: 0 };
  }
  let ok = 0;
  let fail = 0;
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id == null || tab.discarded) return;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          files: ["content/x-shell-main.js", "content/x-views-main.js", "content/x-back-anchor-main.js"],
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "ISOLATED",
          files: ["content/x-shell-bridge.js"],
        });
        ok++;
      } catch {
        fail++;
      }
    }),
  );
  return { ok, fail };
}

chrome.runtime.onInstalled.addListener(async (details) => {
  openUpdatePageIfNeeded(details);
  injectXScriptsIntoOpenTabs()
    .then((r) => debugLog("sys", "inject X tabs on install", r))
    .catch(() => {});
  if (details.reason === "install") {
    await saveSettings({});
  } else {
    await migrateSettingsIfNeeded();
  }
  await refreshImageSearchMenuFromSettings();
  // 若升级时已有全站权限，补注一次
  try {
    if (await hasOptionalAllHosts()) {
      await injectContentScriptsIntoOpenTabs();
    }
  } catch {
    // ignore
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await migrateSettingsIfNeeded();
  await refreshImageSearchMenuFromSettings();
  try {
    if (await hasOptionalAllHosts()) {
      await injectContentScriptsIntoOpenTabs();
    }
  } catch {
    // ignore
  }
});

migrateSettingsIfNeeded()
  .then(() => refreshImageSearchMenuFromSettings())
  .catch(() => {});

// 设置变更时同步系统右键菜单
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes.settings) return;
  refreshImageSearchMenuFromSettings().catch(() => {});
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAMES.WARM_EXPIRE) {
    await onWarmExpireAlarm();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" || changeInfo.status === "complete") {
    onWarmTabUpdated(tabId, changeInfo, tab).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  return true;
});

/**
 * @param {any} message
 * @param {chrome.runtime.MessageSender} sender
 */
async function handleMessage(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, reason: "bad_message" };
  }

  const settings = await getSettings();

  switch (message.type) {
    case MSG.OPEN_X: {
      await debugLog("open", "OPEN_X", {
        url: message.url,
        fromTab: sender.tab?.id,
      });
      const opened = await openXUrl({
        url: message.url,
        settings,
        openerTabId: sender.tab?.id,
        forceNew: Boolean(message.forceNew),
      });
      await debugLog("open", "OPEN_X result", opened);
      return opened;
    }

    case MSG.OPEN_HOME: {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return openXHome(settings, tab?.id);
    }

    case MSG.INTENT_HOVER: {
      if (!settings.enableL2Hover && !message.fromPointerDown) {
        return { ok: true, warmed: false, reason: "l2_off" };
      }
      // 0.5.36：已有后台热壳 → 悬停即预跳到目标，点击时只需置前
      if (settings.enableL2Hover && !message.fromPointerDown && message.url) {
        const target = normalizeXUrl(message.url, {
          normalizeToXCom: settings.normalizeToXCom,
        });
        if (target && isXTabUrl(target)) {
          const pre = await prenavWarmTab(target, settings);
          if (pre.ok || pre.reason !== "no_warm_tab") {
            return { ok: true, level: "l2_prenav", ...pre };
          }
        }
      }
      // 没有热壳：悬停只暖壳（home），与 OPEN_X 共用创建锁防双开
      if (settings.allowBackgroundWarmTab && settings.autoWarmOnHover) {
        return ensureWarmTab(settings, {
          preferShellOnly: true,
          force: Boolean(message.fromPointerDown),
        });
      }
      return { ok: true, warmed: false, level: "l2_shell_only" };
    }

    case MSG.PAGE_HAS_X_LINKS: {
      if (!settings.allowBackgroundWarmTab || !settings.autoWarmOnLinks) {
        return { ok: true, level: "l1", warmed: false };
      }
      const now = Date.now();
      if (now - lastAutoWarmAt < AUTO_WARM_DEBOUNCE_MS) {
        return { ok: true, level: "l3", warmed: false, debounced: true };
      }
      lastAutoWarmAt = now;
      // 后台暖 home 仅一扇；用户点推文时 openXUrl 会复用它并导航到目标
      const result = await ensureWarmTab(settings, { preferShellOnly: true });
      return { ok: true, level: "l3_shell", ...result };
    }

    case MSG.GET_STATUS: {
      const warm = await getWarmStatus();
      // 调试关时不读 log，减少 session IO
      const debug = settings.debugLogging ? await getDebugLog() : [];
      return {
        ok: true,
        settings: {
          openMode: settings.openMode,
          warmupProfile: settings.warmupProfile,
          turboTtlMinutes: settings.turboTtlMinutes,
          allowBackgroundWarmTab: settings.allowBackgroundWarmTab,
          autoWarmOnLinks: settings.autoWarmOnLinks,
          autoWarmOnHover: settings.autoWarmOnHover,
          enableL1Preconnect: settings.enableL1Preconnect,
          enableL2Hover: settings.enableL2Hover,
          debugLogging: settings.debugLogging,
          enableImageSearch: settings.enableImageSearch,
          imageSearchDwellMs: settings.imageSearchDwellMs,
          imageSearchTrigger: settings.imageSearchTrigger,
          imageSearchOpenMode: settings.imageSearchOpenMode,
          imageSearchEngine: settings.imageSearchEngine,
          enableXViews: settings.enableXViews,
          enableXBackAnchor: settings.enableXBackAnchor,
          uiLang: settings.uiLang === "en" ? "en" : "zh",
        },
        warm,
        debug,
      };
    }

    case MSG.SET_IMAGE_SEARCH_ENABLED: {
      const enabled = Boolean(message.enabled);
      const next = await saveSettings({ enableImageSearch: enabled });
      await syncImageSearchContextMenu(
        Boolean(next.enableImageSearch),
        next.uiLang === "en" ? "en" : "zh",
      );
      await debugLog("img", "SET_IMAGE_SEARCH_ENABLED", { enabled });
      return { ok: true, enableImageSearch: next.enableImageSearch };
    }

    case MSG.IMAGE_SEARCH: {
      if (!settings.enableImageSearch) {
        return { ok: false, reason: "disabled" };
      }
      const result = await openImageSearch({
        imageUrl: message.imageUrl,
        screenX: message.screenX,
        screenY: message.screenY,
        openMode: settings.imageSearchOpenMode,
        engine: settings.imageSearchEngine,
      });
      await debugLog("img", "IMAGE_SEARCH", {
        ok: result.ok,
        mode: result.mode,
        reason: result.reason,
      });
      return result;
    }

    case MSG.GET_DEBUG_LOG: {
      return { ok: true, debug: await getDebugLog() };
    }

    case MSG.CLEAR_DEBUG_LOG: {
      await clearDebugLog();
      invalidateDebugCache();
      return { ok: true };
    }

    case MSG.SET_PROFILE: {
      const id = message.profileId;
      if (!["eco", "balanced", "fast", "turbo"].includes(id)) {
        return { ok: false, reason: "bad_profile" };
      }
      const current = await getSettings();
      const next = applyWarmupProfile(current, id);
      await saveSettings(next);
      invalidateDebugCache();
      // 切到省电时释放热壳
      if (id === "eco") {
        await releaseWarmTab();
      }
      await debugLog("sys", "SET_PROFILE", { id, ttl: next.turboTtlMinutes });
      return { ok: true, settings: next };
    }

    case MSG.GET_PERMISSIONS: {
      const optionalAllHosts = await hasOptionalAllHosts();
      return { ok: true, optionalAllHosts };
    }

    case MSG.REQUEST_OPTIONAL_HOSTS: {
      // popup 应直接 request；此处备用
      const granted = await requestOptionalAllHosts();
      let inject = { ok: 0, fail: 0 };
      if (granted) {
        inject = await injectContentScriptsIntoOpenTabs();
      }
      return { ok: true, granted, inject };
    }

    case MSG.INJECT_AFTER_GRANT: {
      const inject = await injectContentScriptsIntoOpenTabs();
      await debugLog("perm", "inject after grant", inject);
      return { ok: true, inject };
    }

    case MSG.WARM_NOW: {
      return ensureWarmTab(settings, { force: true, preferShellOnly: true });
    }

    case MSG.RELEASE_WARM: {
      return releaseWarmTab({ remove: true });
    }

    default:
      return { ok: false, reason: "unknown_type" };
  }
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getWarmState();
  if (state.warmTabId === tabId) {
    await clearWarmState();
    await chrome.alarms.clear(ALARM_NAMES.WARM_EXPIRE);
  }
});
