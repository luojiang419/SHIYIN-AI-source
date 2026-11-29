# Python 进程 runner 需统一命令签名

## 问题现象

可灵 CLI 单元测试使用自定义 runner 时通过，但真实 `/api/kling-cli/capabilities` 返回 500：

```text
TypeError: bufsize must be an integer
```

## 根因

业务 runner 的约定是：

```python
runner(executable, arguments, **kwargs)
```

而 Python 原生 `subprocess.run` 的第一个位置参数已经是完整命令数组。直接把 `subprocess.run` 当默认 runner 后再传两个位置参数，第二个数组会被转交给 `Popen` 的 `bufsize`，因此报类型错误。自定义测试替身接受两个位置参数，反而掩盖了真实问题。

## 正确做法

增加显式适配器，把业务签名合并成一个命令数组：

```python
def default_kling_process_runner(executable, arguments, **kwargs):
    return subprocess.run([executable, *arguments], **kwargs)
```

测试必须断言最终传给 `subprocess.run` 的完整数组，而不只测试自定义 runner。

## 后续规避

- 所有可注入进程 runner 都要写明签名。
- 默认实现和测试替身必须走同一参数形态。
- 至少保留一项使用默认 runner 并 mock 最底层 `subprocess.run` 的测试。

