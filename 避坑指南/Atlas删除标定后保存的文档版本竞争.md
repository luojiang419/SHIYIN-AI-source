# Atlas 删除标定后保存的文档版本竞争

表现：删除其他标定后立即切回已有编辑器保存，保存失败或一直停留旧反馈；接口报“模板已被其他操作更新，请重新载入”。较早任务243中已有同样回归，旧脚本也复现。

根因：deleteSlot先保存再单独提交删除，普通save并行经过自己的saveChain。删除与保存可同时使用同一个doc.version，后完成的一方被409拒绝；另外结构刷新按“换文档”关闭编辑器并清空selectedKey，异步保存反馈也可能被丢掉。保存调用时过早冻结整份slots，还可能在排队后带上旧结构。

修复：删除的正式接口调用进入同一条saveChain；save真正执行时才读取当前slots/version。acceptLocalDocument发送带preserveEditor的同文档结构刷新事件，仍存在的选区保留编辑器、草稿和保存反馈；切换文档或被删选区仍正常关闭。保持后端乐观锁和可撤销删除，不直接忽略409。

验证：2026-10-17 `node tests/atlas-save-modifications.cjs`真实页面HTTP通过8框保存、失败重试、删除后立即保存、7层6+1分组、参数/参考持久化和600宽度；保存阶段无蒙版/生图调用。workspace/editor/delete-pan/focus回归也通过。代码`e8ad50fe`，证据`.codex-artifacts/atlas-immersive-layers-20261017/`。初始问题诊断日志保留在debug-save.cjs输出过程，最终源码不含调试接口。
