# PowerShell 发布上传 URI 变量边界

## 现象

发布脚本在创建 Draft Release 后，上传 ZIP 资产时失败：`Invalid URI: The hostname could not be parsed.`。

## 原因

PowerShell 在双引号字符串中会把 `$uploadBase?name` 解析为变量名的一部分，而不是“变量 + 查询参数”。变量未定义时，实际传给 API 的 URI 会丢失上传域名。

## 正确写法

在变量名后紧跟 `?`、`.`、`:` 等字符时，使用花括号明确变量边界：

```powershell
"${uploadBase}?name=$([Uri]::EscapeDataString($assetName))"
```

不要写成：

```powershell
"$uploadBase?name=$([Uri]::EscapeDataString($assetName))"
```

## 防回归

在 `tests/test_desktop_updater_contract.py` 中断言两个上传 URI 均使用 `${uploadBase}` 形式。发布失败后若已留下同版本 manifest，须先确认该版本没有 Release 和 tag，再仅删除该失效 manifest 后重试。
