# 066-内置Python隔离模式测试导入

## 问题

项目内置解释器 `python\\python.exe` 使用隔离路径，只包含其自身标准库与 site-packages。直接执行：

```powershell
.\\python\\python.exe -m unittest discover -s tests -p test_ecommerce.py
```

会因找不到项目根目录中的 `canvas_core` 而失败；设置 `PYTHONPATH` 也不会生效。该解释器也未安装 `pytest`。

## 解决方式

在启动 unittest 前显式把项目根目录插入 `sys.path`：

```powershell
.\\python\\python.exe -c "import sys, unittest; sys.path.insert(0, r'G:\\data\\app\\SHIYIN-AI'); suite = unittest.defaultTestLoader.discover(r'tests', pattern='test_ecommerce.py'); result = unittest.TextTestRunner(verbosity=2).run(suite); raise SystemExit(not result.wasSuccessful())"
```

## 后续注意

- 不要使用 `tests.test_ecommerce` 模块名：`tests` 目录当前不是 Python 包。
- 使用内置 Python 跑测试时，应始终显式插入项目根目录，或在后续工程配置中提供统一测试启动脚本。
