# 055-便携Python不包含pytest

## 问题
执行构建交付验证时，使用项目内置便携运行时运行测试：

```powershell
python\python.exe -m pytest tests\test_works.py tests\test_ecommerce.py
```

会失败：

```text
G:\data\app\SHIYIN-AI\python\python.exe: No module named pytest
```

## 原因
`python\python.exe` 是给便携安装包运行后端 sidecar 用的精简运行时，不是完整开发环境，默认不包含 `pytest`。

## 正确做法
构建验证测试使用开发环境 Python：

```powershell
python -m pytest tests\test_works.py tests\test_ecommerce.py
```

便携包运行验证继续使用：

```powershell
powershell -ExecutionPolicy Bypass -File tools\smoke-portable.ps1 -Stage dist\SHIYIN-AI-版本号-windows-x64 -Port 端口号
```

## 本次处理
- 改用系统开发 Python 执行测试，结果 `87 passed`。
- 便携包冒烟测试通过，说明运行时不包含 `pytest` 不影响安装包运行。
