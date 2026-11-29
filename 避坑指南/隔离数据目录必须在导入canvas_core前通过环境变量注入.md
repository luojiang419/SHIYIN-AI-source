# 隔离数据目录必须在导入 canvas_core 前通过环境变量注入

## 现象

直接执行 `python main.py --data-dir <临时目录>` 时，运行状态文件进入了临时目录，但账号、项目和画布仍然读取正式数据目录。

## 原因

导入 `canvas_core.runtime` 前，Python 会先执行 `canvas_core/__init__.py`；该文件会导入并初始化 `APP_PATHS`、数据库和账号存储。此时命令行参数尚未由 `bootstrap_runtime()` 写入环境变量，因此存储根目录已经固定为默认目录。

## 正确做法

启动隔离测试服务前，先在同一个进程环境中设置 `CANVAS_DATA_DIR` 和 `CANVAS_DESKTOP_TOKEN`，再执行 `python main.py`。不能只依赖 `--data-dir` 参数隔离启动阶段已经初始化的存储模块。

## 验证

隔离目录中应出现账号、数据库、项目等完整目录结构；登录后的画布列表应为空。测试完成后先停止服务，再校验绝对路径并清理该临时目录。
