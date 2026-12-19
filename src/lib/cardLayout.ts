import type {
  CardShapeElement,
  CardSideDesign,
  CardTextElement,
  MediaClipCircleSpec,
} from '../types';

export const CARD_TRIM_LANDSCAPE_MM = { width: 85.6, height: 54.0 };
export const CARD_TRIM_VERTICAL_MM = { width: 54.0, height: 85.6 };
export const CARD_BLEED_MM = 3.0;
export const CARD_SAFE_MARGIN_MM = 4.0;
export const PRINT_DPI = 300;

export const CARD_PREVIEW_BASE_WIDTH_PX = {
  landscape: 440,
  vertical: 270,
} as const;

export type SelectableCardTarget =
  | { kind: 'text'; id: string }
  | { kind: 'shape'; id: string }
  | { kind: 'logo' }
  | { kind: 'avatar' }
  | { kind: 'qr' }
  | { kind: 'nfc' };

export type AlignAction = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export function getCardTrimMm(orientation: 'landscape' | 'vertical') {
  return orientation === 'vertical' ? CARD_TRIM_VERTICAL_MM : CARD_TRIM_LANDSCAPE_MM;
}

export function computeActualSizeMmFromPx(
  widthPx: number,
  heightPx: number
): { width: number; height: number } {
  const safeW = Math.max(1, Number(widthPx) || 1);
  const safeH = Math.max(1, Number(heightPx) || 1);
  let widthMm = (safeW / PRINT_DPI) * 25.4;
  let heightMm = (safeH / PRINT_DPI) * 25.4;
  const maxDim = Math.max(widthMm, heightMm);
  if (maxDim > 300) {
    const scale = 300 / maxDim;
    widthMm *= scale;
    heightMm *= scale;
  } else if (maxDim < 25) {
    const scale = 25 / maxDim;
    widthMm *= scale;
    heightMm *= scale;
  }
  return {
    width: Number(widthMm.toFixed(1)),
    height: Number(heightMm.toFixed(1)),
  };
}

export function resolveEffectiveCardTrimMm(
  orientation: 'landscape' | 'vertical',
  sizing?: {
    sizingMode?: 'default' | 'image_actual';
    customWidthPx?: number;
    customHeightPx?: number;
  } | null
): { width: number; height: number; isCustom: boolean } {
  if (
    sizing?.sizingMode === 'image_actual' &&
    typeof sizing.customWidthPx === 'number' &&
    Number.isFinite(sizing.customWidthPx) &&
    sizing.customWidthPx > 0 &&
    typeof sizing.customHeightPx === 'number' &&
    Number.isFinite(sizing.customHeightPx) &&
    sizing.customHeightPx > 0
  ) {
    const mm = computeActualSizeMmFromPx(sizing.customWidthPx, sizing.customHeightPx);
    return { ...mm, isCustom: true };
  }
  const base = getCardTrimMm(orientation);
  return { width: base.width, height: base.height, isCustom: false };
}

export function getStudioBaseWidthPx(orientation: 'landscape' | 'vertical'): number {
  return orientation === 'vertical'
    ? CARD_PREVIEW_BASE_WIDTH_PX.vertical
    : CARD_PREVIEW_BASE_WIDTH_PX.landscape;
}

/**
 * Shared font scale ratio relative to card trim width so HTML preview (`cqw`)
 * and 300 DPI canvas export render at exact 1:1 visual proportions.
 */
export function getFontWidthRatio(fontSizePt: number, orientation: 'landscape' | 'vertical'): number {
  const basePx = getStudioBaseWidthPx(orientation);
  const studioPx = Math.max(8, fontSizePt * 1.35);
  return studioPx / basePx;
}

export function getElementBoxMetrics(el: CardTextElement): {
  leftPct: number;
  topPct: number;
  widthPct: number;
} {
  const leftPct = Number.isFinite(el.xPct) ? el.xPct : 8;
  const topPct = Number.isFinite(el.yPct) ? el.yPct : 10;
  const requestedWidth = Math.max(12, Math.min(95, el.maxWidthPct || 82));
  // Clamp width so right edge never runs past trim boundary (98%) when left >= 0
  const maxAvailable = Math.max(12, 98 - Math.max(0, leftPct));
  const widthPct = Math.min(requestedWidth, maxAvailable);
  return { leftPct, topPct, widthPct };
}

export function mmToTrimWidthPct(mm: number, orientation: 'landscape' | 'vertical'): number {
  const trim = getCardTrimMm(orientation);
  return (mm / trim.width) * 100;
}

export function mmToTrimHeightPct(mm: number, orientation: 'landscape' | 'vertical'): number {
  const trim = getCardTrimMm(orientation);
  return (mm / trim.height) * 100;
}

/**
 * Resolves circular clipping bounds for photo/logo elements inside medallion templates
 * (such as Classic Dog Tag) so enlarged photos/logos remain strictly inside the inner circle
 * behind the ring border.
 */
export function resolveSideMediaClipCircle(side: CardSideDesign): MediaClipCircleSpec | undefined {
  if (side.mediaClipCircle) return side.mediaClipCircle;
  const dogCenter = (side.shapes || []).find((s) => s.id === 's-dog-f-center' && s.kind === 'circle');
  if (dogCenter) {
    return {
      xPct: dogCenter.xPct,
      yPct: dogCenter.yPct,
      widthPct: dogCenter.widthPct,
      heightPct: dogCenter.heightPct,
      borderColor: dogCenter.borderColor || '#FFFFFF',
      borderWidthPx: dogCenter.borderWidthPx ?? 2,
    };
  }
  return undefined;
}

export function getTargetKey(target: SelectableCardTarget): string {
  if (target.kind === 'text' || target.kind === 'shape') {
    return `${target.kind}:${target.id}`;
  }
  return target.kind;
}

export function isSameTarget(a: SelectableCardTarget, b: SelectableCardTarget): boolean {
  return getTargetKey(a) === getTargetKey(b);
}

/**
 * Wraps multi-line and single-line text cleanly into lines that fit within `maxWidthPx`,
 * preserving explicit line breaks and breaking overly long continuous tokens (e.g. URLs/emails).
 */
export function wrapCanvasTextLines(
  measureWidth: (text: string) => number,
  text: string,
  maxWidthPx: number
): string[] {
  const safeMax = Math.max(12, maxWidthPx);
  const rawParagraphs = (text || '').split(/\r?\n/);
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    const trimmed = para.trimEnd();
    if (!trimmed) {
      lines.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (measureWidth(candidate) <= safeMax) {
        currentLine = candidate;
        continue;
      }

      if (currentLine) {
        lines.push(currentLine);
        currentLine = '';
      }

      // If single word/token is wider than maxWidth, break by character cleanly
      if (measureWidth(word) > safeMax) {
        let chunk = '';
        for (const ch of word) {
          const nextChunk = chunk + ch;
          if (measureWidth(nextChunk) <= safeMax || !chunk) {
            chunk = nextChunk;
          } else {
            lines.push(chunk);
            chunk = ch;
          }
        }
        currentLine = chunk;
      } else {
        currentLine = word;
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines.length > 0 ? lines : [''];
}

/**
 * Generates vertices (0..100 coordinate space) for an irregular jagged 7-point safety starburst badge.
 */
export function getStarburstPolygonPoints(points = 7): Array<[number, number]> {
  const outerRadii = [49, 44, 48, 42, 49, 45, 47];
  const innerRadii = [19, 16, 21, 17, 19, 16, 20];
  const verts: Array<[number, number]> = [];
  const totalSteps = points * 2;
  for (let i = 0; i < totalSteps; i++) {
    const angle = (-Math.PI / 2) + (i * Math.PI) / points;
    const isOuter = i % 2 === 0;
    const r = isOuter
      ? outerRadii[Math.floor(i / 2) % outerRadii.length]
      : innerRadii[Math.floor(i / 2) % innerRadii.length];
    verts.push([
      Number((50 + r * Math.cos(angle)).toFixed(2)),
      Number((50 + r * Math.sin(angle)).toFixed(2)),
    ]);
  }
  return verts;
}

export interface CurvedTextArcGeometry {
  cx: number;
  cy: number;
  radius: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  sweepFlag: 0 | 1;
  startAngleRad: number;
  endAngleRad: number;
  centerAngleRad: number;
  direction: 1 | -1;
}

/**
 * Shared circle-arc geometry in millimeter/card-unit space (`cardW x cardH`)
 * so CardCanvasPreview SVG <textPath> and 300 DPI canvas character-by-character curves match 1:1.
 * - curveDeg > 0 arches upward (convex top arc, e.g. PLUTO / I AM LOST / SCAN ME)
 * - curveDeg < 0 cups upward along the bottom (concave bottom arc, e.g. PEOPLE FRIENDLY / I NEED HELP)
 */
export function getCurvedTextArcGeometry(params: {
  xPct: number;
  yPct: number;
  maxWidthPct?: number;
  fontSizeMm: number;
  curveDeg: number;
  cardW: number;
  cardH: number;
}): CurvedTextArcGeometry {
  const left = (params.xPct / 100) * params.cardW;
  const top = (params.yPct / 100) * params.cardH;
  const boxW = (Math.max(12, Math.min(95, params.maxWidthPct || 82)) / 100) * params.cardW;
  const cx = left + boxW / 2;

  const clampedDeg = Math.max(-140, Math.min(140, params.curveDeg));
  const absRad = Math.max(0.08, (Math.abs(clampedDeg) * Math.PI) / 180);
  const halfAngle = Math.min(Math.PI * 0.45, absRad / 2);
  const radius = Math.max(params.fontSizeMm * 1.6, boxW / (2 * Math.sin(halfAngle)));

  const isTopArch = clampedDeg > 0;
  const baselineApexY = isTopArch
    ? top + params.fontSizeMm * 0.95
    : top + params.fontSizeMm * 1.15;
  const cy = isTopArch ? baselineApexY + radius : baselineApexY - radius;
  const centerAngleRad = isTopArch ? -Math.PI / 2 : Math.PI / 2;
  const direction: 1 | -1 = isTopArch ? 1 : -1;
  const startAngleRad = centerAngleRad - direction * halfAngle;
  const endAngleRad = centerAngleRad + direction * halfAngle;

  return {
    cx,
    cy,
    radius,
    startX: cx + radius * Math.cos(startAngleRad),
    startY: cy + radius * Math.sin(startAngleRad),
    endX: cx + radius * Math.cos(endAngleRad),
    endY: cy + radius * Math.sin(endAngleRad),
    sweepFlag: isTopArch ? 1 : 0,
    startAngleRad,
    endAngleRad,
    centerAngleRad,
    direction,
  };
}

export interface TargetBoundsPct {
  target: SelectableCardTarget;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export function getTargetBoundsPct(
  side: CardSideDesign,
  target: SelectableCardTarget,
  orientation: 'landscape' | 'vertical'
): TargetBoundsPct | null {
  if (target.kind === 'text') {
    const el = side.elements.find((e) => e.id === target.id);
    if (!el) return null;
    const box = getElementBoxMetrics(el);
    // Approximate text height % based on fontSizePt & orientation trim height
    const trim = getCardTrimMm(orientation);
    const estHeightMm = Math.max(3.5, (el.fontSizePt * 1.45) * 0.3528);
    const hPct = Math.min(25, (estHeightMm / trim.height) * 100);
    return { target, xPct: box.leftPct, yPct: box.topPct, wPct: box.widthPct, hPct };
  }
  if (target.kind === 'shape') {
    const shp = (side.shapes || []).find((s) => s.id === target.id);
    if (!shp) return null;
    return {
      target,
      xPct: shp.xPct,
      yPct: shp.yPct,
      wPct: shp.widthPct,
      hPct: Math.max(0.8, shp.heightPct),
    };
  }
  if (target.kind === 'logo') {
    if (!side.logoDataUrl) return null;
    const wPct = mmToTrimWidthPct(side.logoWidthMm || 14, orientation);
    const hPct =
      side.logoHeightMm && side.logoHeightMm > 0
        ? mmToTrimHeightPct(side.logoHeightMm, orientation)
        : wPct * 0.65;
    return { target, xPct: side.logoX, yPct: side.logoY, wPct, hPct };
  }
  if (target.kind === 'avatar') {
    if (!side.showAvatar) return null;
    const wPct = mmToTrimWidthPct(side.avatarSizeMm || 13, orientation);
    const hPct = mmToTrimHeightPct(side.avatarSizeMm || 13, orientation);
    return { target, xPct: side.avatarX, yPct: side.avatarY, wPct, hPct };
  }
  if (target.kind === 'qr') {
    if (!side.showQrSlot) return null;
    const wPct = mmToTrimWidthPct(side.qrSizeMm || 17, orientation);
    const hPct = mmToTrimHeightPct(side.qrSizeMm || 17, orientation);
    return { target, xPct: side.qrSlotX, yPct: side.qrSlotY, wPct, hPct };
  }
  if (target.kind === 'nfc') {
    if (!side.showNfcIcon) return null;
    const wPct = mmToTrimWidthPct((side.nfcSizeMm || 6) * 1.4, orientation);
    const hPct = mmToTrimHeightPct((side.nfcSizeMm || 6) * 1.4, orientation);
    return { target, xPct: side.nfcX ?? 88, yPct: side.nfcY ?? 10, wPct, hPct };
  }
  return null;
}

export function getAllSideTargets(side: CardSideDesign): SelectableCardTarget[] {
  const list: SelectableCardTarget[] = [];
  for (const el of side.elements) list.push({ kind: 'text', id: el.id });
  for (const shp of side.shapes || []) list.push({ kind: 'shape', id: shp.id });
  if (side.logoDataUrl) list.push({ kind: 'logo' });
  if (side.showAvatar) list.push({ kind: 'avatar' });
  if (side.showQrSlot) list.push({ kind: 'qr' });
  if (side.showNfcIcon) list.push({ kind: 'nfc' });
  return list;
}

/**
 * Computes live magnetic snap guidelines while dragging an object on the canvas.
 * Snaps to card center (50% X/Y), safe margins (7.5% / 92.5%), and other elements' edges/centers.
 */
export function computeSnapAndGuidelines(params: {
  side: CardSideDesign;
  movingTarget: SelectableCardTarget;
  candidateX: number;
  candidateY: number;
  orientation: 'landscape' | 'vertical';
  snapThresholdPct?: number;
}): {
  snappedX: number;
  snappedY: number;
  verticalGuides: number[];
  horizontalGuides: number[];
} {
  const threshold = params.snapThresholdPct ?? 1.4;
  const movingBounds = getTargetBoundsPct(params.side, params.movingTarget, params.orientation);
  if (!movingBounds) {
    return {
      snappedX: params.candidateX,
      snappedY: params.candidateY,
      verticalGuides: [],
      horizontalGuides: [],
    };
  }

  const mw = movingBounds.wPct;
  const mh = movingBounds.hPct;

  const refXPoints = new Set<number>([7.5, 50, 92.5]);
  const refYPoints = new Set<number>([7.5, 50, 92.5]);

  for (const t of getAllSideTargets(params.side)) {
    if (isSameTarget(t, params.movingTarget)) continue;
    const b = getTargetBoundsPct(params.side, t, params.orientation);
    if (!b) continue;
    refXPoints.add(Number(b.xPct.toFixed(2)));
    refXPoints.add(Number((b.xPct + b.wPct / 2).toFixed(2)));
    refXPoints.add(Number((b.xPct + b.wPct).toFixed(2)));

    refYPoints.add(Number(b.yPct.toFixed(2)));
    refYPoints.add(Number((b.yPct + b.hPct / 2).toFixed(2)));
    refYPoints.add(Number((b.yPct + b.hPct).toFixed(2)));
  }

  let bestX = params.candidateX;
  let bestDx = threshold + 1;
  const verticalGuides: number[] = [];

  // Test moving object's left, center, and right against reference X coordinates
  for (const refX of refXPoints) {
    const anchors = [
      { edge: params.candidateX, offset: 0 },
      { edge: params.candidateX + mw / 2, offset: mw / 2 },
      { edge: params.candidateX + mw, offset: mw },
    ];
    for (const a of anchors) {
      const diff = Math.abs(a.edge - refX);
      if (diff <= threshold && diff < bestDx) {
        bestDx = diff;
        bestX = Number((refX - a.offset).toFixed(2));
      }
    }
  }

  if (bestDx <= threshold) {
    for (const refX of refXPoints) {
      if (
        Math.abs(bestX - refX) < 0.25 ||
        Math.abs(bestX + mw / 2 - refX) < 0.25 ||
        Math.abs(bestX + mw - refX) < 0.25
      ) {
        verticalGuides.push(refX);
      }
    }
  }

  let bestY = params.candidateY;
  let bestDy = threshold + 1;
  const horizontalGuides: number[] = [];

  for (const refY of refYPoints) {
    const anchors = [
      { edge: params.candidateY, offset: 0 },
      { edge: params.candidateY + mh / 2, offset: mh / 2 },
      { edge: params.candidateY + mh, offset: mh },
    ];
    for (const a of anchors) {
      const diff = Math.abs(a.edge - refY);
      if (diff <= threshold && diff < bestDy) {
        bestDy = diff;
        bestY = Number((refY - a.offset).toFixed(2));
      }
    }
  }

  if (bestDy <= threshold) {
    for (const refY of refYPoints) {
      if (
        Math.abs(bestY - refY) < 0.25 ||
        Math.abs(bestY + mh / 2 - refY) < 0.25 ||
        Math.abs(bestY + mh - refY) < 0.25
      ) {
        horizontalGuides.push(refY);
      }
    }
  }

  return {
    snappedX: bestX,
    snappedY: bestY,
    verticalGuides,
    horizontalGuides,
  };
}

/**
 * Aligns 1 or more selected elements on a card side.
 * - When 1 element is selected: aligns relative to safe trim bounds (4%..96% or center 50%).
 * - When 2+ elements are selected: aligns all selected elements to the union bounding box.
 */
export function alignTargetsOnSide(
  side: CardSideDesign,
  targets: SelectableCardTarget[],
  action: AlignAction,
  orientation: 'landscape' | 'vertical'
): CardSideDesign {
  const boundsList = targets
    .map((t) => getTargetBoundsPct(side, t, orientation))
    .filter((b): b is TargetBoundsPct => b !== null);

  if (boundsList.length === 0) return side;

  const isMulti = boundsList.length > 1;
  const refLeft = isMulti ? Math.min(...boundsList.map((b) => b.xPct)) : 4;
  const refRight = isMulti ? Math.max(...boundsList.map((b) => b.xPct + b.wPct)) : 96;
  const refTop = isMulti ? Math.min(...boundsList.map((b) => b.yPct)) : 5;
  const refBottom = isMulti ? Math.max(...boundsList.map((b) => b.yPct + b.hPct)) : 95;
  const refCenterX = isMulti ? (refLeft + refRight) / 2 : 50;
  const refMiddleY = isMulti ? (refTop + refBottom) / 2 : 50;

  let nextSide: CardSideDesign = {
    ...side,
    elements: [...side.elements],
    shapes: [...(side.shapes || [])],
  };

  for (const b of boundsList) {
    let nextX = b.xPct;
    let nextY = b.yPct;

    if (action === 'left') nextX = refLeft;
    else if (action === 'center') nextX = refCenterX - b.wPct / 2;
    else if (action === 'right') nextX = refRight - b.wPct;
    else if (action === 'top') nextY = refTop;
    else if (action === 'middle') nextY = refMiddleY - b.hPct / 2;
    else if (action === 'bottom') nextY = refBottom - b.hPct;

    nextX = Number(Math.max(-20, Math.min(95, nextX)).toFixed(2));
    nextY = Number(Math.max(-20, Math.min(95, nextY)).toFixed(2));

    const t = b.target;
    if (t.kind === 'text') {
      nextSide = {
        ...nextSide,
        elements: nextSide.elements.map((el) =>
          el.id === t.id
            ? {
                ...el,
                xPct: Math.max(0, Math.min(92, nextX)),
                yPct: Math.max(0, Math.min(92, nextY)),
                ...(action === 'left' || action === 'center' || action === 'right'
                  ? { align: action }
                  : {}),
              }
            : el
        ),
      };
    } else if (t.kind === 'shape') {
      nextSide = {
        ...nextSide,
        shapes: (nextSide.shapes || []).map((s) =>
          s.id === t.id ? { ...s, xPct: nextX, yPct: nextY } : s
        ),
      };
    } else if (t.kind === 'logo') {
      nextSide = { ...nextSide, logoX: Math.max(0, Math.min(92, nextX)), logoY: Math.max(0, Math.min(92, nextY)) };
    } else if (t.kind === 'avatar') {
      nextSide = { ...nextSide, avatarX: Math.max(0, Math.min(92, nextX)), avatarY: Math.max(0, Math.min(92, nextY)) };
    } else if (t.kind === 'qr') {
      nextSide = { ...nextSide, qrSlotX: Math.max(0, Math.min(92, nextX)), qrSlotY: Math.max(0, Math.min(92, nextY)) };
    } else if (t.kind === 'nfc') {
      nextSide = { ...nextSide, nfcX: Math.max(0, Math.min(95, nextX)), nfcY: Math.max(0, Math.min(95, nextY)) };
    }
  }

  return nextSide;
}

export function getTargetPositionPct(
  side: CardSideDesign,
  target: SelectableCardTarget
): { xPct: number; yPct: number } | null {
  if (target.kind === 'text') {
    const el = side.elements.find((e) => e.id === target.id);
    return el ? { xPct: el.xPct, yPct: el.yPct } : null;
  }
  if (target.kind === 'shape') {
    const s = (side.shapes || []).find((shp) => shp.id === target.id);
    return s ? { xPct: s.xPct, yPct: s.yPct } : null;
  }
  if (target.kind === 'logo') {
    return side.logoDataUrl ? { xPct: side.logoX, yPct: side.logoY } : null;
  }
  if (target.kind === 'avatar') {
    return side.showAvatar ? { xPct: side.avatarX, yPct: side.avatarY } : null;
  }
  if (target.kind === 'qr') {
    return side.showQrSlot ? { xPct: side.qrSlotX, yPct: side.qrSlotY } : null;
  }
  if (target.kind === 'nfc') {
    return side.showNfcIcon ? { xPct: side.nfcX ?? 88, yPct: side.nfcY ?? 10 } : null;
  }
  return null;
}

export function applyTargetPositionsOnSide(
  side: CardSideDesign,
  updates: Array<{ target: SelectableCardTarget; xPct: number; yPct: number }>
): CardSideDesign {
  if (updates.length === 0) return side;
  const hasMediaClip = Boolean(resolveSideMediaClipCircle(side));
  const clampStd = (v: number) => Number(Math.max(0, Math.min(92, v)).toFixed(2));
  const clampMedia = (v: number) =>
    hasMediaClip ? Number(Math.max(-35, Math.min(95, v)).toFixed(2)) : Number(Math.max(2, Math.min(88, v)).toFixed(2));
  const clampShape = (v: number) => Number(Math.max(-25, Math.min(95, v)).toFixed(2));

  let nextSide: CardSideDesign = {
    ...side,
    elements: [...side.elements],
    shapes: [...(side.shapes || [])],
  };

  for (const upd of updates) {
    const t = upd.target;
    if (t.kind === 'text') {
      const x = clampStd(upd.xPct);
      const y = clampStd(upd.yPct);
      nextSide.elements = nextSide.elements.map((el) => (el.id === t.id ? { ...el, xPct: x, yPct: y } : el));
    } else if (t.kind === 'shape') {
      const x = clampShape(upd.xPct);
      const y = clampShape(upd.yPct);
      nextSide.shapes = (nextSide.shapes || []).map((s) => (s.id === t.id ? { ...s, xPct: x, yPct: y } : s));
    } else if (t.kind === 'logo') {
      nextSide = { ...nextSide, logoX: clampMedia(upd.xPct), logoY: clampMedia(upd.yPct) };
    } else if (t.kind === 'avatar') {
      nextSide = { ...nextSide, avatarX: clampMedia(upd.xPct), avatarY: clampMedia(upd.yPct) };
    } else if (t.kind === 'qr') {
      nextSide = { ...nextSide, qrSlotX: clampStd(upd.xPct), qrSlotY: clampStd(upd.yPct) };
    } else if (t.kind === 'nfc') {
      nextSide = {
        ...nextSide,
        nfcX: Number(Math.max(2, Math.min(95, upd.xPct)).toFixed(2)),
        nfcY: Number(Math.max(2, Math.min(95, upd.yPct)).toFixed(2)),
      };
    }
  }

  return nextSide;
}

/**
 * Centers the entire selected group as a unit on the card horizontally or vertically
 * while preserving each member's relative spacing.
 */
export function centerGroupOnSide(
  side: CardSideDesign,
  targets: SelectableCardTarget[],
  axis: 'horizontal' | 'vertical',
  orientation: 'landscape' | 'vertical'
): CardSideDesign {
  const boundsList = targets
    .map((t) => getTargetBoundsPct(side, t, orientation))
    .filter((b): b is TargetBoundsPct => b !== null);
  if (boundsList.length === 0) return side;

  const minX = Math.min(...boundsList.map((b) => b.xPct));
  const maxX = Math.max(...boundsList.map((b) => b.xPct + b.wPct));
  const minY = Math.min(...boundsList.map((b) => b.yPct));
  const maxY = Math.max(...boundsList.map((b) => b.yPct + b.hPct));

  const dx = axis === 'horizontal' ? 50 - (minX + maxX) / 2 : 0;
  const dy = axis === 'vertical' ? 50 - (minY + maxY) / 2 : 0;

  return nudgeTargetsOnSide(side, targets, Number(dx.toFixed(2)), Number(dy.toFixed(2)));
}

/**
 * Evenly distributes 3 or more selected elements between the outermost selected bounds
 * along the chosen axis.
 */
export function distributeTargetsOnSide(
  side: CardSideDesign,
  targets: SelectableCardTarget[],
  axis: 'horizontal' | 'vertical',
  orientation: 'landscape' | 'vertical'
): CardSideDesign {
  const boundsList = targets
    .map((t) => getTargetBoundsPct(side, t, orientation))
    .filter((b): b is TargetBoundsPct => b !== null);
  if (boundsList.length < 3) return side;

  const sorted = [...boundsList].sort((a, b) =>
    axis === 'horizontal' ? a.xPct - b.xPct : a.yPct - b.yPct
  );

  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const updates: Array<{ target: SelectableCardTarget; xPct: number; yPct: number }> = [];

  if (axis === 'horizontal') {
    const totalSpan = last.xPct + last.wPct - first.xPct;
    const sumWidths = sorted.reduce((acc, b) => acc + b.wPct, 0);
    const gap = (totalSpan - sumWidths) / (sorted.length - 1);
    let cursorX = first.xPct;
    for (const b of sorted) {
      updates.push({ target: b.target, xPct: cursorX, yPct: b.yPct });
      cursorX += b.wPct + gap;
    }
  } else {
    const totalSpan = last.yPct + last.hPct - first.yPct;
    const sumHeights = sorted.reduce((acc, b) => acc + b.hPct, 0);
    const gap = (totalSpan - sumHeights) / (sorted.length - 1);
    let cursorY = first.yPct;
    for (const b of sorted) {
      updates.push({ target: b.target, xPct: b.xPct, yPct: cursorY });
      cursorY += b.hPct + gap;
    }
  }

  return applyTargetPositionsOnSide(side, updates);
}

/**
 * Nudges selected targets by `dxPct` / `dyPct` (for keyboard Arrow / Ctrl+Arrow controls).
 */
export function nudgeTargetsOnSide(
  side: CardSideDesign,
  targets: SelectableCardTarget[],
  dxPct: number,
  dyPct: number
): CardSideDesign {
  if (targets.length === 0) return side;
  const textIds = new Set(targets.filter((t) => t.kind === 'text').map((t) => (t as { id: string }).id));
  const shapeIds = new Set(targets.filter((t) => t.kind === 'shape').map((t) => (t as { id: string }).id));
  const hasLogo = targets.some((t) => t.kind === 'logo');
  const hasAvatar = targets.some((t) => t.kind === 'avatar');
  const hasQr = targets.some((t) => t.kind === 'qr');
  const hasNfc = targets.some((t) => t.kind === 'nfc');

  const clampStd = (v: number) => Number(Math.max(0, Math.min(92, v)).toFixed(2));
  const hasMediaClip = Boolean(resolveSideMediaClipCircle(side));
  const clampMedia = (v: number) =>
    hasMediaClip ? Number(Math.max(-35, Math.min(95, v)).toFixed(2)) : clampStd(v);
  const clampShape = (v: number) => Number(Math.max(-25, Math.min(98, v)).toFixed(2));

  return {
    ...side,
    elements: side.elements.map((el) =>
      textIds.has(el.id)
        ? { ...el, xPct: clampStd(el.xPct + dxPct), yPct: clampStd(el.yPct + dyPct) }
        : el
    ),
    shapes: (side.shapes || []).map((s) =>
      shapeIds.has(s.id)
        ? { ...s, xPct: clampShape(s.xPct + dxPct), yPct: clampShape(s.yPct + dyPct) }
        : s
    ),
    ...(hasLogo
      ? { logoX: clampMedia((side.logoX ?? 8) + dxPct), logoY: clampMedia((side.logoY ?? 12) + dyPct) }
      : {}),
    ...(hasAvatar
      ? { avatarX: clampMedia((side.avatarX ?? 8) + dxPct), avatarY: clampMedia((side.avatarY ?? 12) + dyPct) }
      : {}),
    ...(hasQr
      ? { qrSlotX: clampStd((side.qrSlotX ?? 68) + dxPct), qrSlotY: clampStd((side.qrSlotY ?? 22) + dyPct) }
      : {}),
    ...(hasNfc
      ? { nfcX: clampStd((side.nfcX ?? 88) + dxPct), nfcY: clampStd((side.nfcY ?? 10) + dyPct) }
      : {}),
  };
}

export type ElementHistoryTarget = SelectableCardTarget | { kind: 'background' };

export type CardElementSnapshot =
  | { kind: 'text'; id: string; element: CardTextElement }
  | { kind: 'shape'; id: string; shape: CardShapeElement }
  | {
      kind: 'avatar';
      showAvatar?: boolean;
      avatarX: number;
      avatarY: number;
      avatarSizeMm?: number;
      avatarShape?: CardSideDesign['avatarShape'];
      showAvatarBorder?: boolean;
      avatarBorderColor?: string;
      avatarDataUrl?: string;
    }
  | {
      kind: 'logo';
      logoDataUrl?: string;
      logoX: number;
      logoY: number;
      logoWidthMm: number;
      logoHeightMm?: number;
    }
  | {
      kind: 'qr';
      showQrSlot: boolean;
      qrSlotX: number;
      qrSlotY: number;
      qrSizeMm: number;
    }
  | {
      kind: 'nfc';
      showNfcIcon: boolean;
      nfcX?: number;
      nfcY?: number;
      nfcSizeMm?: number;
      nfcIconColor: CardSideDesign['nfcIconColor'];
    }
  | {
      kind: 'background';
      backgroundColor: string;
      gradientTo?: string;
      backgroundImageUrl?: string;
      showBorder?: boolean;
      borderColor?: string;
      borderWidthPx?: number;
    };

export function getElementHistoryKey(
  sideName: 'front' | 'back',
  target: ElementHistoryTarget
): string {
  if (target.kind === 'text' || target.kind === 'shape') {
    return `${sideName}:${target.kind}:${target.id}`;
  }
  return `${sideName}:${target.kind}`;
}

export function extractElementSnapshot(
  side: CardSideDesign,
  target: ElementHistoryTarget
): CardElementSnapshot | null {
  if (target.kind === 'text') {
    const el = side.elements.find((item) => item.id === target.id);
    if (!el) return null;
    return { kind: 'text', id: el.id, element: { ...el } };
  }
  if (target.kind === 'shape') {
    const shp = (side.shapes || []).find((item) => item.id === target.id);
    if (!shp) return null;
    return { kind: 'shape', id: shp.id, shape: { ...shp } };
  }
  if (target.kind === 'avatar') {
    return {
      kind: 'avatar',
      showAvatar: side.showAvatar,
      avatarX: side.avatarX,
      avatarY: side.avatarY,
      avatarSizeMm: side.avatarSizeMm,
      avatarShape: side.avatarShape,
      showAvatarBorder: side.showAvatarBorder,
      avatarBorderColor: side.avatarBorderColor,
      avatarDataUrl: side.avatarDataUrl,
    };
  }
  if (target.kind === 'logo') {
    return {
      kind: 'logo',
      logoDataUrl: side.logoDataUrl,
      logoX: side.logoX,
      logoY: side.logoY,
      logoWidthMm: side.logoWidthMm,
      logoHeightMm: side.logoHeightMm,
    };
  }
  if (target.kind === 'qr') {
    return {
      kind: 'qr',
      showQrSlot: side.showQrSlot,
      qrSlotX: side.qrSlotX,
      qrSlotY: side.qrSlotY,
      qrSizeMm: side.qrSizeMm,
    };
  }
  if (target.kind === 'nfc') {
    return {
      kind: 'nfc',
      showNfcIcon: side.showNfcIcon,
      nfcX: side.nfcX,
      nfcY: side.nfcY,
      nfcSizeMm: side.nfcSizeMm,
      nfcIconColor: side.nfcIconColor,
    };
  }
  return {
    kind: 'background',
    backgroundColor: side.backgroundColor,
    gradientTo: side.gradientTo,
    backgroundImageUrl: side.backgroundImageUrl,
    showBorder: side.showBorder,
    borderColor: side.borderColor,
    borderWidthPx: side.borderWidthPx,
  };
}

export function applyElementSnapshot(
  side: CardSideDesign,
  snapshot: CardElementSnapshot
): CardSideDesign {
  if (snapshot.kind === 'text') {
    const exists = side.elements.some((el) => el.id === snapshot.id);
    return {
      ...side,
      elements: exists
        ? side.elements.map((el) => (el.id === snapshot.id ? { ...snapshot.element } : el))
        : [...side.elements, { ...snapshot.element }],
    };
  }
  if (snapshot.kind === 'shape') {
    const shapes = side.shapes || [];
    const exists = shapes.some((shp) => shp.id === snapshot.id);
    return {
      ...side,
      shapes: exists
        ? shapes.map((shp) => (shp.id === snapshot.id ? { ...snapshot.shape } : shp))
        : [...shapes, { ...snapshot.shape }],
    };
  }
  if (snapshot.kind === 'avatar') {
    return {
      ...side,
      showAvatar: snapshot.showAvatar,
      avatarX: snapshot.avatarX,
      avatarY: snapshot.avatarY,
      avatarSizeMm: snapshot.avatarSizeMm,
      avatarShape: snapshot.avatarShape,
      showAvatarBorder: snapshot.showAvatarBorder,
      avatarBorderColor: snapshot.avatarBorderColor,
      avatarDataUrl: snapshot.avatarDataUrl,
    };
  }
  if (snapshot.kind === 'logo') {
    return {
      ...side,
      logoDataUrl: snapshot.logoDataUrl,
      logoX: snapshot.logoX,
      logoY: snapshot.logoY,
      logoWidthMm: snapshot.logoWidthMm,
      logoHeightMm: snapshot.logoHeightMm,
    };
  }
  if (snapshot.kind === 'qr') {
    return {
      ...side,
      showQrSlot: snapshot.showQrSlot,
      qrSlotX: snapshot.qrSlotX,
      qrSlotY: snapshot.qrSlotY,
      qrSizeMm: snapshot.qrSizeMm,
    };
  }
  if (snapshot.kind === 'nfc') {
    return {
      ...side,
      showNfcIcon: snapshot.showNfcIcon,
      nfcX: snapshot.nfcX,
      nfcY: snapshot.nfcY,
      nfcSizeMm: snapshot.nfcSizeMm,
      nfcIconColor: snapshot.nfcIconColor ?? side.nfcIconColor,
    };
  }
  return {
    ...side,
    backgroundColor: snapshot.backgroundColor,
    gradientTo: snapshot.gradientTo,
    backgroundImageUrl: snapshot.backgroundImageUrl,
    showBorder: snapshot.showBorder,
    borderColor: snapshot.borderColor,
    borderWidthPx: snapshot.borderWidthPx,
  };
}

export function areElementSnapshotsEqual(
  a: CardElementSnapshot | null | undefined,
  b: CardElementSnapshot | null | undefined
): boolean {
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Resets ONLY the targeted element on `currentSide` back to its `originalSide`
 * template definition (or `fallbackSnapshot` for user-created elements), without
 * altering any other element or setting on the card.
 */
export function resetSingleElementOnSide(params: {
  currentSide: CardSideDesign;
  originalSide: CardSideDesign;
  target: ElementHistoryTarget;
  fallbackSnapshot?: CardElementSnapshot | null;
}): { nextSide: CardSideDesign; changed: boolean } {
  const { currentSide, originalSide, target, fallbackSnapshot } = params;
  const currentSnap = extractElementSnapshot(currentSide, target);
  if (!currentSnap) {
    return { nextSide: currentSide, changed: false };
  }

  let baselineSnap = extractElementSnapshot(originalSide, target);
  if (!baselineSnap && fallbackSnapshot && fallbackSnapshot.kind === target.kind) {
    baselineSnap = fallbackSnapshot;
  }

  // Fallback for previously saved custom elements that aren't in the base template
  if (!baselineSnap && currentSnap.kind === 'text') {
    const sampleColor = originalSide.elements[0]?.color || '#0B1D3A';
    baselineSnap = {
      kind: 'text',
      id: currentSnap.id,
      element: {
        ...currentSnap.element,
        fontSizePt: 9,
        fontFamily: 'Plus Jakarta Sans',
        fontWeight: 'normal',
        fontStyle: 'normal',
        textDecoration: 'none',
        uppercase: false,
        curveDeg: 0,
        align: 'left',
        color: sampleColor,
      },
    };
  } else if (!baselineSnap && currentSnap.kind === 'shape') {
    baselineSnap = {
      kind: 'shape',
      id: currentSnap.id,
      shape: {
        ...currentSnap.shape,
        color: '#0B1D3A',
        gradientTo: undefined,
        rotationDeg: 0,
        borderWidthPx: 0,
        opacity: 1,
      },
    };
  }

  if (!baselineSnap || areElementSnapshotsEqual(currentSnap, baselineSnap)) {
    return { nextSide: currentSide, changed: false };
  }

  return {
    nextSide: applyElementSnapshot(currentSide, baselineSnap),
    changed: true,
  };
}

/**
 * Ensures text boxes, QR slots, avatars, and logos stay within card trim bounds
 * and never overlap side-by-side QR codes.
 */
export function normalizeSideElementLayout(
  side: CardSideDesign,
  orientation: 'landscape' | 'vertical' = 'landscape'
): CardSideDesign {
  const cloned = JSON.parse(JSON.stringify(side)) as CardSideDesign;
  const hasMediaClip = Boolean(resolveSideMediaClipCircle(cloned));

  let qrSlotX = cloned.qrSlotX ?? 68;
  let qrSlotY = cloned.qrSlotY ?? 22;
  const qrSizeMm = cloned.qrSizeMm || 17;
  const qrWPct = mmToTrimWidthPct(qrSizeMm, orientation);
  const qrHPct = mmToTrimHeightPct(qrSizeMm, orientation);

  if (cloned.showQrSlot && !hasMediaClip) {
    if (qrSlotX + qrWPct > 96) {
      qrSlotX = Number(Math.max(4, 96 - qrWPct).toFixed(2));
    }
    if (qrSlotY + qrHPct > 96) {
      qrSlotY = Number(Math.max(4, 96 - qrHPct).toFixed(2));
    }
  }

  let avatarX = cloned.avatarX ?? 8;
  let avatarY = cloned.avatarY ?? 12;
  const avatarSizeMm = cloned.avatarSizeMm || 15;
  if (cloned.showAvatar && !hasMediaClip) {
    const avW = mmToTrimWidthPct(avatarSizeMm, orientation);
    const avH = mmToTrimHeightPct(avatarSizeMm, orientation);
    if (avatarX + avW > 96) avatarX = Number(Math.max(4, 96 - avW).toFixed(2));
    if (avatarY + avH > 96) avatarY = Number(Math.max(4, 96 - avH).toFixed(2));
  }

  let logoX = cloned.logoX ?? 8;
  let logoY = cloned.logoY ?? 12;
  const logoWidthMm = cloned.logoWidthMm || 14;
  if (cloned.logoDataUrl && !hasMediaClip) {
    const lgW = mmToTrimWidthPct(logoWidthMm, orientation);
    if (logoX + lgW > 96) logoX = Number(Math.max(4, 96 - lgW).toFixed(2));
    if (logoY > 88) logoY = 82;
  }

  const normalizedElements = (cloned.elements || []).map((el) => {
    const xPct = Number(Math.max(2, Math.min(92, el.xPct ?? 8)).toFixed(2));
    const yPct = Number(Math.max(2, Math.min(93, el.yPct ?? 12)).toFixed(2));
    let maxW = Math.max(18, Math.min(el.maxWidthPct || 82, 94 - xPct));

    if (
      cloned.showQrSlot &&
      !hasMediaClip &&
      xPct < qrSlotX - 6 &&
      yPct + 10 > qrSlotY &&
      yPct < qrSlotY + qrHPct + 4
    ) {
      maxW = Math.max(24, Math.min(maxW, Number((qrSlotX - xPct - 3).toFixed(1))));
    }

    return {
      ...el,
      xPct,
      yPct,
      maxWidthPct: Number(maxW.toFixed(1)),
    };
  });

  return {
    ...cloned,
    qrSlotX,
    qrSlotY,
    avatarX,
    avatarY,
    logoX,
    logoY,
    elements: normalizedElements,
  };
}

/**
 * Reflows a card side cleanly when switching between Landscape (85.6 x 54 mm)
 * and Vertical (54 x 85.6 mm) formats, preserving visual hierarchy and preventing
 * edge clipping or element collisions.
 */
export function adaptSideForOrientation(
  side: CardSideDesign,
  targetOrientation: 'landscape' | 'vertical',
  sourceOrientation?: 'landscape' | 'vertical'
): CardSideDesign {
  if (sourceOrientation && sourceOrientation === targetOrientation) {
    return normalizeSideElementLayout(side, targetOrientation);
  }
  const cloned = JSON.parse(JSON.stringify(side)) as CardSideDesign;
  if (resolveSideMediaClipCircle(cloned)) {
    return cloned;
  }

  const shapes = (cloned.shapes || []).map((s) => ({ ...s }));
  const elements = (cloned.elements || []).map((e) => ({ ...e }));

  if (targetOrientation === 'vertical') {
    // Check if dual horizontal split layout (e.g. gold-obsidian-split back: dark left + gold right)
    const halfPanel = shapes.find(
      (s) =>
        s.kind === 'rect' &&
        s.xPct >= 38 &&
        s.xPct <= 58 &&
        s.widthPct >= 40 &&
        s.heightPct >= 75
    );
    const verticalSep = shapes.find(
      (s) => s.kind === 'line' && s.widthPct <= 4 && s.heightPct >= 65
    );

    if (halfPanel) {
      const nextShapes: CardShapeElement[] = [
        { ...halfPanel, xPct: 0, yPct: 44, widthPct: 100, heightPct: 56 },
      ];
      if (verticalSep) {
        nextShapes.push({
          ...verticalSep,
          xPct: 8,
          yPct: 42.3,
          widthPct: 84,
          heightPct: 1.0,
        });
      }

      const topPanelEls = elements.filter((e) => e.xPct < 42);
      const bottomPanelEls = elements.filter((e) => e.xPct >= 42);
      const innerRule = shapes.find(
        (s) => s.id !== verticalSep?.id && s.kind === 'line' && s.xPct >= 42
      );

      const qrSizeMm = Math.min(18, cloned.qrSizeMm || 18);
      const qrWPct = mmToTrimWidthPct(qrSizeMm, 'vertical');
      const qrSlotX = Number(((100 - qrWPct) / 2).toFixed(2));
      const qrSlotY = topPanelEls.length > 0 ? 17 : 12;

      const reflowedTop = topPanelEls
        .sort((a, b) => a.yPct - b.yPct)
        .map((el, idx) => ({
          ...el,
          xPct: 8,
          yPct: Number((6.5 + idx * 5.2).toFixed(1)),
          maxWidthPct: 84,
          align: 'center' as const,
        }));

      const hasAvatar = Boolean(cloned.showAvatar);
      const avatarSizeMm = Math.min(13, cloned.avatarSizeMm || 13);
      const avWPct = mmToTrimWidthPct(avatarSizeMm, 'vertical');
      const avatarX = Number(((100 - avWPct) / 2).toFixed(2));
      const avatarY = 46.5;

      const sortedBottom = [...bottomPanelEls].sort((a, b) => a.yPct - b.yPct);
      const startY = hasAvatar ? 63.5 : 49;
      const availH = 92 - startY;
      const step = Math.max(6.2, Math.min(10, availH / Math.max(1, sortedBottom.length + (innerRule ? 0.6 : 0))));

      let ruleInsertedY: number | null = null;
      const reflowedBottom = sortedBottom.map((el, idx) => {
        const isLastWebsite = idx === sortedBottom.length - 1 && innerRule;
        const y = Number(
          Math.min(91, startY + idx * step + (isLastWebsite ? step * 0.45 : 0)).toFixed(1)
        );
        if (isLastWebsite) {
          ruleInsertedY = Number(Math.max(startY + 2, y - 3.6).toFixed(1));
        }
        return {
          ...el,
          xPct: 8,
          yPct: y,
          maxWidthPct: 84,
          align: 'center' as const,
        };
      });

      if (innerRule) {
        nextShapes.push({
          ...innerRule,
          xPct: 22,
          yPct: ruleInsertedY ?? 81,
          widthPct: 56,
          heightPct: 1.0,
        });
      }

      return normalizeSideElementLayout(
        {
          ...cloned,
          shapes: nextShapes,
          qrSizeMm,
          qrSlotX,
          qrSlotY,
          avatarSizeMm,
          avatarX,
          avatarY,
          logoX: 8,
          logoY: 6,
          logoWidthMm: Math.min(11, cloned.logoWidthMm || 10),
          nfcX: Math.min(84, cloned.nfcX ?? 84),
          nfcY: 5.5,
          elements: [...reflowedTop, ...reflowedBottom],
        },
        'vertical'
      );
    }

    // Determine dominant alignment on source side
    const centerCount = elements.filter((e) => e.align === 'center').length;
    const rightCount = elements.filter((e) => e.align === 'right').length;
    const dominantAlign: 'left' | 'center' | 'right' =
      centerCount > elements.length / 2
        ? 'center'
        : rightCount > elements.length / 2
          ? 'right'
          : 'left';

    let topUsedY = 8;
    const nextShapes: CardShapeElement[] = shapes.map((s) => {
      // Top or bottom full-width band
      if (s.widthPct >= 75 && s.heightPct <= 36) {
        const nextH = Number(Math.max(1.2, Math.min(26, s.heightPct * 0.65)).toFixed(2));
        if (s.yPct <= 14) {
          topUsedY = Math.max(topUsedY, s.yPct + nextH + 4);
          return { ...s, heightPct: nextH };
        }
        if (s.yPct >= 70) {
          const nextY = Number(Math.min(98 - nextH, Math.max(82, s.yPct)).toFixed(2));
          return { ...s, yPct: nextY, heightPct: nextH };
        }
        return { ...s, heightPct: nextH };
      }
      // Left vertical accent/sidebar converted cleanly to top bar
      if (s.xPct <= 5 && s.heightPct >= 75 && s.widthPct <= 30) {
        const nextH = s.widthPct <= 12 ? 5 : 22;
        topUsedY = Math.max(topUsedY, nextH + 4);
        return { ...s, xPct: 0, yPct: 0, widthPct: 100, heightPct: nextH };
      }
      // Decorative left pearl circle (slate-wave-minimal) shifted to top arc
      if (s.kind === 'circle' && s.xPct < 0 && s.heightPct > 90) {
        topUsedY = Math.max(topUsedY, 26);
        return { ...s, xPct: -12, yPct: -26, widthPct: 124, heightPct: 50 };
      }
      // Card-in-card container
      if (s.widthPct >= 70 && s.heightPct >= 65) {
        return { ...s, xPct: 6, yPct: 6, widthPct: 88, heightPct: 88 };
      }
      // Accent lines / pills
      if (s.heightPct <= 14 && s.widthPct < 75) {
        const nextW = Number(Math.min(80, Math.max(28, s.widthPct)).toFixed(1));
        const nextX =
          dominantAlign === 'center'
            ? Number(((100 - nextW) / 2).toFixed(1))
            : dominantAlign === 'right'
              ? Number((92 - nextW).toFixed(1))
              : 8;
        return { ...s, xPct: nextX, widthPct: nextW };
      }
      return s;
    });

    const hasLogo = Boolean(cloned.logoDataUrl);
    const logoWidthMm = Math.min(14, cloned.logoWidthMm || 12);
    const lgWPct = mmToTrimWidthPct(logoWidthMm, 'vertical');
    const lgHPct = cloned.logoHeightMm
      ? mmToTrimHeightPct(cloned.logoHeightMm, 'vertical')
      : lgWPct * 0.65;
    const isCenteredLogo = (cloned.logoX ?? 8) >= 30 && (cloned.logoX ?? 8) <= 55;
    const logoX = isCenteredLogo ? Number(((100 - lgWPct) / 2).toFixed(2)) : 8;
    const logoY = Number(Math.max(5.5, topUsedY > 14 ? 5.5 : topUsedY).toFixed(2));
    if (hasLogo) {
      topUsedY = Math.max(topUsedY, logoY + lgHPct + 5);
    }

    const hasAvatar = Boolean(cloned.showAvatar);
    const avatarSizeMm = Math.min(16, cloned.avatarSizeMm || 14);
    const avWPct = mmToTrimWidthPct(avatarSizeMm, 'vertical');
    const avHPct = mmToTrimHeightPct(avatarSizeMm, 'vertical');
    const avatarX = Number(((100 - avWPct) / 2).toFixed(2));
    let avatarY = Number(Math.max(topUsedY, 13).toFixed(2));
    if (hasAvatar && !cloned.showQrSlot) {
      topUsedY = Math.max(topUsedY, avatarY + avHPct + 5);
    }

    const hasQr = Boolean(cloned.showQrSlot);
    const qrSizeMm = Math.min(19, cloned.qrSizeMm || 19);
    const qrWPct = mmToTrimWidthPct(qrSizeMm, 'vertical');
    const qrHPct = mmToTrimHeightPct(qrSizeMm, 'vertical');
    const qrSlotX = Number(((100 - qrWPct) / 2).toFixed(2));
    const qrAtBottom = (cloned.qrSlotY ?? 22) >= 44;
    const qrSlotY = hasQr
      ? qrAtBottom
        ? Number(Math.min(72, 92 - qrHPct).toFixed(2))
        : Number(Math.max(topUsedY, 15).toFixed(2))
      : cloned.qrSlotY;

    if (hasQr && !qrAtBottom) {
      topUsedY = Math.max(topUsedY, qrSlotY + qrHPct + 6);
    }
    if (hasAvatar && hasQr) {
      avatarY = qrAtBottom ? Number(Math.max(topUsedY, 12).toFixed(2)) : Number((qrSlotY + qrHPct + 4).toFixed(2));
      topUsedY = Math.max(topUsedY, avatarY + avHPct + 4);
    }

    // Separate top header text (inside top band) vs main body elements
    const headerEls = elements.filter((e) => e.yPct <= 11 && nextShapes.some((s) => s.yPct === 0 && s.heightPct >= 10 && s.heightPct <= 26));
    const headerIds = new Set(headerEls.map((e) => e.id));
    const bodyEls = elements.filter((e) => !headerIds.has(e.id)).sort((a, b) => a.yPct - b.yPct || a.xPct - b.xPct);

    const bodyStartY = Math.max(topUsedY, 18);
    const bodyBottomLimit = hasQr && qrAtBottom ? qrSlotY - 5 : 91;
    const step = Math.max(
      7.2,
      Math.min(11.5, (bodyBottomLimit - bodyStartY) / Math.max(1, bodyEls.length))
    );

    const reflowedHeaders = headerEls.map((e) => ({
      ...e,
      xPct: hasLogo && logoY <= 12 ? 32 : 8,
      yPct: 4.8,
      maxWidthPct: hasLogo && logoY <= 12 ? 54 : 74,
    }));

    const reflowedBody = bodyEls.map((e, idx) => {
      const y = Number(Math.min(bodyBottomLimit - 4, bodyStartY + idx * step).toFixed(1));
      const useAlign = e.align || dominantAlign;
      return {
        ...e,
        xPct: 8,
        yPct: y,
        maxWidthPct: 84,
        align: useAlign,
      };
    });

    // Place small horizontal accent rules cleanly right above the first body item if one exists
    const finalShapes = nextShapes.map((s) => {
      if (s.kind === 'line' && s.widthPct < 75 && reflowedBody.length > 0) {
        return {
          ...s,
          yPct: Number(Math.max(8, reflowedBody[0].yPct - 3.5).toFixed(1)),
        };
      }
      return s;
    });

    return normalizeSideElementLayout(
      {
        ...cloned,
        shapes: finalShapes,
        logoX,
        logoY,
        logoWidthMm,
        avatarX,
        avatarY,
        avatarSizeMm,
        qrSlotX,
        qrSlotY,
        qrSizeMm,
        nfcX: Math.min(84, cloned.nfcX ?? 84),
        nfcY: 5,
        elements: [...reflowedHeaders, ...reflowedBody],
      },
      'vertical'
    );
  }

  // Converting Vertical -> Landscape (85.6 x 54 mm)
  const hasQr = Boolean(cloned.showQrSlot);
  const qrSizeMm = Math.min(22, Math.max(18, cloned.qrSizeMm || 21));
  const qrSlotX = 68;
  const qrSlotY = 22;
  const sortedEls = [...elements].sort((a, b) => a.yPct - b.yPct);
  const startY = cloned.logoDataUrl ? 34 : 20;
  const step = Math.max(11, Math.min(16, (86 - startY) / Math.max(1, sortedEls.length)));

  const reflowedLandscapeEls = sortedEls.map((e, idx) => ({
    ...e,
    xPct: 8,
    yPct: Number(Math.min(84, startY + idx * step).toFixed(1)),
    maxWidthPct: hasQr ? 54 : 82,
    align: 'left' as const,
  }));

  const reflowedLandscapeShapes = shapes.map((s) => {
    if (s.widthPct >= 75 && s.heightPct <= 30) {
      const nextH = Number(Math.min(24, s.heightPct / 0.65).toFixed(2));
      const nextY = s.yPct >= 70 ? Number(Math.max(76, 100 - nextH).toFixed(2)) : s.yPct;
      return { ...s, yPct: nextY, heightPct: nextH };
    }
    return s;
  });

  return normalizeSideElementLayout(
    {
      ...cloned,
      shapes: reflowedLandscapeShapes,
      logoX: 8,
      logoY: 12,
      avatarX: hasQr ? 40 : 68,
      avatarY: 16,
      qrSlotX,
      qrSlotY,
      qrSizeMm,
      nfcX: 88,
      nfcY: 10,
      elements: reflowedLandscapeEls,
    },
    'landscape'
  );
}


