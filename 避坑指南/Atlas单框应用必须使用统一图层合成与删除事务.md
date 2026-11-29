# Atlas单框应用与删除事务

表现：单框应用拒绝重叠蒙版；无候选图层的“移除”不可点击，已应用框也不能删除；查看单版本时误以为其他修改丢失。
根因：local/apply未启用layered，但layers/apply已启用；revert只移除活动补丁；旧前端先删框再保存会在保存失败时留下本地/后端不一致。
方案：单框/分组应用共用activation_layers，原图+独立alpha补丁按order合成。清除效果与删除标定分开；删除同时修改document/state，用修订+文档版本校验、异常回滚和document-change journal恢复。统一历史的_removed_slots只恢复相关框，不覆盖后来创建的其他标定；被删编号不复用。参考绑定恢复后异步补齐素材，下一次文档保存须等待完成，避免重新清空绑定。
验证：44项Python通过。atlas-layer-stack-deletion.cjs验证双层/孔洞/50%混合、刷新撤销、参考绑定、新框编号、失败保留；atlas-layer-preview.cjs最大像素差0，atlas-batch-layers.cjs通过24框4组回归。测试使用隔离目录与确定性补丁，0外部模型调用。
