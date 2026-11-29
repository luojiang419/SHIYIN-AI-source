# 041-Windows socket资源耗尽会阻断asyncio测试和烟测

## 问题现象

运行电商完整测试或启动隔离浏览器烟测服务时，代码本身未进入业务断言就失败：

```text
OSError: [WinError 10055] 由于系统缓冲区空间不足或队列已满，不能执行套接字上的操作。
```

失败位置集中在 Python 创建 `asyncio` 事件循环或 uvicorn 启动阶段：

```text
asyncio.run(...)
socket.socketpair()
uvicorn server.run()
```

## 本轮触发场景

- `python -m pytest tests\test_ecommerce.py -q`
- `powershell -ExecutionPolicy Bypass -File tools\browser-smoke-server.ps1 -Port 3139`

两者都在 `socket.socketpair()` 处失败。切换到 `WindowsSelectorEventLoopPolicy` 后仍然失败，说明不是 Proactor 单点问题，而是当前 Windows socket/缓冲区资源状态问题。

## 判断方法

如果纯前端契约或非异步业务测试可以通过，但所有 `asyncio.run` 用例和 uvicorn 启动都在创建事件循环前失败，优先判断为系统资源问题，不要先怀疑本轮前端 CSS/JS。

本轮可通过的检查：

```powershell
node --check static\js\ecommerce.js
python -m pytest tests\test_ecommerce.py::EcommerceFrontendContractTests -q
python -m pytest tests\test_ecommerce.py::EcommerceContractTests -q
```

## 处理建议

1. 先不要反复重跑完整测试，避免继续消耗 socket 资源。
2. 检查是否有大量长期运行的 Chrome / Edge WebView / Node / Python 进程。
3. 关闭不需要的浏览器调试进程、旧烟测服务、长期空闲的本地服务后再重跑。
4. 如果仍失败，重启 Windows 网络栈或重启系统通常比改测试代码更有效。
5. 验证 UI 改动时，先跑不依赖 socket 的静态契约测试；待系统资源恢复后再跑浏览器烟测。

## 本轮处理结果

未擅自终止用户正在运行的浏览器、WebView 或桌面主进程。已记录阻塞原因，并用可运行的检查覆盖本次一键换衣参考图 UI 改造。
