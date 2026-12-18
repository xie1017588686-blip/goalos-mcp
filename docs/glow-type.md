# GlowOS 阅读字体

[reading.woff2](../src/glow/web/art/reading.woff2) 用于中文标题。它是 Google Fonts 官方仓库的 Noto Serif SC 2.003-H1 子集，固定字重 600，内部字体族改名为 GlowOS Reading。字形保留简体中文标点、全角符号、拉丁字母、数字及字体原有的排版特性。另一处使用字重时由页面自己的 CSS 决定。没有覆盖的字由系统字体接续。 [字体来源](https://github.com/google/fonts/tree/main/ofl/notoserifsc)

子集采用《通用规范汉字表》3500 个一级字，再补入界面需要的「晖」。字表从 GB 18030-2022 附录 E 的字形列读取，核查序号 1–3500 完整且无重复。共 3501 个中日韩统一表意文字、4053 个字符映射。已逐字检查指定界面样本的 165 个不同字符。用 fontTools 4.63.0 先建立字集，再固定 wght=600，保留 GSUB 和 GPOS，输出 WOFF2。 [一级字表说明](https://www.moe.gov.cn/jyb_xwfb/s271/202009/t20200915_488073.html) · [附录 E 转录](https://zh.wikisource.org/zh/GB_18030-2022_%E4%BF%A1%E6%81%AF%E6%8A%80%E6%9C%AF_%E4%B8%AD%E6%96%87%E7%BC%96%E7%A0%81%E5%AD%97%E7%AC%A6%E9%9B%86/%E9%99%84%E5%BD%95E(%E8%B5%84%E6%96%99%E6%80%A7)%E3%80%8A%E9%80%9A%E7%94%A8%E8%A7%84%E8%8C%83%E6%B1%89%E5%AD%97%E8%A1%A8%E3%80%8B%E6%B1%89%E5%AD%97%E7%9A%84%E4%BB%A3%E7%A0%81%E4%BD%8D%E7%BD%AE)

许可随字体保存在 [OFL.txt](../src/glow/web/art/OFL.txt)，为 SIL Open Font License 1.1。字体内保留原版权信息和许可名录。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| Google Fonts 原始可变字体 | 25,125,512 | `050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9` |
| 本地分发的 WOFF2 | 721,796 | `5c97025129419851637939bd2ba8f926f606736f138329c39b85ba8c04c0858d` |
| Google Fonts 原始许可文本 | 4,350 | `5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6` |
| 正文专用 body.woff2 | 711,800 | `d57dd92e3f9c57e85fcaf2afbfdda313471d0a2d81a928a7ebd08b1171c72d2b` |

正文采用同一字表与许可的常规字重 400，保持正文与标题的层次。字体随程序离线分发，不发起站外请求。
