---
name: feishu-artifact-sync-traps
description: 交付物同步到飞书云盘时的四个静默失败坑：路径白名单、cmd 参数引号、子目录漏传参数、同名目录堆积
tags: feishu, drive, lark-cli, dsh-studio
---

# 交付物同步到飞书云盘：四个会静默失败的坑

## 什么时候用

卡片里点「同步到云盘」没有文档 / `artifact.doc.error` 有内容 / 产物落错目录 / 云盘根目录堆满同名文件夹时。

## 一、lark-cli 只认「当前工作目录子树」

**症状**：`artifact.doc.error` 里有 `unsafe file path: --file "C:\...\.dsh\tmp\..." is outside the built-in allowlist`

**原因**：临时 Markdown 写在 `~/.dsh/tmp/`，却用绝对路径传给 `--file`。

**修法**：`--file` 只给**文件名**，cwd 指到临时目录（参数形状收在 `src/host/lark-upload.js`）：

```js
larkUploadArgs({ dir: tmpDir, name, existing, folderToken })  // → { cwd, args: [... '--file', 'name.md' ...] }
```

## 二、Windows 上 cmd.exe 会把 `&` `|` `<` `>` `^` `%` 当语法

**症状**：命令被截断（`'xxx' 不是内部或外部命令`）、`--page-token` 里的 `|` 被当管道、标题带 `&` 的文档上传失败。

**修法**：经 cmd 的 CLI 必须**逐个参数加引号** + `windowsVerbatimArguments: true`（不加 verbatim 时 Node 自己的转义会和引号打架，实测 `|` 仍会断）。见 `src/host/cmd-args.js` 的 `quoteForCmd` / `commandArgs`。

**附带**：`drive files list` **不要加 `--page-all`** —— 它会把 `[page 1] fetching...` 打进 stdout，和 JSON 混在一起解析失败。用 `--page-size 200` 即可。

## 三、产物没进「01 需求文档」子目录

**症状**：同步成功但文档落在需求根目录，`requirement.folder.kinds` 一直是空。

**排查顺序**（重要：这类错误常被 **空 catch** 吞掉）：
1. 看 `artifact.doc.error`——现在会把建子目录失败的原因写进去；若无错则说明子目录已建好。
2. 若是 `larkJson is not a function`：调用处漏传参数。`drive-sync.js` 的四个导出都有 `needLark()` 守卫，报错会点名。
3. 子目录名按类型固定：`01 需求文档 / 02 设计文档 / 03 用例 / 04 测试报告 / 05 发布 / 06 代码评审 / 07 其它`。

**注意**：历史文档不会自动移动到新子目录，只有新文档会进。

## 四、云盘根目录堆同名文件夹

**原因**：自检/演示每次都建目录，删台账时没带 `deleteFolder: true`。

**修法**：`npm run drive:gc -- --base <端口>` 体检（只删「名字像 REQ-* 且台账没人引用」的孤儿；项目目录/未知一律保留；文件永不删）；确认后加 `--apply`。
- 删需求：`POST /requirement/delete { id, confirm:'DELETE', deleteFolder:true }`
- 删项目：`POST /projects/delete { id, confirm:'DELETE', deleteFolder:true }`
- 并发删除会被飞书判 `1061045 resource contention` → 必须**串行 + 退避重试**（gc 已内置）。

## 三级目录约定

```
根（设置 → 飞书机器人 → 云盘根文件夹）
└── <KEY 项目名>/                     ← 项目；没挂项目的落「未归属项目」
    └── REQ-YYYY-NNN 标题/            ← 需求
        └── 01 需求文档/ 02 设计文档/ …
```

建目录前**先列同层同名并复用**（`drive-sync.js`），所以正常不会重复建。

## 验收清单

- [ ] `artifact.doc.error` 为空
- [ ] 文档在正确的类型子目录里（`lark-cli drive files list --folder-token <子目录>` 能看到）
- [ ] `requirement.folder.kinds` 里缓存了子目录 token
- [ ] `npm run drive:gc` 报 0 孤儿
