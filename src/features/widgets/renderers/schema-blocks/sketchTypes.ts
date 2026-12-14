export type SketchStyle = 'clean' | 'hand';
export type SketchLayoutMode = 'free' | 'stack';
export type SketchAlign = 'left' | 'center' | 'right';
export type SketchShapeKind =
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'
  | 'polygon'
  | 'curve';
export type SketchColor =
  | 'default'
  | 'gray'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'blue'
  | 'violet'
  | 'pink';
export type SketchPoint = [number, number];

export interface SketchShape {
  id: string;
  kind: SketchShapeKind;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  width?: number;
  height?: number;
  points?: SketchPoint[];
  from?: string;
  to?: string;
  group?: string;
  columns?: number;
  text?: string;
  content?: string;
  label?: string;
  size?: number;
  align?: SketchAlign;
  color?: SketchColor;
  fill?: boolean;
  dashed?: boolean;
}

export interface SketchBlock {
  type: 'sketch';
  id?: string;
  faded?: boolean;
  title?: string;
  subtitle?: string;
  width?: number;
  height?: number;
  style?: SketchStyle;
  layout?: SketchLayoutMode;
  columns?: number;
  shapes: SketchShape[];
}
