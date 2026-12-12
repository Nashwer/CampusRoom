# 数据库开发入口

计划使用 PostgreSQL。此目录暂未提供可执行的建表和初始化脚本，真实结构由后端负责人实现和验证。

- migrations/ 存放按顺序执行的结构变更，建议命名为 001_initial.sql、002_具体变更.sql。
- seeds/ 存放固定节次、房间、开放规律和本地演示账号的初始化脚本。
- 在后端中统一执行这些脚本，并在本文件补齐实际初始化、升级和验证命令。

数据表范围包括 users、rooms、slot_definitions、weekly_openings、closures、closure_slots、reservations、waitlist_entries、notifications、user_sessions，字段和约束依据 [设计文档](../docs/design.md) 实现。

预约状态使用 confirmed/cancelled 持久保存，结束后由接口投影 completed。候补的有效状态与截止时间共同决定排位和配额。部分唯一索引约束有效预约及 waiting 记录，事务重试覆盖整个业务操作。

业务时区为 Asia/Shanghai。日期为 date，具体时间为 timestamptz。初始化数据不包含真实账号、真实密码、个人资料或生产数据库导出。演示管理员由初始化脚本受控创建，密码只保存哈希。
