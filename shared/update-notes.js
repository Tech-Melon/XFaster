/**
 * 版本更新说明（单一数据源，ui/update.html 展示）— 0.5.37 起
 *
 * 发版时：
 * - 改 manifest.version，并在 UPDATE_NOTES 追加同版本条目（tools_pack_check.py 会校验，缺条目拒绝打包）
 * - 文案面向普通用户，少写技术细节；技术细节写 docs/变更记录.md
 * - 中英双语：每条 { zh: [...], en: [...] }；缺 en 时显示 zh
 * - 新增大功能（新能力、新入口）时同步更新 INSTALL_INTRO：首次安装只展示这段
 * - 跳级升级会聚合 (旧版本, 新版本] 的全部说明：新版本改变了旧行为时，改写旧条目里冲突的句子
 */

/** @typedef {{ zh: string[], en?: string[] }} BilingualList */
/** @typedef {{ zh: string, en?: string }} BilingualText */
/** @typedef {{ level: "action"|"warn", title: BilingualText, text: BilingualText }} UpdateNotice */

/** @type {Record<string, BilingualList>} */
export const UPDATE_NOTES = {
  "0.5.41": {
    zh: [
      "「回到刚才看到的位置」改为记住最近一次的阅读位置，不再跳回很久以前的帖子；15 分钟后自动作废",
      "跳回更快：离得再远也基本在 0.3 秒内到位，不再一屏屏往下翻",
    ],
    en: [
      "“Back to where you were” now remembers your latest reading position instead of a much older one, and expires after 15 minutes",
      "Faster jump back: even far-away posts are reached in about 0.3 s, no more screen-by-screen scrolling",
    ],
  },
  "0.5.40": {
    zh: [
      "↩ X 首页点「显示 N 帖子」被拉回顶部后，底部出现「回到刚才看到的位置」，一键跳回原来那条帖子（默认开启，可在弹窗关闭）",
      "只读页面，不发请求；记录只在当前页面里，刷新即清空",
    ],
    en: [
      "↩ After “Show N posts” on X Home jumps you to the top, a “Back to where you were” button appears at the bottom and takes you straight back (on by default, can be turned off in the popup)",
      "Reads the page only, no requests; nothing is saved beyond the current page and it clears on reload",
    ],
  },
  "0.5.39": {
    zh: [
      "修复新版 X 网页里带视频的帖子、零互动的帖子不显示浏览量（用户主页最明显）",
      "浏览量不会再跑到点赞前面，转帖的浏览量与跳转也更准确",
    ],
    en: [
      "Fixed view counts missing on posts with videos and posts with no engagement in the new X web app (most visible on profiles)",
      "View counts no longer jump in front of Like, and reposts show the right count and link",
    ],
  },
  "0.5.38": {
    zh: [
      "修复部分账号的 X 浏览量完全不显示：X 正在给登录用户换新版网页，0.5.37 没适配，现在新旧两版都能显示",
      "升级插件后，已打开的 X 标签不用刷新也能显示浏览量",
    ],
    en: [
      "Fixed X view counts not showing at all for some accounts: X is moving logged-in users to a new web app that 0.5.37 did not support. Both versions work now",
      "After upgrading, already-open X tabs show view counts without a refresh",
    ],
  },
  "0.5.37": {
    zh: [
      "📊 X 时间线重新显示每条帖子的浏览量，底部 Grok 按钮照常保留（默认开启，可在弹窗关闭）",
      "浏览量直接读取 X 页面已加载的数据，不额外发请求，不影响你的 X 账号；设置页可切换为精确数字",
      "📋 新增更新说明页：安装或升级后自动打开，弹窗底部可随时查看",
    ],
    en: [
      "📊 View counts are back on every post in the X timeline, and the bottom Grok button stays (on by default, can be turned off in the popup)",
      "Counts come from data X has already loaded: no extra requests, no risk to your X account. Settings can switch to exact numbers",
      "📋 New What's New page: opens after install or upgrade, and is always available from the popup",
    ],
  },
  "0.5.36": {
    zh: [
      "⚡ 快速 / 极速档：鼠标在 X 链接上停一下，后台已经提前打开目标，点击即开",
      "后台预热的 X 标签在有效期内不会被 Chrome「内存节省」回收，避免白暖",
      "登录状态下在 X 标签里跳转更顺滑",
    ],
    en: [
      "⚡ Fast / Turbo: hover an X link briefly and the warm tab opens the target in the background, so clicking feels instant",
      "The warm X tab is no longer discarded by Chrome Memory Saver while it is valid",
      "Smoother in-tab navigation when logged in to X",
    ],
  },
  "0.5.35": {
    zh: [
      "修复页面刚打开就点 X 链接要等约 3 秒的问题",
      "适配 X 新版网页，复用标签打开不再卡几秒后整页刷新",
      "X 标签在后台被冻结后再打开，不再整页重载",
      "扩展更新后，已打开的 X 标签不用刷新也能继续加速打开",
      "修复在已有标签里打开 X 链接会被关掉的问题",
    ],
    en: [
      "Fixed a ~3 s wait when clicking an X link right after a page loads",
      "Adapted to the new X web app; reused tabs no longer stall and then reload",
      "Frozen background X tabs no longer reload fully when reused",
      "After an extension update, open X tabs keep fast opening without a refresh",
      "Fixed X links opened in an existing tab closing that tab",
    ],
  },
  "0.5.34": {
    zh: [
      "日常打开 X 链接恢复极速的页内跳转，跳错时仍会自动纠正",
    ],
    en: [
      "Everyday X link opens are fast in-page jumps again, with automatic correction if a jump goes wrong",
    ],
  },
  "0.5.33": {
    zh: [
      "预热标签的有效期默认加长一档：均衡 30 分钟、快速 45 分钟、极速 60 分钟（手动改过的保留）",
      "预热标签还有效时更多走页内跳转，少整页加载",
    ],
    en: [
      "Default warm tab lifetime is one step longer: Balanced 30 min, Fast 45 min, Turbo 60 min (custom values kept)",
      "While the warm tab is valid, more opens use in-page jumps instead of full page loads",
    ],
  },
  "0.5.32": {
    zh: [
      "修复闲置一段时间后点新推文，仍停在上一条推文的问题",
      "不再需要手动关掉卡住的 X 标签，扩展会在同一标签里重新打开目标",
    ],
    en: [
      "Fixed clicking a new post after being idle still showing the previous post",
      "No need to manually close a stuck X tab; the target is reopened in the same tab",
    ],
  },
  "0.5.31": {
    zh: [
      "🌐 弹窗和设置页支持中英文切换（右上角 EN / 中）",
    ],
    en: [
      "🌐 Popup and settings can switch between Chinese and English (EN / 中 at top right)",
    ],
  },
};

/** 首次安装展示的功能介绍（只展示这段，不展示版本修复项） */
/** @type {BilingualList} */
export const INSTALL_INTRO = {
  zh: [
    "⚡ 在其它网站点 X（推特）链接时，优先复用已打开或后台预热的 X 标签，少等冷启动",
    "🎚 弹窗一键切换节能 / 均衡 / 快速 / 极速四档，后台最多只保留 1 个 X 标签，到期自动释放",
    "🔐 点「一键授权所有网站」后，外站链接在页面内直接拦截，不会先闪一个空白标签",
    "📊 X 时间线显示每条帖子的浏览量，保留 Grok 按钮，不额外发请求",
    "↩ X 首页点「显示 N 帖子」后，一键回到刚才看的帖子",
    "🔍 可选：外站图片一键谷歌识图（弹窗开关）",
    "🌐 中英界面随时切换",
  ],
  en: [
    "⚡ Clicking X (Twitter) links on other sites reuses an open or pre-warmed X tab, skipping cold starts",
    "🎚 One-tap Eco / Balanced / Fast / Turbo profiles; at most 1 background X tab, released automatically",
    "🔐 After granting all-site access, external links are intercepted in-page with no blank tab flash",
    "📊 View counts on every post in the X timeline, Grok button kept, no extra requests",
    "↩ After “Show N posts” on X Home, jump back to the post you were reading in one click",
    "🔍 Optional: one-tap Google reverse image search on other sites (toggle in the popup)",
    "🌐 Switch between Chinese and English anytime",
  ],
};

/**
 * 版本重要提示（可选，更新说明下方高亮）。action = 需要用户操作（蓝），warn = 风险提醒（黄）
 * 跨版本升级时合并中间各版本的提示。全站授权状态由 update.js 按实际权限显示，不写在这里
 * @type {Record<string, UpdateNotice[]>}
 */
export const UPDATE_NOTICES = {};

/** 版本比较：a 比 b 新返回负数（用于从新到旧排序） */
export function compareVersion(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** 有说明的版本号，从新到旧 */
export function sortedVersions() {
  return Object.keys(UPDATE_NOTES).sort(compareVersion);
}

/**
 * 本次升级要展示的版本（从新到旧）：取 (prev, version] 之间有条目的版本；
 * 跳级升级会把中间版本一起列出；没有 prev 或区间为空时只有当前版本
 * @param {string} prev
 * @param {string} version
 */
export function versionsSince(prev, version) {
  const list = prev
    ? sortedVersions().filter(
        (v) => compareVersion(v, version) >= 0 && compareVersion(v, prev) < 0,
      )
    : [];
  return list.length ? list : [version];
}

/**
 * @param {BilingualList|undefined} entry
 * @param {"zh"|"en"} lang
 */
export function pickLang(entry, lang) {
  if (!entry) return [];
  return (lang === "en" && entry.en?.length ? entry.en : entry.zh) || [];
}

/**
 * 某版本的说明；没有对应条目时回退到最新一条
 * @param {string} version
 * @param {"zh"|"en"} lang
 */
export function notesForVersion(version, lang) {
  const entry = UPDATE_NOTES[version] || UPDATE_NOTES[sortedVersions()[0]];
  const list = pickLang(entry, lang);
  if (list.length) return list;
  return lang === "en"
    ? ["Improved stability and experience."]
    : ["本次更新优化了使用体验与稳定性。"];
}

/**
 * @param {BilingualText} text
 * @param {"zh"|"en"} lang
 */
export function pickText(text, lang) {
  return (lang === "en" && text.en) || text.zh;
}
