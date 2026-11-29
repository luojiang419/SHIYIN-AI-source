# SQLite 上下文管理器不会自动关闭连接

## 现象

Windows 测试使用 `with sqlite3.connect(path) as connection:` 创建临时数据库后，退出代码块仍可能在删除临时目录时报 `WinError 32`，提示 `accounts.db` 正被其他进程使用。

## 原因

标准 `sqlite3.Connection` 的上下文管理器负责提交或回滚事务，但退出时不会自动关闭连接。Windows 对打开中的数据库文件执行删除会失败。

## 正确做法

在普通 SQLite 连接使用完毕后显式执行 `connection.close()`，并放在 `finally` 中。项目运行时的 `ClosingAccountConnection` 已重写退出行为，可在上下文结束时自动关闭；不要把两者的行为混为一谈。

## 本次验证

旧账户数据库迁移测试改为显式提交并关闭连接后，临时目录能正常清理，相关 13 项测试全部通过。
