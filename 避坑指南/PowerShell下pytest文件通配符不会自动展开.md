# PowerShell 下 pytest 文件通配符不会自动展开

## 现象

在 PowerShell 中执行：

```powershell
python -m pytest -q tests/test_canvas_*.py
```

pytest 会收到未经展开的字面路径，并报 `file or directory not found`。

## 处理方式

- 少量文件：直接列出具体测试文件路径。
- 全量回归：使用 `python -m pytest -q tests`。
- 如果确实要按通配符筛选，可先用 PowerShell `Get-ChildItem` 获取文件列表后再作为参数传入，但不要把它误判为测试失败。
