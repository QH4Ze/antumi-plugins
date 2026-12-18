# Antumi Jira 插件

独立维护的 Antumi 任务来源插件，插件 ID `antumi.jira`，来源 ID `jira`。

支持 Jira Cloud 邮箱 + API token 登录（自建的 Jira Server 用用户名 + 密码，见下文，暂为只读）、JQL 同步、工作项正文、最近评论、ADF 富文本转换及图片附件。带权限范围的 token 会使用 Atlassian API 网关；附件始终从用户配置的站点下载，不跟随重定向。单图最多 10 MiB，最多 20 张、合计 50 MiB。

## Jira Server / Data Center（自建）

站点填自建 Jira 的完整地址（带协议和端口，例如 `http://192.168.1.10:8080`）。插件先读站点公开的 `/rest/api/2/serverInfo`：`deploymentType` 是 `Server` 或 `DataCenter` 时按自建版处理，其余情况（包括读不到）按 Cloud 处理，`*.atlassian.net` 不读。

- **登录**：用登录 Jira 网页的用户名和密码（HTTP Basic）。8.14 之前的 Server 没有个人访问令牌，所以不用 token。凭据和 Cloud 同样保存（`email` 字段存用户名，`token` 字段存密码），环境变量 `ANTUMI_JIRA_EMAIL` / `ANTUMI_JIRA_TOKEN` 同理。
- **http**：只有回环地址和内网 IP（`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`）可以用 http，其他地址必须 https，因为密码随每个请求发送。用域名访问的内网 Jira 需要 https。
- **支持**：连接检查、JQL 同步（v2 `search`，按 `startAt` 翻页，最多 200 条）、事项详情（摘要、描述、附件信息、最近 20 条评论）、评论同步和图片附件。描述和评论是 wiki 标记，转成 Markdown（标题、加粗、斜体、删除线、等宽、代码块、引用、列表、链接、简单表格、`[~用户名]` 提及）；不认识的宏只保留文字。
- **附件**：只从 Jira 给出的附件地址下载，且该地址必须和站点同源；Jira 的基础 URL（Base URL）和站点填的不一样（比如一个用域名、一个用 IP）时，图片不下载，站点改填 Base URL 即可。
- **暂不支持**：回写（改状态、发评论）会提示「这个 Jira 连接不支持回写。」；带上下文路径的站点（如 `/jira`）；评论不带作者 ID（Server 没有 accountId）。多次输错密码后 Jira 会要求在网页上输入验证码，先在浏览器里登录一次再回来登录。

## 回写

在支持回写的 Antumi 里，可以把任务进展写回 Jira 事项：

- **改状态**：列出事项此刻能走的转换（按 Jira 工作流和你的权限），选一个即执行；转换名和目标状态名都能用在自动规则里。
- **发评论**：Markdown 转成 Jira 富文本（段落、换行、列表、引用、代码、加粗、链接）后发出。

「设置 → 集成 → Jira → 回写」预设了 In Progress（进行中）和 Done（完成），也可以自己填状态名或转换名，多个用 `|` 隔开。

按规则回写时，Antumi 只改分配给你的事项：事项交给别人（如测试）之后就不再动它，在任务详情里手动改状态、发评论不受影响（需要更新后的 Antumi）。归属按 Jira Cloud 的 accountId 判断；Jira Server / Data Center 没有 accountId，无法校验，规则照旧执行。

**评论作者与提及**：同步的评论带作者的 Jira accountId（和回写时报告的当前账号、报告人、处理人是同一种 ID）；作者类型为 `app`（自动化、集成）的标为机器人。没有 accountId 的评论（Jira Server、已删除的账号）不报告作者。声明了 `commentMentions`：Antumi 要通知某人时，评论开头写成 Jira 自己的 @ 提及（ADF `mention` 节点，按 accountId，被提及的人会收到 Jira 通知），不再由 Antumi 在正文前加 `@名字`。

写入需要 token 有写权限：普通 API token 跟随账号权限，需要在项目里有 Transition Issues 和 Add Comments 权限；带权限范围的 token 还要勾选 `write:jira-work`。只读 token 照常同步，写入时报「没有权限」，换一个有写权限的 token 重新登录即可。

转换配置了必填字段（例如解决结果）且没有默认值时，Antumi 不列出它，规则也不会选它，需要到 Jira 里操作。Jira 不支持按请求去重，结果不明的评论不会自动重发。

## 开发与安装

需要 Node 22.13+（测试工具使用 Node 22、24 或 26）。

```sh
# 在仓库根目录安装
npm ci
npm run check --workspace antumi-plugin-jira
```

生成 `dist/plugin/` 和 `dist/antumi-plugin-jira-1.0.0.zip`。在支持推荐插件和来源图片的新版 Antumi 中，进入「设置 → 插件」选择 ZIP 安装，或直接安装推荐列表里的 Jira。旧版 Jira 的站点、JQL、登录凭据和已导入任务会保留；用户主动安装插件后继续使用，不会在启动时自动下载或安装。

登录和筛选条件在「设置 → 集成 → Jira」设置。环境变量 `ANTUMI_JIRA_EMAIL` / `ANTUMI_JIRA_TOKEN` 仅用于默认实例；保存的凭据仍由 Antumi 管理。卸载插件会保留这些数据。

旧版宿主仍内置 Jira，不能直接安装同来源插件；`engines.antumi` 只是版本范围，图片与推荐能力须使用包含此次迁移的宿主构建。

## SDK 与发布

SDK 是 npm 上的 `@antumi/plugin-sdk`，包含图片传输支持；无需 Antumi 源码或其他本地仓库。设置字段只在 `manifest.json` 定义。更新 SDK 时同时更新依赖和锁文件。

## GitHub 分发

在 [flyhero/antumi-plugins](https://github.com/flyhero/antumi-plugins) 中独立发布，标签格式为 `jira-vX.Y.Z`。构建产物仍是 `dist/antumi-plugin-jira-X.Y.Z.zip`，插件 ID、来源 ID、凭据和配置格式不变。

构建、发布与历史导入说明见 [仓库说明](../../README.md)。旧版 Antumi 可在安装时指定 Release 标签及 ZIP 文件；新版宿主支持按插件标签前缀检查更新。
