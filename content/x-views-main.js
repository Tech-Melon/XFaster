/**
 * x.com MAIN world — X 时间线浏览量（v0.5.39）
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
 * 0.5.38：适配新版 x-web（TanStack + Tailwind，无 data-testid，X 正在对登录用户灰度）。
 *   旧选择器 article[data-testid="tweet"] 在 x-web 上匹配 0 条，浏览量完全不显示；
 *   现在按 div[data-engagement-action="like"] 识别 x-web 操作栏，克隆点赞按钮插入浏览量。
 *
 * 配置由 x-shell-bridge.js 读 chrome.storage.sync 后 postMessage(XF_VIEWS_CFG) 下发；
 * 收到前按默认（开启、简写数字）运行。
 */
(() => {
  // 必须与 manifest.json version 一致（tools_pack_check.py 会校验）
  const XF_BUILD = "0.5.39";
  // 按 build 去重：扩展升级后补注入能装上新版（0.5.37 用 __xfasterViewsLoaded 会挡住新版）
  const builds = (window.__xfasterViewsBuilds ||= {});
  if (builds[XF_BUILD]) return;
  builds[XF_BUILD] = true;
  window.__xfasterViewsLoaded = true;
  // 0.5.38+ 的旧实例：停掉并永久退役，避免两份同时处理
  if (typeof window.__xfasterViewsStop === "function") {
    try {
      window.__xfasterViewsStop();
    } catch {
      // ignore
    }
  }
  let retired = false;

  // 旧版 responsive-web 有 data-testid；新版 x-web（0.5.38）没有，帖子是普通 article
  const ARTICLE_SEL = "article";
  const XWEB_LIKE_SEL = '[data-engagement-action="like"]';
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

  /** 找自己插入的节点；多出来的（异常重复）顺手删掉 */
  function findOwnWrapper(group) {
    const children = group.children;
    let found = null;
    for (let i = children.length - 1; i >= 0; i--) {
      if (!children[i].hasAttribute(WRAPPER_ATTR)) continue;
      if (found) found.remove();
      found = children[i];
    }
    return found;
  }

  /**
   * 保证浏览量紧跟在点赞后面。X 重渲染点赞按钮（点赞 / 取消、计数变化、切换账号）时，
   * React 会把新节点插到「下一个由 React 管理的兄弟」前面，即插到我们节点之后，
   * 顺序就变成 点赞前是浏览量。每次处理都核对一次，代价是一次 DOM 比较。
   */
  function keepAfter(anchor, wrapper) {
    if (anchor && wrapper.previousElementSibling !== anchor) anchor.after(wrapper);
  }

  /** 旧版操作栏里点赞所在的那一格 */
  function likeSlot(group) {
    const children = group.children;
    for (let i = 0; i < children.length; i++) {
      if (children[i].querySelector('[data-testid="like"], [data-testid="unlike"]')) {
        return children[i];
      }
    }
    return null;
  }

  /** 详情页主帖：X 在 group 外的时间行旁已有分析链接 */
  function isFocalByDom(article, group, id) {
    const sel = id ? `a[href$="/status/${id}/analytics"]` : 'a[href$="/analytics"]';
    const list = article.querySelectorAll(sel);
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

  // ===================== 新版 x-web（0.5.38） =====================
  // 结构（2026-12 实测）：帖子是无 testid 的 article；操作栏 div[role=group] 下每个按钮外层
  // 是 div[data-engagement-action=reply|retweet|like|generic(浏览量)]；登录态 Grok 替换浏览量。
  // 浏览量来自帖子 fiber 上的 fields.engagement_metrics.view_count（不发请求），
  // 取不到时解析操作栏 aria-label（「… 9505989 次观看」）。

  /**
   * 旧版：帖子自己的操作栏（排除引用帖内的）。
   * 视频播放器也是 role=group（aria-label「视频」），排在操作栏前面，必须按点赞按钮认
   */
  function ownGroup(article) {
    const list = article.querySelectorAll('[role="group"]');
    let first = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].closest(ARTICLE_SEL) !== article) continue;
      if (list[i].querySelector('[data-testid="like"], [data-testid="unlike"]')) return list[i];
      first ||= list[i];
    }
    return first;
  }

  /**
   * 新版 x-web：帖子自己的点赞格。不依赖 role=group：
   * 登录态 Grok 模式下零互动帖子的操作栏没有 aria-label，也就没有 role=group（用户实测 rows[0] 为 null）
   */
  function ownXwebLike(article) {
    const list = article.querySelectorAll(XWEB_LIKE_SEL);
    for (let i = 0; i < list.length; i++) {
      if (list[i].closest(ARTICLE_SEL) === article) return list[i];
    }
    return null;
  }

  const VIEW_ARIA_RE = /(\d[\d,.]*)\s*(?:次观看|次觀看|次查看|views?\b|件の表示|회 조회)/i;

  function extractXwebInfo(article, group) {
    let count = null;
    let id = "";
    // 操作栏 aria-label 是 X 给这一栏本身生成的统计，与按钮一一对应（转帖 / 引用不会串号），优先用
    const m0 = VIEW_ARIA_RE.exec(group.getAttribute("aria-label") || "");
    if (m0) {
      const n = Number(m0[1].replace(/[,.]/g, ""));
      if (Number.isFinite(n)) count = n;
    }
    let f = getReactFiber(article);
    for (let i = 0; i < 60 && f; i++, f = f.return) {
      const p = f.memoizedProps;
      const em = p && p.fields && p.fields.engagement_metrics;
      if (em && typeof em === "object") {
        if (count === null && typeof em.view_count === "number") count = em.view_count;
        id = String(p.fields.id || "");
        break;
      }
    }
    // 详情页主帖：操作栏组件 props.isFocal
    let isFocal = false;
    let g = getReactFiber(group);
    for (let i = 0; i < 4 && g; i++, g = g.return) {
      if (g.memoizedProps && g.memoizedProps.isFocal === true) {
        isFocal = true;
        break;
      }
    }
    // 帖子链接：优先与 fiber id 对上的；对不上（转帖外壳 id 等）用帖子自己的第一条状态链接
    let permalink = "";
    let fallback = "";
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (let i = 0; i < links.length; i++) {
      const a = links[i];
      if (a.closest(ARTICLE_SEL) !== article) continue;
      const path = (a.getAttribute("href") || "").split(/[?#]/)[0];
      const m = /^\/[^/]+\/status\/(\d+)$/.exec(path);
      if (!m) continue;
      fallback ||= path;
      if (!id || m[1] === id) {
        permalink = path;
        break;
      }
    }
    permalink ||= fallback;
    if (!id && permalink) id = permalink.slice(permalink.lastIndexOf("/") + 1);
    return { id, permalink, count, isFocal };
  }

  /** X 自己渲染了浏览量按钮（未登录 / 未灰度到 Grok 替换） */
  function findXwebNative(group) {
    const list = group.querySelectorAll('[data-engagement-action="generic"] button');
    for (let i = 0; i < list.length; i++) {
      if (/#icon-bar-chart/.test(list[i].innerHTML)) return list[i];
    }
    return null;
  }

  function findXwebRouter() {
    const cached = window.__xfasterRouter;
    if (cached && typeof cached.navigate === "function") return cached;
    let f = getReactFiber(document.body?.firstElementChild || document.body);
    for (let d = 0; f && d < 600; d++, f = f.return) {
      const v = f.memoizedProps && (f.memoizedProps.router || f.memoizedProps.value);
      if (v && typeof v.navigate === "function" && v.history && v.state && v.state.location) {
        window.__xfasterRouter = v;
        return v;
      }
    }
    return null;
  }

  /** 复制点赞按钮的 DOM（样式与 X 完全一致），换图标和数字；克隆节点没有 fiber，React 不会处理它 */
  function createXwebWrapper(likeBox) {
    const wrapper = /** @type {HTMLElement} */ (likeBox.cloneNode(true));
    wrapper.removeAttribute("data-engagement-action");
    wrapper.setAttribute(WRAPPER_ATTR, "1");
    wrapper.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    const btn = wrapper.querySelector("button");
    if (!btn) return null;
    btn.setAttribute(LINK_ATTR, "1");
    btn.removeAttribute("aria-pressed");
    btn.removeAttribute("data-base-ui-tooltip-trigger");
    // 点赞的配色换成 X 浏览量按钮的配色（hover 蓝色、未激活灰色）
    const swap = (cls) =>
      cls
        .split(/\s+/)
        .map((c) => c.replace(/(text|bg|fill)-like\b/g, "$1-brand"))
        .filter((c) => c !== "text-brand")
        .join(" ");
    btn.className = swap(btn.className);
    if (!/\btext-secondary\b/.test(btn.className)) btn.className += " text-secondary";
    btn.querySelectorAll("[class]").forEach((n) => {
      if (n instanceof SVGElement) return;
      n.className = swap(n.className);
    });
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "1em");
    svg.setAttribute("height", "1em");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", ANALYTICS_SVG_PATH);
    svg.appendChild(path);
    const oldSvg = btn.querySelector("svg");
    if (oldSvg) oldSvg.replaceWith(svg);
    else btn.prepend(svg);
    // 点赞数为 0 时 X 不渲染数字节点，补一个与 X 相同结构的
    if (!btn.querySelector(".x-animated-count-visual")) {
      const outer = document.createElement("span");
      outer.className = "inline-flex tabular-nums text-subtext2 ps-1";
      const inner = document.createElement("span");
      inner.className = "x-animated-count-visual";
      inner.setAttribute("dir", "ltr");
      outer.appendChild(inner);
      svg.after(outer);
    }
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = btn.dataset.analyticsPath;
      if (!target) return;
      const router = findXwebRouter();
      if (router) router.navigate({ href: target });
      else location.assign(target);
    });
    return wrapper;
  }

  function updateXwebWrapper(wrapper, info, lang) {
    const btn = wrapper.querySelector(`[${LINK_ATTR}]`);
    const countEl = wrapper.querySelector(".x-animated-count-visual");
    if (!btn || !countEl) return;
    const show = info.count !== null;
    btn.dataset.analyticsPath = info.permalink ? `${info.permalink}/analytics` : "";
    btn.setAttribute("aria-label", ariaLabel(show ? info.count : null, lang));
    countEl.textContent = show
      ? cfg.exact
        ? formatExact(info.count)
        : formatCompact(info.count, lang)
      : "";
    if (show) {
      btn.setAttribute(
        "title",
        `${formatExact(info.count)} ${lang.startsWith("zh") ? "次查看" : "views"}`,
      );
    } else {
      btn.removeAttribute("title");
    }
  }

  function syncXwebNativeExact(button, info) {
    const leaf = button.querySelector(".x-animated-count-visual");
    if (!leaf || info.count === null) return;
    if (cfg.exact) {
      if (!originalNativeText.has(leaf)) originalNativeText.set(leaf, leaf.textContent);
      const s = formatExact(info.count);
      if (leaf.textContent !== s) leaf.textContent = s;
    } else if (originalNativeText.has(leaf)) {
      const s = originalNativeText.get(leaf);
      if (leaf.textContent !== s) leaf.textContent = s;
      originalNativeText.delete(leaf);
    }
  }

  function processXweb(article, group, likeBox, lang) {
    const own = findOwnWrapper(group);
    const info = extractXwebInfo(article, group);
    if (info.isFocal) {
      if (own) own.remove();
      rendered.delete(article);
      return;
    }
    const native = findXwebNative(group);
    if (native) {
      if (own) own.remove();
      rendered.delete(article);
      syncXwebNativeExact(native, info);
      return;
    }
    if (info.count === null) return;
    if (own) keepAfter(likeBox, own);
    const key = `xweb|${info.id}|${info.count}|${cfg.exact}|${lang}`;
    if (own && rendered.get(article) === key) return;
    let wrapper = own;
    if (!wrapper) {
      wrapper = createXwebWrapper(likeBox);
      if (!wrapper) return;
      likeBox.after(wrapper);
    }
    updateXwebWrapper(wrapper, info, lang);
    rendered.set(article, key);
  }

  // ===================== 处理 =====================
  function processArticle(article, lang) {
    if (!article.isConnected) return;
    const likeBox = ownXwebLike(article);
    const group = likeBox ? likeBox.parentElement : ownGroup(article);
    if (!group) return;
    if (io && !observed.has(article)) {
      observed.add(article);
      io.observe(article);
    }
    if (likeBox) {
      processXweb(article, group, likeBox, lang);
      return;
    }
    const info = extractTweetInfo(article, group);
    if (!info) return;

    const own = findOwnWrapper(group);
    if (info.isFocal || isFocalByDom(article, group, /^\d+$/.test(info.id) ? info.id : "")) {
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
    if (own) keepAfter(likeSlot(group), own);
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
    if (!retired && !document.hidden && cfg.enabled) {
      needFullScan = true;
      schedule();
    }
  });

  // 配置：bridge（ISOLATED）读 chrome.storage.sync 后下发；页面脚本伪造也只能改显示
  window.__xfasterViewsStop = () => {
    retired = true;
    stop();
  };

  window.addEventListener("message", (event) => {
    if (retired || event.source !== window) return;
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
