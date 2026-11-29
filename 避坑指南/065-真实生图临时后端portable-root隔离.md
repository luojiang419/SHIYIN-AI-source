# 065-真实生图临时后端 portable-root 隔离

## 问题

本轮为复用 `dist\SHIYIN-AI-1.0.69-windows-x64` 里的最近电商任务做真实 shiying 生图验证，启动临时后端时一开始使用：

```text
--data-dir .build\browser-validation-waist-real-...\data
--app-root G:\data\app\SHIYIN-AI
--portable-root G:\data\app\SHIYIN-AI
```

后端启动导入 `main.py` 时会先运行存储迁移器。因为 `portable-root` 指到了项目根，迁移器把项目根里的旧 `output` 等目录也当成旧便携数据源扫描迁移，并在临时 data manifest 写入阶段触发 Windows `PermissionError: [WinError 5] 拒绝访问`。

## 正确做法

真实生成或浏览器验证需要临时数据目录时：

```text
--data-dir .build\browser-validation-xxx\data
--app-root G:\data\app\SHIYIN-AI
--portable-root .build\browser-validation-xxx
```

只把必要的输入素材复制到临时 data，例如：

```text
.build\browser-validation-xxx\data\media\input
```

这样迁移器只会看到本次测试隔离目录，不会扫描项目根的旧输出、dist、backup 或其他大型目录。

## 后续避坑

- 临时后端的 `app-root` 可以指向源码根，用来加载当前源码和静态资源。
- 临时后端的 `portable-root` 必须指向临时 stage 根，不要指向项目根。
- 临时验证目录命名优先使用现有清理脚本已覆盖的前缀，例如 `browser-validation-*`。
- shiying 等真实密钥只通过子进程环境变量传入，不打印到日志或终端输出。

## 2026-10-20 打光正式后端验收补充

`CANVAS_DATA_DIR` 单独设置不足以隔离旧数据迁移。通过 `python -m uvicorn main:app` 启动时，也必须同时设置隔离的 `CANVAS_PORTABLE_ROOT`。专用新测试目录不需要迁移旧数据时，可以预置自身 `manifest.json` 的 `schema_version=1`、`migration.status=complete`，避免迁移器扫描源码app-root的旧工作流；不可修改真实用户manifest跳过升级。

此次遗漏造成迁移器碰到使用中的演示日志后退出，自动回滚30条已移动文件。恢复时根据失败manifest逐条确认 `source.is_file()` 且 `destination` 不存在，审计完成后才继续，不能只凭“自动回滚”假定恢复成功。修正后的 `tools/relight-lab/verify_production.py` 已通过正式深度、上传、画布存储、浏览器操作和重启验证。
