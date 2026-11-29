# Tailwind 构建依赖安装与 npm 代理避坑

## 现象

为项目补充 Tailwind 构建依赖时，`npm install` 长时间超时；切换本机 `127.0.0.1:7890` 代理后仍可能受到旧 npm 配置影响。npm 11 在连续网络失败后还可能输出：

```text
Exit handler never called!
```

尝试在 npm 项目中临时使用 pnpm，可能把已有的 `@tauri-apps/cli` 移入 `node_modules/.ignored`，导致后续桌面构建找不到 Tauri CLI。

## 根因

- npm 用户配置残留了不可用的局域网代理 `192.168.0.211:7890`。
- registry 指向镜像站，代理、镜像和本地缓存状态不一致。
- npm 与 pnpm 对同一 `node_modules` 的布局和所有权处理不同，混用会移动现有依赖。
- `--offline` 只能使用 npm 自身缓存；手工存在于 `node_modules` 的包不等于已进入 npm 缓存。

## 推荐处理顺序

1. 先检查 npm 实际配置：

   ```powershell
   npm config get proxy
   npm config get https-proxy
   npm config get registry
   ```

2. 确认本机代理可用后，在当前命令显式指定代理和官方 registry，避免被旧全局配置干扰。
3. 保持包管理器一致：存在 `package-lock.json` 的项目优先使用 `npm ci` 或 `npm install`，不要直接切换 pnpm。
4. 网络暂时不可用但元数据已缓存时，可先执行：

   ```powershell
   npm install --package-lock-only --offline --registry=https://registry.npmjs.org
   ```

   这只用于固化锁文件，不能替代完整依赖安装。
5. 新环境恢复依赖时，应在有效代理下执行 `npm ci`；手工下载并解包 tarball 只作为受控应急手段，不作为标准流程。
6. 如果曾误用 pnpm，先检查 `node_modules/.ignored`，确认 Tauri CLI 等已有依赖是否被移动，再恢复原路径并验证：

   ```powershell
   node node_modules/@tauri-apps/cli/tauri.js --version
   ```

## 本次处理结果

- `package-lock.json` 已锁定 `tailwindcss@3.4.17`。
- Tailwind 依赖完整性按 lockfile 的 SHA-512 校验。
- Tauri CLI 已恢复。
- `npm run css:build` 可重复执行，连续两次生成相同哈希。
- 临时 tarball 下载目录会在本轮交付结束后删除。
