# SQLite 上下文不会自动关闭连接

## 现象

Windows 下单元测试的业务断言已通过，但 `TemporaryDirectory` 清理 `canvas.db` 时出现 `WinError 32`，提示数据库文件仍被另一进程使用。

## 原因

`sqlite3.Connection` 的上下文管理器只负责提交或回滚事务，退出 `with connection:` 时不会调用 `close()`。项目大量使用 `with self.connect() as connection`，因此短生命周期数据库文件会留下句柄。

## 解决

通过 `factory=ClosingSqliteConnection` 创建连接，并在子类 `__exit__` 的 `finally` 中关闭连接。现有调用点不需要逐个修改，事务异常语义也保持不变。

## 后续规避

- 不要假设数据库连接退出 `with` 后已关闭。
- Windows 临时数据库测试必须包含目录成功清理的验证。
- 新增连接封装时同时验证提交、回滚和文件句柄释放。
