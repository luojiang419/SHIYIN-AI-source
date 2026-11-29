# Python py_compile 写入 pyc 权限拒绝

## 现象

在 Windows 工作区执行：

```powershell
python -m py_compile canvas_core\ecommerce.py main.py
```

出现：

```text
[WinError 5] 拒绝访问。: 'canvas_core\\__pycache__\\ecommerce.cpython-312.pyc....' -> 'canvas_core\\__pycache__\\ecommerce.cpython-312.pyc'
```

## 原因

`py_compile` 会尝试写入或替换 `__pycache__` 下的 `.pyc` 文件。当前环境中该 pyc 可能被进程占用、权限受限，或处于 Windows 文件锁状态，导致语法验证命令失败。

## 处理方式

优先使用不写 pyc 的测试命令：

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'; python -B -m pytest -q
```

若只想做语法检查，可用 `ast.parse` 避免写入缓存：

```powershell
@'
import ast
from pathlib import Path
for path in ['canvas_core/ecommerce.py', 'main.py', 'tests/test_ecommerce.py']:
    ast.parse(Path(path).read_text(encoding='utf-8'), filename=path)
    print(path, 'ok')
'@ | python -B -
```

## 后续注意

- 不要因为 `py_compile` 写 pyc 失败就清理或删除整个 `__pycache__`，可能有进程正在使用。
- 本项目测试验证优先加 `$env:PYTHONDONTWRITEBYTECODE='1'` 和 `python -B`。

