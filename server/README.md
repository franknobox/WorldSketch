# 本地工程服务

技术栈：Node.js、TypeScript、Fastify。前端仍使用原来的脚本与 Three.js，不引入前端构建工具，不改变文件模式的离线使用。

## 运行

```powershell
npm ci
npm run build
npm start
```

默认打开 http://127.0.0.1:4317；`启动工具.cmd` 会自动打开浏览器。可设置 `MAP_PORT` 和 `MAP_DATA_DIR`；端口变更时浏览器草稿隔离，但同一数据目录中的服务工程保持不变。不要同时启动两个服务使用同一数据目录。

```powershell
npm test
npm run project -- status
npm run project -- read current.json
npm run project -- export backup.topdown.json
npm run project -- history
```

`read` 输出含 `revision` 的内部精度数据；`export` 输出原有可导入的地图格式。命令默认连接 4317，服务使用其他端口时设置 `MAP_URL`。一套服务管理一个当前工程；“打开”“新建”仍按原行为替换当前工程，不是多项目列表。

## 外部编辑

先读取当前工程与版本，生成修改，再提交，网页无需刷新。不要直接改 `.data`。示例修改文件：

```json
{
  "baseRevision": 12,
  "clientId": "local-agent",
  "delta": {
    "settings": {"name": "海湾"},
    "objects": {"upsert": [{"id": 1, "type": "poi", "name": "入口", "points": [{"x": 100, "y": 100}]}]}
  }
}
```

```powershell
npm run project -- apply change.json
npm run project -- import replacement.topdown.json 12
```

`upsert` 替换一个完整对象，不是对象属性局部补丁；修改已有对象时应从读取结果保留其他字段。`remove` 是待删除对象 ID 列表。过期版本返回 409，必须重新读取、核对并重新生成修改，不要盲目重试覆盖。新增对象要使用未占用 ID，`nextId` 自动更新。

HTTP 接口均为 `/api/` 下的同源请求：

| 方法与路径 | 用途 |
| --- | --- |
| GET `session` | 获取本机会话令牌及服务标识 |
| GET `project` | 当前工程及版本 |
| PATCH `project` | `{baseRevision, clientId, delta}` |
| PUT `project` | `{baseRevision, clientId, project}` 整体替换 |
| GET `project/export` | 下载格式的 JSON |
| GET `project/changes?since=12` | 增量修改；过旧时要求重新读取 |
| GET `events` | SSE 版本通知 |
| GET `history` | 可恢复版本 |
| POST `project/restore` | `{baseRevision, clientId, revision}` 恢复为新版本 |

除健康检查与会话获取外，需要 `Authorization: Bearer <token>` 或同源会话 Cookie。请求限制为本机地址，并检查 Origin；服务不是互联网公开部署方案。

## 数据与同步

- `shared/project-protocol.cjs`：前后端共用编解码、数据校验、地形分块与合并冲突检测；经典脚本兼容 `file://`。
- `editor-storage.js`：浏览器当前草稿的分块保存、参考图独立存储和旧草稿迁移。
- `project-sync.js`：网页自动保存桥接、SSE 重连、编辑空闲时应用外部变化、冲突保护。不改变工具和相机状态。
- `server/model.ts`：调用共用校验规则，并检查局部修改请求的结构。
- `server/store.ts`：单写入队列、版本检查、资源哈希和安全落盘。
- `server/app.ts`：API、同源限制和静态文件白名单。
- `server/main.ts`：本机启动；`server/cli.ts`：外部编辑入口。

地形按 128×128 分块增量传输和保存；元数据修改不重复写地形，参考图按哈希单独存储。内部高度保留 Float32 精度，下载 JSON 保持原来的分米编码。版本先写完整资源与清单，再原子替换 HEAD，成功后才通知网页。保留最近 30 版，每 20 次保存回收不再被版本引用的资源。

浏览器使用 IndexedDB 保存一份当前草稿，地形按块更新，参考图单独保存；旧格式在成功读取后原子迁移。外部更新等待当前拖拽、草稿绘制和属性输入结束；不重置相机。无重叠修改自动合并，同一对象或同一地形块冲突则暂停同步，网页草稿与服务工程各自保留，不再额外生成浏览器备份。首次连接或恢复旧草稿时发现未同步差异，会先询问再替换；日常备份请下载 JSON。

服务断开或首次连接失败时，网页继续工作并保留本地草稿，自动重试后检查版本再同步。关闭页面时若仍有未同步内容会提示。撤销记录在内存中共享未变化的地形分块，记录数量和操作方式不变。
