# Windows 安装包构建：版本同步与可选依赖警告

## 现象

- `build-installer.ps1 -IncrementVersion` 先递增 `VERSION`，随后版本同步校验因 `release-notes/current.md` 仍为旧版本而停止。
- PyInstaller 会提示 CUDA/TensorRT DLL 缺失；桌面构建还可能提示 Browserslist 数据过期。

## 原因

- 发布说明标题也属于版本源，必须与 `VERSION` 一致。
- CUDA/TensorRT 是可选加速依赖，CPU/DirectML 场景不需要；Browserslist 提示不阻断构建。

## 处理

- 使用 `tools/prepare-release.ps1 -Version <版本>` 同步发布说明及其他版本元数据，再执行不带 `-IncrementVersion` 的构建。
- 对可选依赖告警保留记录；以 Tauri 构建、运行时冒烟测试和 Inno Setup 编译结果作为是否成功的判断。

## 注意

`prepare-release.ps1` 的标题正则包含 `\s*$`，可能吞掉标题后的空行；构建完成后应检查并恢复 Markdown 标题与正文之间的空行。
