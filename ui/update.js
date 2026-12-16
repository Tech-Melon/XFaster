/**
 * 更新说明页（0.5.37）。URL 参数：reason=install|update|manual，from=<旧版本号>
 * - 首次安装：只展示功能介绍（INSTALL_INTRO），历史版本折叠在下方
 * - 跳级升级：聚合 (from, 当前版本] 各版本说明，按版本分组（新 → 旧）
 * - 历史版本去掉上面已展开的版本
 * 渲染只用 createElement / textContent
 */
import { MSG } from "../shared/constants.js";
import {
  applyDomI18n,
  langToggleLabel,
  langToggleTitle,
  normalizeLang,
  otherLang,
  t,
} from "../shared/i18n.js";
import {
  hasOptionalAllHosts,
  injectContentScriptsIntoOpenTabs,
  requestOptionalAllHosts,
} from "../shared/permissions.js";
import { getSettings, saveSettings } from "../shared/settings.js";
import {
  INSTALL_INTRO,
  UPDATE_NOTICES,
  notesForVersion,
  pickLang,
  pickText,
  sortedVersions,
  versionsSince,
} from "../shared/update-notes.js";

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const reason = params.get("reason") || "manual";
const prev = params.get("from") || "";
const version = chrome.runtime.getManifest().version;
const isInstall = reason === "install";
const shownVersions = isInstall ? [] : versionsSince(prev, version);

/** @type {"zh"|"en"} */
let uiLang = "zh";
let busy = false;

const tr = (key, vars) => t(uiLang, key, vars);

/**
 * @param {string} tag
 * @param {string} [text]
 * @param {string} [cls]
 */
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

/** @param {string[]} lines */
function list(lines) {
  const ul = el("ul");
  for (const line of lines) ul.appendChild(el("li", line));
  return ul;
}

function renderHero() {
  const titleKey = isInstall
    ? "upd.title.install"
    : reason === "update"
      ? "upd.title.update"
      : "upd.title.manual";
  $("heroTitle").textContent = tr(titleKey);
  $("verBadge").textContent = `v${version}`;
  let r = "";
  if (isInstall) r = tr("upd.reason.install");
  else if (prev) r = tr("upd.reason.from", { v: prev });
  if (shownVersions.length > 1) r += tr("upd.reason.multi", { n: shownVersions.length });
  $("reasonText").textContent = r;
  document.title = tr("upd.pageTitle");
}

function renderMain() {
  const box = $("mainNotes");
  box.replaceChildren();
  if (isInstall) {
    box.appendChild(list(pickLang(INSTALL_INTRO, uiLang)));
    return;
  }
  if (shownVersions.length === 1) {
    box.appendChild(list(notesForVersion(version, uiLang)));
    return;
  }
  for (const v of shownVersions) {
    box.appendChild(el("h3", `v${v}`, "ver-title"));
    box.appendChild(list(notesForVersion(v, uiLang)));
  }
}

function renderNotices() {
  const box = $("noticeList");
  box.replaceChildren();
  for (const v of shownVersions) {
    for (const n of UPDATE_NOTICES[v] || []) {
      const warn = n.level === "warn";
      const item = el("div", null, `notice ${warn ? "warn" : "action"}`);
      item.appendChild(el("strong", `${warn ? "⚠ " : "👉 "}${pickText(n.title, uiLang)}`));
      item.appendChild(document.createTextNode(pickText(n.text, uiLang)));
      box.appendChild(item);
    }
  }
}

function renderHistory() {
  const box = $("historyList");
  box.replaceChildren();
  const rest = sortedVersions().filter((v) => !shownVersions.includes(v));
  if (!rest.length) {
    box.appendChild(el("p", tr("upd.history.none"), "empty"));
    return;
  }
  for (const v of rest) {
    const d = el("details");
    d.appendChild(el("summary", `v${v}`));
    d.appendChild(list(notesForVersion(v, uiLang)));
    box.appendChild(d);
  }
}

async function renderPerm() {
  let granted = false;
  try {
    granted = await hasOptionalAllHosts();
  } catch {
    granted = false;
  }
  $("permCard").classList.toggle("granted", granted);
  const badge = $("permBadge");
  badge.textContent = tr(granted ? "perm.badge.all" : "perm.badge.none");
  badge.classList.toggle("ok", granted);
  const btn = $("btnGrant");
  if (!busy) {
    btn.disabled = granted;
    btn.textContent = tr(granted ? "perm.btn.allOn" : "perm.btn.all");
  }
}

function renderAll() {
  applyDomI18n(document, uiLang);
  const toggle = $("btnLangToggle");
  toggle.textContent = langToggleLabel(uiLang);
  toggle.title = langToggleTitle(uiLang);
  toggle.setAttribute("aria-label", langToggleTitle(uiLang));
  renderHero();
  renderMain();
  renderNotices();
  renderHistory();
  renderPerm();
}

// 扩展页里的点击属于用户手势，可直接申请可选权限
$("btnGrant").addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  const btn = $("btnGrant");
  btn.disabled = true;
  btn.textContent = tr("perm.btn.requesting");
  try {
    if (await requestOptionalAllHosts()) {
      await injectContentScriptsIntoOpenTabs().catch(() => {});
      chrome.runtime.sendMessage({ type: MSG.INJECT_AFTER_GRANT }).catch(() => {});
    }
  } catch {
    // 用户取消或浏览器拒绝：按实际权限重画
  } finally {
    busy = false;
    renderPerm();
  }
});

$("btnOpenX").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: MSG.OPEN_HOME }).catch(() => {});
});

$("btnClose").addEventListener("click", () => window.close());

$("btnLangToggle").addEventListener("click", async () => {
  const btn = $("btnLangToggle");
  btn.disabled = true;
  try {
    uiLang = otherLang(uiLang);
    await saveSettings({ uiLang });
  } catch {
    // ignore
  } finally {
    btn.disabled = false;
    renderAll();
  }
});

(async () => {
  try {
    const s = await getSettings();
    uiLang = normalizeLang(s.uiLang);
  } catch {
    uiLang = "zh";
  }
  renderAll();
})();
