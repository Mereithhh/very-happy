# 项目内子分组（B-1028，提案）

状态：**提案，待 Owner 选方案**。未实现。

## 需求

用户反馈（12-03）：「项目内能否有嵌套子文件，这样子 agent 按用途可以归置在一起。」
一个项目里常有几十个派出去的子 agent 会话，现在项目分组内是平铺列表（团队有自己的子树），找起来靠滚动。

## 现状

- 服务端：`Project` 1—N `ProjectMember`，`sessionId` 全局唯一（一个会话至多属于一个项目）；团队会话经 `Project.teamIds` 派生归属（spec `2026-10-projects.md` §6.1、`2026-10-team-project.md`）。
- 侧栏：`groupRowsByProject` 把项目内会话平铺；团队成员挂在团队节点下。
- 会话已有标签：`very-happy spawn --spawned-by <tag>` 会给子会话打来源标签；「移到项目…」已有「选中 #标签」（B-1021），侧栏也有独立的「按标签分组」视图。

## 方案

### A. 项目内按标签分组（推荐先做）

项目分组内，出现 ≥2 次的标签自动成为可折叠子组（`#ale-batch02 · 12`），其余会话照旧平铺在下面；折叠状态按 `project:<id>/tag:<tag>` 存设备本地（同 `sidebarCollapsedGroups`）。用户要「归置」时给会话改标签（已有改名/标签对话框，配合 B-1027 多选可再加「批量加标签」）。

- 改动：仅 Web 侧栏（`sidebarProjectGroups.ts` 产出子组 + `Sidebar.tsx` 渲染）；无 server、wire、迁移、分享语义变化。
- 一个会话多个标签时取第一个共享标签，避免重复出现。
- 估时：Web 0.5–1 天（含测试、窄屏验证）。

### B. 服务端子文件夹（真正的嵌套）

新增 `ProjectFolder { id, projectId, parentId?, name, order }`，`ProjectMember.folderId?`。

- 需要：Prisma 迁移、wire 新字段（双向兼容，旧端忽略）、`/v1/projects` 读写路由、MCP/CLI（`project_*` 工具与 `very-happy` 子命令要能放进文件夹，super-agent 派活才用得上）、项目分享时文件夹对受邀人的可见性、团队派生成员能否进文件夹、拖放/移动交互、删除文件夹时成员去向。
- 属于数据模型 + 分享语义改动，按 PROCESS 走 spec → L2 QA。估时：3–5 天。

## 建议

先做 A：用户诉求「子 agent 按用途归置在一起」，现有派活本来就按标签区分批次，A 零迁移、可随时回退。A 上线后若仍要手动建层级、跨标签归置，再按 B 写完整 spec（含兼容矩阵与发布顺序）。
