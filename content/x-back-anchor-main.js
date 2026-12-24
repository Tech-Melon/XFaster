/**
 * x.com MAIN world — 首页「回到刚才看到的位置」（v0.5.41）
 *
 * 问题：首页往下翻时 X 把新帖暂存起来，顶部显示「显示 N 帖子」/「已发布」胶囊；点击后
 *   X 先 scrollToTop()，200ms 后把暂存的 addEntries 插到最上面。旧帖没有被清掉
 *   （js-mcp 实测 115→149 条，旧帖保留 114 条），只是原位置被压到几万像素以下，看起来像「丢了」。
 *   点左侧「主页」回顶刷新也一样。
 *
 * 做法（只读 DOM，不发请求，不碰 X 的数据）：
 * - document 捕获阶段监听 click（不 preventDefault）：点的是帖子以外的地方时，记下视口里正在看的帖子（锚点）
 * - 700ms 后若仍在 /home 同一个 tab、锚点已不在视口内 → 中列底部显示「↓ 回到刚才看到的位置」胶囊
 * - 0.5.41：每次刷新类点击都换成最新的阅读位置，锚点 15 分钟作废（0.5.40 一直保留最早的锚点，
 *   久了会跳回很早以前的帖子，按屏扫描要十几秒）
 * - 点胶囊：旧版 responsive-web 从 React props 读整条时间线的 entryId 序号，按「锚点序号 − 视口序号」
 *   × 平均帖高直接跳，几步收敛；读不到时以「旧位置 + 页面增高量」为中心来回找。最多 3.5 秒，
 *   找到后恢复到点击前的相对位置；条目已不在时间线或超时则软跳到这条帖子
 * - 平时只有一个 click 监听；胶囊显示期间才挂 scroll 监听（rAF 节流），自己滚到锚点即自动消失
 * - 锚点只存在内存里，刷新页面即清空
 *
 * 配置由 x-shell-bridge.js 读 chrome.storage.sync 后 postMessage(XF_ANCHOR_CFG) 下发；收到前按默认开启运行。
 */
(() => {
  // 必须与 manifest.json version 一致（tools_pack_check.py 会校验）
  const XF_BUILD = "0.5.41";
  const builds = (window.__xfasterAnchorBuilds ||= {});
  if (builds[XF_BUILD]) return;
  builds[XF_BUILD] = true;
  // 旧实例：停掉并永久退役，避免两份同时工作
  if (typeof window.__xfasterAnchorStop === "function") {
    try {
      window.__xfasterAnchorStop();
    } catch {
      // ignore
    }
  }

  const HOME_PATH = "/home";
  const UI_ATTR = "data-xf-anchor";
  const STYLE_ID = "xf-anchor-style";
  const CHECK_DELAY_MS = 700;
  // 锚点 15 分钟后作废：「刚才」看的位置，不留很久以前的
  const ANCHOR_TTL_MS = 15 * 60 * 1000;
  // 跳回最多找 3.5 秒，超时软跳到帖子详情
  const JUMP_BUDGET_MS = 3500;
  const DEFAULT_POST_HEIGHT = 500;

  let enabled = true;
  let retired = false;
  /**
   * @type {null | {
   *   id: string, entryId: string, path: string, tabKey: string, offset: number,
   *   scrollY: number, scrollH: number, newCount: number|null
   * }}
   */
  let anchor = null;
  /** 点击后待确认的锚点 */
  let pending = null;
  let pendingTimer = 0;
  let expireTimer = 0;
  /** @type {HTMLElement|null} */
  let ui = null;
  let jumping = false;
  let scrollQueued = false;
  let routeTimer = 0;
  let lastPath = location.pathname;

  // ===================== 帖子识别（新旧两版通用） =====================
  function articleId(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    let fallback = "";
    for (const a of links) {
      if (a.closest("article") !== article) continue;
      const m = /\/status\/(\d+)/.exec(a.getAttribute("href") || "");
      if (!m) continue;
      // 帖子自己的时间链接最准（引用帖、转帖外壳里还有别的状态链接）
      if (a.querySelector("time")) return m[1];
      if (!fallback) fallback = m[1];
    }
    return fallback;
  }

  function topArticles() {
    return Array.from(document.querySelectorAll("article")).filter(
      (a) => !a.parentElement?.closest("article") && !a.closest('[role="dialog"]'),
    );
  }

  /** 先按链接定位再核对，避免每次遍历全部帖子（引用帖里同 id 的链接会被核对掉） */
  function findArticle(id) {
    for (const link of document.querySelectorAll(`article a[href*="/status/${id}"]`)) {
      let art = link.closest("article");
      while (art?.parentElement?.closest("article")) art = art.parentElement.closest("article");
      if (art && !art.closest('[role="dialog"]') && articleId(art) === id) return art;
    }
    return null;
  }

  function inViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 60 && r.top < window.innerHeight - 40;
  }

  // ===================== 时间线条目（旧版 responsive-web：React props，只读） =====================
  // 实测帖子 article 向上约 34 层是 props.entry（entryId 如 tweet-123），约 108 层是 props.entries（整条时间线）
  function fiberOf(el) {
    const k = Object.keys(el).find((key) => key.startsWith("__reactFiber$"));
    return k ? el[k] : null;
  }

  function entryIdOf(article) {
    let f = fiberOf(article);
    for (let d = 0; f && d < 80; d++, f = f.return) {
      const id = f.memoizedProps?.entry?.entryId;
      if (typeof id === "string") return id;
    }
    return "";
  }

  /** 整条时间线的 entryId 列表（从上到下）；新版 x-web 等拿不到时返回 null */
  function timelineEntryIds(article) {
    let f = fiberOf(article);
    for (let d = 0; f && d < 200; d++, f = f.return) {
      const list = f.memoizedProps?.entries;
      if (Array.isArray(list) && list.length && typeof list[0]?.entryId === "string") {
        return list.map((e) => e.entryId);
      }
    }
    return null;
  }

  /** 当前选中的首页 tab（为你推荐 / 正在关注 / 自定义），用来区分换 tab 和刷新 */
  function tabKey() {
    const t = document.querySelector('[role="tab"][aria-selected="true"]');
    return t ? `${t.getAttribute("href") || ""}|${(t.textContent || "").trim()}` : "";
  }

  /** 视口里正在看的帖子：第一条明显露出顶栏下方的 */
  function snapshot() {
    const list = topArticles();
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      const r = list[i].getBoundingClientRect();
      if (r.bottom > 120 && r.top < window.innerHeight) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return null;
    const id = articleId(list[idx]);
    if (!id) return null;
    return {
      id,
      entryId: entryIdOf(list[idx]),
      path: location.pathname,
      tabKey: tabKey(),
      offset: list[idx].getBoundingClientRect().top,
      scrollY: window.scrollY,
      scrollH: document.documentElement.scrollHeight,
      newCount: null,
    };
  }

  /** 「显示 35 帖子」里的数字；浮动胶囊没有数字时从 React props 读 X 暂存的新帖数 */
  function readNewCount(target) {
    const text = (target.closest('button,[role="button"]')?.textContent || "").trim();
    const m = /(\d[\d,.]*)/.exec(text);
    if (m && text.length < 40) {
      const n = Number(m[1].replace(/[,.]/g, ""));
      if (Number.isFinite(n) && n > 0) return n;
    }
    try {
      const fk = Object.keys(target).find((k) => k.startsWith("__reactFiber$"));
      let f = fk ? target[fk] : null;
      for (let d = 0; f && d < 80; d++, f = f.return) {
        const p = f.memoizedProps;
        const c = p?.newTweetsBarContent?.count ?? p?.newTweetsBar?.count;
        if (typeof c === "number" && c > 0) return c;
      }
    } catch {
      // ignore
    }
    return null;
  }

  // ===================== 点击捕获 =====================
  function onClickCapture(e) {
    if (retired || !enabled || jumping) return;
    if (location.pathname !== HOME_PATH) return;
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest(`[${UI_ATTR}]`) || t.closest("article") || t.closest('[role="dialog"]')) return;
    // 0.5.41：每次都记最新的阅读位置（0.5.40 保留最早的锚点，久了会跳回很早以前的帖子）
    const snap = snapshot();
    if (!snap) return;
    snap.newCount = readNewCount(t);
    pending = snap;
    clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(confirmPending, CHECK_DELAY_MS);
  }

  function confirmPending() {
    const snap = pending;
    pending = null;
    if (!snap || retired || !enabled) return;
    if (location.pathname !== snap.path || tabKey() !== snap.tabKey) return;
    const el = findArticle(snap.id);
    if (el && inViewport(el)) return; // 位置没变，不是刷新类点击
    if (anchor && anchor.id === snap.id) return;
    // 新锚点替换旧的：胶囊重画（「新增 N 条」可能变了）
    hideUi();
    anchor = snap;
    clearTimeout(expireTimer);
    expireTimer = window.setTimeout(clearAnchor, ANCHOR_TTL_MS);
    // 锚点生效后才开路由轮询（1 秒一次，只比较 pathname）
    lastPath = location.pathname;
    startRouteWatch();
    showUi();
  }

  // ===================== 胶囊 UI =====================
  function lang() {
    return (document.documentElement.lang || navigator.language || "en").toLowerCase();
  }

  function texts() {
    const zh = lang().startsWith("zh");
    return zh
      ? { main: "回到刚才看到的位置", more: (n) => `新增 ${n} 条`, busy: "正在定位…", close: "关闭" }
      : { main: "Back to where you were", more: (n) => `${n} new`, busy: "Finding…", close: "Dismiss" };
  }

  /** 跟随 X 主题：浅色 / 暗蓝 / 纯黑 */
  function theme() {
    const bg = getComputedStyle(document.body).backgroundColor || "";
    const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    const lum = m ? (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 : 255;
    if (lum > 128) return { bg: "#ffffff", fg: "#0f1419", sub: "#536471", border: "#cfd9de" };
    const dim = m && Number(m[3]) > 30;
    return {
      bg: dim ? "rgb(21,32,43)" : "#000000",
      fg: "#e7e9ea",
      sub: "#8b98a5",
      border: dim ? "#38444d" : "#2f3336",
    };
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      [${UI_ATTR}] { position: fixed; z-index: auto; bottom: 24px; left: 50%; transform: translate(-50%, 0);
        display: flex; align-items: center; height: 40px; padding: 0 6px 0 4px; border-radius: 9999px;
        border: 1px solid var(--xfa-border); background: var(--xfa-bg); color: var(--xfa-fg);
        box-shadow: 0 0 15px rgba(101,119,134,.2), 0 0 3px 1px rgba(101,119,134,.15);
        font-family: TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 15px; line-height: 20px; white-space: nowrap; user-select: none; -webkit-user-select: none;
        animation: xfa-in .18s ease-out; }
      @keyframes xfa-in { from { opacity: 0; transform: translate(-50%, 12px); } to { opacity: 1; transform: translate(-50%, 0); } }
      [${UI_ATTR}] button { all: unset; cursor: pointer; display: flex; align-items: center; border-radius: 9999px; }
      [${UI_ATTR}] .xfa-go { gap: 6px; height: 32px; padding: 0 10px 0 12px; font-weight: 700; }
      [${UI_ATTR}] .xfa-go:hover, [${UI_ATTR}] .xfa-x:hover { background: rgba(29,155,240,.1); }
      [${UI_ATTR}] .xfa-go:focus-visible, [${UI_ATTR}] .xfa-x:focus-visible { outline: 2px solid #1d9bf0; }
      [${UI_ATTR}] .xfa-go svg { width: 18px; height: 18px; fill: #1d9bf0; flex: none; }
      [${UI_ATTR}] .xfa-more { color: var(--xfa-sub); font-weight: 400; font-size: 13px; }
      [${UI_ATTR}] .xfa-x { justify-content: center; width: 26px; height: 26px; color: var(--xfa-sub); font-size: 18px; }
      [${UI_ATTR}][data-busy="1"] .xfa-go { cursor: progress; opacity: .7; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /** 胶囊水平居中在中列（帖子的宽度就是中列宽度）；窄屏避开 X 底部导航 */
  function placeUi() {
    if (!ui) return;
    const ref = topArticles().find((a) => a.getBoundingClientRect().width > 200);
    const r = (ref || document.querySelector("main") || document.body).getBoundingClientRect();
    ui.style.left = `${Math.round(r.left + r.width / 2)}px`;
    ui.style.bottom = window.innerWidth < 500 ? "76px" : "24px";
  }

  function showUi() {
    if (!anchor || ui) return;
    ensureStyle();
    const t = texts();
    const th = theme();
    const box = document.createElement("div");
    box.setAttribute(UI_ATTR, "");
    box.setAttribute("role", "status");
    box.style.setProperty("--xfa-bg", th.bg);
    box.style.setProperty("--xfa-fg", th.fg);
    box.style.setProperty("--xfa-sub", th.sub);
    box.style.setProperty("--xfa-border", th.border);

    const go = document.createElement("button");
    go.type = "button";
    go.className = "xfa-go";
    go.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3v14.59l5.29-5.3 1.42 1.42L12 21.41l-7.71-7.7 1.42-1.42L11 17.59V3h2z"/></svg>';
    const label = document.createElement("span");
    label.className = "xfa-label";
    label.textContent = t.main;
    go.appendChild(label);
    if (anchor.newCount) {
      const more = document.createElement("span");
      more.className = "xfa-more";
      more.textContent = `· ${t.more(anchor.newCount)}`;
      go.appendChild(more);
    }
    go.addEventListener("click", jump);

    const x = document.createElement("button");
    x.type = "button";
    x.className = "xfa-x";
    x.textContent = "×";
    x.setAttribute("aria-label", t.close);
    x.title = t.close;
    x.addEventListener("click", clearAnchor);

    box.append(go, x);
    // 放进 X 的 #layers 最前面：X 的菜单 / 弹层后插入，自然盖在胶囊上面（挂 body 会压住它们）
    const layers = document.getElementById("layers");
    if (layers) layers.prepend(box);
    else document.body.appendChild(box);
    ui = box;
    placeUi();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", placeUi, { passive: true });
  }

  function hideUi() {
    if (!ui) return;
    ui.remove();
    ui = null;
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", placeUi);
  }

  function clearAnchor() {
    clearTimeout(expireTimer);
    anchor = null;
    hideUi();
    stopRouteWatch();
  }

  /** 用户自己滚到了锚点：胶囊没用了 */
  function onScroll() {
    if (scrollQueued || jumping) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      if (!anchor || jumping) return;
      const el = findArticle(anchor.id);
      if (el && inViewport(el)) clearAnchor();
    });
  }

  // ===================== 跳回 =====================
  const nextFrame = () =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))));

  /** entryId 在时间线里的序号；对话串里的帖子（home-conversation-N-tweet-M）按所在模块算 */
  function entryIndex(ids, eid) {
    if (!eid) return -1;
    const i = ids.indexOf(eid);
    if (i >= 0) return i;
    return ids.findIndex((x) => eid.startsWith(`${x}-`));
  }

  /** 视口里帖子的中位序号 + 已渲染帖子的平均高度（估算每条多少像素） */
  function viewportIndex(ids) {
    const idx = [];
    let h = 0;
    let n = 0;
    for (const el of topArticles()) {
      const r = el.getBoundingClientRect();
      if (r.height > 0) {
        h += r.height;
        n++;
      }
      if (!inViewport(el)) continue;
      const i = entryIndex(ids, entryIdOf(el));
      if (i >= 0) idx.push(i);
    }
    if (!idx.length) return null;
    idx.sort((x, y) => x - y);
    return { index: idx[Math.floor(idx.length / 2)], postHeight: n ? h / n : DEFAULT_POST_HEIGHT };
  }

  /**
   * 下一步滚多少：
   * - 能读到时间线条目：按「锚点序号 − 视口序号」× 平均帖高直接跳，2–4 步收敛
   * - 读不到（新版 x-web）：以「旧位置 + 页面增高量」为中心，0、+1、−1、+2、−2… 屏来回找
   */
  function nextOffset(a, base, attempt) {
    const ref = topArticles()[0];
    const ids = ref && a.entryId ? timelineEntryIds(ref) : null;
    const target = ids ? entryIndex(ids, a.entryId) : -1;
    if (ids && target < 0) return null; // 条目已被 X 移出时间线：原地找不到，直接软跳
    const view = target >= 0 ? viewportIndex(ids) : null;
    if (view) {
      const px = (target - view.index) * view.postHeight;
      const min = window.innerHeight * 0.5;
      return Math.abs(px) < min ? Math.sign(px || 1) * min : px;
    }
    const k = Math.ceil(attempt / 2) * (attempt % 2 ? 1 : -1);
    return base + k * window.innerHeight * 0.8 - window.scrollY;
  }

  async function jump() {
    const a = anchor;
    if (!a || jumping) return;
    jumping = true;
    ui?.setAttribute("data-busy", "1");
    const label = ui?.querySelector(".xfa-label");
    if (label) label.textContent = texts().busy;
    let found = null;
    try {
      // 新帖插在上面，页面增高的部分≈锚点下移的距离（读不到条目时的搜索中心）
      const base = Math.max(0, a.scrollY + Math.max(0, document.documentElement.scrollHeight - a.scrollH));
      const deadline = performance.now() + JUMP_BUDGET_MS;
      for (let attempt = 0; !retired && performance.now() < deadline; attempt++) {
        found = findArticle(a.id);
        if (found) break;
        const dy = nextOffset(a, base, attempt);
        if (dy === null) break;
        window.scrollBy(0, dy);
        await nextFrame();
      }
      if (found) {
        // 恢复到点击前它在屏幕上的位置
        const top = found.getBoundingClientRect().top;
        window.scrollTo(0, window.scrollY + top - a.offset);
      }
    } finally {
      jumping = false;
    }
    if (found) {
      clearAnchor();
      return;
    }
    // 原地没找到（X 裁掉了旧条目等）：软跳到这条帖子，返回键还能回首页
    const path = `/i/status/${a.id}`;
    clearAnchor();
    openPost(path);
  }

  function openPost(path) {
    try {
      const h = window.__xfasterHistory;
      if (h && typeof h.push === "function") {
        h.push(path);
        return;
      }
      const r = window.__xfasterRouter;
      if (r && typeof r.navigate === "function") {
        r.navigate({ to: path });
        return;
      }
    } catch {
      // 回退整页
    }
    location.assign(path);
  }

  // ===================== 路由：离开首页时收起，回来再显示 =====================
  function startRouteWatch() {
    if (routeTimer) return;
    routeTimer = window.setInterval(() => {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      if (!anchor) return;
      if (lastPath === HOME_PATH) {
        if (tabKey() === anchor.tabKey || !anchor.tabKey) showUi();
      } else {
        hideUi();
      }
    }, 1000);
  }

  function stopRouteWatch() {
    if (routeTimer) window.clearInterval(routeTimer);
    routeTimer = 0;
  }

  // ===================== 生命周期 =====================
  function stop() {
    clearTimeout(pendingTimer);
    pending = null;
    clearAnchor();
  }

  window.__xfasterAnchorStop = () => {
    retired = true;
    stop();
    document.removeEventListener("click", onClickCapture, true);
  };

  window.addEventListener("message", (event) => {
    if (retired || event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== "xfaster" || d.type !== "XF_ANCHOR_CFG" || !d.cfg) return;
    enabled = d.cfg.enabled !== false;
    if (!enabled) stop();
  });

  document.addEventListener("click", onClickCapture, true);
})();
