# Word 与 Excel 预览

在 Antumi 的文件面板里点开 Word 或 Excel 文件，直接看内容，不用再打开 Office。只读，不改文件。

需要 Antumi 0.23.4-beta.4 或更新版本。

## 能看什么

| 格式 | 显示 |
| --- | --- |
| Word：`.docx` | 版式、表格、列表、图片、页眉页脚和脚注。可放大缩小，默认适合面板宽度 |
| Excel：`.xlsx`、`.xlsm`、`.xls` | 单元格内容（按文件里的数字和日期格式）、合并单元格、列宽行高、多个工作表 |

- 文件在磁盘上改了，预览跟着更新，停在原来的位置。
- Word 里的网页链接在浏览器里打开，目录和书签跳到对应位置，其他链接不起作用。
- Excel 里点一个单元格，上方显示它的完整内容；方向键移动，⌘C（Windows、Linux 为 Ctrl+C）复制这一格。

## 看不到什么

- **Word**：旧的 `.doc` 不支持。排版按网页重新计算，分页和换行可能与 Word 里不同；文档指定的字体没有安装时换成相近的。图表和嵌入的网页片段不显示。
- **Excel**：显示的是文件里存着的结果，不重新计算公式，也不运行宏；由程序生成、从没用 Excel 打开过的文件，公式格可能是空的。填充色、字体、对齐方式、图表和图片不显示。隐藏的工作表、行和列不显示。
- **大小**：Antumi 只读取 25 MiB 以内的文件。解压后超过 64 MiB、单个部分超过 32 MiB，或包含超过 5,000 个部分的文件不打开；每个工作表最多显示前 100,000 行、1,000 列，超出时有提示。
- 有密码保护的文件打不开，需要先在 Office 里去掉密码。

## 安全

插件没有后台程序，不申请任何权限。预览页面由 Antumi 隔离：不能访问网络，不知道文件放在哪里，也不能读其他文件。

## 开发

要求 Node >=22.13。

```sh
# 在仓库根目录安装
npm ci
npm run check --workspace antumi-plugin-office-viewer
```

`check` 执行类型检查、单元测试和构建，生成 `dist/plugin/` 和 `dist/antumi-plugin-office-viewer-<version>.zip`，可在 Antumi 的「设置 → 插件」里从本地安装。

- `src/office-file.ts`：检查压缩包大小、识别加密文件、解压。先看目录再解压，解压时边解边数，目录写假大小的文件也撑不爆内存。
- `src/word/`：Word 预览。`jszip-parts.ts` 在打包时顶替 docx-preview 依赖的 jszip（`package.json` 的 `bundleAlias`），把已经解压并检查过的内容交给它。
- `src/sheet/`：Excel 预览。`worker.ts` 在后台线程解析，结果装进类型化数组传回页面，表格只画看得见的格子。
- 每个目录的 `page.ts`、`page.css`、`worker.ts` 各打包成一个同名文件，HTML 原样复制。

## 第三方组件

- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)，Apache-2.0
- [SheetJS Community Edition](https://sheetjs.com)，Apache-2.0。0.20.3 不在 npm 上，它自己的下载站在国内又很慢，所以把官方原包放在 `vendor/`，由锁文件的校验值核对
- [fflate](https://github.com/101arrowz/fflate)，MIT
