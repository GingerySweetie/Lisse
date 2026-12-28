# 紫藤长期记忆系统 — 工程进度

状态：本轮可实现内容已完成，等待 PR 审查  
分支：`cursor/wisteria-long-term-memory-bae1`  
基线：`origin/main` @ `fea8a3c`

后续 Agent 请先读本文和 `docs/memory-system-architecture.md`，再对照源码继续。

## 当前阶段

阶段 12：最终复核与交付。

## 审查结论（已核实并修复）

| # | 问题 | 结果 |
|---|---|---|
| 1 | `memoryEnabled` 关闭后仍检索/注入 | 已修。`buildMemoryTurnContext` / `retrieveFacts` / `getPinnedFacts` 均检查开关 |
| 2 | 未配置 Embedding 时丢弃已提取事实 | 已修。提取、周记、回填、导入均可无向量保存 |
| 3 | 工具更新覆盖手动编辑/置顶 | 已修。锁定/手改内容工具不能覆盖 |
| 4 | 归档/删除后可被再次抽取 | 已修。归档视为已存在；遗忘写 tombstone |
| 5 | 语义相似重复写入 | 已修。规范化 + 近义 + 主谓宾去重 |
| 6 | 同一事件不同表述互不相干 | 已做情景层、实体别名、连续性 |
| 7 | 模型生成内容被当成用户事实 | 已修。本地规则只读用户原文；Worker 将 assistant 标为非证据 |
| 8 | 日记/周记/记忆重复注入 | 已做注入前语义去重 |
| 9 | 动态记忆破坏 cache 前缀 | 动态内容仍在 BP4 之后；BP3 稳定序列化，不含访问元数据 |
| 10 | 中断/重试/重生成重复抽取 | 已修。`extract:{userMessageId}` 幂等 |
| 11 | API 与订阅路径不一致 | 主路径共用 `streamAssistant`；咨询室已接入同一 pipeline |
| 12 | 后台写入与用户编辑竞态 | 已修。更新前重读，保护手动内容 |

## 已完成

- Dexie v28 增量迁移与扩展 `MemoryFact`
- 本地提取、校验、去重、事实演化、遗忘抑制
- 无向量混合检索、MMR、动态阈值、token 预算
- 画像、实体、情景、程序性记忆、跨窗口连续性
- 自然注入与不可信背景声明
- 人格隔离与可选用户级共享
- 记忆工具补齐 correct/search/link/archive
- 后台队列（打开应用 / 回到前台 / 约 45 秒泵一次）
- 记忆页筛选、锁定、确认、诊断折叠
- 备份 v6 含新表；导入后重放 tombstone

## 测试情况

已实际运行并通过：

- `pnpm exec tsc -b`
- `pnpm build`
- `pnpm test:wisteria-memory`（34 项纯函数 + 20 项持久化/调度/工具/请求组装）
- `pnpm test:memory-keyword`
- `pnpm test:chatgpt-subscription`
- `pnpm test:claude-memory-import`
- `pnpm test:backup-integrity`
- `pnpm test:diary`
- `pnpm test:weekly-diary`
- `pnpm test:history-window`
- `pnpm test:claude-import`

性能（本机 Node，虚构数据）：BM25 100 条约 2ms，1000 条约 15ms，10000 条约 138ms。

浏览器：设置页记忆开关与记忆页筛选/手工添加/锁定确认已在 1280 与 390 宽度验证。

二次审查修复：画像按当前会话可见来源重建；会话私有记录的写操作核对 conversationId 与实时开关；纠正/更新在写入前拒绝 tombstone 与秘密；耗尽重试的 stale running 任务标为 error。

三次审查修复：派生注入排除遗忘、归档和已替换来源；group 范围必须有显式成员，私聊不能读写群事实；置信度衰减不再把低于下限的分数抬高，置顶记录不衰减。

队列跨页互斥：活跃任务会续租；完成/失败写回必须匹配领取 token；崩溃后租约过期仍可回收。

## 未验证 / 限制

- 本环境无 Android SDK，未能本地打 APK；仓库 Android CI 会在 PR 上构建。
- 未接真实付费 Embedding / extractor / ChatGPT 订阅账号做端到端联网对话。
- 真机中低端 Android 的 IndexedDB 与首 token 延迟未测。
- `pnpm lint` 全仓仍有大量既有错误，与本次改动无关；新增记忆模块已单独 lint。
- 本地规则提取覆盖常见中文陈述，不能替代所有口语变体；配置 extractor 后会补充，但仍需校验。
