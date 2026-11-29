# Windows PowerShell 更新脚本在执行前退出

表现：独立更新器报告退出码 1，文件未替换，catch 中的错误日志也不存在。

根因：生成的脚本把 `$_ | Out-String` 直接放进 .NET 方法参数，PowerShell 在解析整个脚本时即报错，无法进入 try/catch。

解决：方法参数使用 `($_ | Out-String)`；Windows PowerShell 5.1 读取含中文路径的脚本时使用 UTF-8 BOM。Rust canonicalize 产生的本地 `\\?\` 路径和 `\\?\UNC\` 路径先转为普通路径，再传给 PowerShell 文件命令。

验证：`tools/video-depth-lab/src-tauri/src/updater.rs` 的 `update_script_executes_and_reports_copy_failure` 直接调用 Windows PowerShell 执行生产脚本生成器的输出。测试覆盖中文、空格、单引号、canonicalize 路径，验证复制及版本登记成功；独占锁定目标文件后验证退出码 1、错误日志、待更新记录保留且版本不前进。
