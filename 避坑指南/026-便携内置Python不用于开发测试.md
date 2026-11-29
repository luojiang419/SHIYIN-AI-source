# 026 - 便携内置 Python 不用于开发测试

## 现象

运行 `python/python.exe -m pytest` 报错 `No module named pytest`，容易误判为项目测试环境损坏。

## 原因

项目的 `python/python.exe` 是便携运行时，只打包应用生产依赖，为控制体积并不包含 pytest 等开发依赖。

## 约定

- 开发回归使用系统开发环境：`python -m pytest -q`。
- 便携运行时通过 `tools/smoke-portable.ps1` 和打包后浏览器冒烟验证。
- 不要为“让内置 Python 能跑测试”而把 pytest 塞进发布包。

