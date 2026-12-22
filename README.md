# gistNodeManage

节点注册端：部署脚本把生成的节点 POST 过来，这里按 `source` 整组替换写进私有 Gist 的 `nodes` 文件。只做写入，没有订阅路由；订阅转换仍归 gistStore4workers。

## 接口

`POST /api/add-nodes`，请求头 `Authorization: Bearer <REGISTER_TOKEN>`：

```json
{
  "source": "PL-botkeep",
  "group": "botkeep",
  "nodes": ["hysteria2://...#PL-botkeep_hy2", "vmess://..."]
}
```

- `source` 是这台部署的稳定标识。已有同 source 的旧行（名字为 `source` 或 `source` + 协议后缀 `_vm/_hy2/_tuic/_any/_real/_s5/_ss/_vless/_trojan`）会被整组替换，新行落在旧行原来的位置；没有旧行时插到 `# group` 标题下，标题不存在则在文件末尾新建。
- 节点名必须属于该 source，否则拒绝，防止一台部署写掉别人的行。
- 写入后回读验证，被并发写入冲掉时自动重试。

`POST /api/delete-nodes`：body 给 `{"source": "PL-botkeep"}` 删整组，或 `{"nodes": ["<完整节点行>"]}` 按行删。

## 部署

```bash
wrangler secret put GIST_TOKEN      # 单独建一个只有 gist 权限的 PAT，不要和 gistStore4workers 共用
wrangler secret put REGISTER_TOKEN  # 自己生成一串随机字符
# wrangler.toml 里填 GIST_ID
wrangler deploy
```

## 调用方（python-singbox native/app.py）

```bash
UPLOAD_URL=https://<registrar 域名>
UPLOAD_TOKEN=<REGISTER_TOKEN>
NODE_NAME=PL-botkeep   # 节点基础名，协议后缀自动加
NODE_GROUP=botkeep     # gist 里的分组标题，可选
```

## 测试

```bash
npm test
```
