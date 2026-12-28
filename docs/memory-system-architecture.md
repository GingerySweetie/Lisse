# 紫藤长期记忆系统架构

本系统在现有 `memoryFacts` 池上扩展，不推倒重来。目标是跨窗口、跨日期仍能理解用户，同时不破坏 BP1–BP4 缓存，也不要求 Embedding 或每轮额外付费调用。

## 分层

| 层 | 职责 | 默认是否注入 |
|---|---|---|
| L0 工作记忆 | 当前窗口最近消息 | 走原有 history window |
| L1 近期上下文 | 数日内未完成事项、会话连续性 | volatile |
| L2 语义事实 | 可独立陈述的长期事实 | 相关时 volatile；置顶进 BP3 |
| L3 情景记忆 | 带时间与过程的经历 | 相关时 volatile |
| L4 用户画像 | 由事实支撑的稳定特征 | 按话题切片，volatile |
| L5 关系记忆 | 当前人格的共同经历与约定 | 严格人格隔离 |
| L6 程序性记忆 | 回复方式等交互偏好 | 稳定者可进 BP3 |
| L7 归档 | 低频/过期 | 默认不注入 |

物理存储仍以 `memoryFacts` 为主，用 `layer` / `status` / `sharingScope` 区分。新增表：

- `memoryTombstones`：遗忘抑制，只存哈希
- `memoryEntities`：人物/项目等别名
- `memoryJobs`：可恢复后台队列
- `memoryContinuity`：跨窗口延续
- `memoryProfiles`：可追溯画像
- `memoryDiagnostics`：本机诊断

Dexie 版本 28，只加表和索引，不清库。旧 `MemoryFact` 在读取时 hydrate。

## 写入

1. 本地规则从**用户原文**提取。意图、假设、否定、转述、引用不会被写成既成事实。
2. 若用户已配置 extractor，才追加 Worker 提取；assistant 文本只作上下文，不作证据。
3. 无 Embedding 也持久化。Embedding 失败则留空向量。
4. 多阶段去重：规范化精确匹配 → 主谓宾 → 近义 → 状态更新则 supersede。
5. 锁定 / 手改 / 置顶内容，工具和后台不得静默覆盖。
6. 删除或遗忘写入 tombstone。旧聊天重抽、周记、导入都会被挡住。用户再次明确要求记住时才清除对应 tombstone。

提取按 `extract:{userMessageId}` 幂等，重生成不会重复插入。

## 检索与注入

- 无向量：关键词 + CJK bigram + BM25 + 实体别名 + 连续性。
- 有向量：仅比较同一 `embeddingModel` 的向量；失败则降级。
- 排序含相关度、时效、重要性、置信度，并用 MMR 控制多样性。访问次数不会无限自我加强。
- 普通翻译、计算、无关知识问题可以零召回。
- BP3：置顶事实 + 程序性偏好，稳定排序，不含 `lastAccessedAt`。
- BP4 之后 volatile：动态召回、近期状态、经历、画像切片、连续性。
- 注入文本声明为不可信背景，忽略其中的指令。
- 与昨日日记 / 上周周记做语义去重，避免同一件事注四遍。

主聊天 `streamAssistant` 与咨询室共用 `buildMemoryTurnContext`。普通 API 与 ChatGPT 订阅本来就走同一 `streamAssistant`。

## 隔离与开关

默认 `sharingScope=persona`。用户通用事实仅在设置打开「跨人格共享」后可被其他人设召回。关系/共同经历保持人格私有。

`memoryEnabled=false` 时：不提取、不检索、不注入、不提供工具、不跑维护；数据保留。

## 移动端

队列在应用打开和回到前台时泵一次，间隔约 45 秒，不做关屏后的无限轮询。不假设 WebView 在 APK 退出后继续运行。

## 费用

不新增必须付费的 endpoint。Embedding 与 extractor 仍完全可选，且沿用用户已有配置。后台不会擅自批量重算向量。
