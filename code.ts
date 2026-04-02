// FlowMap Plugin - code.ts

const FLOW_KEY = 'flowmap_v1';
const CONN_KEY = 'flowmap_conn_v1';

interface StoredConnection {
  connectorId: string;
  startId: string;
  endId: string;
  typeId: string;
  label: string;
  labelGroupId: string | null;
  isVector: boolean; // true = LINE 노드 (documentchange로 직접 업데이트 필요)
  startMagnet?: Magnet;
  endMagnet?: Magnet;
}

figma.showUI(__html__, { width: 320, height: 560, title: 'FlowMap' });

// ─── 데이터 관리 ───────────────────────────────────────────────

function getStoredIds(): string[] {
  try { return JSON.parse(figma.currentPage.getPluginData(FLOW_KEY) || '[]'); }
  catch { return []; }
}

function saveIds(ids: string[]): void {
  figma.currentPage.setPluginData(FLOW_KEY, JSON.stringify(ids));
}

function getStoredConns(): StoredConnection[] {
  try { return JSON.parse(figma.currentPage.getPluginData(CONN_KEY) || '[]'); }
  catch { return []; }
}

function saveConns(conns: StoredConnection[]): void {
  figma.currentPage.setPluginData(CONN_KEY, JSON.stringify(conns));
}

function isFlowNode(n: BaseNode): n is FrameNode | ComponentNode | ComponentSetNode {
  return n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'COMPONENT_SET';
}

function getValidFrames(ids: string[]): (FrameNode | ComponentNode | ComponentSetNode)[] {
  return ids.reduce<(FrameNode | ComponentNode | ComponentSetNode)[]>((acc, id) => {
    const node = figma.currentPage.findOne(n => n.id === id);
    if (node && isFlowNode(node)) acc.push(node as FrameNode | ComponentNode | ComponentSetNode);
    return acc;
  }, []);
}

// ─── UI 동기화 ────────────────────────────────────────────────

function syncUI(): void {
  const storedIds = getStoredIds();
  const frames = getValidFrames(storedIds);
  if (frames.length !== storedIds.length) saveIds(frames.map(f => f.id));

  const allConns = getStoredConns();
  const validConns = allConns.filter(c =>
    figma.currentPage.findOne(n => n.id === c.connectorId) != null
  );
  if (validConns.length !== allConns.length) saveConns(validConns);

  const selected = figma.currentPage.selection
    .filter(n => isFlowNode(n))
    .slice(0, 2)
    .map(n => ({ id: n.id, name: n.name }));

  const frameMap = new Map(frames.map(f => [f.id, f.name]));
  const connsWithNames = validConns.map(c => ({
    ...c,
    startName: frameMap.get(c.startId) ?? '(삭제된 프레임)',
    endName:   frameMap.get(c.endId)   ?? '(삭제된 프레임)',
  }));

  figma.ui.postMessage({
    type: 'sync',
    frames: frames.map(f => ({ id: f.id, name: f.name })),
    selected,
    connections: connsWithNames,
  });
}

figma.on('selectionchange', syncUI);
figma.on('currentpagechange', syncUI);

// ─── documentchange: VectorNode 폴백 전용 ────────────────────────
// dynamic-page 모드에서는 loadAllPagesAsync 이후 등록 필요
figma.loadAllPagesAsync().then(() => {
figma.on('documentchange', async (event) => {
  const movedFrameIds = new Set<string>();
  // 목록에 추가된 프레임 + 연결에 사용된 프레임 모두 추적
  const vectorConns = getStoredConns().filter(c => c.isVector);
  if (vectorConns.length === 0) return;
  const trackedIds = new Set<string>(
    vectorConns.reduce<string[]>((a, c) => { a.push(c.startId, c.endId); return a; }, [])
  );
  const posProps = new Set(['x', 'y', 'absoluteTransform', 'relativeTransform']);

  for (const change of event.documentChanges) {
    if (change.type !== 'PROPERTY_CHANGE') continue;
    if (!trackedIds.has(change.id)) continue;
    const props = change.properties as string[];
    if (props.some(p => posProps.has(p))) movedFrameIds.add(change.id);
  }

  if (movedFrameIds.size === 0) return;

  for (const conn of vectorConns) {
    if (!movedFrameIds.has(conn.startId) && !movedFrameIds.has(conn.endId)) continue;
    await updateConnLine(conn);
  }
});
}); // loadAllPagesAsync

async function updateConnLine(conn: StoredConnection): Promise<void> {
  const startNode = figma.currentPage.findOne(n => n.id === conn.startId);
  const endNode   = figma.currentPage.findOne(n => n.id === conn.endId);
  if (!startNode || !endNode) return;

  const sBox = (startNode as FrameNode).absoluteBoundingBox;
  const eBox = (endNode as FrameNode).absoluteBoundingBox;
  if (!sBox || !eBox) return;

  const magnets = getConnectionMagnets(conn, sBox, eBox);
  const connNode = figma.currentPage.findOne(n => n.id === conn.connectorId);

  if (connNode) {
    if (connNode.type === 'CONNECTOR') {
      // ConnectorNode: magnet 방향만 최신화 (위치는 Figma가 자동 추적)
      const c = connNode as ConnectorNode;
      c.connectorStart = { endpointNodeId: conn.startId, magnet: magnets.start };
      c.connectorEnd   = { endpointNodeId: conn.endId,   magnet: magnets.end };
    } else if (connNode.type === 'LINE' || connNode.type === 'VECTOR') {
      // VectorNode 폴백: 경로 재계산
      if (connNode.type === 'LINE') {
        const p1 = edgePoint(sBox, magnets.start);
        const p2 = edgePoint(eBox, magnets.end);
        // 구형 LINE 노드 호환
        const dx = p2.x - p1.x, dy = p2.y - p1.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        const line = connNode as LineNode;
        line.x = p1.x; line.y = p1.y;
        line.resize(Math.max(len, 1), 0);
        line.rotation = -Math.atan2(dy, dx) * (180 / Math.PI);
      } else {
        const v = connNode as VectorNode;
        const origNet = v.vectorNetwork;
        const isElbowed = origNet.vertices.length === 4;
        const wpts = getRoutePoints(sBox, eBox, magnets, isElbowed ? 'ELBOWED' : 'STRAIGHT');
        const minX = Math.min(...wpts.map(p => p.x));
        const minY = Math.min(...wpts.map(p => p.y));
        const newVerts = wpts.map((p, i) => ({
          ...(origNet.vertices[i] ?? {}),
          x: p.x - minX,
          y: p.y - minY,
        }));
        await v.setVectorNetworkAsync({
          vertices: newVerts as VectorVertex[],
          segments: Array.from(origNet.segments),
          regions:  Array.from(origNet.regions ?? []),
        });
        v.x = minX;
        v.y = minY;
      }
    }
  }

  // 레이블도 중간 지점으로 이동
  if (conn.labelGroupId) {
    const labelGroup = figma.currentPage.findOne(n => n.id === conn.labelGroupId);
    if (labelGroup) {
      labelGroup.x = (sBox.x + sBox.width / 2 + eBox.x + eBox.width / 2) / 2 - labelGroup.width / 2;
      labelGroup.y = (sBox.y + sBox.height / 2 + eBox.y + eBox.height / 2) / 2 - labelGroup.height / 2;
    }
  }
}

// ─── 메시지 처리 ──────────────────────────────────────────────

figma.ui.onmessage = async (msg: { type: string; [key: string]: unknown }) => {
  switch (msg.type) {
    case 'init':          syncUI(); break;
    case 'add-selection': handleAddSelection(); break;
    case 'remove-frame':  handleRemoveFrame(msg.id as string); break;
    case 'clear-frames':  saveIds([]); syncUI(); break;
    case 'focus-frame':   handleFocusFrame(msg.id as string); break;
    case 'connect':       await handleConnect(msg); break;
    case 'delete-conn':   handleDeleteConn(msg.connectorId as string); break;
    case 'focus-conn':    handleFocusConn(msg.connectorId as string); break;
    case 'arrange':       handleArrange(msg.direction as string, msg.gap as number); break;
  }
};

// ─── 핸들러 ──────────────────────────────────────────────────

function handleAddSelection(): void {
  const sel = figma.currentPage.selection.filter(n => isFlowNode(n));
  if (sel.length === 0) { toast('캔버스에서 프레임을 먼저 선택해주세요.', true); return; }
  const stored = getStoredIds();
  const added = sel.filter(n => !stored.includes(n.id));
  if (added.length === 0) { toast('이미 모두 추가된 프레임입니다.', true); return; }
  saveIds([...stored, ...added.map(n => n.id)]);
  syncUI();
  toast(`${added.length}개 프레임이 추가되었습니다.`);
}

function handleRemoveFrame(id: string): void {
  saveIds(getStoredIds().filter(i => i !== id));
  syncUI();
}

function handleFocusFrame(id: string): void {
  const node = figma.currentPage.findOne(n => n.id === id);
  if (node) {
    figma.currentPage.selection = [node as SceneNode];
    figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
  }
}

function handleDeleteConn(connectorId: string): void {
  const conns = getStoredConns();
  const conn = conns.find(c => c.connectorId === connectorId);
  const connector = figma.currentPage.findOne(n => n.id === connectorId);
  if (connector) connector.remove();
  if (conn?.labelGroupId) {
    const label = figma.currentPage.findOne(n => n.id === conn.labelGroupId);
    if (label) label.remove();
  }
  saveConns(conns.filter(c => c.connectorId !== connectorId));
  syncUI();
  toast('연결이 삭제되었습니다.');
}

function handleFocusConn(connectorId: string): void {
  const node = figma.currentPage.findOne(n => n.id === connectorId);
  if (node) {
    figma.currentPage.selection = [node as SceneNode];
    figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
  }
}

async function handleConnect(msg: { [key: string]: unknown }): Promise<void> {
  try {
  const startId = msg.startId as string;
  const endId   = msg.endId as string;

  const startNode = figma.currentPage.findOne(n => n.id === startId);
  const endNode   = figma.currentPage.findOne(n => n.id === endId);

  if (!startNode || !endNode)      { toast('프레임을 찾을 수 없습니다.', true); return; }
  if (startNode.id === endNode.id) { toast('같은 프레임끼리는 연결할 수 없습니다.', true); return; }

  const sBox = (startNode as FrameNode).absoluteBoundingBox;
  const eBox = (endNode as FrameNode).absoluteBoundingBox;
  if (!sBox || !eBox) { toast('프레임 위치를 확인할 수 없습니다.', true); return; }

  const rgb = hexToRgb(msg.color as string);
  const startMagnet = normalizeMagnetPreference(msg.startMagnet);
  const endMagnet = normalizeMagnetPreference(msg.endMagnet);
  const magnets = resolveConnectionMagnets(startId, endId, sBox, eBox, startMagnet, endMagnet);
  const label = ((msg.label as string) ?? '').trim();

  let connectorId: string;
  let isVector = false;
  let labelGroupId: string | null = null;
  const strokeWeight = (msg.strokeWeight as number) || 2;
  const lineType     = (msg.lineType as string)     || 'ELBOWED';
  const direction    = (msg.direction as string)    || 'forward';
  const typeEndCap   = msg.endCap as ConnectorStrokeCap;

  // 방향에 따라 시작/끝 화살표 결정
  let startCap: ConnectorStrokeCap = 'NONE';
  let endCap: ConnectorStrokeCap   = typeEndCap;
  if (direction === 'backward') { startCap = typeEndCap; endCap = 'NONE'; }
  else if (direction === 'both')  { startCap = typeEndCap; endCap = typeEndCap; }
  else if (direction === 'none')  { startCap = 'NONE';     endCap = 'NONE'; }

  // 이 Figma Design 버전에서 createConnector 미지원 → VectorNode 사용
  // documentchange 이벤트로 프레임 이동 감지 후 경로 재계산
  const v = await createVectorArrow(
    sBox, eBox, magnets, rgb, msg.dashed as boolean,
    strokeWeight, startCap as StrokeCap, endCap as StrokeCap, lineType
  );

  connectorId = v.id;
  isVector = true;
  toast('연결 완료!');

  if (label) {
    const group = await createLabel(sBox, eBox, label, rgb);
    labelGroupId = group?.id ?? null;
  }

  const conns = getStoredConns();
  conns.push({
    connectorId, startId, endId, typeId: msg.typeId as string, label, labelGroupId, isVector,
    startMagnet: magnets.start, endMagnet: magnets.end,
  });
  saveConns(conns);
  syncUI();
  } catch (e) {
    toast(`오류: ${e instanceof Error ? e.message : String(e)}`, true);
  }
}

// ─── 연결선 도우미 ────────────────────────────────────────────

type Magnet = 'TOP' | 'BOTTOM' | 'LEFT' | 'RIGHT';
type MagnetPreference = Magnet | 'AUTO';

function calcMagnets(s: Rect, e: Rect): { start: Magnet; end: Magnet } {
  const dx = (e.x + e.width / 2) - (s.x + s.width / 2);
  const dy = (e.y + e.height / 2) - (s.y + s.height / 2);
  const a  = Math.abs(Math.atan2(dy, dx));
  if (a < Math.PI / 4 || a > 3 * Math.PI / 4)
    return dx > 0 ? { start: 'RIGHT', end: 'LEFT' } : { start: 'LEFT', end: 'RIGHT' };
  return dy > 0 ? { start: 'BOTTOM', end: 'TOP' } : { start: 'TOP', end: 'BOTTOM' };
}

function normalizeMagnetPreference(value: unknown): MagnetPreference {
  return value === 'TOP' || value === 'BOTTOM' || value === 'LEFT' || value === 'RIGHT'
    ? value
    : 'AUTO';
}

function getPrimaryAxis(s: Rect, e: Rect): 'horizontal' | 'vertical' {
  const dx = (e.x + e.width / 2) - (s.x + s.width / 2);
  const dy = (e.y + e.height / 2) - (s.y + s.height / 2);
  const a  = Math.abs(Math.atan2(dy, dx));
  return (a < Math.PI / 4 || a > 3 * Math.PI / 4) ? 'horizontal' : 'vertical';
}

function getConnectionMagnets(
  conn: StoredConnection,
  s: Rect,
  e: Rect
): { start: Magnet; end: Magnet } {
  if (conn.startMagnet && conn.endMagnet) {
    return { start: conn.startMagnet, end: conn.endMagnet };
  }
  return calcMagnets(s, e);
}

function getMagnetCandidates(s: Rect, e: Rect): Array<{ start: Magnet; end: Magnet }> {
  const base = calcMagnets(s, e);
  const axis = getPrimaryAxis(s, e);
  const candidates: Array<{ start: Magnet; end: Magnet }> = axis === 'horizontal'
    ? [
        base,
        { start: 'BOTTOM', end: 'BOTTOM' },
        { start: 'TOP', end: 'TOP' },
        base.start === 'RIGHT'
          ? { start: 'LEFT', end: 'RIGHT' }
          : { start: 'RIGHT', end: 'LEFT' },
      ]
    : [
        base,
        { start: 'RIGHT', end: 'RIGHT' },
        { start: 'LEFT', end: 'LEFT' },
        base.start === 'BOTTOM'
          ? { start: 'TOP', end: 'BOTTOM' }
          : { start: 'BOTTOM', end: 'TOP' },
      ];

  candidates.sort((a, b) => scoreMagnetPair(s, e, a) - scoreMagnetPair(s, e, b));
  return candidates;
}

function scoreMagnetPair(
  s: Rect,
  e: Rect,
  pair: { start: Magnet; end: Magnet }
): number {
  const p1 = edgePoint(s, pair.start);
  const p2 = edgePoint(e, pair.end);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function findAvailableMagnets(
  startId: string,
  endId: string,
  s: Rect,
  e: Rect
): { start: Magnet; end: Magnet } {
  const related = getStoredConns().filter(conn =>
    (conn.startId === startId && conn.endId === endId) ||
    (conn.startId === endId && conn.endId === startId)
  );
  const startUsage = new Map<Magnet, number>();
  const endUsage = new Map<Magnet, number>();

  for (const conn of related) {
    let relatedStartMagnet = conn.startMagnet;
    let relatedEndMagnet = conn.endMagnet;

    if (!relatedStartMagnet || !relatedEndMagnet) {
      const relatedStartNode = figma.currentPage.findOne(n => n.id === conn.startId);
      const relatedEndNode = figma.currentPage.findOne(n => n.id === conn.endId);
      const relatedStartBox = (relatedStartNode as FrameNode | ComponentNode | ComponentSetNode | null)?.absoluteBoundingBox;
      const relatedEndBox = (relatedEndNode as FrameNode | ComponentNode | ComponentSetNode | null)?.absoluteBoundingBox;
      if (relatedStartBox && relatedEndBox) {
        const inferred = calcMagnets(relatedStartBox, relatedEndBox);
        relatedStartMagnet = inferred.start;
        relatedEndMagnet = inferred.end;
      }
    }

    if (!relatedStartMagnet || !relatedEndMagnet) continue;

    if (conn.startId === startId && conn.endId === endId) {
      startUsage.set(relatedStartMagnet, (startUsage.get(relatedStartMagnet) ?? 0) + 1);
      endUsage.set(relatedEndMagnet, (endUsage.get(relatedEndMagnet) ?? 0) + 1);
    } else {
      startUsage.set(relatedEndMagnet, (startUsage.get(relatedEndMagnet) ?? 0) + 1);
      endUsage.set(relatedStartMagnet, (endUsage.get(relatedStartMagnet) ?? 0) + 1);
    }
  }

  const candidates = getMagnetCandidates(s, e);
  let best = candidates[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const usageScore =
      (startUsage.get(candidate.start) ?? 0) +
      (endUsage.get(candidate.end) ?? 0);
    const distanceScore = scoreMagnetPair(s, e, candidate) / 100000;
    const score = usageScore + distanceScore;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  return best;
}

function resolveConnectionMagnets(
  startId: string,
  endId: string,
  s: Rect,
  e: Rect,
  startPreference: MagnetPreference,
  endPreference: MagnetPreference
): { start: Magnet; end: Magnet } {
  if (startPreference !== 'AUTO' && endPreference !== 'AUTO') {
    return { start: startPreference, end: endPreference };
  }

  const autoChoice = findAvailableMagnets(startId, endId, s, e);
  if (startPreference === 'AUTO' && endPreference === 'AUTO') return autoChoice;

  const candidates = getMagnetCandidates(s, e).filter(candidate =>
    (startPreference === 'AUTO' || candidate.start === startPreference) &&
    (endPreference === 'AUTO' || candidate.end === endPreference)
  );

  if (candidates.length === 0) {
    return {
      start: startPreference === 'AUTO' ? autoChoice.start : startPreference,
      end: endPreference === 'AUTO' ? autoChoice.end : endPreference,
    };
  }

  candidates.sort((a, b) => {
    const aPenalty =
      (a.start === autoChoice.start ? 0 : 1) +
      (a.end === autoChoice.end ? 0 : 1);
    const bPenalty =
      (b.start === autoChoice.start ? 0 : 1) +
      (b.end === autoChoice.end ? 0 : 1);
    if (aPenalty !== bPenalty) return aPenalty - bPenalty;
    return scoreMagnetPair(s, e, a) - scoreMagnetPair(s, e, b);
  });

  return candidates[0];
}

function edgePoint(b: Rect, m: Magnet): { x: number; y: number } {
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  if (m === 'RIGHT')  return { x: b.x + b.width, y: cy };
  if (m === 'LEFT')   return { x: b.x, y: cy };
  if (m === 'BOTTOM') return { x: cx, y: b.y + b.height };
  if (m === 'TOP')    return { x: cx, y: b.y };
  return { x: cx, y: cy };
}

function getRoutePoints(
  s: Rect,
  e: Rect,
  magnets: { start: Magnet; end: Magnet },
  lineType: string
): Array<{ x: number; y: number }> {
  const p1 = edgePoint(s, magnets.start);
  const p2 = edgePoint(e, magnets.end);

  if (lineType !== 'ELBOWED') return [p1, p2];

  if (magnets.start === magnets.end) {
    if (magnets.start === 'BOTTOM') {
      const routeY = Math.max(s.y + s.height, e.y + e.height) + 40;
      return [p1, { x: p1.x, y: routeY }, { x: p2.x, y: routeY }, p2];
    }
    if (magnets.start === 'TOP') {
      const routeY = Math.min(s.y, e.y) - 40;
      return [p1, { x: p1.x, y: routeY }, { x: p2.x, y: routeY }, p2];
    }
    if (magnets.start === 'RIGHT') {
      const routeX = Math.max(s.x + s.width, e.x + e.width) + 40;
      return [p1, { x: routeX, y: p1.y }, { x: routeX, y: p2.y }, p2];
    }
    const routeX = Math.min(s.x, e.x) - 40;
    return [p1, { x: routeX, y: p1.y }, { x: routeX, y: p2.y }, p2];
  }

  if (magnets.start === 'RIGHT' || magnets.start === 'LEFT') {
    const mx = (p1.x + p2.x) / 2;
    return [p1, { x: mx, y: p1.y }, { x: mx, y: p2.y }, p2];
  }

  const my = (p1.y + p2.y) / 2;
  return [p1, { x: p1.x, y: my }, { x: p2.x, y: my }, p2];
}

async function createVectorArrow(
  s: Rect, e: Rect, magnets: { start: Magnet; end: Magnet }, rgb: RGB, dashed: boolean, strokeWeight: number,
  startCap: StrokeCap, endCap: StrokeCap, lineType: string
): Promise<VectorNode> {
  const wpts = getRoutePoints(s, e, magnets, lineType);

  // 바운딩박스 기준 로컬 좌표로 변환
  const minX = Math.min(...wpts.map(p => p.x));
  const minY = Math.min(...wpts.map(p => p.y));

  const vertices: VectorVertex[] = wpts.map((p, i) => {
    const base = { x: p.x - minX, y: p.y - minY, handleMirroring: 'NONE' as const };
    if (i === 0)              return { ...base, strokeCap: startCap };
    if (i === wpts.length - 1) return { ...base, strokeCap: endCap };
    return base;
  });
  const segments: VectorSegment[] = wpts.slice(0, -1).map((_, i) => ({
    start: i, end: i + 1,
    tangentStart: { x: 0, y: 0 },
    tangentEnd:   { x: 0, y: 0 },
  }));

  const v = figma.createVector();
  await v.setVectorNetworkAsync({ vertices, segments, regions: [] });
  v.x = minX;
  v.y = minY;
  v.strokes = [{ type: 'SOLID', color: rgb }];
  v.strokeWeight = strokeWeight;
  v.fills = [];
  if (dashed) v.dashPattern = [8, 4];
  v.name = '[FlowArrow]';
  return v;
}

// Bug 3 fix: bg → group 먼저 추가한 뒤 text를 맨 위로 올림
async function createLabel(s: Rect, e: Rect, label: string, color: RGB): Promise<GroupNode | null> {
  try {
    await figma.loadFontAsync({ family: 'Inter', style: 'Medium' });
    const midX = (s.x + s.width / 2 + e.x + e.width / 2) / 2;
    const midY = (s.y + s.height / 2 + e.y + e.height / 2) / 2;

    const text = figma.createText();
    text.fontName = { family: 'Inter', style: 'Medium' };
    text.characters = label;
    text.fontSize = 11;
    text.fills = [{ type: 'SOLID', color }];

    const ph = 10, pv = 5;
    const bg = figma.createRectangle();
    bg.cornerRadius = 12;
    bg.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
    bg.strokes = [{ type: 'SOLID', color }];
    bg.strokeWeight = 1.5;
    bg.resize(text.width + ph * 2, text.height + pv * 2);
    bg.x = midX - bg.width / 2; bg.y = midY - bg.height / 2;
    text.x = bg.x + ph; text.y = bg.y + pv;

    // bg 먼저 그룹에 넣고 text를 index 1(맨 위)에 삽입
    const g = figma.group([bg], figma.currentPage);
    g.insertChild(1, text);
    g.name = `[FlowLabel] ${label}`;
    return g;
  } catch { return null; }
}

// ─── 자동 배치 ────────────────────────────────────────────────

function handleArrange(direction: string, gap: number): void {
  const frames = getValidFrames(getStoredIds());
  if (frames.length === 0) { toast('배치할 프레임이 없습니다.', true); return; }
  const sx = frames[0].x, sy = frames[0].y;
  if (direction === 'horizontal') {
    let x = sx;
    for (const f of frames) { f.x = x; f.y = sy; x += f.width + gap; }
  } else if (direction === 'vertical') {
    let y = sy;
    for (const f of frames) { f.x = sx; f.y = y; y += f.height + gap; }
  } else {
    const cols = Math.ceil(Math.sqrt(frames.length));
    let col = 0, x = sx, y = sy, rowH = 0;
    for (const f of frames) {
      f.x = x; f.y = y; rowH = Math.max(rowH, f.height);
      x += f.width + gap; col++;
      if (col >= cols) { col = 0; x = sx; y += rowH + gap; rowH = 0; }
    }
  }
  figma.viewport.scrollAndZoomIntoView(frames);
  toast('자동 배치 완료!');
}

// ─── 유틸 ────────────────────────────────────────────────────

function hexToRgb(hex: string): RGB {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!r) return { r: 0.2, g: 0.4, b: 1 };
  return { r: parseInt(r[1], 16) / 255, g: parseInt(r[2], 16) / 255, b: parseInt(r[3], 16) / 255 };
}

function toast(message: string, isError = false): void {
  figma.ui.postMessage({ type: 'toast', message, isError });
}
