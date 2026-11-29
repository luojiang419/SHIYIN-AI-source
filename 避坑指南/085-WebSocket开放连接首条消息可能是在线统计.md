# WebSocket 开放连接首条消息可能是在线统计

## 现象

WebSocket 已成功建立且无需令牌，但冒烟测试如果断言第一条消息必须是 `connection.ready`，会错误失败；实际第一条可能是 `stats`。

## 原因

`ConnectionManager.connect()` 在登记连接后会立即调用 `broadcast_count()`。因此服务端随后发送的 `connection.ready` 可能排在在线人数广播之后。

## 处理

- 连接测试在前两条合法消息中查找 `connection.ready`，不绑定单一消息顺序。
- 心跳仍单独发送 `ping` 并断言收到 `pong`，避免把消息顺序容错误当成连接成功。
- 新增实时消息时，不要假设连接建立后的业务消息具有固定首条顺序，除非协议明确序列化发送。
