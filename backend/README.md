# 后端运行与验收

乙负责Express API、认证授权及数据库事务。当前实现根目录OpenAPI的26个操作，HTTP入口、业务处理和数据访问分别维护在src/app.js、业务模块及repository模块中。

## 环境与初始化

使用Node.js24、PostgreSQL16。Windows本机准备脚本将依赖和数据库运行文件放在D:\web06-runtime。以下命令从本目录执行。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/prepare-runtime.ps1
npm run check
```

脚本核对PostgreSQL发布包SHA256，生成独立角色及随机密钥，然后创建开发库web06与测试库web06_test。配置写入本目录.env、.env.test，本机密钥保存在运行目录local-config.json。已有运行目录可重复使用。

已有PostgreSQL环境时，先由该实例管理员创建拥有目标数据库的初始化角色和普通应用角色，按.env.example填写连接，再执行：

```powershell
npm ci --cache D:/web06-runtime/npm-cache
npm run db:init
npm run check
```

初始化入口为scripts/init-db.js，读取唯一一套../database/schema.sql与seed.sql。重复执行保留业务数据，应用角色只读取固定节次。测试配置参照.env.test.example。

## 启动

先在../frontend安装依赖并执行npm run build，随后回到本目录执行npm start。访问http://127.0.0.1:3000/使用完整网页，API位于同源/api。前端开发也可单独运行Vite，默认端口5173。来源配置包含浏览器实际使用的协议、主机和端口。

管理员先在网页注册普通账号，再执行：

```powershell
node --env-file=.env scripts/set-admin.js 已注册的username
```

刷新页面后取得当前角色。密码使用Argon2id，会话使用PostgreSQL存储。已有会话的身份查询保持只读，登录轮换会话，退出销毁原会话。写操作检查CSRF令牌及来源，并检查数据归属。

## 并发与持久化

业务写入使用同一连接上的SERIALIZABLE事务。40001和40P01触发完整重试，最多三次，分别等待20ms和50ms。部分唯一索引约束房间及用户的同节次有效预约。

候补入队在建立事务快照前，按统一顺序取得当前用户及目标队列的PostgreSQL咨询锁。每次锁等待上限1秒，超时返回503 TRANSACTION_RETRY_EXHAUSTED和Retry-After: 1。取得锁后再次检查资格，提交、回滚及重试均释放锁。清理连接失败时销毁该连接。其他业务写入继续依靠可串行化事务和数据库约束协调。

取消、逐序递补、结束同用户其他候补及结果通知一起提交。读取按时间投影完成和过期状态，日程与个人状态返回ETag。

## 验收与记录

```powershell
npm test
npm run test:browser
npm run test:browser:admin
npm run test:browser:integrated
node scripts/summarize-evidence.js 第一层
node scripts/summarize-evidence.js 第二层
node scripts/summarize-evidence.js 第三层
```

API测试限于独立web06_test数据库，其中的夹具会重置业务数据。浏览器测试使用本机Edge，临时文件放在D盘。完整页面脚本还需要前端开发依赖和构建产物，它由Express托管页面，使用真实API和PostgreSQL，覆盖注册、双账号递补及管理预览变更。

原始JSON及TAP保存在evidence/。记录省略密码、Cookie和安全令牌，并保留源码哈希。每层汇总记录对应原始文件名。交付说明见[evidence/交付验收/验证说明.md](evidence/交付验收/验证说明.md)。双账号操作见根目录README，前端异常恢复建议见[联调建议](../docs/前端联调建议.md)。
