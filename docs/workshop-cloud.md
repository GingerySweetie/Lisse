# 手机派活，云端接力

仅供个人仓库所有者使用。先合入工作流，再配置。手机登记任务后可以离开，进度和结果在 GitHub Issue 评论中。手机上没提交的暂存、聊天记录不会自动上传。

## 首次配置

1. 在 GitHub 开启 Issues 和 Actions。为 Cursor Cloud 和 Codex Code Review 授权当前仓库。确保能在 PR 评论中用 @codex review 请求审查。这里用显式请求，如果同一仓库也开启每次推送自动审查，可能重复消耗额度。
2. 在仓库 Settings → Environments 创建 workshop-cloud，限制部署分支仅为受信任的默认分支 main。使用环境 Secrets，不把密钥写入代码、Issue 或 PR。若套餐不支持受限制的 Environment，请先勿启用。
3. 添加 WORKSHOP_CURSOR_KEY，使用有 Run agents 权限的 Grok Build / Cursor 云端密钥。普通 xAI 模型 Key 不适用。可在环境 Variables 用 WORKSHOP_CURSOR_MODEL 指定云端可用的模型 ID。未指定时由服务选择，可能额外计费。
4. 添加 WORKSHOP_REVIEW_TOKEN，使用你本人 GitHub 的细粒度 PAT，仅限此仓库、Pull requests 读写。它用于以你的身份在 PR 中请求 Codex 审查。无需提交代码或工作流写权限。手机里已有的 GitHub Token 另需 Contents 读取、Issues 读写。不要向任何人发送密钥。
5. 检查 Cursor、Codex 和 Actions 的额度与消费上限。按需开启 GitHub 手机应用中参与讨论的通知。建议先做一个小任务，确认接单、PR、审查和计费，再交付大任务。

## 使用

在工房点「云端协作」，写下需求后发送。也可以由仓库所有者在 GitHub 新建标题以 [CoCu] 加空格开头的 Issue，正文写任务。公开仓库里的任务也公开。仅新建触发，后续编辑和评论不会重派。关闭 Issue 会在下次检查时停止后续派活，已发出的执行需在相应平台单独停止。

Actions 最长接力 3 小时，等待也消耗运行分钟。每次只采纳绑定本轮 PR 提交的 Codex 机器人审查。行内意见交回原 Agent，最多返工 3 次。未发现行内意见不代表测试通过，仍需查看审查正文、CI 和变更后手动合并。审查超时、分支变化或缺少权限会留言。遇到超时先核对远端执行记录，不要重复创建任务。手机列表显示最近 50 条由所有者创建的 Issues 和 PR 中的接力任务。
