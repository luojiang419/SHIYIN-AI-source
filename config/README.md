# 开发配置

- [requirements.txt](requirements.txt)：主应用 Python 依赖。从项目根目录运行 `python -m pip install -r config/requirements.txt`。
- [tailwind.config.cjs](tailwind.config.cjs)：前端样式扫描配置；路径相对本配置文件，正常入口仍为 `npm run css:build`。

独立实验项目保留自己的依赖清单。npm 的 package.json/lock、pytest 自动发现配置留在项目根目录，详见[根目录布局](../文档/根目录布局.md)。
