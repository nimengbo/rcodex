# Gateway 升级说明

Gateway `2.2.13` 配合 Android / iOS `2.2.12`（兼容 `2.0.0+`）使用。本次为 Gateway 稳定性与存储升级版本，包含协作群消息按客户端编号幂等去重与回执重放、协作群长轮动作与重启续跑修复、用量账本/会话/Token 快照/调度通知 SQLite WAL 增量存储迁移、历史连续活跃统计，以及生成图片隔离与送模帧压缩优化。升级前建议先备份配置和数据目录，等待已有任务完成。

```bash
npm install -g @rcodex-lab/gateway@2.2.13
rcodex-gateway start
```

升级到 `2.2.13` 后：

- 运行 `rcodex-gateway --version` 核对版本号为 `2.2.13`。
- 检查服务启动后健康检查和客户端连接正常；SQLite 增量存储与协作群消息幂等机制自动生效并兼容旧版客户端。
- 若从较早版本升级，先用现有配置目录启动并核对任务列表、协作群记录、用量统计和插件状态。

[版本说明](https://dl.rcodex.org/rcodex/releases/2.2.13.html) · [Android APK](https://dl.rcodex.org/rcodex/rCodex-latest.apk) · [iOS IPA](https://dl.rcodex.org/rcodex/rCodex-latest.ipa)
