//! Markdown 渲染样式护栏
//!
//! 客户端预览（marked 渲染）与分享页（服务端渲染）都会输出同一套 Markdown 元素，
//! 排版缺失时前台只表现为「渲染正常但看不出是代码、列表没有层级、链接点不动」，
//! 肉眼在回归中极难发现，因此用单测把必需规则与配套实现锁死。
//!
//! 规则名统一带结尾的 `{`，避免 `.markdown-preview p` 被 `.markdown-preview pre` 误判为已存在。

#[cfg(test)]
mod tests {
    /// 工作区样式表（路径相对本文件 src-tauri/src/ 上溯两级即项目根）
    const WORKSPACE_CSS: &str = include_str!("../../src/styles/workspace.css");
    /// 分享页样式表
    const MODULES_CSS: &str = include_str!("../../src/styles/modules.css");
    /// Markdown 预览渲染实现
    const EDITOR_SOURCE: &str = include_str!("../../src/components/editor-markdown.ts");
    /// 分享页渲染实现
    const SHARE_VIEW_SOURCE: &str = include_str!("../../src/views/share-view.ts");
    /// Markdown 任务列表标记实现
    const MARKDOWN_CORE: &str = include_str!("../../src/core/markdown.ts");

    /// 编辑器预览必须具备的内容排版规则
    const PREVIEW_RULES: &[&str] = &[
        ".markdown-preview {",
        ".markdown-preview h1 {",
        ".markdown-preview h2 {",
        ".markdown-preview h3 {",
        ".markdown-preview h4 {",
        ".markdown-preview h5 {",
        ".markdown-preview h6 {",
        ".markdown-preview p {",
        ".markdown-preview ul {",
        ".markdown-preview ol {",
        ".markdown-preview li {",
        ".markdown-preview li > ul {",
        ".markdown-preview li > ol {",
        ".markdown-preview li.md-task {",
        ".markdown-preview code {",
        ".markdown-preview pre {",
        ".markdown-preview pre code {",
        ".markdown-preview blockquote {",
        ".markdown-preview a {",
        ".markdown-preview hr {",
        ".markdown-preview img {",
        ".markdown-preview table {",
        ".markdown-preview th {",
        ".markdown-preview td {",
    ];

    /// 分享页正文必须具备的内容排版规则
    const SHARE_RULES: &[&str] = &[
        ".share-note-content h1 {",
        ".share-note-content h4 {",
        ".share-note-content h5 {",
        ".share-note-content h6 {",
        ".share-note-content ol {",
        ".share-note-content li {",
        ".share-note-content li > ul {",
        ".share-note-content li > ol {",
        ".share-note-content li.md-task {",
        ".share-note-content code {",
        ".share-note-content pre code {",
        ".share-note-content a {",
        ".share-note-content hr {",
    ];

    #[test]
    fn markdown_preview_defines_full_content_styles() {
        for rule in PREVIEW_RULES {
            assert!(
                WORKSPACE_CSS.contains(rule),
                "Markdown 预览缺少内容排版规则「{}」，请补到 src/styles/workspace.css",
                rule
            );
        }
    }

    #[test]
    fn share_note_content_defines_full_content_styles() {
        for rule in SHARE_RULES {
            assert!(
                MODULES_CSS.contains(rule),
                "分享页正文缺少内容排版规则「{}」，请补到 src/styles/modules.css",
                rule
            );
        }
    }

    #[test]
    fn markdown_task_lists_are_marked_for_styling() {
        // 任务列表条目靠 .md-task 去掉项目符号，标记逻辑丢了就会出现「方框 + 圆点」双标记
        assert!(
            MARKDOWN_CORE.contains("classList.add('md-task')"),
            "任务列表条目未补 .md-task 标记，任务列表会多出一个项目符号"
        );
        assert!(
            EDITOR_SOURCE.contains("markTaskItems(this.preview)"),
            "编辑器预览未对渲染结果调用 markTaskItems，任务列表样式不生效"
        );
        assert!(
            SHARE_VIEW_SOURCE.contains("markTaskItems(body)"),
            "分享页未对渲染结果调用 markTaskItems，任务列表样式不生效"
        );
    }

    #[test]
    fn share_view_keeps_task_list_checkbox() {
        // 分享页白名单此前不含 input，任务列表的勾选框会被整个丢弃
        assert!(
            SHARE_VIEW_SOURCE.contains("'input'"),
            "分享页白名单缺少 input，任务列表勾选框会被丢弃"
        );
        assert!(
            SHARE_VIEW_SOURCE.contains("setAttribute('type', 'checkbox')"),
            "分享页未限定 input 只保留 checkbox，其它类型必须丢弃"
        );
    }
}
