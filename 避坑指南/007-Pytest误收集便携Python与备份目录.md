# Pytest 误收集便携 Python 与备份目录

## 现象

在项目根目录直接运行 `python -m pytest -q` 时，pytest 会递归进入 `python/Lib/site-packages` 和 `backup`，导致第三方包测试缺少测试依赖、同名 `tests` 模块冲突，以及 `import file mismatch`。

## 原因

项目同时保存了便携 Python 运行时和历史源码备份；没有限定测试发现目录时，它们都会被 pytest 当作项目测试收集。

## 解决

根目录增加 `pytest.ini`：

```ini
[pytest]
testpaths = tests
norecursedirs = .build backup data dist node_modules python
```

以后仍使用 `python -m pytest -q`，但只会收集根目录 `tests/` 中的真实项目测试。

## 相关注意

- 不要通过删除便携 Python 或历史备份来解决测试收集问题。
- 构建命令需要足够长的执行窗口；首次短超时终止并不等于编译失败，应重新完整执行并以最终退出码为准。
