/**
 * x.com MAIN world — X 时间线浏览量（v0.5.37）
 *
 * 来源：yupi-x-helper src/content-main.js 的「保留 Grok」模式（MIT License, Copyright (c) liyupi）
 *   https://github.com/liyupi/yupi-x-helper
 * 原理：X 用 responsive_web_grok_replaces_view_count_enabled 在时间线隐藏浏览量，但 GraphQL 仍下发
 *   views.count；这里从帖子 DOM 的 React Fiber 读 tweet.views / liveCounts.viewCount，
 *   在 Like 后插入原生样式的浏览量按钮。不发任何网络请求，不读 cookie / token。
 *
 * 相对上游的性能改动：
 * - 只处理脏帖子：MutationObserver 记录里新增 / 内部有变化的 article，忽略自己插入的节点
 * - 每条帖子缓存「id|count|state|exact|color|lang」，没变化不写 DOM
 * - 按钮颜色按主题缓存（body 背景色变了才重读），字体只读一次；不再每条调用 getComputedStyle
 * - 实时浏览量刷新（3 秒）只处理可见帖子（IntersectionObserver）
 * - 标签页隐藏（含后台热壳）时不收集、不处理；回到前台全量扫一次
 *
 * 配置由 x-shell-bridge.js 读 chrome.storage.sync 后 postMessage(XF_VIEWS_CFG) 下发；
 * 收到前按默认（开启、简写数字）运行。
 */
(() => {
  if (window.__xfasterViewsLoaded) return;
  window.__xfasterViewsLoaded = true;

  const ARTICLE_SEL = 'article[data-testid="tweet"]';
  const WRAPPER_ATTR = "data-xf-views";
  const LINK_ATTR = "data-xf-views-link";
  const STYLE_ID = "xf-views-style";
  const REFRESH_MS = 3000;
  // X 官方 4 柱统计图标
  const ANALYTICS_SVG_PATH =
    "M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z";

  let cfg = { enabled: true, exact: false };

  /** @type {WeakMap<Element, string>} 帖子 → 上次渲染的缓存键 */
  const rendered = new WeakMap();
  const originalNativeText = new WeakMap();
  /** @type {Set<Element>} */
  const dirty = new Set();
  /** @type {Set<Element>} */
  const visible = new Set();
  const observed = new WeakSet();
  let needFullScan = true;
  let scheduled = false;
  /** @type {MutationObserver|null} */
  let mo = null;
  /** @type {IntersectionObserver|null} */
  let io = null;
  let timer = 0;

  // 按主题缓存的按钮样式
  let themeKey = null;
  let refColor = "";
  let refFont = "";

  // ===================== React Fiber 读取（不发请求） =====================
  function getReactFiber(el) {
    for (const k in el) {
      if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
        return el[k];
      }
    }
    return null;
  }

  function extractTweetInfo(article, group) {
    let cur = getReactFiber(article);
    if (!cur) return null;
    let tweet = null;
    let isFocal = false;
    for (let i = 0; i < 36 && cur; i++) {
      const props = cur.memoizedProps;
      if (props && typeof props === "object") {
        if (props.isFocalTweet === true || props.isFocal === true) isFocal = true;
        if (!tweet && props.tweet && typeof props.tweet === "object") {
          const t = props.tweet;
          if ("views" in t || "id_str" in t || "rest_id" in t) tweet = t;
        }
      }
      cur = cur.return;
    }
    if (!tweet) return null;

    let liveViewCount = null;
    let liveViewState = null;
    let routerHistory = null;
    let g = getReactFiber(group);
    for (let i = 0; i < 14 && g; i++) {
      const gp = g.memoizedProps;
      if (gp && typeof gp === "object") {
        if (gp.isFocalTweet === true) isFocal = true;
        if (!routerHistory && gp.history && typeof gp.history.push === "function") {
          routerHistory = gp.history;
        }
        const lc = gp.liveCounts;
        if (lc && typeof lc === "object") {
          if (typeof lc.viewCount === "number") liveViewCount = lc.viewCount;
          if (lc.viewCountState) liveViewState = lc.viewCountState;
        }
      }
      g = g.return;
    }

    // 转推显示原推的浏览量
    const orig = tweet.retweeted_status || tweet;
    const views = orig.views || tweet.views || null;
    const id = String(orig.id_str || orig.rest_id || tweet.id_str || tweet.rest_id || "");
    const screenName = orig.user?.screen_name || tweet.user?.screen_name || "";
    let permalink = orig.permalink || "";
    if (!permalink && screenName && id) permalink = `/${screenName}/status/${id}`;

    let count = null;
    if (typeof liveViewCount === "number" && Number.isFinite(liveViewCount)) {
      count = liveViewCount;
    } else if (views && views.count != null) {
      const n = Number(views.count);
      if (Number.isFinite(n)) count = n;
    }
    const state =
      liveViewState || views?.state || (count !== null ? "EnabledWithCount" : "Disabled");
    return { id, permalink, count, state, isFocal, routerHistory };
  }

  // ===================== 数字格式（与 X 显示一致） =====================
  function getPageLang() {
    return (document.documentElement.lang || navigator.language || "en").toLowerCase();
  }

  function formatExact(n) {
    return n == null ? "" : Number(n).toLocaleString("en-US");
  }

  function oneDecimal(v) {
    return v % 1 === 0 ? v.toFixed(0) : v.toFixed(1);
  }

  /** 中日韩：万 / 亿 进位 */
  function formatCjk(n, wan, yi) {
    if (n < 10000) return n.toLocaleString("en-US");
    if (n < 100000) return `${oneDecimal(Math.floor(n / 1000) / 10)}${wan}`;
    if (n < 100000000) return `${Math.floor(n / 10000).toLocaleString("en-US")}${wan}`;
    if (n < 1000000000) return `${oneDecimal(Math.floor(n / 10000000) / 10)}${yi}`;
    return `${Math.floor(n / 100000000).toLocaleString("en-US")}${yi}`;
  }

  function formatCompact(count, lang) {
    const n = Number(count);
    if (!Number.isFinite(n)) return "";
    if (lang.startsWith("zh")) {
      const trad = /hant|tw|hk|mo/.test(lang);
      return formatCjk(n, trad ? "萬" : "万", trad ? "億" : "亿");
    }
    if (lang.startsWith("ja")) return formatCjk(n, "万", "億");
    if (lang.startsWith("ko")) return formatCjk(n, "만", "억");
    if (n < 1000) return String(n);
    if (n < 10000) return n.toLocaleString("en-US");
    if (n < 1000000) return `${oneDecimal(Math.floor(n / 100) / 10)}K`;
    if (n < 1000000000) return `${oneDecimal(Math.floor(n / 100000) / 10)}M`;
    return `${oneDecimal(Math.floor(n / 100000000) / 10)}B`;
  }

  function ariaLabel(count, lang) {
    const f = count !== null ? formatExact(count) : "";
    if (lang.startsWith("zh")) return f ? `${f} 次查看。查看帖子分析` : "查看帖子分析";
    return f ? `${f} views. View post analytics` : "View post analytics";
  }

  // ===================== 样式 =====================
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      [${WRAPPER_ATTR}] { display: flex; align-items: stretch; justify-content: flex-start; flex: 1 1 0%; min-width: 0; }
      [${LINK_ATTR}] { display: flex; align-items: stretch; text-decoration: none; cursor: pointer; outline: none;
        user-select: none; -webkit-user-select: none; transition: color 0.2s ease; min-height: 20px; }
      [${LINK_ATTR}][data-faded="1"] { opacity: 0.4; cursor: default; pointer-events: none; }
      [${LINK_ATTR}] .xfv-inner { display: flex; align-items: center; color: inherit;
        font-family: TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 15px; line-height: 20px; font-weight: 400; white-space: nowrap; }
      [${LINK_ATTR}] .xfv-icon { position: relative; display: flex; align-items: center; justify-content: center;
        width: 18.75px; height: 18.75px; flex-shrink: 0; }
      [${LINK_ATTR}] .xfv-halo { position: absolute; inset: 0; margin: -8px; border-radius: 9999px;
        background-color: transparent; transition: background-color 0.2s ease; pointer-events: none; }
      [${LINK_ATTR}] svg { width: 18.75px; height: 18.75px; fill: currentColor; display: block; flex-shrink: 0; }
      [${LINK_ATTR}] .xfv-count { display: inline-flex; align-items: center; padding: 0 4px;
        font-size: 13px; line-height: 16px; font-weight: 400; font-family: inherit; }
      [${LINK_ATTR}] .xfv-count:empty { display: none; }
      [${LINK_ATTR}]:hover, [${LINK_ATTR}]:focus-visible { color: rgb(29, 155, 240) !important; }
      [${LINK_ATTR}]:hover .xfv-halo, [${LINK_ATTR}]:focus-visible .xfv-halo { background-color: rgba(29, 155, 240, 0.1); }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /** 按钮颜色 / 字体：X 换主题时 body 背景色会变，变了才重读 */
  function refreshRefStyle(group) {
    const key = document.body ? document.body.style.backgroundColor : "";
    if (key === themeKey && refColor) return;
    const btn =
      group.querySelector('[data-testid="reply"] > div') ||
      group.querySelector('[data-testid="like"] > div') ||
      group.querySelector("button > div");
    if (!btn) return;
    themeKey = key;
    refColor = btn.style.color || "";
    if (!refColor || !refFont) {
      try {
        const cs = window.getComputedStyle(btn);
        if (!refColor) refColor = cs.color || "rgb(83, 100, 113)";
        if (!refFont) refFont = cs.fontFamily || "";
      } catch {
        refColor ||= "rgb(83, 100, 113)";
      }
    }
  }

  // ===================== DOM =====================
  function createWrapper(group) {
    ensureStyle();
    const wrapper = document.createElement("div");
    wrapper.setAttribute(WRAPPER_ATTR, "1");
    // 沿用 X 按钮容器的 class，flex 分布一致
    const first = group.children[0];
    if (first && first.className) wrapper.className = first.className;

    const link = document.createElement("a");
    link.setAttribute(LINK_ATTR, "1");
    link.setAttribute("role", "link");
    link.setAttribute("dir", "ltr");
    const inner = document.createElement("div");
    inner.className = "xfv-inner";
    const icon = document.createElement("div");
    icon.className = "xfv-icon";
    const halo = document.createElement("div");
    halo.className = "xfv-halo";
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", ANALYTICS_SVG_PATH);
    svg.appendChild(path);
    icon.append(halo, svg);
    const countEl = document.createElement("span");
    countEl.className = "xfv-count";
    inner.append(icon, countEl);
    link.appendChild(inner);
    wrapper.appendChild(link);

    // 用 X 自己的路由打开分析弹窗；取不到 history 时走 href 默认跳转
    link.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = link.dataset.analyticsPath;
      const history = link.__xfHistory;
      if (target && history && typeof history.push === "function") {
        e.preventDefault();
        history.push(target);
      }
    });
    return wrapper;
  }

  function updateWrapper(wrapper, info, lang) {
    const link = wrapper.firstElementChild;
    const inner = link?.firstElementChild;
    const countEl = inner?.lastElementChild;
    if (!link || !countEl) return;
    if (refColor) link.style.color = refColor;
    if (refFont) inner.style.fontFamily = refFont;

    const disabled = info.state === "Disabled";
    const show = info.state === "EnabledWithCount" && info.count !== null;
    const path = info.permalink ? `${info.permalink}/analytics` : "";
    link.dataset.analyticsPath = path;
    link.dataset.faded = disabled ? "1" : "0";
    link.__xfHistory = info.routerHistory || null;
    if (path && !disabled) link.setAttribute("href", path);
    else link.removeAttribute("href");
    link.setAttribute("aria-label", ariaLabel(show ? info.count : null, lang));
    countEl.textContent = show
      ? cfg.exact
        ? formatExact(info.count)
        : formatCompact(info.count, lang)
      : "";
    if (show) {
      link.setAttribute(
        "title",
        `${formatExact(info.count)} ${lang.startsWith("zh") ? "次查看" : "views"}`,
      );
    } else {
      link.removeAttribute("title");
    }
  }

  function insertAfterLike(group, wrapper) {
    const children = group.children;
    let before = null;
    for (let i = 0; i < children.length; i++) {
      if (children[i].querySelector('[data-testid="like"], [data-testid="unlike"]')) {
        before = children[i + 1] || null;
        break;
      }
    }
    if (!before && children.length >= 3) before = children[3] || null;
    group.insertBefore(wrapper, before);
  }

  function findOwnWrapper(group) {
    const children = group.children;
    for (let i = 0; i < children.length; i++) {
      if (children[i].hasAttribute(WRAPPER_ATTR)) return children[i];
    }
    return null;
  }

  /** 详情页主帖：X 在 group 外的时间行旁已有分析链接 */
  function isFocalByDom(article, group) {
    const list = article.querySelectorAll('a[href$="/analytics"]');
    for (let i = 0; i < list.length; i++) {
      if (!group.contains(list[i])) return true;
    }
    return false;
  }

  /** X 自己渲染了浏览量（部分页面 / 老帖置灰） */
  function findNativeAnalytics(group) {
    const a = group.querySelector(`a[href$="/analytics"]:not([${LINK_ATTR}])`);
    if (a) return a;
    const paths = group.querySelectorAll('svg path[d^="M8.75 21V3h2v18h-2z"]');
    for (let i = 0; i < paths.length; i++) {
      if (!paths[i].closest(`[${WRAPPER_ATTR}]`)) {
        return paths[i].closest('button, a, div[role="button"]') || paths[i].closest("svg");
      }
    }
    return null;
  }

  function syncNativeExact(anchor, info) {
    const box =
      anchor.querySelector('[data-testid="app-text-transition-container"]') || anchor;
    const spans = box.querySelectorAll("span");
    let leaf = null;
    for (let i = spans.length - 1; i >= 0; i--) {
      const sp = spans[i];
      if (sp.children.length === 0 && sp.textContent && sp.textContent.trim() !== "") {
        leaf = sp;
        break;
      }
    }
    if (!leaf) return;
    if (cfg.exact && info.count !== null) {
      if (!originalNativeText.has(leaf)) originalNativeText.set(leaf, leaf.textContent);
      const s = formatExact(info.count);
      if (leaf.textContent !== s) leaf.textContent = s;
    } else if (!cfg.exact && originalNativeText.has(leaf)) {
      const s = originalNativeText.get(leaf);
      if (leaf.textContent !== s) leaf.textContent = s;
      originalNativeText.delete(leaf);
    }
  }

  // ===================== 处理 =====================
  function processArticle(article, lang) {
    if (!article.isConnected) return;
    if (io && !observed.has(article)) {
      observed.add(article);
      io.observe(article);
    }
    const group = article.querySelector('[role="group"]');
    if (!group) return;
    const info = extractTweetInfo(article, group);
    if (!info) return;

    const own = findOwnWrapper(group);
    if (info.isFocal || isFocalByDom(article, group)) {
      if (own) own.remove();
      rendered.delete(article);
      return;
    }
    const native = findNativeAnalytics(group);
    if (native) {
      if (own) own.remove();
      rendered.delete(article);
      if (native.tagName === "A") syncNativeExact(native, info);
      return;
    }

    refreshRefStyle(group);
    const key = `${info.id}|${info.count}|${info.state}|${cfg.exact}|${refColor}|${lang}`;
    if (own && rendered.get(article) === key) return;
    let wrapper = own;
    if (!wrapper) {
      wrapper = createWrapper(group);
      insertAfterLike(group, wrapper);
    }
    updateWrapper(wrapper, info, lang);
    rendered.set(article, key);
  }

  function run() {
    scheduled = false;
    if (!cfg.enabled || document.hidden) return;
    const lang = getPageLang();
    if (needFullScan) {
      needFullScan = false;
      dirty.clear();
      const list = document.querySelectorAll(ARTICLE_SEL);
      for (let i = 0; i < list.length; i++) processArticle(list[i], lang);
      return;
    }
    const batch = Array.from(dirty);
    dirty.clear();
    for (let i = 0; i < batch.length; i++) processArticle(batch[i], lang);
  }

  function schedule() {
    if (scheduled || !cfg.enabled || document.hidden) return;
    scheduled = true;
    window.requestAnimationFrame(run);
  }

  function isOwnNode(n) {
    return n.nodeType === 1 && /** @type {Element} */ (n).hasAttribute(WRAPPER_ATTR);
  }

  function onMutations(records) {
    // 隐藏时不收集，回到前台全量扫
    if (document.hidden || needFullScan) {
      if (!document.hidden) schedule();
      return;
    }
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const t = r.target;
      if (t.nodeType !== 1) continue;
      // 自己插入 / 改写浏览量引起的变化
      if (r.addedNodes.length === 1 && isOwnNode(r.addedNodes[0])) continue;
      if (t.closest(`[${WRAPPER_ATTR}]`)) continue;
      const art = t.closest(ARTICLE_SEL);
      if (art) {
        dirty.add(art);
        continue;
      }
      const added = r.addedNodes;
      for (let j = 0; j < added.length; j++) {
        const n = added[j];
        if (n.nodeType !== 1) continue;
        if (n.matches(ARTICLE_SEL)) dirty.add(n);
        else if (n.firstElementChild) {
          const inner = n.querySelectorAll(ARTICLE_SEL);
          for (let k = 0; k < inner.length; k++) dirty.add(inner[k]);
        }
      }
    }
    if (dirty.size) schedule();
  }

  function onIntersect(entries) {
    for (const e of entries) {
      if (e.isIntersecting) visible.add(e.target);
      else {
        visible.delete(e.target);
        if (!e.target.isConnected) {
          io.unobserve(e.target);
          observed.delete(e.target);
        }
      }
    }
  }

  /** liveCounts 更新不一定改 DOM：定时只刷可见帖子 */
  function refreshVisible() {
    if (!cfg.enabled || document.hidden || visible.size === 0) return;
    for (const a of visible) dirty.add(a);
    schedule();
  }

  function start() {
    if (mo || !cfg.enabled) return;
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver(onIntersect);
    }
    mo = new MutationObserver(onMutations);
    mo.observe(document.body, { childList: true, subtree: true });
    timer = window.setInterval(refreshVisible, REFRESH_MS);
    needFullScan = true;
    schedule();
  }

  function stop() {
    if (mo) mo.disconnect();
    if (io) io.disconnect();
    if (timer) window.clearInterval(timer);
    mo = null;
    io = null;
    timer = 0;
    dirty.clear();
    visible.clear();
    document.querySelectorAll(`[${WRAPPER_ATTR}]`).forEach((n) => n.remove());
    // 精确数字改过的 X 原生文本（仅详情页等 X 自己渲染浏览量处）不还原，X 下次重绘即恢复
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && cfg.enabled) {
      needFullScan = true;
      schedule();
    }
  });

  // 配置：bridge（ISOLATED）读 chrome.storage.sync 后下发；页面脚本伪造也只能改显示
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== "xfaster" || d.type !== "XF_VIEWS_CFG" || !d.cfg) return;
    const next = { enabled: d.cfg.enabled !== false, exact: d.cfg.exact === true };
    if (next.enabled === cfg.enabled && next.exact === cfg.exact) return;
    cfg = next;
    if (!cfg.enabled) {
      stop();
      return;
    }
    if (mo) {
      needFullScan = true;
      schedule();
    } else {
      start();
    }
  });

  start();
})();
