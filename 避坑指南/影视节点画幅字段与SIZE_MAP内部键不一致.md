# 影视节点画幅字段与 SIZE_MAP 内部键不一致

## 现象

影视分镜合成节点界面保存的是 `16:9`，选择 2K 后请求却变成 `2048x2048`，预览尺寸徽标也表现为方形。

## 原因

画布底层 `SIZE_MAP` 使用 `wide`、`story`、`landscape43`、`portrait43` 等内部键，而影视节点直接把用户可读的 `16:9`、`9:16`、`4:3`、`3:4` 传入 `apiImageSize`；未知键会按既有兼容逻辑回退到 `square`。

## 修复与后续规则

在普通画布和智能画布的 `apiImageSize` 边界统一做别名转换：

- `16:9 → wide`
- `9:16 → story`
- `4:3 → landscape43`
- `3:4 → portrait43`
- `1:1 → square`

后续新增节点时，界面字段可以使用可读画幅，但进入尺寸计算函数前必须经过同一层别名归一化；不要只修改下拉框默认值。

## 验证

`python -m pytest -q` 通过；`npm run desktop:host-build` 成功构建 1.0.249。
