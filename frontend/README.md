# CampusRoom 前端

本目录由前端开发者维护，使用 Vue 3、Vite、原生 Fetch 和 Playwright。所有前端入口、静态资源、配置、依赖、开发模拟和浏览器测试均组织在本目录。

接口依据为共享的 [openapi.yaml](../openapi.yaml)，业务规则见 [系统设计](../docs/design.md)，跨模块变更遵循 [仓库协作约定](../README.md)。

## 实现范围

已提供注册登录、预约日程、容量筛选、预约与候补、个人记录、历史查询、通知，以及房间和开放设置管理页面。会话、CSRF、ETag、可见性轮询及跨标签页身份同步集中在公共模块中处理。

正式业务资格、排位、状态和持久化由后端负责。前端按接口返回的操作标志展示入口。开发模拟用于页面和交互验证，真实服务联调仍需按 [联调清单](../docs/integration.md) 执行。

## 目录与入口

```text
frontend/
├── index.html                 # 浏览器 HTML 入口
├── src/
│   ├── main.js                # Vue 应用挂载入口
│   ├── App.vue                # 配置加载与会话初始化
│   ├── Login.vue              # 注册和登录
│   ├── Workspace.vue          # 登录后导航与个人状态同步
│   ├── Schedule.vue           # 日程、日期及容量筛选
│   ├── Booking.vue            # 预约、候补和修改取消表单
│   ├── Records.vue            # 个人记录、历史及通知
│   ├── Admin.vue              # 房间资料管理
│   ├── Availability.vue       # 每周开放、封闭、预览及确认
│   ├── Modal.vue              # 通用对话框
│   ├── Pager.vue              # 分页
│   ├── api.js                 # 统一请求、会话、错误、ETag 与格式化
│   ├── usePoll.js             # 可见性轮询与请求取消
│   ├── DemoLogin.vue          # 仅在开发演示模式加载的快捷登录
│   └── style.css              # 页面与响应式样式
├── public/                    # 图标及静态插画
├── demo/fixtures.js           # Vite 本地内存模拟接口
├── tests/interaction.spec.js   # 浏览器交互测试
├── .env.example               # 开发代理及轮询配置示例
├── vite.config.js             # 开发模式、代理及构建配置
├── playwright.config.js       # 测试浏览器及独立服务配置
├── package.json               # 命令与依赖声明
└── package-lock.json          # 依赖锁文件
```

新增组件、资源、测试和前端专用文档在本目录中组织。前端专用文档可放在 docs/ 子目录，并在本 README 增加链接。

## 环境与安装

已验证环境为 Node.js 24.11、npm 11 和 Chrome。以下命令从仓库根目录开始执行。

```powershell
cd frontend
npm ci
```

后续命令均在 frontend 目录执行。

| 命令 | 用途 |
| --- | --- |
| npm run demo | 启动包含内存模拟接口的交互演示 |
| npm run dev | 启动连接真实后端的开发服务 |
| npm run prism | 启动代理到 Prism 固定示例的开发服务 |
| npm run build | 构建连接真实接口的静态产物 |
| npm run preview | 预览静态构建，API 由运行环境另行提供 |
| npm run test:e2e | 运行浏览器自动化测试 |

## 本地交互演示

```powershell
npm run demo
```

默认访问 http://127.0.0.1:5174，以终端显示的地址为准。演示服务将业务时间设为启动当天的北京时间 07:30，随后正常走时。数据仅保存在 Vite 进程内，重启后重置。

| 账号 | 角色 |
| --- | --- |
| student_a | 普通用户 A |
| student_b | 普通用户 B |
| student_c | 普通用户 C |
| admin | 管理员 |

演示密码统一为 DemoOnly-Password-2026，登录页提供快捷入口。模拟服务不会随正式构建作为后端交付。

1. 普通窗口登录 A，无痕窗口登录 B。两个窗口并排保持可见，同一浏览器的普通标签页会共享会话。
2. A 选择今天的明远 201，预约 10:00 至 12:00，填写用途与人数后确认。
3. B 等待日程更新，在同一位置加入候补，勾选同意自动预约后提交。
4. B 在“我的预约”查看排位。A 取消预约，B 等待轮询后核对预约、候补历史和通知。
5. 使用独立浏览器环境登录 C 可验证多人排队。管理员可创建房间、设置开放时段，并预览和提交临时封闭。

模拟接口覆盖前端交互场景。数据库持久化、真实鉴权、并发事务和服务性能需要使用真实后端验证。

## 连接真实后端

```powershell
npm run dev
```

默认浏览器地址为 http://127.0.0.1:5173。Vite 将 /api 原样代理到 http://127.0.0.1:3000。

需要修改后端地址时，从示例创建本地配置。

```powershell
Copy-Item .env.example .env.local
```

在 .env.local 中调整 API_TARGET 后重启开发服务。后端的允许来源配置需包含浏览器实际访问的源，包括主机和端口。前端使用同源 Cookie 模式，请求代码不手动设置 Cookie。

| 对接点 | 客户端处理 |
| --- | --- |
| 初始化 | 读取 /api/config 和 /api/auth/session，注册完成后进入登录流程 |
| 写操作 | 携带 X-CSRF-Token，登录后更新令牌 |
| 操作资格 | 使用 canReserve、canJoinWaitlist、canCancel、canEdit、canLeave 及原因码 |
| 状态同步 | 日程与个人状态分别轮询，写入后立即刷新 |
| 页面可见性 | 隐藏时暂停轮询，恢复可见后刷新 |
| 条件请求 | 以用户和完整 URL 区分 ETag/正文，304 复用上次数据 |
| 请求失效 | 切换日期或身份后废弃旧响应，退出或换号清理快照 |
| 提交异常 | 提示用户核对最新结果，避免自动重复写入 |

需要比较轮询频率时，在 .env.local 中设置 VITE_POLL_SECONDS=1、3 或 5，重启开发服务。移除该项后使用服务配置。测量时保持相关窗口可见，并使用真实服务记录请求和界面变化。

## Prism 固定示例

在 frontend 目录另开终端启动模拟器。

```powershell
npx --yes --package=@stoplight/prism-cli@5.16.0 prism mock ../openapi.yaml --host 127.0.0.1 --port 4010
```

随后执行 npm run prism。此模式在代理时移除 /api 前缀，并添加示例 Cookie。Prism 提供固定数据和日期，适合检查响应结构，连续业务流程使用交互演示或真实后端验证。

## 构建与部署

```powershell
npm run build
```

产物位于 dist/，使用真实 /api 接口。在完整应用中，由 Express 在站点根路径托管静态文件并提供 /api。npm run preview 仅预览静态文件，不启动真实业务后端。

## 浏览器测试

```powershell
npm run test:e2e
```

测试使用本机 Chrome，另起端口 5197 的独立模拟服务。仅安装 Edge 时可先设置浏览器通道。

```powershell
$env:PW_CHANNEL='msedge'
npm run test:e2e
```

当前 4 组用例覆盖双账号递补、修改、通知与历史，管理预览过期、重新确认、解除封闭与房间维护，窄屏注册和容量筛选，以及同源标签页退出和换号。已有通过记录均基于开发模拟接口。

## 文件维护

本目录的依赖声明和锁文件同时维护。node_modules/、dist/、test-results/、playwright-report/ 和本地配置由忽略规则排除。可复现所需的源码、静态资源、测试及 .env.example 随前端变更提交。
