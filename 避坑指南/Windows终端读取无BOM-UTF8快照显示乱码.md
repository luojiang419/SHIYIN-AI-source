# Windows 终端读取无 BOM UTF-8 快照显示乱码

## 现象

`create_progress_snapshot.py` 生成的中文文件名和 Markdown 内容在部分 Windows 终端输出中显示为乱码，但文件在编辑器中可能仍然正常。

## 原因

脚本使用 UTF-8（无 BOM）写入文件。Windows 终端或 `Get-Content` 未显式指定编码时，可能按本地代码页解释 UTF-8 字节；这属于控制台解码问题，并不代表文件已损坏。

## 处理方法

读取快照时显式指定 UTF-8，并将控制台输出编码设为 UTF-8：

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Get-Content -Raw -Encoding UTF8 '.\进度快照\最新快照.md'
```

修改或重建快照前，先用上述命令复核实际内容，避免把正常文件误判为损坏文件。
