# 发布工作流版本源必须读取源码 VERSION

## 问题

桌面端更新器查询 GitHub Release，而源码和本地构建读取根目录 `VERSION`。如果 Release 工作流再根据线上 latest release 自动递增，就会产生源码 `1.0.207`、Release `v1.0.208`、本地安装包 `1.0.207` 的异常组合。

## 解决方案

- 把根目录 `VERSION` 作为唯一版本源。
- 工作流只读取、校验并发布 `v$sourceVersion`。
- 发现同名 Release tag 时直接失败，要求先递增 `VERSION`。
- 用契约测试断言工作流包含源码读取逻辑，并断言不存在 `--latest` 自动递增逻辑。

## 后续检查

每次发布前确认以下值相同：

1. `Get-Content VERSION`
2. `main.py` 的 `APP_VERSION`
3. `package.json` 与 `src-tauri/tauri.conf.json`
4. 安装包文件名及 FileVersion/ProductVersion
5. GitHub Release tag

不要只依据 GitHub latest release 判断源码版本；线上 Release 可能仍在等待 Actions 发布。
