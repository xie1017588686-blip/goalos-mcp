# GlowOS 本地阅读解析

`src/glow/reader.mjs` 接收文件层已经核对的 UTF-8 文本。解析与分页只依赖传入的文本和参数。文件识别、访问权限、路径和更新核验由上层负责。显示时用普通文本节点或进行 HTML 转义，结构化报告的原文仍是来自文件的数据。

## 接口与坐标

| 调用 | 返回 |
| --- | --- |
| `parseReading({ text, kind, title })` | `title`、`kind`、`supported`、`metadata` 和 `sections`。原件未支持时给出固定 `reason`，目录为空。 |
| `readSection(reading)` | 包含标题、元数据及 `toc`，无需载入正文块。 |
| `readSection(reading, { section, offset, limit })` | `section` 含块数、分页正文与 `nextOffset`。默认 24 个正文块。传回原值继续读，`null` 表示本节读完。 |
| `readSection(reading, { query })` | 全文检索，回传 `hits`。`section` 同时传入时限定本节。结果含章节 ID、块偏移、原件行号和附近原话。每次最多 30 条，余量用 `hitsPartial` 标记。 |

`line` 和 `endLine` 均指原始文件中的行号，从 1 起算，包含末行。正文块偏移从 0 起算。解析器规整 BOM 和换行，不重排正文行。HTML 以源文件标签和文字的行号定位。JSON 段落以原值开始行定位，行业底稿的表格行以原行业记录定位。JSON 的 `member_md` 可内含换行，这些阅读块仍指向原字符串所在的文件行。一个报告章节可同时引用文件中相隔较远的字段，具体出处以正文块和 `rowLines` 为准。每节的 `id` 只在当版原件内稳定。原文变化后应重新解析再定位。

每节包含标题、用途 `role`、可选章号 `chapter` 或组号 `group`。正文块为段落 `p`、标题 `h`、引文 `quote`、条目 `item`、预排文本 `pre` 或表格 `table`。表格带 `rows`、`rowLines`、`rowEndLines`。过长表格分块时只复用表头，正文行连续。搜索优先定位直接匹配，对空格、全角字和常用标点有兼容处理。

## 支持的原件

- 普通中文文本和常见 Markdown。识别阿拉伯或中文章号，保留多行段落和独立附记，代码围栏里的样例章节不会进入正文目录。附记里更深层的章节考据作为其标题保留。
- Research 的 `overview`、`groups` 和 `by_code` 格式。历史结构沿用已有段落与编号。日报可以使用字符串总览或判断对象，以及 `member_md` 正文。组按源序列取编号，行业代码取已登记的字典键。额外声明的编号需要一致。日报核对 13 组、90 条唯一归属、来源编号与双向关系，原固定行业目录与实物证据仍由 Research 交付校验。报告按组还原综述、原文判断、行业底稿、历史、关系、待验证问题与口径。未知字段、接入地址、凭据字段和文件路径不会进入正文。
- 本地 HTML 阅读页。提取可见的标题、段落、引文、简单列表和表格。Research 日报的 14 篇文章按总览与 13 组整理，文章内部的分行业正文留在对应组。读取时移除脚本、样式、嵌入内容、导航、表单、控件和显式隐藏内容，只保留链接文字。由脚本生成的内容不属于当前静态阅读结果。

Research JSON 的 `metadata.format` 为 `historical` 或 `daily`。时段和带时区的原件时间沿用 `window`、`asOf`、`generatedAt`。回放、仅供复核、训练资格分别使用 `replay`、`reviewOnly` 和 `trainingEligible`。`reconstructed` 依据报告根字段 `is_reconstruction`，`referenceReconstructed` 只描述 `original.is_reconstruction` 对应的引用稿，省略表示原件未声明。

## 复核

```powershell
node --disable-warning=ExperimentalWarning --test test/glow-reader.test.mjs
```

合成测试覆盖章号与附记、原文分页、字句定位、两代报告格式、两种重建标记、未知字段隔离、HTML 隐藏内容与大表格续读。
