# PowerShell 下 Python 通配符参数需使用 compileall

## 现象

在 PowerShell 中执行：

```powershell
python -m py_compile main.py canvas_core\*.py tests\*.py
```

Python 不会像 shell 一样展开 `*.py`，而是把通配符作为字面路径传入，最终报 `Errno 22 Invalid argument`。

## 原因

`py_compile` 接收的是明确的文件路径列表；Windows PowerShell 不会为外部程序自动展开这类参数。

## 正确做法

对目录和入口文件使用 Python 自带的递归编译器：

```powershell
python -m compileall -q main.py canvas_core tests
```

检查完成后，按项目缓存清理规则删除生成的 `__pycache__`，避免把编译缓存带入源码提交。

