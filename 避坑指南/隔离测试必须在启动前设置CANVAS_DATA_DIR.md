# 隔离测试必须在启动前设置 CANVAS_DATA_DIR

## 现象

使用下面这种命令启动测试服务时：

```powershell
python main.py --data-dir <临时目录>
```

运行状态文件会写入临时目录，但画布数据库仍可能来自默认数据目录。典型信号是：全新的临时目录只有 `run` 子目录，打开画布列表却能看到原账户数据。

## 原因

`main.py` 当前先导入 `canvas_core.paths.APP_PATHS`，再导入会解析命令行参数的 `canvas_core.runtime.RUNTIME_OPTIONS`。因此 `APP_PATHS` 构造时还没有收到 `--data-dir` 写入的环境变量，数据库路径已经固定。

## 正确做法

隔离页面测试时，必须在 Python 进程启动前设置环境变量：

```powershell
$env:CANVAS_DATA_DIR = '<独立临时目录>'
$env:CANVAS_HOST = '127.0.0.1'
$env:CANVAS_PORT = '<测试端口>'
$env:CANVAS_DESKTOP_TOKEN = '<一次性测试令牌>'
python main.py
```

启动后先确认临时目录中已生成 `database`、`config` 等目录，并确认画布列表为空，再创建测试数据。测试结束后关闭浏览器页签和服务，并删除这次独立临时目录。

## 本次处理

发现第一轮服务仍读取默认数据后立即停止，只做了只读页面检查，没有创建、修改或删除默认账户数据。随后改用启动前环境变量，在独立临时目录完成交互验证，并清理全部测试目录。
