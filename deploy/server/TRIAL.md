# 甲骨文独立试用站

站点：<https://imgbed.0222999.xyz/>。管理登录：`/adminLogin`。文件管理：`/dashboard`。

前端来源：<https://github.com/ywainzh/Sanyue-ImgHub/tree/trial/oracle>，由源码构建，默认关闭 Telegram 服务端压缩，保留原图。

部署目录为 `/opt/cloudflare-imgbed`，Docker 容器为 `cloudflare-imgbed-trial`，端口只映射到 `127.0.0.1:18089`。使用独立 SQLite 数据目录，限制 1 GiB 内存、2 CPU 和 256 个进程。容器非 root 运行，镜像文件系统只读，数据目录可写。Nginx 提供 HTTPS，证书自动续期。

新站使用既有 Telegram 机器人和频道；登录认证已启用，Cookie Secure 已启用，上传 IP 记录与外部遥测关闭。服务器本地 R2 渠道暂时关闭，避免误存到本地磁盘。没有迁移旧 Image Drop 或修改其域名、服务和图片记录。

本次升级了 Hono、Node Adapter、Sharp 及 XML/semver 依赖。生产依赖审计为 0 项已知漏洞。修复 Docker 未带入安装后的工作区依赖，以及 Node Loader 无法解析工作区内服务器依赖的问题。`PUBLIC_ORIGIN` 用来生成正确的 HTTPS 图片地址。

凭据位于权限 `600` 的 `runtime.env`，不会写入镜像或提交仓库。Cloudflare API Token 和 GitHub Token 不在服务器上保存。

```bash
ssh oracle_vm
cd /opt/cloudflare-imgbed
sudo docker compose ps
sudo docker compose logs --tail 50
sudo docker stats --no-stream cloudflare-imgbed-trial
```

验证：前端测试与构建、后端回归、服务器导入/HTTP 检查均通过。真实 Telegram 上传、公开读取字节校验、HEAD、API Token 列表和删除已通过。管理接口匿名请求返回 401。

这是试用站，未接入 Worker 图片缓存，也没有自动同步旧站图片。项目的 Telegram 删除只删除图床记录，不删除频道中的远端文件。

上传端和管理端的登录有效期均为 90 天。修改有效期后，新登录会话使用新期限；已有浏览器 Cookie 仍遵循原到期时间，重新登录一次即可获得 90 天有效期。
