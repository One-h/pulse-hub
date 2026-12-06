import radarManifestRaw from '../../widgets/com.pulsehub.pulse-radar/manifest.json?raw';
import radarLogicJs from '../../widgets/com.pulsehub.pulse-radar/logic.js?raw';
import radarViewJs from '../../widgets/com.pulsehub.pulse-radar/view.js?raw';

import metricsManifestRaw from '../../widgets/com.pulsehub.service-metrics/manifest.json?raw';
import metricsLogicJs from '../../widgets/com.pulsehub.service-metrics/logic.js?raw';
import metricsViewJs from '../../widgets/com.pulsehub.service-metrics/view.js?raw';

import focusManifestRaw from '../../widgets/com.pulsehub.focus-clock/manifest.json?raw';
import focusLogicJs from '../../widgets/com.pulsehub.focus-clock/logic.js?raw';
import focusViewJs from '../../widgets/com.pulsehub.focus-clock/view.js?raw';

import memoryManifestRaw from '../../widgets/com.pulsehub.memory-gauge/manifest.json?raw';
import memoryLogicJs from '../../widgets/com.pulsehub.memory-gauge/logic.js?raw';
import memoryViewJs from '../../widgets/com.pulsehub.memory-gauge/view.js?raw';

import gitManifestRaw from '../../widgets/com.pulsehub.git-status/manifest.json?raw';
import gitLogicJs from '../../widgets/com.pulsehub.git-status/logic.js?raw';
import gitViewJs from '../../widgets/com.pulsehub.git-status/view.js?raw';

import githubRepoManifestRaw from '../../widgets/com.pulsehub.github-repo/manifest.json?raw';
import githubRepoLogicJs from '../../widgets/com.pulsehub.github-repo/logic.js?raw';
import githubRepoViewJs from '../../widgets/com.pulsehub.github-repo/view.js?raw';

import webhookManifestRaw from '../../widgets/com.pulsehub.webhook-alerts/manifest.json?raw';
import webhookLogicJs from '../../widgets/com.pulsehub.webhook-alerts/logic.js?raw';
import webhookViewJs from '../../widgets/com.pulsehub.webhook-alerts/view.js?raw';

import opsCockpitManifestRaw from '../../widgets/com.pulsehub.ops-cockpit/manifest.json?raw';
import opsCockpitLogicJs from '../../widgets/com.pulsehub.ops-cockpit/logic.js?raw';
import opsCockpitViewJs from '../../widgets/com.pulsehub.ops-cockpit/view.js?raw';

import sprintManifestRaw from '../../widgets/com.pulsehub.sprint-planner/manifest.json?raw';
import sprintLogicJs from '../../widgets/com.pulsehub.sprint-planner/logic.js?raw';
import sprintViewHtml from '../../widgets/com.pulsehub.sprint-planner/view.html?raw';

import heatmapManifestRaw from '../../widgets/com.pulsehub.activity-heatmap/manifest.json?raw';
import heatmapLogicJs from '../../widgets/com.pulsehub.activity-heatmap/logic.js?raw';
import heatmapViewJs from '../../widgets/com.pulsehub.activity-heatmap/view.js?raw';

import scratchpadManifestRaw from '../../widgets/com.pulsehub.quick-scratchpad/manifest.json?raw';
import scratchpadLogicJs from '../../widgets/com.pulsehub.quick-scratchpad/logic.js?raw';
import scratchpadViewHtml from '../../widgets/com.pulsehub.quick-scratchpad/view.html?raw';

import kanbanManifestRaw from '../../widgets/com.pulsehub.mini-kanban/manifest.json?raw';
import kanbanLogicJs from '../../widgets/com.pulsehub.mini-kanban/logic.js?raw';
import kanbanViewHtml from '../../widgets/com.pulsehub.mini-kanban/view.html?raw';

import briefingManifestRaw from '../../widgets/com.pulsehub.daily-briefing/manifest.json?raw';
import briefingLogicJs from '../../widgets/com.pulsehub.daily-briefing/logic.js?raw';
import briefingViewJs from '../../widgets/com.pulsehub.daily-briefing/view.js?raw';

import agentRadarManifestRaw from '../../widgets/com.pulsehub.agent-radar/manifest.json?raw';
import agentRadarLogicJs from '../../widgets/com.pulsehub.agent-radar/logic.js?raw';
import agentRadarViewJs from '../../widgets/com.pulsehub.agent-radar/view.js?raw';

import {
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeRenderedBox,
  totalChromeHeight,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../canvas-runtime/cardGeometry';
import { snapToGrid } from '../canvas-runtime/Viewport';
import type {
  CanvasLayoutItem,
  WidgetBundleDto,
  WidgetManifest,
  WidgetPackage,
  WidgetSize,
} from '../generated/protocol';

export interface BuiltinWidgetEntry {
  id: string;
  title: string;
  description: string;
  sourceSummary: string;
  tokenNotes: string;
  highlights?: string[];
  starter: boolean;
  package: WidgetPackage;
}

function buildPackage(
  manifestRaw: string,
  logicJs: string,
  viewJs: string,
  viewHtml?: string,
): WidgetPackage {
  const manifest = JSON.parse(manifestRaw) as WidgetManifest;
  return {
    manifest,
    logicJs,
    viewJs,
    ...(viewHtml !== undefined ? { viewHtml } : {}),
  };
}

export const BUILTIN_WIDGET_CATALOG: BuiltinWidgetEntry[] = [
  {
    id: 'com.pulsehub.pulse-radar',
    title: 'CPU 脉冲波形雷达',
    description: '本地原生 CPU 占用趋势波形与阈值告警脉冲，基于 OffscreenCanvas 沙箱按需渲染。',
    sourceSummary: 'system_metrics (cpu) + Push',
    tokenNotes: '消费 meta.tokens (accent / danger / surface / fontMono)，支持 overrideBg / overrideAccent',
    starter: true,
    package: buildPackage(radarManifestRaw, radarLogicJs, radarViewJs),
  },
  {
    id: 'com.pulsehub.service-metrics',
    title: '系统与总线指标卡',
    description: '高信息密度结构化指标卡，展示原生 CPU 核心数、内存占用与 Push 延迟快照。',
    sourceSummary: 'system_metrics (cpu, memory) + Push',
    tokenNotes: '消费 CSS --ph-* Design Tokens，支持 overrideBg / overrideAccent / overrideBorder',
    starter: true,
    package: buildPackage(metricsManifestRaw, metricsLogicJs, metricsViewJs),
  },
  {
    id: 'com.pulsehub.focus-clock',
    title: '专注番茄钟与工作室时钟',
    description: '高精度表盘与专注进度圆环，仅在收到 focus.timer 状态更新时过渡动画并自动停表 0 FPS。',
    sourceSummary: 'Push (focus.timer / system.pulse)',
    tokenNotes: '消费 meta.tokens (accent / success / warning / surfaceElevated)，支持 overrideBg / overrideAccent',
    starter: false,
    package: buildPackage(focusManifestRaw, focusLogicJs, focusViewJs),
  },
  {
    id: 'com.pulsehub.memory-gauge',
    title: 'SVG 环形内存仪表盘',
    description: '矢量双环内存容量与负载压力仪表盘，纯静态 SVG + CSS 变量过渡，静止 0 FPS 零开销。',
    sourceSummary: 'system_metrics (memory, cpu)',
    tokenNotes: '直接绑定 --ph-* CSS Tokens（主题切换瞬时变色），支持 config / state 颜色覆盖',
    starter: false,
    package: buildPackage(memoryManifestRaw, memoryLogicJs, memoryViewJs),
  },
  {
    id: 'com.pulsehub.git-status',
    title: 'Git 仓库状态监视卡',
    description: '通过声明式 local_command 安全执行 git status（支持 {{config:repoPath}} 与动态刷新周期），实时呈现分支与改动文件。',
    sourceSummary: 'local_command (git)',
    tokenNotes: '消费 --ph-* Tokens 与语义状态色（clean/dirty），支持折叠「外观覆盖」颜色选择',
    starter: false,
    package: buildPackage(gitManifestRaw, gitLogicJs, gitViewJs),
  },
  {
    id: 'com.pulsehub.github-repo',
    title: 'GitHub 仓库监控卡（Config 引擎示例）',
    description: '演示 required 待配置引导态、{{config:repoSlug}} URL 模板（锁定 api.github.com）、format: secret 密钥绑定与动态刷新周期。',
    sourceSummary: 'http_poll (api.github.com)',
    tokenNotes: '内置 required 校验与加密密钥选择，支持 enum、min/max 与外观覆盖颜色选择器',
    starter: false,
    package: buildPackage(githubRepoManifestRaw, githubRepoLogicJs, githubRepoViewJs),
  },
  {
    id: 'com.pulsehub.webhook-alerts',
    title: 'Webhook 与告警动态流',
    description: '结合 http_poll 本地网关健康探针与多主题 Push 事件流，汇总 CI 构建与告警时间线。',
    sourceSummary: 'http_poll + Push (alerts.webhook / ci.build)',
    tokenNotes: '消费 --ph-* Tokens（danger / warning / success），支持 overrideBg / overrideAccent',
    starter: false,
    package: buildPackage(webhookManifestRaw, webhookLogicJs, webhookViewJs),
  },
  {
    id: 'com.pulsehub.ops-cockpit',
    title: '服务运维驾驶舱（Rich Blocks）',
    description: 'Rich Block Schema 示范卡片，组合 KPI、进度条、趋势图、状态矩阵、表格、日志、Markdown、图片与可持久化待办清单。',
    sourceSummary: 'system_metrics + Push (ops.cockpit / ci.build)',
    tokenNotes: '全量积木消费 --ph-* Tokens 与 --ph-card-* 卡片级覆盖，静止 0 FPS',
    starter: false,
    package: buildPackage(opsCockpitManifestRaw, opsCockpitLogicJs, opsCockpitViewJs),
  },
  {
    id: 'com.pulsehub.sprint-planner',
    title: 'Sprint 交互日程微应用',
    description: '运行于零权限隔离 <iframe sandbox="allow-scripts"> 的单文件 HTML/CSS/JS 微应用，支持交互日历、待办持久化和 postMessage Action 触发。',
    sourceSummary: 'Push (focus.timer / system.pulse) + Interactive HTML',
    tokenNotes: '自动实时同步全套 --ph-* CSS Variables（主题切换零重载），支持 overrideBg / overrideAccent',
    highlights: ['交互日历', '待办持久化', 'http_webhook 确认流'],
    starter: false,
    package: buildPackage(sprintManifestRaw, sprintLogicJs, '', sprintViewHtml),
  },
  {
    id: 'com.pulsehub.activity-heatmap',
    title: '交互活动热力图 & 时间轴',
    description: '展示 canvas-worker onPointer 完整交互：Hover 悬浮数值提示、Click 固定时段与切换指标系列（CPU/内存/专注），拖拽时间轴框选区间并实时计算 avg/peak。',
    sourceSummary: 'system_metrics + Push (focus.timer)',
    tokenNotes: '全量消费 meta.tokens（4 套主题实时重绘），静止状态自动回落 0 FPS',
    highlights: ['Hover Tooltip', 'Click 固定/切换系列', 'Drag 区间统计'],
    starter: false,
    package: buildPackage(heatmapManifestRaw, heatmapLogicJs, heatmapViewJs),
  },
  {
    id: 'com.pulsehub.quick-scratchpad',
    title: 'Markdown 速记便签微应用',
    description: '运行于严格隔离沙箱的单文件 Markdown 便签应用：支持编辑/渲染切换、标签置顶分页、一键复制，并通过 postMessage 将片段发布到总线 notes.updated。',
    sourceSummary: 'Bus Action (notes.updated) + Push (focus.timer)',
    tokenNotes: '零外部 CDN 依赖，自动继承 --ph-* 主题变量并支持 overrideBg / overrideAccent',
    highlights: ['Markdown 编辑/预览', '标签置顶 & 复制', 'notes.updated 总线发布'],
    starter: false,
    package: buildPackage(scratchpadManifestRaw, scratchpadLogicJs, '', scratchpadViewHtml),
  },
  {
    id: 'com.pulsehub.mini-kanban',
    title: '三列迷你看板微应用',
    description: '展示 html-sandbox 解锁的多列有状态微应用能力：Todo / Doing / Done 三列看板、优先级标签、行内快速添加与状态流转，联动发布 kanban.updated 总线事件。',
    sourceSummary: 'Bus Action (kanban.updated) + Push (ci.build)',
    tokenNotes: '零网络权限沙箱，实时同步 --ph-* Tokens 与窗口隐藏降功耗暂停',
    highlights: ['三列状态看板', '行内快添 & 优先级', 'kanban.updated 总线同步'],
    starter: false,
    package: buildPackage(kanbanManifestRaw, kanbanLogicJs, '', kanbanViewHtml),
  },
  {
    id: 'com.pulsehub.daily-briefing',
    title: '每日研发简报（Rich Blocks）',
    description: '零自定义视图代码的高级 SchemaCard 示范：组合 tabs（Overview/Checklist/Notes）、row/grid、kpi、sparkline、progress、status_grid、table、checklist、log、markdown 与安全内嵌图片。',
    sourceSummary: 'system_metrics + Bus (focus.timer / notes / kanban)',
    tokenNotes: '全量积木消费 --ph-* Tokens 与 --ph-card-* 卡片级覆盖，纯声明式 0 FPS',
    highlights: ['12 类 Rich Blocks', '3 视图分页切换', '可持久化 Checklist'],
    starter: false,
    package: buildPackage(briefingManifestRaw, briefingLogicJs, briefingViewJs),
  },
  {
    id: 'com.pulsehub.agent-radar',
    title: '本地 AI Agent 任务雷达（Agent Monitor）',
    description: '只读监控 Claude Code、Codex、AGY 与 OpenCode 的执行中（Running）与待回复（Waiting）任务数，支持 Push Hook 即时汇聚。',
    sourceSummary: 'agent_monitor + Push (agent.tasks.status / agent.tasks.push)',
    tokenNotes: 'Rich Block Schema 消费 --ph-* Tokens 与卡片级覆盖，零网络/零命令权限，静止 0 FPS',
    starter: false,
    package: buildPackage(agentRadarManifestRaw, agentRadarLogicJs, agentRadarViewJs),
  },
];

export function extractConfigDefaults(
  configSchema: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const props = configSchema?.properties;
  if (!props || typeof props !== 'object') return {};
  const defaults: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props as Record<string, unknown>)) {
    if (spec && typeof spec === 'object' && 'default' in spec) {
      defaults[key] = (spec as { default: unknown }).default;
    }
  }
  return defaults;
}

const SLOT_GAP_PX = 20;

export function computeNextWidgetLayout(
  existingBundles: WidgetBundleDto[],
  widgetId: string,
  defaultSize: WidgetSize,
  canvasId = 'default',
  hasActions = false,
): CanvasLayoutItem {
  const occupied = existingBundles
    .filter((b) => b.package.manifest.id !== widgetId)
    .map((b) => {
      const l = b.layout;
      if (!l || !l.visible) {
        return null;
      }
      const box = computeRenderedBox(l, b.package);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        visible: l.visible,
        zIndex: l.zIndex,
      };
    })
    .filter((box): box is NonNullable<typeof box> => box !== null);

  const maxZ = occupied.reduce((acc, box) => Math.max(acc, box.zIndex), 0);
  const candidateCols = [CANVAS_SAFE_ORIGIN_X, 420, 780];
  const candidateW = defaultSize.w + WIDGET_FRAME_BORDER_PX;
  const candidateChromeH = totalChromeHeight({
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  });
  const candidateH = defaultSize.h + candidateChromeH;

  for (let row = 0; row < 12; row++) {
    const y = snapToGrid(CANVAS_SAFE_ORIGIN_Y + row * 280);
    for (const rawX of candidateCols) {
      const x = snapToGrid(rawX);
      const overlaps = occupied.some(
        (box) =>
          x < box.x + box.w + SLOT_GAP_PX &&
          x + candidateW + SLOT_GAP_PX > box.x &&
          y < box.y + box.h + SLOT_GAP_PX &&
          y + candidateH + SLOT_GAP_PX > box.y,
      );
      if (!overlaps) {
        return {
          canvasId,
          widgetId,
          x,
          y,
          w: defaultSize.w,
          h: defaultSize.h,
          visible: true,
          zIndex: maxZ + 1,
        };
      }
    }
  }

  return {
    canvasId,
    widgetId,
    x: CANVAS_SAFE_ORIGIN_X,
    y: snapToGrid(CANVAS_SAFE_ORIGIN_Y + existingBundles.length * 40),
    w: defaultSize.w,
    h: defaultSize.h,
    visible: true,
    zIndex: maxZ + 1,
  };
}
