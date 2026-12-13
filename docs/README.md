# 项目文档

| 文件 | 用途 |
| --- | --- |
| [design.md](design.md) | 页面范围、完整业务规则、模块边界、数据模型、事务及同步约定 |
| [integration.md](integration.md) | 接口交接和真实服务联调清单 |
| [references.md](references.md) | 原方案引用的产品资料与官方技术文档 |
| [../openapi.yaml](../openapi.yaml) | 接口字段、权限、错误码和示例的统一定义 |

本地集成候选已包含真实Express后端和PostgreSQL初始化脚本，页面构建由Express同源托管。验证入口及原始记录见后端README，前端异常恢复观察见[前端联调建议](前端联调建议.md)。接口变更时同时更新OpenAPI、调用方及相关说明。
