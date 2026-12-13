import React, { useId, useMemo, useState } from 'react';
import { useI18n } from '@shared/i18n';
import {
  normalizeFlowBlock,
  type FlowBlock,
  type SchemaTone,
} from '../schemaBlocks';
import { computeFlowLayout, type FlowLayoutEdge, type FlowLayoutNode } from './flowLayout';
import '../../styles/schema-rich-blocks-viz.css';

export interface FlowBlockViewProps {
  block: FlowBlock;
  availableTabs?: ReadonlyMap<string, string>;
  onSelectTab?: (tabId: string) => void;
}

type EdgeToneKey = 'neutral' | SchemaTone;

const EDGE_TONE_KEYS: readonly EdgeToneKey[] = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger',
  'muted',
];

const LABEL_LINE_HEIGHT = 16;
const SUBLABEL_LINE_HEIGHT = 14;
const LABEL_SUBLABEL_GAP = 3;

function resolveNodeTargetTab(
  node: FlowLayoutNode,
  availableTabs?: ReadonlyMap<string, string>,
  onSelectTab?: (tabId: string) => void,
): string | null {
  if (!onSelectTab) return null;
  if (availableTabs) {
    if (node.targetTab && availableTabs.has(node.targetTab)) {
      return node.targetTab;
    }
    if (!node.targetTab && availableTabs.has(node.id)) {
      return node.id;
    }
    return null;
  }
  return node.targetTab ?? null;
}

function resolveEdgeTone(edge: FlowLayoutEdge): EdgeToneKey {
  if (edge.tone) return edge.tone;
  if (edge.kind === 'back') return 'warning';
  return 'neutral';
}

export const FlowBlockView: React.FC<FlowBlockViewProps> = ({
  block,
  availableTabs,
  onSelectTab,
}) => {
  const { t } = useI18n();
  const rawId = useId();
  const markerPrefix = useMemo(
    () => `ph-flow-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [rawId],
  );
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const normalized = useMemo(() => normalizeFlowBlock(block), [block]);
  const layout = useMemo(() => computeFlowLayout(normalized), [normalized]);

  const connectedState = useMemo(() => {
    if (!hoveredNodeId) return null;
    const edgeIds = new Set<string>();
    const nodeIds = new Set<string>([hoveredNodeId]);
    for (const edge of layout.edges) {
      if (edge.from === hoveredNodeId || edge.to === hoveredNodeId) {
        edgeIds.add(edge.id);
        nodeIds.add(edge.from);
        nodeIds.add(edge.to);
      }
    }
    return { edgeIds, nodeIds };
  }, [hoveredNodeId, layout.edges]);

  if (layout.nodes.length === 0) {
    return (
      <div
        className="schema-flow-block"
        data-testid="schema-flow"
        data-direction={layout.direction}
      >
        {normalized.label && <div className="schema-block-caption">{normalized.label}</div>}
        <div className="schema-empty">{t.cards.flowEmpty}</div>
      </div>
    );
  }

  return (
    <div
      className="schema-flow-block"
      data-testid="schema-flow"
      data-direction={layout.direction}
      data-node-count={layout.nodes.length}
      data-edge-count={layout.edges.length}
    >
      {normalized.label && (
        <div className="schema-flow-header">
          <span className="schema-block-caption" title={normalized.label}>
            {normalized.label}
          </span>
        </div>
      )}

      <div
        className="schema-flow-scroll"
        data-testid="schema-flow-scroll"
        onMouseLeave={() => setHoveredNodeId(null)}
      >
        <svg
          className="schema-flow-svg"
          data-testid="schema-flow-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={normalized.label ?? 'Flow diagram'}
        >
          <defs>
            {EDGE_TONE_KEYS.map((toneKey) => (
              <marker
                key={toneKey}
                id={`${markerPrefix}-${toneKey}`}
                viewBox="0 0 10 8"
                refX="8.4"
                refY="4"
                markerWidth="7"
                markerHeight="6"
                orient="auto"
              >
                <path
                  d="M 0.5 0.9 L 9.2 4 L 0.5 7.1 z"
                  className={`schema-flow-arrow-head is-${toneKey}`}
                />
              </marker>
            ))}
          </defs>

          <g className="schema-flow-edges">
            {layout.edges.map((edge) => {
              const toneKey = resolveEdgeTone(edge);
              const isHighlighted = connectedState ? connectedState.edgeIds.has(edge.id) : false;
              const isDimmed = connectedState ? !isHighlighted : false;
              const classNames = [
                'schema-flow-edge-path',
                `is-${edge.kind}`,
                `is-tone-${toneKey}`,
                edge.dashed ? 'is-dashed' : '',
                isHighlighted ? 'is-highlighted' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <path
                  key={edge.id}
                  d={edge.path}
                  className={classNames}
                  data-testid="schema-flow-edge"
                  data-from={edge.from}
                  data-to={edge.to}
                  data-kind={edge.kind}
                  data-dashed={edge.dashed ? 'true' : 'false'}
                  data-highlighted={isHighlighted ? 'true' : 'false'}
                  markerEnd={`url(#${markerPrefix}-${toneKey})`}
                />
              );
            })}
          </g>

          <g className="schema-flow-nodes">
            {layout.nodes.map((node) => {
              const targetTab = resolveNodeTargetTab(node, availableTabs, onSelectTab);
              const isClickable = Boolean(targetTab && onSelectTab);
              const isHovered = hoveredNodeId === node.id;
              const isDimmed = connectedState ? !connectedState.nodeIds.has(node.id) : false;
              const toneClass = node.hasExplicitTone
                ? `schema-flow-node-tone-${node.tone}`
                : 'schema-flow-node-tone-default';

              const labelLines = node.labelLines;
              const sublabelLines = node.sublabelLines;
              const textBlockH =
                labelLines.length * LABEL_LINE_HEIGHT +
                (sublabelLines.length > 0
                  ? LABEL_SUBLABEL_GAP + sublabelLines.length * SUBLABEL_LINE_HEIGHT
                  : 0);
              const textStartY = node.y + (node.height - textBlockH) / 2;
              const textCenterX = node.cx + 1.5;

              const tabLabel = targetTab ? availableTabs?.get(targetTab) ?? targetTab : null;
              const tooltipParts = [
                node.label,
                node.sublabel ?? null,
                tabLabel ? t.cards.flowSwitchTabHint(tabLabel) : null,
              ].filter(Boolean);

              const handleActivate = () => {
                if (targetTab && onSelectTab) {
                  onSelectTab(targetTab);
                }
              };

              const groupClass = [
                'schema-flow-node',
                toneClass,
                isClickable ? 'is-clickable' : '',
                isHovered ? 'is-hovered' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <g
                  key={node.id}
                  className={groupClass}
                  data-testid="schema-flow-node"
                  data-node-id={node.id}
                  data-tone={node.hasExplicitTone ? node.tone : 'default'}
                  data-clickable={isClickable ? 'true' : 'false'}
                  data-target-tab={targetTab ?? undefined}
                  role={isClickable ? 'button' : undefined}
                  tabIndex={isClickable ? 0 : undefined}
                  aria-label={
                    isClickable && tabLabel
                      ? `${node.label} — ${t.cards.flowSwitchTabHint(tabLabel)}`
                      : undefined
                  }
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() =>
                    setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                  }
                  onFocus={() => setHoveredNodeId(node.id)}
                  onBlur={() =>
                    setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                  }
                  onPointerDown={isClickable ? (e) => e.stopPropagation() : undefined}
                  onClick={
                    isClickable
                      ? (e) => {
                          e.stopPropagation();
                          handleActivate();
                        }
                      : undefined
                  }
                  onKeyDown={
                    isClickable
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleActivate();
                          }
                        }
                      : undefined
                  }
                >
                  <title>{tooltipParts.join(' · ')}</title>
                  <rect
                    className="schema-flow-node-box"
                    x={node.x}
                    y={node.y}
                    width={node.width}
                    height={node.height}
                    rx={8}
                    ry={8}
                  />
                  <rect
                    className="schema-flow-node-accent"
                    x={node.x + 1}
                    y={node.y + 5}
                    width={3}
                    height={Math.max(8, node.height - 10)}
                    rx={1.5}
                  />
                  {isClickable && (
                    <circle
                      className="schema-flow-node-tab-cue"
                      cx={node.x + node.width - 8}
                      cy={node.y + 8}
                      r={2.5}
                      aria-hidden="true"
                    />
                  )}
                  <text
                    className="schema-flow-node-label"
                    x={textCenterX}
                    textAnchor="middle"
                  >
                    {labelLines.map((line, idx) => (
                      <tspan
                        key={idx}
                        x={textCenterX}
                        y={textStartY + idx * LABEL_LINE_HEIGHT + 12}
                      >
                        {line}
                      </tspan>
                    ))}
                  </text>
                  {sublabelLines.length > 0 && (
                    <text
                      className="schema-flow-node-sublabel"
                      x={textCenterX}
                      textAnchor="middle"
                    >
                      {sublabelLines.map((line, idx) => (
                        <tspan
                          key={idx}
                          x={textCenterX}
                          y={
                            textStartY +
                            labelLines.length * LABEL_LINE_HEIGHT +
                            LABEL_SUBLABEL_GAP +
                            idx * SUBLABEL_LINE_HEIGHT +
                            10.5
                          }
                        >
                          {line}
                        </tspan>
                      ))}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          <g className="schema-flow-edge-labels">
            {layout.edges.map((edge) => {
              if (!edge.label || !edge.labelPos) return null;
              const toneKey = resolveEdgeTone(edge);
              const pillW = Math.max(28, edge.labelWidth ?? 44);
              const pillH = 18;
              const isHighlighted = connectedState ? connectedState.edgeIds.has(edge.id) : false;
              const isDimmed = connectedState ? !isHighlighted : false;
              const cls = [
                'schema-flow-edge-label-group',
                `is-tone-${toneKey}`,
                isHighlighted ? 'is-highlighted' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <g
                  key={`${edge.id}-lbl`}
                  className={cls}
                  data-testid="schema-flow-edge-label"
                  data-from={edge.from}
                  data-to={edge.to}
                >
                  <rect
                    className="schema-flow-edge-label-bg"
                    x={edge.labelPos.x - pillW / 2}
                    y={edge.labelPos.y - pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={9}
                    ry={9}
                  />
                  <text
                    className="schema-flow-edge-label-text"
                    x={edge.labelPos.x}
                    y={edge.labelPos.y + 3.5}
                    textAnchor="middle"
                  >
                    {edge.label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
};
