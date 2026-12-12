# 参考资料

以下链接沿用原设计资料，用于理解产品模式与技术实现。业务范围以本仓库 README、设计文档和 OpenAPI 为准。

| 来源 | 用途 |
| --- | --- |
| [LibreBooking 管理文档](https://librebooking.readthedocs.io/en/latest/ADMINISTRATION.html) | 开放规律、临时封闭与配额的产品模式 |
| [LibreBooking 候补通知源码](https://github.com/LibreBooking/librebooking/blob/main/Jobs/sendwaitlist.php) | 区分空位通知与本项目的自动递补语义 |
| [MRBS 官方介绍](https://meeting-room-booking-system.github.io/) | 房间日程与固定节次模式 |
| [Skedda 固定预约规则](https://support.skedda.com/en/articles/112700-booking-conditions) | 固定时间块及规则管理 |
| [PostgreSQL 部分索引](https://www.postgresql.org/docs/16/indexes-partial.html) | 指定状态下的唯一性约束 |
| [PostgreSQL 事务隔离](https://www.postgresql.org/docs/16/transaction-iso.html) | 并发业务的可串行化执行 |
| [PostgreSQL 序列化失败处理](https://www.postgresql.org/docs/16/mvcc-serialization-failure-handling.html) | 完整事务重试及错误分类 |
| [Express 会话说明](https://expressjs.com/en/resources/middleware/session/) | Cookie 与服务端会话生命周期 |
| [connect-pg-simple](https://github.com/voxpelli/node-connect-pg-simple) | PostgreSQL 会话存储 |
| [OWASP CSRF 指南](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) | 写请求来源及 CSRF 令牌防护 |
| [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) | Argon2id 密码哈希 |
| [Prism](https://github.com/stoplightio/prism) | 根据接口契约提供前端开发示例 |
