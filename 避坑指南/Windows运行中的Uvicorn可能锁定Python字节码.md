# Windows 运行中的 Uvicorn 可能锁定 Python 字节码

## 现象

源码服务仍在运行时执行 `python -m py_compile main.py`，可能出现：

```text
[WinError 5] 拒绝访问: '__pycache__\\main.cpython-312.pyc.<临时后缀>' -> '__pycache__\\main.cpython-312.pyc'
```

## 原因

Windows 上运行中的 Python/Uvicorn 进程可能占用目标 `.pyc`，导致 `py_compile` 无法原子替换字节码文件。这不等同于 Python 源码语法错误。

## 处理

1. 先正常停止对应的 Uvicorn 源码服务。
2. 再执行 `python -m py_compile main.py`。
3. 不要为绕过锁冲突直接删除整个 `__pycache__`；先确认占用进程并正常退出。

本次在停止 `127.0.0.1:3001` 服务后重跑，编译检查通过。
