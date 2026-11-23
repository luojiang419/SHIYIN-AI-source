# SHIYING 智能体操作指南

先通过 `platform_whoami` 核对平台和权限。查询账号时可以输入账号名、显示名或 ID。遇到同名候选时确认目标账号。

## 上传素材与读取评估

1. 运行 `assets_categories`，确认分类名称或 ID。
2. 用 `assets_upload_files` 查看 `dry_run` 结果，然后上传指定本机文件或指定文件夹中的图片。分类不匹配的文件会列在跳过清单中。
3. 使用 `assessments_list(account="用户B", since="7d", sort="-overall", limit=5)` 查询近七天分数最高的评估。分数属于预评估。
4. 用 `audit_query` 核对令牌操作。它需要 `audit:read`。

## 运营管理

- 多品牌风格先用 `styles_brands_list` 查看分组，`styles_brands_create` 添加品牌，`styles_brands_update` 修改名称或简介。创建来源时向 `styles_create_from_files` 传入该品牌的 `style_brand_id`，用同一字段筛选 `styles_list`；未指定时兼容“默认品牌”。每个品牌可维护多套风格，已有模板的版本和作品引用不变。
- 案例导入时用 `viral_cases_import` 预检 CSV 和本机图片目录。确认无效行和影响后，使用预检 ID 提交。
- 使用 `jobs_wait` 查看进度。一次等待最多 120 秒，超时返回当前状态。
- 禁用账号、重置密码、驳回素材、撤下展示、覆盖 API 配置或启用评分模型时先用 `dry_run`，收到操作者确认后传入 `confirm=true`。
- 供应商密钥用 `providers_set_secret`，从指定本机文件或环境变量读取。避免将密钥填在对话或工具文本参数中。
- 返回 `missing_scope` 时核对所需权限。返回 `confirmation_required` 时确认影响范围。返回 `rate_limited` 时按批次降低调用频率。
