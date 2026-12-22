# 京东本地比价助手（Loon 插件）

纯本地运行的 Loon 京东比价插件：逛京东商品页时自动记录价格、对比涨跌，点击通知可直接跳转查看全网历史价格曲线。无需抓慢慢买 Cookie，不上传任何数据。

## 插件安装链接

复制下面链接到 Loon → `配置` → `插件` → 右上角 `+` 添加，并打开插件开关：

```text
https://raw.githubusercontent.com/Daniel-sj/loon-jd-price/main/jd_price.plugin
```

## 首次使用必开设置

1. **Loon → 配置 → MITM**：开启 MITM 开关，生成并安装 CA 证书。
2. **iPhone 设置 → 通用 → 关于本机 → 证书信任设置**：打开 **Loon** 证书完全信任。
3. **iPhone 设置 → 通知 → Loon**：允许通知。
4. 打开 Loon 首页代理开关，进京东随便点开一个商品页测试。

## 参数说明（可选）

在 `jd_price.plugin` 的 `argument` 中可调整：

- `notifyOnFirst`：首次看到该商品是否弹窗（默认 `true`）
- `notifyUnchanged`：价格没变是否弹窗（默认 `true`，不想打扰可改 `false`）
- `minDiff`：触发涨跌提示的最小差价（默认 `0.01`）
- `debounceSeconds`：防重复弹窗间隔秒数（默认 `10`）
- `maxRecords`：本地最多保留的商品数量（默认 `200`）
