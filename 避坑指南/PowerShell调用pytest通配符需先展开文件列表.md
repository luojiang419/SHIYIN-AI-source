# PowerShell 调用 pytest 通配符需先展开文件列表

## 问题

在 PowerShell 中直接执行 `python -m pytest tests/test_canvas_*.py -q` 时，pytest 收到的是字面量路径，报 `file or directory not found`，不会像 Bash 一样自动展开通配符。

## 解决

先由 PowerShell 获取文件列表，再使用数组传入 pytest：

```powershell
$files = Get-ChildItem tests -Filter 'test_canvas_*.py' | ForEach-Object { $_.FullName }
python -m pytest @files -q
```

本次验证结果：145 passed，4 个既有 FastAPI 弃用警告。
