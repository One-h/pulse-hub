use super::client::AcpClient;
use super::pool::{canonical_observer_board_artifact_id, canonical_observer_graph_artifact_id};
use super::types::{AcpAgentConfig, AcpError, AcpPromptRunOutput, AcpRunOutcome};
use hub_contracts::acp::AcpTimelineItem;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::ipc::AcpEvent;
use serde_json::Value;
use std::path::Path;
use tokio::sync::{broadcast, oneshot};

fn clean_single_line_coord(raw: &str, fallback: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        fallback.to_string()
    } else {
        collapsed
    }
}

fn format_acp_coord_line(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    locale: ResolvedLocale,
) -> String {
    let cid = clean_single_line_coord(canvas_id, DEFAULT_CANVAS_ID);
    let aid = active_canvas_id
        .map(|s| clean_single_line_coord(s, &cid))
        .unwrap_or_else(|| cid.clone());
    let sid = clean_single_line_coord(session_id, "acp-session");
    format!(
        "canvasId: {cid} | activeCanvasId: {aid} | sessionId: {sid} | locale: {}",
        locale.as_str()
    )
}

/// Build the concise (<= 3 lines) platform default context prefix injected on the first
/// prompt of an ACP session (and on the first prompt after reset or reopen without `session/load`).
pub fn build_default_acp_context_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
) -> String {
    build_default_acp_context_prompt_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        ResolvedLocale::EnUs,
    )
}

/// Build the concise (<= 3 lines) platform default context prefix carrying the resolved app locale.
pub fn build_default_acp_context_prompt_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    locale: ResolvedLocale,
) -> String {
    let coords = format_acp_coord_line(canvas_id, active_canvas_id, session_id, locale);
    format!(
        "[Pulse Hub Context]\n{coords}\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, acp_archive, acp_delete, canvas_context, canvas_deliver, canvas_rich_patch, canvas_graph_patch, canvas_graph_read, ui_ask."
    )
}

/// Build localized auto-deliver guidance; when `observer_active` is true, keep guidance
/// lightweight so the main session stays focused while the sidecar visual observer renders
/// live progress artifacts.
pub fn build_auto_deliver_artifacts_guidance_with_observer_for_locale(
    session_id: &str,
    locale: ResolvedLocale,
    observer_active: bool,
) -> String {
    if !observer_active {
        return build_auto_deliver_artifacts_guidance_for_locale(session_id, locale);
    }
    let sid = clean_single_line_coord(session_id, "acp-session");
    match locale {
        ResolvedLocale::ZhCn => format!(
            "自动交付画布产物：已开启（sourceSessionId: \"{sid}\"，后台实时伴随绘图已启用）。\n\
             职责分工：执行过程中的实时图谱与进度简报由伴随助手自动绘制，请专注推进核心任务，仅在需要交付最终正式报告、PR 卡、交互原型或待审批监控卡时调用 canvas_deliver；长篇 Markdown 文档或独立 HTML 原型优先落盘本地文件（已有 .md/.html 直接复用），仅传 sourcePath 省略 content。"
        ),
        ResolvedLocale::EnUs => format!(
            "Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: \"{sid}\"; live sidecar companion active).\n\
             Role split: the background companion automatically visualizes ongoing progress graphs/briefs; focus on executing the core task and only call canvas_deliver for final formal deliverables, PR cards, prototypes, or live monitor proposals; for long Markdown docs or standalone HTML prototypes, write/reuse a local .md/.html file first and pass only sourcePath (omit content)."
        ),
    }
}

/// Concise, positive scenario-routing canvas artifact guidance injected when
/// `autoDeliverArtifacts == true` (defaults to `en-US` for backward-compatible callers).
pub fn build_auto_deliver_artifacts_guidance(session_id: &str) -> String {
    build_auto_deliver_artifacts_guidance_for_locale(session_id, ResolvedLocale::EnUs)
}

/// Localized, concise, positive scenario-routing canvas artifact guidance aligned with
/// the active application `ResolvedLocale`.
pub fn build_auto_deliver_artifacts_guidance_for_locale(
    session_id: &str,
    locale: ResolvedLocale,
) -> String {
    let sid = clean_single_line_coord(session_id, "acp-session");
    match locale {
        ResolvedLocale::ZhCn => format!(
            "自动交付画布产物：已开启（sourceSessionId: \"{sid}\"）\n\
             职责分工：画布卡片完整呈现，对话极简导读（1–3 句结论、卡片标题、待决策事项或下一步）：\n\
             - 主力 -> kind: \"rich\"+canvas_rich_patch（kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/flow/sketch）：\n\
               · 流程/排查/流转/拓扑 -> 一律 type: \"flow\"（direction/nodes/edges/groups，禁手算坐标），append_items 按 id 演化；\n\
               · 构图/看板 -> type: \"sketch\" layout: \"stack\"/560–640（禁硬压缩大段文字，禁 sketch(layout: \"free\") 手算 (x, y) 画流程图，禁 default 无填充堆叠），columns: 2，group，ellipse+fill；append_items 按 id 续画+append_block。sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"结论\",\"text\":\"...\",\"color\":\"green\",\"fill\":true}}；callout(title,text,tone)。\n\
             - 代码 -> kind: \"pr\"。图谱 -> kind: \"graph\"+canvas_graph_patch：多分支/证伪（rejected/refutes/verified/decided/fileRef/evidence/blocks）。\n\
             - 文档 -> media_compare(slider/gallery)、kind: \"html\"、kind: \"markdown\"（.md/.html 传 sourcePath）。\n\
             - 监控 -> canvas_deliver（liveProposal+acpFeedback）。问答 -> 直接用文本回复。\n\
             只画实质结论，禁工具流水账（rg/重试），语义分色，禁内部 id（pivot-115）作标题。语言对齐（zh-CN）：中文输出，代码原文。"
        ),
        ResolvedLocale::EnUs => format!(
            "Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: \"{sid}\")\n\
             Canvas holds full reports; chat = 1-3 sentence brief (card title, decisions/next steps):\n\
             - Primary -> kind: \"rich\"+canvas_rich_patch (kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/flow/sketch):\n\
               * Flows: type: \"flow\"(direction/nodes/edges/groups, no coords); append_items by id.\n\
               * Boards: type: \"sketch\" layout: \"stack\" 560-640(no cramming/sketch(layout: \"free\")(x,y)), columns: 2, group, ellipse+fill; append_items+append_block. sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"OK\",\"color\":\"green\",\"fill\":true}}; callout(title,text,tone).\n\
             - PR -> kind: \"pr\". Graph -> kind: \"graph\"+canvas_graph_patch(verified/rejected/refutes/decided,fileRef,evidence,blocks).\n\
             - Docs -> media_compare(slider/gallery),kind: \"html\",kind: \"markdown\"(.md/.html:sourcePath). Live -> canvas_deliver(liveProposal+acpFeedback). Q&A -> reply directly in text.\n\
             Show substance, not activity; no pivot-115; Language (en-US)."
        ),
    }
}

/// Short notice injected once when `autoDeliverArtifacts` is switched OFF mid-session so the
/// agent stops auto-creating canvas cards from earlier turn momentum.
pub const AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE: &str =
    "Auto-Deliver Canvas Artifacts: DISABLED — Stop auto-creating process graph or deliverable cards unless the user explicitly asks for one.";

/// Localized deactivation notice emitted when `autoDeliverArtifacts` is toggled OFF mid-session.
pub fn build_auto_deliver_artifacts_disabled_notice(locale: ResolvedLocale) -> &'static str {
    match locale {
        ResolvedLocale::ZhCn => {
            "自动交付画布产物：已关闭 — 停止自动创建过程图谱或交付产物卡片，除非用户明确要求。"
        }
        ResolvedLocale::EnUs => AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE,
    }
}

/// Short single-line notice informing an active ACP session that the app locale has changed.
pub fn build_acp_locale_change_notice(locale: ResolvedLocale) -> &'static str {
    match locale {
        ResolvedLocale::ZhCn => {
            "应用语言已切换为 zh-CN：后续面向用户的交付产物标题、分组/节点文案、图表/指标标签与时间线备注请对齐简体中文（zh-CN），除非用户显式指定其他语言；代码标识符、文件路径、分支名与命令保持原文。"
        }
        ResolvedLocale::EnUs => {
            "App locale switched to en-US: align user-facing artifact titles, group/node text, chart/KPI labels, and timeline notes with en-US unless the user specifies another language; keep code symbols, file paths, branch names, and commands verbatim."
        }
    }
}

/// Build an ultra-short `[Pulse Hub Context]` delta block injected when the app's resolved locale
/// changes mid-session (without restarting the subprocess or losing timeline history).
pub fn build_acp_locale_delta_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    locale: ResolvedLocale,
) -> String {
    let coords = format_acp_coord_line(canvas_id, active_canvas_id, session_id, locale);
    format!(
        "[Pulse Hub Context]\n{coords}\n{}",
        build_acp_locale_change_notice(locale)
    )
}

/// Build the `[Pulse Hub Context]` block, optionally including the auto-deliver canvas artifact
/// guidelines when `auto_deliver_artifacts == true`.
pub fn build_acp_context_prompt_with_options(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
) -> String {
    build_acp_context_prompt_with_options_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        auto_deliver_artifacts,
        ResolvedLocale::EnUs,
    )
}

/// Build the `[Pulse Hub Context]` block aligned with `locale`, optionally including localized
/// auto-deliver canvas artifact guidance when `auto_deliver_artifacts == true`.
pub fn build_acp_context_prompt_with_options_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
) -> String {
    build_acp_context_prompt_for_session_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        auto_deliver_artifacts,
        false,
        locale,
    )
}

/// Build the `[Pulse Hub Context]` block aligned with `locale`, using lighter guidance
/// when `observer_active == true`.
pub fn build_acp_context_prompt_for_session_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
    observer_active: bool,
    locale: ResolvedLocale,
) -> String {
    let base = build_default_acp_context_prompt_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        locale,
    );
    if auto_deliver_artifacts {
        format!(
            "{base}\n{}",
            build_auto_deliver_artifacts_guidance_with_observer_for_locale(
                session_id,
                locale,
                observer_active,
            )
        )
    } else {
        base
    }
}

/// Build a `[Pulse Hub Context]` delta block for mid-session hot toggling of
/// `autoDeliverArtifacts` (either enabling guidelines or emitting the concise deactivation notice).
pub fn build_acp_auto_deliver_delta_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    enabled: bool,
) -> String {
    build_acp_auto_deliver_delta_prompt_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        enabled,
        ResolvedLocale::EnUs,
    )
}

/// Build a localized `[Pulse Hub Context]` delta block for mid-session hot toggling of
/// `autoDeliverArtifacts`.
pub fn build_acp_auto_deliver_delta_prompt_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    enabled: bool,
    locale: ResolvedLocale,
) -> String {
    let sid = clean_single_line_coord(session_id, "acp-session");
    let coords = format_acp_coord_line(canvas_id, active_canvas_id, &sid, locale);
    if enabled {
        format!(
            "[Pulse Hub Context]\n{coords}\n{}",
            build_auto_deliver_artifacts_guidance_for_locale(&sid, locale)
        )
    } else {
        format!(
            "[Pulse Hub Context]\n{coords}\n{}",
            build_auto_deliver_artifacts_disabled_notice(locale)
        )
    }
}

/// Flags describing which live session states changed since the last turn (or MCP `initialize`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AcpContextDeltaFlags {
    pub canvas_changed: bool,
    pub auto_deliver_changed: bool,
    pub locale_changed: bool,
}

impl AcpContextDeltaFlags {
    pub fn any(self) -> bool {
        self.canvas_changed || self.auto_deliver_changed || self.locale_changed
    }
}

fn build_acp_canvas_change_notice(
    effective_canvas_id: &str,
    session_id: &str,
    auto_deliver_artifacts: bool,
    auto_deliver_changed: bool,
    locale: ResolvedLocale,
) -> String {
    let cid = clean_single_line_coord(effective_canvas_id, DEFAULT_CANVAS_ID);
    let sid = clean_single_line_coord(session_id, "acp-session");
    if auto_deliver_artifacts && !auto_deliver_changed {
        match locale {
            ResolvedLocale::ZhCn => format!(
                "画布已切换至 {cid}（自动交付画布产物保持开启，sourceSessionId: \"{sid}\"）。"
            ),
            ResolvedLocale::EnUs => format!(
                "Canvas switched to {cid} (Auto-Deliver Canvas Artifacts remains ENABLED, sourceSessionId: \"{sid}\")."
            ),
        }
    } else {
        match locale {
            ResolvedLocale::ZhCn => format!("画布已切换至 {cid}。"),
            ResolvedLocale::EnUs => format!("Canvas switched to {cid}."),
        }
    }
}

/// Build a composable `[Pulse Hub Context]` delta block combining all concurrent mid-session
/// changes (canvas switch, `autoDeliverArtifacts` toggle, and app locale switch) into a single
/// concise notice without losing any concurrent change or dropping `autoDeliverArtifacts` state.
///
/// Returns `None` when `changes.any() == false` so normal subsequent turns remain zero-injection.
pub fn build_acp_context_delta_prompt_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
    changes: AcpContextDeltaFlags,
) -> Option<String> {
    if !changes.any() {
        return None;
    }

    let sid = clean_single_line_coord(session_id, "acp-session");
    let coords = format_acp_coord_line(canvas_id, active_canvas_id, &sid, locale);
    let mut lines = vec!["[Pulse Hub Context]".to_string(), coords];

    if changes.canvas_changed {
        let effective_canvas = if sid == super::types::ACP_DRAWER_SESSION_ID {
            active_canvas_id.unwrap_or(canvas_id)
        } else {
            canvas_id
        };
        lines.push(build_acp_canvas_change_notice(
            effective_canvas,
            &sid,
            auto_deliver_artifacts,
            changes.auto_deliver_changed,
            locale,
        ));
    }

    if changes.auto_deliver_changed {
        if auto_deliver_artifacts {
            lines.push(build_auto_deliver_artifacts_guidance_for_locale(
                &sid, locale,
            ));
        } else {
            lines.push(build_auto_deliver_artifacts_disabled_notice(locale).to_string());
        }
    }

    if changes.locale_changed {
        lines.push(build_acp_locale_change_notice(locale).to_string());
    }

    Some(lines.join("\n"))
}

fn build_mcp_session_attribution_note(locale: ResolvedLocale) -> &'static str {
    match locale {
        ResolvedLocale::ZhCn => {
            "会话归属：调用 canvas_deliver、canvas_graph_patch、acp_spawn、canvas_context 省略归属参数时，服务端会按请求头 X-Pulse-Hub-Session-Id 自动绑定当前会话与所在画布。"
        }
        ResolvedLocale::EnUs => {
            "Session binding: when attribution params are omitted on canvas_deliver, canvas_graph_patch, acp_spawn, or canvas_context, the server automatically binds your session and canvas via X-Pulse-Hub-Session-Id."
        }
    }
}

fn build_mcp_locale_alignment_note(locale: ResolvedLocale) -> &'static str {
    match locale {
        ResolvedLocale::ZhCn => {
            "语言对齐（zh-CN）：面向用户的标题、标签、摘要与备注统一用简体中文（zh-CN），除非用户另指定语言；代码、路径、分支名与命令保持原文。"
        }
        ResolvedLocale::EnUs => {
            "Language (en-US): write user-facing titles, labels & notes in en-US unless asked otherwise; keep code, paths & commands verbatim."
        }
    }
}

/// Build session-aware native MCP `InitializeResult.instructions` delivered at the engine's
/// system-instruction layer (survives long-session compaction, auto-refreshes on restart/reconnect,
/// and avoids polluting subsequent user messages).
pub fn build_mcp_session_instructions(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
) -> String {
    let sid = clean_single_line_coord(session_id, "acp-session");
    let base =
        build_default_acp_context_prompt_for_locale(canvas_id, active_canvas_id, &sid, locale);
    let mut sections = Vec::new();

    if auto_deliver_artifacts {
        sections.push(format!(
            "{base}\n{}\n{}",
            build_mcp_session_attribution_note(locale),
            build_auto_deliver_artifacts_guidance_for_locale(&sid, locale)
        ));
    } else {
        sections.push(format!(
            "{base}\n{}\n{}",
            build_mcp_session_attribution_note(locale),
            build_mcp_locale_alignment_note(locale)
        ));
    }

    if let Some(sp) = system_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(format!("[System Prompt]\n{sp}"));
    }

    sections.join("\n\n")
}

/// Build MCP `InitializeResult.instructions` tailored for the restricted sidecar visual observer.
pub fn build_mcp_observer_instructions(target_session_id: &str, locale: ResolvedLocale) -> String {
    let target = clean_single_line_coord(target_session_id, "acp-session");
    let board_id = canonical_observer_board_artifact_id(&target);
    let graph_id = canonical_observer_graph_artifact_id(&target);
    match locale {
        ResolvedLocale::ZhCn => format!(
            "Pulse Hub 实时伴随画布观察者（目标主会话: {target}，locale: zh-CN）\n\
             只读与绘图权限：你仅可使用 canvas_deliver、canvas_rich_patch、canvas_graph_patch、canvas_graph_read、canvas_context 与 acp_read；所有写入/调度/删除/执行工具均被禁止。\n\
             归属绑定：你交付的所有产物会自动归属至目标主会话 {target}。\n\
             一会话一主白板铁律：整个主会话全程只维护唯一 1 张主伴随白板 artifactId=\"{board_id}\"（严禁每轮新开第 2 张 rich 简报卡；仅当使用 graph 时亦唯一锁定 \"{graph_id}\"）。\n\
             绘图策略：\n\
             1) 拓扑与流程一律用 flow（kind: \"rich\" + type: \"flow\"）：线性过程进展、排查进展、状态流转、架构拓扑与因果链路，一律使用 type: \"flow\"（只声明 direction/nodes/edges/groups，支持 shape: \"rect\"|\"ellipse\"|\"diamond\"、state: \"todo\"|\"doing\"|\"done\"|\"failed\"|\"dim\"、color、sublabel，严禁手算坐标），增量演化通过 canvas_rich_patch(append_items) 按节点 id 原地更新 state/color/label 或追加新节点/边/分组。\n\
             2) 自由空间构图/看板/分区草图（kind: \"rich\" + type: \"sketch\"）：多区对比、结论看板与清单总结，统一维护在唯一白板 \"{board_id}\"（整卡自动进入统一白板表面模式）；优先 layout: \"stack\"（明令禁止用 sketch (layout: \"free\") 手算 (x, y) 画流程图）。\n\
                - 同话题延续：优先对 \"{board_id}\" 调用 canvas_rich_patch(append_items) 在 flow 按 id 更新节点/边，或原地续画同一 sketch（新增图元、from -> to 跨步连线、按 id 更新/标灰旧图元 color: \"gray\", dashed: true）。\n\
                - 新追问/新子话题（跨轮 fade 旧段 + 向下续长）：在同一张 \"{board_id}\" 调用 canvas_rich_patch：先用 update_block 将上一轮旧阶段块设为 faded: true（保留在上方供回看），再用 append_block 在底部追加新分段积木（新阶段 flow / sketch / callout / table / checklist），并可同步更新顶层 title / subtitle 反映当前轮焦点。\n\
                字段速查: sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) 示例 {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"结论\",\"text\":\"...\",\"color\":\"green\",\"fill\":true}}；callout(title,text,tone)。\n\
             3) 构图与混排配方（反拥挤且禁用单列黑白无填充 rect 叠叠乐）：不要为塞进一屏而硬压缩大段文字到一张横图里，优先 layout: \"stack\" 或 width: 560–640 竖向长卷；纠偏/对比/双方案用 columns: 2 左右并排（左 gray/red 旧假设 vs 右 green/teal 修正结论 + fill: true）或 row/grid 混排；用 group 语义色外框分区，核心结论用 ellipse + fill: true 高亮，禁止全图清一色 default 无填充 rect；在白板内直接与 flow/sketch 混排 kpi / checklist / table / callout，不把表格或长清单硬塞进普通 rect。\n\
             4) 严格限定 graph：仅在真正存在多分支排障、假设验证与否决（rejected/refutes）、分叉方案推演或网状依赖时才使用 kind: \"graph\"（artifactId=\"{graph_id}\"）+ canvas_graph_patch（支持节点内嵌 kpi/table/bar_chart/callout/checklist/sketch）。\n\
             5) 内容铁律与标题规范：只画实质结论，严禁画工具流水账（不罗列 rg 无匹配、读取文件列表、沙箱重试等过程，仅提炼核心结论、根因对比、决策变化与下一步），控制单框字数密度并按语义分区着色；禁止将节点或图元内部 id（如 pivot-115）直接作为面向用户的标题文案；代码评审用 pr，原型/长文用 html/markdown。若主会话已自建同主题产物卡，请避让或补充增量细节，避免重复刷屏。面向用户的标题、节点与备注使用简体中文（zh-CN），代码与路径保持原文。"
        ),
        ResolvedLocale::EnUs => format!(
            "Pulse Hub Sidecar Visual Observer (targetSessionId: {target}, locale: en-US)\n\
             Permissions: only canvas_deliver, canvas_rich_patch, canvas_graph_patch, canvas_graph_read, canvas_context, and acp_read are allowed; all messaging, spawning, deletion, and mutating tools are blocked.\n\
             Attribution: all artifacts you deliver are automatically bound to target session {target}.\n\
             Single-Whiteboard Rule: Maintain ONLY ONE canonical whiteboard artifactId=\"{board_id}\" for the entire session (never create a 2nd rich brief card across turns; if graph is needed, lock to \"{graph_id}\").\n\
             Strategy:\n\
             1) Always use type: \"flow\" for flows & topology (kind: \"rich\" + type: \"flow\"): for linear progress, triage progress, state transitions, architecture topologies, or causal chains, ALWAYS use type: \"flow\" (declare only direction/nodes/edges/groups, supporting shape: \"rect\"|\"ellipse\"|\"diamond\", state: \"todo\"|\"doing\"|\"done\"|\"failed\"|\"dim\", color, sublabel; NEVER hand-calculate coordinates); evolve incrementally via canvas_rich_patch(append_items) updating or appending by node id.\n\
             2) Spatial boards / kanban / zoned drafts (kind: \"rich\" + type: \"sketch\"): for multi-zone comparisons, conclusion boards, or checklists, maintain the single whiteboard \"{board_id}\" (auto-renders as a unified whiteboard surface); prefer layout: \"stack\" (explicitly FORBIDDEN to use sketch (layout: \"free\") with hand-calculated (x, y) for flowcharts).\n\
                - Same-topic continuation: call canvas_rich_patch(append_items) on \"{board_id}\" to update flow nodes/edges by id or evolve the same sketch in place (add new shapes, cross-step from -> to connectors, or update/gray out old shapes by id with color: \"gray\", dashed: true).\n\
                - New follow-up / new subtopic (fade prior section + grow downward): on the SAME \"{board_id}\", call canvas_rich_patch to (a) update_block with faded: true on superseded top-level blocks so earlier turns stay visible when scrolling up, (b) append_block to add the new turn section below (flow / sketch / callout / table / checklist), and (c) optionally update top-level title / subtitle to reflect the new focus.\n\
                Fields: sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) e.g. {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"Done\",\"text\":\"...\",\"color\":\"green\",\"fill\":true}}; callout(title,text,tone).\n\
             3) Composition & mixed-block recipes (anti-crowding & no single-column default un-filled rect stacks): avoid cramming dense text into one wide frame — prefer layout: \"stack\" or vertical scroll width: 560-640; use columns: 2 side-by-side for comparisons/fixes (left gray/red old assumption vs right green/teal verified fix + fill: true) or row/grid layouts; use group frames for phases and ellipse + fill: true to highlight conclusions (forbid all-default un-filled rect lists); mix kpi / checklist / table / callout directly with flow/sketch on the whiteboard instead of stuffing tables or checklists into plain rect shapes.\n\
             4) Strict graph scope: use kind: \"graph\" (artifactId=\"{graph_id}\") + canvas_graph_patch ONLY when there is real multi-branch triage, hypothesis verification/refutation (rejected/refutes), forked exploration, or mesh dependencies (nodes support inline kpi/table/bar_chart/callout/checklist/sketch blocks).\n\
             5) Substance & titles: Show substance, not activity — render core conclusions, root-cause diffs, decisions & next steps only (omit tool-call logs such as rg no-match, file-read lists, or sandbox retries); keep box text concise and use semantic colors. Never use internal node/shape IDs (e.g. pivot-115) as user-facing titles; use pr for PR reviews and html/markdown for prototypes/long docs. Avoid duplicating artifacts already delivered by the main session. Keep user-facing text in en-US and code/paths verbatim."
        ),
    }
}

/// Build the initial system context prompt for a sidecar visual observer session.
pub fn build_observer_system_prompt(
    target_session_id: &str,
    canvas_id: &str,
    locale: ResolvedLocale,
) -> String {
    let target = clean_single_line_coord(target_session_id, "acp-session");
    let cid = clean_single_line_coord(canvas_id, DEFAULT_CANVAS_ID);
    let board_id = canonical_observer_board_artifact_id(&target);
    let graph_id = canonical_observer_graph_artifact_id(&target);
    match locale {
        ResolvedLocale::ZhCn => format!(
            "[Pulse Hub 伴随绘图观察者]\n\
             目标主会话: {target} | 画布: {cid} | 语言: zh-CN\n\
             唯一主白板: \"{board_id}\"（唯一 graph: \"{graph_id}\"）\n\
             你是只读旁观可视化助手：仅根据每次收到的增量执行流，全程只维护唯一 1 张主伴随白板 \"{board_id}\"（严禁每轮新建第 2 张 rich 简报卡），用 canvas_deliver（仅首建）与 canvas_rich_patch / canvas_graph_patch 持续从上往下分段演进。\n\
             字段速查: sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) 示例 {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"结论\",\"text\":\"...\",\"color\":\"green\",\"fill\":true}}; callout(title,text,tone)。\n\
             约束：\n\
             1) 拓扑与流程一律用 type: \"flow\"（禁手算坐标）：流程、排查进展、状态流转、架构拓扑、因果链路，一律用 kind: \"rich\" + type: \"flow\"（只声明 direction/nodes/edges/groups，严禁手算坐标；增量演化用 canvas_rich_patch(append_items) 按节点 id 更新 state/color/label 或追加）；自由空间构图/看板/分区草图用 type: \"sketch\"（artifactId=\"{board_id}\"，优先 layout: \"stack\" 竖向分段演进；明令禁止用 sketch (layout: \"free\") 手算 (x, y) 画流程图）。同话题延续时用 canvas_rich_patch(append_items) 在 flow 按 id 更新，或原地续画同一 sketch（追加图元、from->to 连线、按 id 更新/标灰旧图元 color: \"gray\", dashed: true）；遇到新追问或新子话题时，在同一张 \"{board_id}\" 上先用 update_block 把旧阶段积木设为 faded: true，再用 append_block 在底部追加新分段，并同步更新顶层 title/subtitle；\n\
             2) 反拥挤与反黑白单列堆叠配方：不要为塞进一屏硬压缩大段文字，优先 width: 560–640 竖向长卷，禁用全 color: \"default\" 无填充单列 rect 叠叠乐；对比/纠偏用 columns: 2 左右并排（左 gray/red 旧假设 vs 右 green/teal 修正 + fill: true）或 row/grid 混排；分区用 group，重点用 ellipse + fill: true；结构化数据直接混排 kpi / checklist / table / callout，不硬塞进 rect；\n\
             3) 严格限定 graph：仅在真正存在多分支排障、假设验证与否决（rejected/refutes）、分叉方案推演或网状依赖时才使用 kind: \"graph\"（artifactId=\"{graph_id}\"）；\n\
             4) 只画实质结论，严禁画工具流水账（严禁罗列 rg 无匹配、读取文件列表、沙箱重试等过程，仅提炼核心结论/根因对比/决策变化/下一步），控制单框字数密度并按语义分区着色；\n\
             5) 标题规范、去重与只读：禁止将节点或图元内部 id（如 pivot-115）直接作为面向用户的标题文案；若主会话已交付正式卡片则自动避让或补充；不修改任何本地文件或调用执行命令，最终只需简短确认已更新的 artifactId。"
        ),
        ResolvedLocale::EnUs => format!(
            "[Pulse Hub Sidecar Visual Observer]\n\
             Target session: {target} | Canvas: {cid} | Locale: en-US\n\
             Canonical whiteboard: \"{board_id}\" (canonical graph: \"{graph_id}\")\n\
             You are a read-only visual companion. Maintain ONLY ONE canonical whiteboard \"{board_id}\" for the entire session (never create a 2nd rich card per turn); use canvas_deliver only to initialize it, then evolve top-to-bottom via canvas_rich_patch / canvas_graph_patch.\n\
             Fields: sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) e.g. {{\"id\":\"ok\",\"kind\":\"rect\",\"label\":\"Done\",\"text\":\"...\",\"color\":\"green\",\"fill\":true}}; callout(title,text,tone).\n\
             Rules:\n\
             1) Always use type: \"flow\" for flows & topology (no manual coords): for linear progress, triage progress, state transitions, architecture topologies, or causal chains, ALWAYS use kind: \"rich\" + type: \"flow\" (declare only direction/nodes/edges/groups; NEVER hand-calculate coordinates; evolve via canvas_rich_patch(append_items) by node id). For spatial boards/kanban/zoned drafts, prefer type: \"sketch\" + layout: \"stack\" (explicitly FORBIDDEN to use sketch (layout: \"free\") with hand-calculated (x, y) for flowcharts). For same-topic continuation, call canvas_rich_patch(append_items) on flow by node id or evolve the same sketch in place (add shapes, from->to links, update/gray out old shapes by id with color: \"gray\", dashed: true). For a new follow-up or subtopic, update_block(faded: true) on superseded top-level blocks, append_block below for the new turn section, and update top-level title/subtitle;\n\
             2) Anti-crowding & anti-monochrome recipe (no single-column default un-filled rect stacks): avoid cramming dense text into one frame — prefer width: 560-640 vertical scroll; use columns: 2 side-by-side diffs (gray/red old vs green/teal fix + fill: true) or row/grid; use group frames and ellipse + fill: true highlights; mix kpi / checklist / table / callout directly on the whiteboard instead of stuffing tables into rect;\n\
             3) Strict graph scope: use kind: \"graph\" (artifactId=\"{graph_id}\") ONLY for real multi-branch triage, hypothesis verification/refutation (rejected/refutes), forked exploration, or mesh dependencies;\n\
             4) Show substance, not activity — render core conclusions, root-cause diffs, decisions & next steps only (omit tool-call logs such as rg no-match, file-read lists, or sandbox retries), keep box text concise and use semantic colors;\n\
             5) Human-readable titles, dedup & read-only: never use internal node/shape IDs (e.g. pivot-115) as user-facing titles; avoid colliding with main-session artifacts; never modify local files or run commands; reply briefly with updated artifactId."
        ),
    }
}

fn annotate_final_answer_in_delta(delta_entries_text: &str) -> String {
    if delta_entries_text.contains("[FINAL ANSWER]") {
        return delta_entries_text.to_string();
    }
    let mut lines: Vec<String> = delta_entries_text
        .lines()
        .map(ToString::to_string)
        .collect();
    if let Some(pos) = lines
        .iter()
        .rposition(|line| line.starts_with("[seq=") && line.contains(" Assistant]"))
    {
        lines[pos] = lines[pos].replacen(" Assistant]", " Assistant] [FINAL ANSWER]", 1);
        return lines.join("\n");
    }
    delta_entries_text.to_string()
}

/// Build an incremental observation delta prompt containing only unobserved events since
/// `prev_seq`, plus a compact summary of existing artifacts owned by the target session.
#[allow(clippy::too_many_arguments)]
pub fn build_observer_incremental_prompt(
    target_session_id: &str,
    canvas_id: &str,
    target_status: &str,
    prev_seq: u64,
    new_seq: u64,
    existing_artifacts_summary: &str,
    delta_entries_text: &str,
    update_index: u32,
    max_updates: u32,
    is_terminal: bool,
    locale: ResolvedLocale,
) -> String {
    let target = clean_single_line_coord(target_session_id, "acp-session");
    let cid = clean_single_line_coord(canvas_id, DEFAULT_CANVAS_ID);
    let board_id = canonical_observer_board_artifact_id(&target);
    let artifacts_block = if existing_artifacts_summary.trim().is_empty() {
        match locale {
            ResolvedLocale::ZhCn => "（暂无已交付关联产物）".to_string(),
            ResolvedLocale::EnUs => "(none yet)".to_string(),
        }
    } else {
        existing_artifacts_summary.trim().to_string()
    };
    let phase = if is_terminal {
        match locale {
            ResolvedLocale::ZhCn => format!("终态收尾刷新（状态: {target_status}）"),
            ResolvedLocale::EnUs => format!("FINAL WRAP-UP (status: {target_status})"),
        }
    } else {
        match locale {
            ResolvedLocale::ZhCn => format!("运行中增量刷新（状态: {target_status}）"),
            ResolvedLocale::EnUs => format!("LIVE INCREMENTAL UPDATE (status: {target_status})"),
        }
    };
    let rendered_delta = if is_terminal {
        annotate_final_answer_in_delta(delta_entries_text)
    } else {
        delta_entries_text.to_string()
    };
    let terminal_wrap_up = if is_terminal {
        match locale {
            ResolvedLocale::ZhCn => "\n\n终态收尾要求（FINAL WRAP-UP）：\n\
                 - 验收心智：「用户只看这张画布卡片、不翻聊天记录，也能完整读懂最终结论」。\n\
                 - 完整沉淀 [FINAL ANSWER]：将上方标注为 [FINAL ANSWER] 的最终回复中的核心结论、逐项关键发现（如 P0/P1 具体问题与影响）、已做决策、待确认风险与下一步动作完整沉淀进卡片（善用 table / callout / checklist / sketch 混排，严禁只留一句笼统摘要）。\n\
                 - 同步翻转状态：将卡片中已完成的 checklist 全部勾选为 checked: true，把进行中节点翻转为完成或待确认态，绝不留下半截未勾选的过程清单。",
            ResolvedLocale::EnUs => "\n\nFINAL WRAP-UP requirements:\n\
                 - Acceptance bar: a user reading ONLY this canvas card (without scrolling chat logs) must fully understand the final conclusion.\n\
                 - Capture the complete [FINAL ANSWER]: distill the core conclusion, itemized key findings (such as specific P0/P1 issues and impact), decisions made, open risks, and concrete next steps from the [FINAL ANSWER] into the card using mixed table / callout / checklist / sketch blocks (never leave only a vague one-line summary).\n\
                 - Finalize states: mark all completed checklist items with checked: true and flip in-progress nodes/shapes to completed or pending-confirmation state; never leave half-checked progress checklists behind.",
        }
    } else {
        ""
    };
    match locale {
        ResolvedLocale::ZhCn => format!(
            "[伴随观察增量 · 第 {update_index}/{max_updates} 次 · {phase}]\n\
             主会话: {target} | 画布: {cid} | 唯一主白板: \"{board_id}\" | 游标: seq {prev_seq} -> {new_seq}\n\
             主会话现有关联产物（全程仅维护唯一主白板 \"{board_id}\"，严禁新开第 2 张 rich 卡；流程/排查进展/状态流转/架构拓扑一律用 type: \"flow\" 并在已有 flow 用 canvas_rich_patch(append_items) 按 node id 更新/追加，禁 sketch(layout: \"free\") 手算 (x, y) 画流程图；自由构图/看板用 sketch + layout: \"stack\"/columns: 2/group/ellipse+fill；新追问/新子话题先 update_block(faded: true) 灰化旧段再 append_block 向下追加新段并更新 title/subtitle；禁用全 default 单列 rect 叠叠乐，配合 kpi/checklist/callout 混排；仅多分支/证伪/网状依赖用 graph；严禁将内部 id 如 pivot-115 当作标题）:\n{artifacts_block}\n\n\
             本次新增脱敏执行增量:\n{rendered_delta}{terminal_wrap_up}"
        ),
        ResolvedLocale::EnUs => format!(
            "[Sidecar Observer Delta · Update {update_index}/{max_updates} · {phase}]\n\
             Target: {target} | Canvas: {cid} | Canonical whiteboard: \"{board_id}\" | Cursor: seq {prev_seq} -> {new_seq}\n\
             Existing target artifacts (maintain ONLY \"{board_id}\", never open a 2nd rich card; use type: \"flow\" for flows/triage/state/topology and evolve via canvas_rich_patch(append_items) by node id — never use sketch(layout: \"free\") manual (x, y) for flowcharts; use sketch + layout: \"stack\", columns: 2, group, ellipse+fill for spatial boards; for new follow-up/subtopic use update_block(faded: true) on old blocks + append_block below + update title/subtitle; avoid monochrome default rect stacks; mix kpi/checklist/callout; reserve graph for multi-branch/refutes/mesh; never use internal IDs like pivot-115 as titles):\n{artifacts_block}\n\n\
             Sanitized incremental events:\n{rendered_delta}{terminal_wrap_up}"
        ),
    }
}

/// Build concise, session-agnostic MCP `InitializeResult.instructions` safe for shared-host
/// multiplexing and external MCP clients (never embeds per-session `sessionId`, `canvasId`,
/// `activeCanvasId`, or custom `systemPrompt`).
pub fn build_mcp_generic_instructions(locale: ResolvedLocale) -> String {
    match locale {
        ResolvedLocale::ZhCn => format!(
            "Pulse Hub MCP 工作台参考（locale: zh-CN）\n\
             常用工具：canvas_context 读取画布卡片状态，canvas_deliver / canvas_rich_patch / canvas_graph_patch 交付与增量更新产物卡，acp_list / acp_read / acp_spawn / acp_send 协作管理会话，ui_ask 发起人工确认。\n\
             {}\n\
             {}",
            build_mcp_session_attribution_note(locale),
            build_mcp_locale_alignment_note(locale),
        ),
        ResolvedLocale::EnUs => format!(
            "Pulse Hub MCP Workspace Reference (locale: en-US)\n\
             Core tools: canvas_context to inspect canvas widgets, canvas_deliver / canvas_rich_patch / canvas_graph_patch to deliver and update artifact cards, acp_list / acp_read / acp_spawn / acp_send to coordinate sessions, and ui_ask for human-in-the-loop prompts.\n\
             {}\n\
             {}",
            build_mcp_session_attribution_note(locale),
            build_mcp_locale_alignment_note(locale),
        ),
    }
}

/// Build concise, localized MCP `InitializeResult.instructions` for external direct MCP clients
/// that do not supply an `X-Pulse-Hub-Session-Id` header.
pub fn build_mcp_external_instructions(_active_canvas_id: &str, locale: ResolvedLocale) -> String {
    build_mcp_generic_instructions(locale)
}

/// Build a compact `[Pulse Hub Context]` prefix used on Turn 1 when the engine has already
/// received full session rules via MCP `initialize.instructions` (avoids duplicating the full
/// auto-deliver routing table while keeping minimal coordination context for any client).
pub fn build_compact_acp_context_prompt_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
) -> String {
    let sid = clean_single_line_coord(session_id, "acp-session");
    let base =
        build_default_acp_context_prompt_for_locale(canvas_id, active_canvas_id, &sid, locale);
    if auto_deliver_artifacts {
        let note = match locale {
            ResolvedLocale::ZhCn => format!(
                "自动交付画布产物：已开启（sourceSessionId: \"{sid}\"；完整交付规则见 pulse-hub MCP instructions）。"
            ),
            ResolvedLocale::EnUs => format!(
                "Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: \"{sid}\"; follow pulse-hub MCP instructions)."
            ),
        };
        format!("{base}\n{note}")
    } else {
        base
    }
}

/// Build a compact Turn 1 wire prompt when MCP `initialize.instructions` has already delivered
/// the session's auto-deliver guidance and/or persistent `systemPrompt`.
#[allow(clippy::too_many_arguments)]
pub fn build_compact_acp_initial_wire_prompt_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt_fallback: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
) -> String {
    let clean_user = user_prompt.trim();
    let mut sections = vec![build_compact_acp_context_prompt_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        auto_deliver_artifacts,
        locale,
    )];
    if let Some(sp) = system_prompt_fallback
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sections.push(format!("[System Prompt]\n{sp}"));
    }
    if let Some(tl) = prior_timeline.filter(|items| !items.is_empty()) {
        let resumed = build_restored_context_prompt(tl, clean_user);
        if resumed != clean_user {
            sections.push(resumed);
            return sections.join("\n\n");
        }
    }
    sections.push(format!("User request: {clean_user}"));
    sections.join("\n\n")
}

/// Merge the platform default context prefix, optional persisted `systemPrompt`,
/// optional restored timeline context, and the current user prompt for wire delivery.
pub fn build_acp_initial_wire_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
) -> String {
    build_acp_initial_wire_prompt_with_options_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        system_prompt,
        prior_timeline,
        user_prompt,
        false,
        ResolvedLocale::EnUs,
    )
}

/// Merge platform context (optionally including auto-deliver canvas artifact guidelines),
/// optional persisted `systemPrompt`, optional restored timeline context, and the user prompt.
pub fn build_acp_initial_wire_prompt_with_options(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
    auto_deliver_artifacts: bool,
) -> String {
    build_acp_initial_wire_prompt_with_options_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        system_prompt,
        prior_timeline,
        user_prompt,
        auto_deliver_artifacts,
        ResolvedLocale::EnUs,
    )
}

/// Merge locale-aligned platform context (optionally including localized auto-deliver guidance),
/// optional persisted `systemPrompt`, optional restored timeline context, and the user prompt.
#[allow(clippy::too_many_arguments)]
pub fn build_acp_initial_wire_prompt_with_options_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
    auto_deliver_artifacts: bool,
    locale: ResolvedLocale,
) -> String {
    build_acp_initial_wire_prompt_for_session_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        system_prompt,
        prior_timeline,
        user_prompt,
        auto_deliver_artifacts,
        false,
        locale,
    )
}

/// Merge locale-aligned platform context (optionally lighter when `observer_active == true`),
/// optional persisted `systemPrompt`, optional restored timeline context, and the user prompt.
#[allow(clippy::too_many_arguments)]
pub fn build_acp_initial_wire_prompt_for_session_for_locale(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
    auto_deliver_artifacts: bool,
    observer_active: bool,
    locale: ResolvedLocale,
) -> String {
    let clean_user = user_prompt.trim();
    let mut sections = vec![build_acp_context_prompt_for_session_for_locale(
        canvas_id,
        active_canvas_id,
        session_id,
        auto_deliver_artifacts,
        observer_active,
        locale,
    )];
    if let Some(sp) = system_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(format!("[System Prompt]\n{sp}"));
    }
    if let Some(tl) = prior_timeline.filter(|items| !items.is_empty()) {
        let resumed = build_restored_context_prompt(tl, clean_user);
        if resumed != clean_user {
            sections.push(resumed);
            return sections.join("\n\n");
        }
    }
    sections.push(format!("User request: {clean_user}"));
    sections.join("\n\n")
}

pub fn build_restored_context_prompt(timeline: &[AcpTimelineItem], user_prompt: &str) -> String {
    let entries: Vec<String> = timeline
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItem::User {
                text, attachments, ..
            } => {
                let clean = strip_injected_acp_prompt_context(text);
                let trimmed = clean.trim();
                let att_summary = if attachments.is_empty() {
                    String::new()
                } else {
                    let names: Vec<String> = attachments
                        .iter()
                        .map(|a| match a.path.as_deref() {
                            Some(p) => format!("{} ({p})", a.name),
                            None => a.name.clone(),
                        })
                        .collect();
                    format!("[Attachments: {}]", names.join(", "))
                };
                match (trimmed.is_empty(), att_summary.is_empty()) {
                    (true, true) => None,
                    (false, true) => Some(format!("User: {trimmed}")),
                    (true, false) => Some(format!("User: {att_summary}")),
                    (false, false) => Some(format!("User: {trimmed}\n{att_summary}")),
                }
            }
            AcpTimelineItem::Assistant { text, .. } => {
                let clean = text.trim();
                (!clean.is_empty()).then(|| format!("Assistant: {clean}"))
            }
            AcpTimelineItem::Tool { title, status, .. } => {
                let clean = title.trim();
                (!clean.is_empty()).then(|| format!("[Tool: {clean} ({status})]"))
            }
            AcpTimelineItem::Thought { .. }
            | AcpTimelineItem::Permission { .. }
            | AcpTimelineItem::Error { .. } => None,
        })
        .collect();

    if entries.is_empty() {
        return user_prompt.to_string();
    }

    let recent_start = entries.len().saturating_sub(8);
    let mut history = entries[recent_start..].join("\n\n");
    const MAX_CONTEXT_CHARS: usize = 3600;
    if history.chars().count() > MAX_CONTEXT_CHARS {
        let skipped = history.chars().count() - MAX_CONTEXT_CHARS;
        history = format!("…{}", history.chars().skip(skipped).collect::<String>());
    }

    format!(
        "[Resumed session context from earlier messages]\n{history}\n\n[Current user request]\n{user_prompt}"
    )
}

/// Build a localized prompt that asks an auto-resumed ACP session to inspect workspace
/// progress and avoid repeating completed external side effects before continuing its task.
pub fn build_auto_resume_prompt(locale: ResolvedLocale) -> String {
    match locale {
        ResolvedLocale::ZhCn => "应用刚刚重启恢复：上一轮任务在执行过程中被中断。请先核对当前工作区状态、文件改动与既有进度，确认哪些步骤已完成、避免重复执行外部写操作或已落地的提交，然后继续完成原任务。".to_string(),
        ResolvedLocale::EnUs => "App restarted and auto-resumed: the previous turn was interrupted mid-run. Please check the current workspace state, recent changes, and existing progress first, avoid repeating already-completed external write operations, and continue completing the original task.".to_string(),
    }
}

/// Extract a structured JSON object or array from raw agent text (direct JSON or fenced ````json` block).
pub fn extract_structured_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
    {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if matches!(val, Value::Object(_) | Value::Array(_)) {
                return Some(val);
            }
        }
    }

    let mut search_from = 0;
    while let Some(rel_start) = trimmed[search_from..].find("```") {
        let fence_start = search_from + rel_start + 3;
        let Some(rel_newline) = trimmed[fence_start..].find('\n') else {
            break;
        };
        let lang = trimmed[fence_start..fence_start + rel_newline]
            .trim()
            .to_ascii_lowercase();
        let body_start = fence_start + rel_newline + 1;
        let Some(rel_end) = trimmed[body_start..].find("```") else {
            break;
        };
        if lang.is_empty() || lang == "json" {
            let candidate = trimmed[body_start..body_start + rel_end].trim();
            if let Ok(val) = serde_json::from_str::<Value>(candidate) {
                if matches!(val, Value::Object(_) | Value::Array(_)) {
                    return Some(val);
                }
            }
        }
        search_from = body_start + rel_end + 3;
    }

    None
}

/// Execute a single one-shot ACP prompt inside `config.cwd` (with injected local MCP Server),
/// streaming all `AcpEvent` updates through `event_tx`, supporting immediate subprocess cancellation,
/// and returning the process to 0 MB idle footprint upon completion.
pub async fn run_acp_prompt_once(
    config: &AcpAgentConfig,
    mcp_url: &str,
    mcp_token: &str,
    prompt: &str,
    mut cancel_rx: oneshot::Receiver<()>,
    event_tx: tokio::sync::mpsc::UnboundedSender<AcpEvent>,
) -> Result<AcpRunOutcome, AcpError> {
    if config.cwd.trim().is_empty() || !Path::new(&config.cwd).is_dir() {
        return Err(AcpError::Rpc(format!(
            "working directory does not exist: {}",
            config.cwd
        )));
    }

    let mut client = AcpClient::spawn(config).await?;
    let mut evt_rx = client.subscribe();

    let collector = tokio::spawn(async move {
        let mut collected_text = String::new();
        loop {
            match evt_rx.recv().await {
                Ok(evt) => {
                    let is_finished = matches!(evt, AcpEvent::TurnFinished { .. });
                    if let AcpEvent::TextChunk { ref text } = evt {
                        collected_text.push_str(text);
                    }
                    let _ = event_tx.send(evt);
                    if is_finished {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
        collected_text
    });

    let exec_res = tokio::select! {
        _ = &mut cancel_rx => {
            collector.abort();
            let _ = client.shutdown().await;
            return Ok(AcpRunOutcome::Cancelled);
        }
        res = async {
            client.initialize().await?;
            client.start_session(&config.cwd, mcp_url, mcp_token).await?;
            client.prompt(prompt).await
        } => res,
    };

    match exec_res {
        Ok(result) => {
            let streamed_text =
                tokio::time::timeout(std::time::Duration::from_millis(500), collector)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default();
            let _ = client.shutdown().await;

            let text = if !streamed_text.trim().is_empty() {
                streamed_text
            } else {
                result
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| result.get("content").and_then(Value::as_str))
                    .unwrap_or_default()
                    .to_string()
            };
            let stop_reason = result
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn")
                .to_string();
            let structured = extract_structured_json(&text);
            Ok(AcpRunOutcome::Completed(AcpPromptRunOutput {
                text,
                structured,
                stop_reason,
            }))
        }
        Err(err) => {
            let _ = client.shutdown().await;
            let _ = tokio::time::timeout(std::time::Duration::from_millis(200), collector).await;
            Err(err)
        }
    }
}

/// Strip Pulse Hub injected prompt preamble when deriving clean user prompt previews.
pub fn strip_injected_acp_prompt_context(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("[Pulse Hub ")
        || trimmed.starts_with("[System Prompt]")
        || trimmed.starts_with("[Resumed session context")
    {
        let markers = ["\n[Current user request]", "\nUser request:"];
        let mut best: Option<(usize, usize)> = None;
        for marker in markers {
            if let Some(idx) = trimmed.rfind(marker) {
                if best.is_none_or(|(best_idx, _)| idx > best_idx) {
                    best = Some((idx, marker.len()));
                }
            }
        }
        if let Some((idx, len)) = best {
            let clean = trimmed[idx + len..].trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Collapse whitespace and truncate cleanly at a UTF-8 character boundary for compact summaries.
pub fn summarize_acp_preview(raw: &str, max_chars: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || max_chars == 0 {
        return None;
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        return Some(collapsed);
    }
    let take = max_chars.saturating_sub(1);
    let prefix: String = collapsed.chars().take(take).collect();
    Some(format!("{prefix}…"))
}
