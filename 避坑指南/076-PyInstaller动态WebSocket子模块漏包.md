# PyInstaller 动态 WebSocket 子模块漏包

## 现象

便携版启动后端时弹出 `No module named 'websockets.exceptions'`。源码环境可运行，但更新后的 PyInstaller 包启动失败。

## 原因

Uvicorn 在 WebSocket 协议实现中动态选择并导入 `websockets` 子模块。仅收集 `uvicorn` 会让 PyInstaller 保留部分 `websockets` 二进制和元数据，却可能漏掉 `websockets.exceptions` 等 Python 模块。

## 修复

1. 在 `requirements.txt` 直接声明 `websockets`，避免依赖本机的偶然传递安装。
2. 在 `canvas-backend.spec` 中加入 `collect_submodules("websockets")`。
3. 用 `tools/smoke-portable.ps1` 启动实际打包后的 sidecar，确认健康接口可访问后再发布。

## 防回归

`tests/test_desktop_updater_contract.py` 断言依赖声明和 PyInstaller 收集规则同时存在。静态测试通过不等于可启动，发布前仍必须运行便携包启动烟测。
