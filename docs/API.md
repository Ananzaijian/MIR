# 物料巡检系统 · 后端接口

后端：Node + Fastify + SQLite，默认端口 3000（`PORT` 环境变量可改）。代码在 `server/src/routes/`：

| 前缀 | 文件 | 谁用 | 鉴权 |
| --- | --- | --- | --- |
| `/api` | `api.js` | 登录、手机巡检端 | 登录后带 `Authorization: Bearer <token>` |
| `/api/admin` | `admin.js` | 管理后台 | 同上，且账号角色必须是 `admin`，并且仅限公司局域网的电脑端访问（手机端或公网域名返回 403） |
| `/api/board` | `board.js` | 看板大屏（只读） | 查询参数 `?token=<看板 token>`（后台“配置”里可重置），仅限公司局域网访问（公网域名返回 403） |
| `/photos/<文件名>` | `index.js` | 照片和缩略图（静态文件） | 不鉴权（文件名带随机串） |

## 通用约定

- 请求和响应都是 JSON；上传文件用 `multipart/form-data`，每次一个文件。照片上限 25MB，JSON 请求体上限 2MB。
- 时间一律是毫秒时间戳（服务器时间）；日期参数 `from` / `to` 用 `YYYY-MM-DD`，`to` 包含当天。
- 出错时返回 HTTP 状态码加 `{ "error": "中文提示" }`：
  - 400：参数不对或业务规则不允许；
  - 401：没登录或 token 失效；
  - 403：没权限，或看板 token 不对；
  - 404：对象不存在；
  - 429：登录错太多次；
  - 500：服务器出错。
- 有 `export=1` 的列表接口返回 Excel 文件（`.xlsx`），不分页，最多 10 万行。
- 分页列表的参数是 `page`（从 1 开始）和 `size`，返回 `{ total, rows }`。
- 库位编码：
  - 货架区是 `排-层-架`，比如 `A033-04-05` 是 A 区 33 排、4 层、5 号架，层 01 是最下面一层；
  - 堆放区是 `区域+堆放位号`，比如 `F32`。
- 状态：
  - `done`：今天巡过；
  - `idle`：N 天内巡过；
  - `overdue`：超过 N 天，或从没巡过；
  - `rejected`：有驳回待重交；
  - `empty`：库位上没有物料。

  N 是配置里的 `overdue_days`。

---

## 一、登录和巡检员接口 `/api`

### 登录

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/login` | body `{ username, password, mobile? }`，返回 `{ token, user: { id, username, name, role, mustChangePassword } }`。同一账号 5 分钟错 8 次、或同一真实 IP（本机反代取 `CF-Connecting-IP`）5 分钟错 20 次锁 5 分钟（返回 429）；管理员账号在手机端或公网域名登录返回 403 |
| POST | `/api/logout` | 删除当前 token |
| GET | `/api/me` | 当前用户 `{ id, username, name, role, mustChangePassword }`，也用来探测网络和 token 是否还有效 |
| PUT | `/api/my/password` | body `{ oldPassword, newPassword }`，修改当前登录账号密码（校验原密码，新密码至少 6 位且不能为 `123456`，成功后清除 `mustChangePassword` 标记、保留当前会话并踢掉其他设备会话）。巡检员 `mustChangePassword=true` 时，除 `/api/me`、`/api/my/password`、`/api/logout` 外的接口均返回 403 |

### 类别

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/categories` | 类别树：大类，里面带小类 |
| GET | `/api/my/categories` | 我负责的类别 id 数组（可混含大类和小类） |
| PUT | `/api/my/categories` | body `{ categoryIds: [..] }`（兼容 `bigIds`），改我负责的类别，返回去重后的 id 数组 |

### 在线状态（看板上的小人）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/presence/beat` | 心跳：手机巡检页在前台时每 30 秒一次，超过 2 分钟没有心跳就算下线 |
| POST | `/api/presence/at` | body `{ levelId }`：巡检员点进了某个货架层，看板上的小人走过去 |

### 库位和物料

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/tree` | 区域 → 排，带状态（红色只算本人的待重交） |
| GET | `/api/tree/row?floorId=&row=` | 某一排的 货架 × 层，带每层状态 |
| GET | `/api/locations?q=` | 库位编码联想 |
| GET | `/api/materials` | 搜物料，或者列出某个货架层上的物料（见下） |
| GET | `/api/offline/bundle` | 离线资料包（见下） |

`GET /api/materials` 的参数：

- `q`：关键字。会在编码、名称、规格、库位、堆放位名称、大类、小类、备注里搜。
- `levelId`：只列这个货架层上的物料。
- `categoryId`：大类或小类的 id。
- `mine=1`：只看我负责的类别（含负责的整个大类及指定小类）。没设负责类别时不限。
- `offset`：分页偏移，每页 60 条。

`q`、`levelId`、`categoryId` 三个都没给时返回空数组。

每条物料返回这些字段：

- 物料资料：`id, code, name, spec, unit, remark, levelId, location, locationName`，加上类别字段；
- 巡检情况：`status, lastAt, lastUser, lastByMe, myRejected`。

不返回上次数量。

`GET /api/offline/bundle` 返回：

```json
{
  "at": 1763600000000,
  "overdueDays": 7,
  "categories": [...],
  "mine": [3, 5],
  "floors": [{ "id": 1, "name": "A", "kind": "rack", "rows": [{ "row": 1, "name": null, "shelves": [{ "levels": [{ "id": 10, "level": 1, "code": "A001-01-01" }] }] }] }],
  "columns": ["id","code","name","spec","unit","remark","levelId","categoryId","lastAt","lastUserId","lastUser","myRejected"],
  "materials": [[1, "M-0001", "六角螺栓", ...], ...]
}
```

物料按列给出，以减小体积：`materials` 每一行是一个数组，各项的顺序和 `columns` 一致。状态由手机端根据 `lastAt`、`myRejected` 和 `overdueDays` 自己算。

### 照片

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/photos?materialId=&takenAt=&clientNow=&clientId=` | multipart 上传一张照片（见下） |
| DELETE | `/api/photos/:id` | 重拍时删掉还没提交的草稿照片 |

上传照片：

- 服务器会压缩照片、加水印，返回照片信息，包括 `id` 和缩略图地址。
- 离线拍的照片补传时：`takenAt` 是拍照时间，`clientNow` 是手机当前时钟，服务器用这两个值校正手机钟的偏差。晚于 2 分钟才到的照片，水印上会标"离线"。
- `clientId` 用来防止断网重试时同一张照片入库两次：同一个巡检员用同一个 `clientId` 再传，直接返回已有的那张。

### 巡检

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/inspections` | 提交一次巡检（见下） |
| GET | `/api/inspections/mine?page=&size=` | 我的巡检记录，每页最多 50 条，附带今天的条数和待重交数 |
| GET | `/api/inspections/:id` | 巡检详情：只能看自己的，管理员能看所有人的 |
| POST | `/api/inspections/:id/withdraw` | 当天撤回整次巡检。次日锁定；含有被驳回记录的，或者是重交产生的，都不能撤回 |
| GET | `/api/rejections/mine` | 我被驳回、待重交的记录（不限日期） |
| POST | `/api/items/:id/resubmit` | 重交一条被驳回的记录，body `{ qty, photoIds }`，返回 `{ id, inspectionId }` |

`POST /api/inspections` 的请求体：

```json
{
  "clientId": "手机生成的唯一 id（可选，防重复）",
  "clientNow": 1763600000000,
  "startedAt": 1763590000000,
  "submittedAt": 1763599000000,
  "replaceId": 123,
  "items": [{ "materialId": 1, "qty": 10, "at": 1763595000000, "photoIds": [55] }]
}
```

- `items` 必填。同一次巡检里，同一种物料只能出现一次；`qty` 必须是不小于 0 的数字。
- 所有时间都是手机上记的。服务器按 `clientNow` 和服务器当前时间的差，校正手机钟的偏差，校正后的时间不会晚于服务器当前时间。不传 `clientNow` 就直接用服务器时间。
- 收到时间比巡检时间晚 2 分钟以上的，记为离线补传。
- `replaceId`：撤回后修改、重新提交时，填原来那次巡检的 id。只限当天。
- 返回 `{ id, count, covered, skipped, duplicate? }`：
  - `covered`：这次巡检顺带结案了多少条别人待重交的驳回记录；
  - `skipped`：离线期间已在系统里删除的物料，格式是 `[{ materialId, reason }]`；如果全部物料都被删了，`id` 为 `null`；
  - `duplicate: true`：同一个 `clientId` 已经入库过，这次没有再建。

---

## 二、管理后台接口 `/api/admin`

### 账号

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/users` | 账号列表：含负责的类别 `categoryIds`（兼容保留 `bigIds`）、最近巡检时间 `lastAt`、最近用的浏览器 `lastUa` |
| POST | `/api/admin/users` | 新建账号（字段见下） |
| PUT | `/api/admin/users/:id` | 修改账号（见下） |
| DELETE | `/api/admin/users/:id` | 删除账号。已有巡检记录的账号不能删，只能停用 |

新建账号的 body 是 `{ username, name, password, role, categoryIds? }`（兼容 `bigIds`）：

- `username`：2～32 位字母、数字或 `_ . -`；
- `password`：至少 6 位；
- `role`：`inspector`（巡检员）或 `admin`（管理员）。

修改账号的 body 是 `{ name?, role?, enabled?, password?, categoryIds? }`（兼容 `bigIds`）：

- 改密码或停用账号后，这个人的登录会被踢掉；
- 不能停用或降级自己的账号；
- 至少要保留一个可用的管理员。

### 区域布局

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/floors` | 区域列表：布局、物料数；堆放区还带堆放位名称 |
| POST | `/api/admin/floors` | 新建区域（见下） |
| PUT | `/api/admin/floors/:id` | 修改区域，字段同上 |
| DELETE | `/api/admin/floors/:id` | 删除区域 |

新建区域的 body 是 `{ name, layout, names? }`：

- `layout.kind`：`rack`（货架区）或 `spot`（堆放区）；
- `rowFrom`/`rowTo`：排号范围；
- `shelves`：每排几个货架；
- `levels`：每个货架几层；
- `segments`：分段的走向和间距；
- `obstacles`：障碍物。

`layout` 的完整规则见 `shared/layout.js` 里的 `normalizeLayout`。`names` 是堆放位名称，格式是 `{ "F02": "卸货平台" }`。

### 类别

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/categories` | 类别树，带各大类及小类的直属负责人数 |
| POST | `/api/admin/categories` | body `{ parentId?, name }`，不填 `parentId` 就是新建大类 |
| PUT | `/api/admin/categories/:id` | body `{ name }`，改名 |
| POST | `/api/admin/categories/:id/merge` | body `{ into }`，把这个类别合并到另一个 |
| DELETE | `/api/admin/categories/:id` | 删除类别 |

### 物料

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/materials` | 物料列表，分页，`size` 最多 200（筛选参数见下） |
| GET | `/api/admin/materials/export` | 按同样的筛选条件导出 Excel |
| GET | `/api/admin/materials/template` | 下载导入模板 |
| POST | `/api/admin/materials` | 新建物料（字段见下） |
| PUT | `/api/admin/materials/:id` | 修改物料，字段同上 |
| DELETE | `/api/admin/materials/:id` | 删除物料（见下） |
| POST | `/api/admin/materials/locate` | body `{ ids: [..], location }`：批量设库位，只改库位；`location` 为空就是清空库位 |
| POST | `/api/admin/materials/import` | 从 Excel 导入（见下） |

物料列表的筛选参数：

- `q`：关键字，搜索范围和手机端一样；
- `unplaced=1`：只看没放库位的；
- `location`：精确的库位编码；
- `area`、`row`、`level`、`shelf`：按区域 → 排 → 层 → 架逐级筛；
- `categoryId`：大类或小类的 id，填 `none` 表示未分类。

新建物料的 body 是 `{ code, name, spec?, unit?, remark?, location?, categoryId? }`：

- 编码不能重复；
- 如果有同编码、已删除的物料，会直接恢复那条。

删除物料：

- 有巡检记录的物料只做标记删除，保住历史；它还没重交的驳回记录会自动结案；
- 没有巡检记录的物料直接删掉。

Excel 导入：

- 用 multipart 上传文件。
- 有重复编码时，在文件字段之前放一个表单字段 `choices`（JSON），格式是 `{ 编码: 第几行 | -1 }`，-1 表示这个编码都不导入。
- 不带 `?confirm=1` 只做预览：整表校验，列出逐行的错误，以及将要新建的类别、区域、排、货架。
- 带 `?confirm=1` 才真正导入。只要有一行出错，整表都不导入。

### 驳回

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/admin/items/reject` | body `{ ids: [..], reason }`：批量驳回，原因必填，一次最多 500 条。返回 `{ rejected, covered, skipped }` |
| POST | `/api/admin/items/:id/unreject` | 撤销驳回，只限还没重交的 |
| GET | `/api/admin/rejections` | 驳回记录，分页（参数见下） |

驳回记录的参数：

- `from`、`to`：日期范围；
- `state`：`pending`（待重交）、`resubmitted`（已重交）、`covered`（已由他人覆盖）；
- `userId`：巡检人；
- `q`：关键字；
- `export=1`：导出 Excel。

返回的每一行带 `next`，也就是重交后的新记录，或者覆盖它的那条记录；另外还返回各状态的条数 `counts`。

### 汇总报表

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/reports/details` | 巡检明细，分页（见下） |
| GET | `/api/admin/reports/current` | 每种物料的当前数量、上次数量、变化量（见下） |
| GET | `/api/admin/reports/users` | 人员统计（见下） |
| GET | `/api/admin/summary` | 侧栏角标：`{ pending: 待重交条数, todayItems: 今天登记条数 }` |

巡检明细：

- 参数：
  - `from`、`to`：日期范围；
  - `userId`：巡检人；
  - `q`：关键字；
  - `status`：`normal` 或 `rejected`；
  - `export=1`：导出 Excel。
- 每行带：
  - `prevQty`：上次数量，按当前的有效记录现算；
  - `receivedAt`：上传时间；
  - `offline`：是否离线补传；
  - `clockBad`：手机钟偏差是否超过配置里的 `clock_skew_minutes`；
  - `photos`：照片。

当前数量：参数 `q`（关键字）、`changed=1`（只看数量有变化的）、`export=1`（导出 Excel）。

人员统计：

- 参数是 `from`、`to`（日期范围）和 `export=1`（导出 Excel）。
- 每个巡检员返回：巡检次数、登记条数、被驳回次数、其中待重交的条数、最近巡检时间。

### 配置和维护

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/settings` | 当前配置 |
| PUT | `/api/admin/settings` | 修改配置，只传要改的项（可改的项见下） |
| POST | `/api/admin/settings/board-token` | 重置看板 token，旧的看板链接马上失效 |
| GET | `/api/admin/lan-hosts` | 本机的局域网地址，用来拼看板和手机的访问链接 |
| GET | `/api/admin/photos/expired` | 超过保留期的照片数和总照片数 |
| POST | `/api/admin/photos/purge` | 清理过期照片和没人用的照片文件 |
| GET | `/api/admin/audit/export?from=&to=` | 导出操作日志 Excel，默认最近 30 天 |

可修改的配置项：

| 配置项 | 取值范围 | 含义 |
| --- | --- | --- |
| `overdue_days` | 1～90 | 超过几天没巡检算超期 |
| `photo_retain_days` | 30～3650 | 照片保留几天 |
| `clock_skew_minutes` | 1～1440 | 手机钟偏差超过几分钟算"手机时间可疑" |
| `board_title` | 最多 40 字 | 看板标题 |
| `change_pct` | 1～1000 | 已不用，保留兼容 |

---

## 三、看板接口 `/api/board`

所有请求都要带 `?token=<看板 token>`。看板接口只读，不能做驳回之类的操作。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/board/` | 看板总览（字段见下） |
| GET | `/api/board/people` | 右侧的巡检员卡片和巡检日历，返回 `{ cards, calendar }` |
| GET | `/api/board/shelf/:id/brief` | 悬停浮层：按层列出物料、数量、最近巡检 |
| GET | `/api/board/shelf/:id` | 货架抽屉：各层物料最新的 3 张照片和最近 10 次的数量 |
| GET | `/api/board/live` | 实时推送（SSE），事件见下 |

看板总览返回 `{ title, now, overdueDays, floors, cards, calendar }`：

- `floors`：每个区域的货架；
- 每个货架带每层的状态和物料种数；
- 货架顶面的状态是"有一层巡过就算"（`visitedStatus`）。

实时推送（SSE）：

- 每条消息是 `data: {JSON}`，连上后先发一份 `snapshot`。
- `type` 的取值：
  - `snapshot`：完整快照，之后也会定时再发；
  - `online` / `offline`：巡检员上线 / 下线；
  - `at`：巡检员到了某个货架；
  - `records`：有人提交、撤回、重交，或者管理员驳回、撤销驳回。看板收到后应重新取 `/people`。
- 每 20 秒发一次心跳注释，断线后 3 秒重连。
