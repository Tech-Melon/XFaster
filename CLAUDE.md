# Tech Melon XFaster — 项目 AI 协作规范（CLAUDE.md）

> 本文件约束在本仓库内工作的 Agent / Claude Code。全局用户规范仍适用；**本文件优先约束本项目特有规则**。

## 1. 项目定位

- **名称**：Tech Melon XFaster  
- **类型**：Chrome Manifest V3 浏览器扩展  
- **当前版本**：以 `manifest.json` 的 `version` 为准（文档同步至 **0.5.41**）  
- **目标**：外站更快打开 X（Twitter）；热壳复用 + 智能打开；可控内存  
- **非目标**：X 客户端替代、24h 挂死 X、iframe 嵌 X、上传浏览数据  

## 2. 产品默认（改前须确认）

| 项 | 默认 |
|----|------|
| 档位 | `balanced`（有链接暖 1 壳；不悬停狂预热） |
| 打开 | 优先复用 X 标签；无则 **只开目标 URL**（禁止 home+推文双开） |
| TTL | 30 分钟（1–60，最大 60）；日常先 SPA，URL 回退再整页 |
| L3 | 全局最多 1 个 |
| 调试日志 | 关 |
| 必需 host | **仅 X 相关域名** |
| 全网 host | **optional**；弹窗用户一键授权 |
| X 站内 | **禁止**外站拦截逻辑（侧栏必须可点） |

## 3. 目录

```text
manifest.json
background/   service-worker, open-router, warm-manager, nav-capture, spa-nav, owned-tabs
content/      window-open-hook-main, link-observer, x-shell-*, x-views-main, x-back-anchor-main
shared/       constants, settings, url-utils, permissions, debug, i18n, update-notes
ui/           popup, options, update
docs/         使用说明、设计说明、变更记录、文档规范
```

- content 外站脚本多为 **IIFE**；background 为 **ES module**  
- 扩展目录保持可 Load unpacked；禁止把无关 `.py` 放进加载根目录  

## 4. 核心纪律

1. **KISS**：只做打开加速与可控预热  
2. **X 站内永不拦截**用户导航（`window-open-hook` / `link-observer` 在 X host 直接退出）  
3. **打开推文禁止先 `ensureWarmTab(home)`**  
4. SPA 须真成功；假成功必须整页回退  
5. 创建 X 标签用全局锁 `withXTabCreateLock`  
6. TTL 用绝对时间戳 + alarms  
7. 块注释中 **禁止** 写出提前结束的 `*/`（例如错误注释 `*://*/*`）  
8. 改权限 / 档位 / 消息协议 → 同步 README、docs、商店 DOC  
9. 升版本时同步 `content/x-shell-main.js` 与 `content/x-shell-bridge.js` 里的 `XF_BUILD`（`tools_pack_check.py` 会校验）  
10. 临时 `_run_*.py` 一律放 `$env:TEMP\xfaster-run\`，**禁止放进扩展根目录**（Chrome 拒绝加载 `_` 开头文件）  
11. X 新版（x-web）用 TanStack Router：软跳优先 `router.navigate`，不要依赖 `data-testid` / `#react-root`  
12. 发版时在 `shared/update-notes.js` 追加当前版本的中英说明（`tools_pack_check.py` 会校验）；新增大功能同步改 `INSTALL_INTRO`；跳级聚合时与旧条目冲突的句子要改写  
13. `x-views-main.js` 只读页面已有数据：**禁止**在其中发请求或读 cookie / token  

## 5. 文档

- `README.md`：入口  
- `docs/使用说明.md`：用户 FAQ  
- `docs/设计说明.md`：架构  
- `docs/变更记录.md`：版本  
- `docs/文档规范.md`：写法  
- 商店材料可在外部 `DOC\`（上架文案、隐私、审核指引）  

更新功能后至少改：README 版本摘要 + 变更记录 + `shared/update-notes.js`；权限变更必改使用说明与商店权限话术。  

## 5.1 发布流程（用户说「发布」= 三步全跑，任一步失败即停）

1. `python tools_pack_check.py`：校验 `XF_BUILD` / 更新说明 / `node --check`，生成 `dist/TechMelon-XFaster-{版本}.zip`
2. 提交并推送 `main`，再 `python tools_release.py`（输入 `1`）：打 tag + GitHub Release，说明取自变更记录
3. `uv run tools_cws_publish.py publish`（输入 `1`）：上传 zip 到 Chrome 应用商店并提交审核，审核通过后自动全量发布
   - 配置：根目录 `.env.cws`（`KEY=VALUE`，被 `.env.*` 忽略）或同名环境变量 `CWS_PUBLISHER_ID` / `CWS_ITEM_ID` / `CWS_KEY_FILE`；服务账号 JSON 密钥放仓库外，**禁止**读出、打印或提交其内容
   - 上一个版本还在审核（`PENDING_REVIEW` / `STAGED`）时脚本会停下：问用户，用户明确同意后才用 `uv run tools_cws_publish.py cancel` 撤回，不要自动撤回
   - `uv run tools_cws_publish.py status` 只读查审核状态
4. 仍需在开发者后台手动做：商品文案 / 截图 / 宣传图、隐私表单（数据用途、单一用途、权限理由）、新增权限后的审核说明、审核被拒后的申诉

## 6. 自检清单

- [ ] 无 X 标签点推文 → 仅 1 标签  
- [ ] 全站授权 + 刷新外站 → 尽量无冷标签闪屏  
- [ ] x.com 侧栏可点  
- [ ] 重载扩展后：外站页面需刷新；已开 X 标签不刷新也能软跳（按 build 重注入）  
- [ ] 弹窗授权可点、不卡「加载中」  
- [ ] `node --check` 关键模块无语法错误  
- [ ] 热壳闲置数分钟后点另一条推文 → 打开新链接，不是上一帖  

## 7. 禁止

- 默认把 `http://*/*` 写回 **必需** `host_permissions`（审核风险）  
- 在 X 站内 `preventDefault` 指向 x.com 的点击  
- 在文档/回复中泄露用户点名要求保密的站点 URL  
