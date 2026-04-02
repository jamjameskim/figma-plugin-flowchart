"use strict";
// FlowMap Plugin - code.ts
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
const FLOW_KEY = 'flowmap_v1';
const CONN_KEY = 'flowmap_conn_v1';
figma.showUI(__html__, { width: 320, height: 560, title: 'FlowMap' });
// ─── 데이터 관리 ───────────────────────────────────────────────
function getStoredIds() {
    try {
        return JSON.parse(figma.currentPage.getPluginData(FLOW_KEY) || '[]');
    }
    catch (_a) {
        return [];
    }
}
function saveIds(ids) {
    figma.currentPage.setPluginData(FLOW_KEY, JSON.stringify(ids));
}
function getStoredConns() {
    try {
        return JSON.parse(figma.currentPage.getPluginData(CONN_KEY) || '[]');
    }
    catch (_a) {
        return [];
    }
}
function saveConns(conns) {
    figma.currentPage.setPluginData(CONN_KEY, JSON.stringify(conns));
}
function isFlowNode(n) {
    return n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'COMPONENT_SET';
}
function getValidFrames(ids) {
    return ids.reduce((acc, id) => {
        const node = figma.currentPage.findOne(n => n.id === id);
        if (node && isFlowNode(node))
            acc.push(node);
        return acc;
    }, []);
}
// ─── UI 동기화 ────────────────────────────────────────────────
function syncUI() {
    const storedIds = getStoredIds();
    const frames = getValidFrames(storedIds);
    if (frames.length !== storedIds.length)
        saveIds(frames.map(f => f.id));
    const allConns = getStoredConns();
    const validConns = allConns.filter(c => figma.currentPage.findOne(n => n.id === c.connectorId) != null);
    if (validConns.length !== allConns.length)
        saveConns(validConns);
    const selected = figma.currentPage.selection
        .filter(n => isFlowNode(n))
        .slice(0, 2)
        .map(n => ({ id: n.id, name: n.name }));
    const frameMap = new Map(frames.map(f => [f.id, f.name]));
    const connsWithNames = validConns.map(c => {
        var _a, _b;
        return (Object.assign(Object.assign({}, c), { startName: (_a = frameMap.get(c.startId)) !== null && _a !== void 0 ? _a : '(삭제된 프레임)', endName: (_b = frameMap.get(c.endId)) !== null && _b !== void 0 ? _b : '(삭제된 프레임)' }));
    });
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
    figma.on('documentchange', (event) => __awaiter(void 0, void 0, void 0, function* () {
        const movedFrameIds = new Set();
        // 목록에 추가된 프레임 + 연결에 사용된 프레임 모두 추적
        const vectorConns = getStoredConns().filter(c => c.isVector);
        if (vectorConns.length === 0)
            return;
        const trackedIds = new Set(vectorConns.reduce((a, c) => { a.push(c.startId, c.endId); return a; }, []));
        const posProps = new Set(['x', 'y', 'absoluteTransform', 'relativeTransform']);
        for (const change of event.documentChanges) {
            if (change.type !== 'PROPERTY_CHANGE')
                continue;
            if (!trackedIds.has(change.id))
                continue;
            const props = change.properties;
            if (props.some(p => posProps.has(p)))
                movedFrameIds.add(change.id);
        }
        if (movedFrameIds.size === 0)
            return;
        for (const conn of vectorConns) {
            if (!movedFrameIds.has(conn.startId) && !movedFrameIds.has(conn.endId))
                continue;
            yield updateConnLine(conn);
        }
    }));
}); // loadAllPagesAsync
function updateConnLine(conn) {
    return __awaiter(this, void 0, void 0, function* () {
        var _a;
        const startNode = figma.currentPage.findOne(n => n.id === conn.startId);
        const endNode = figma.currentPage.findOne(n => n.id === conn.endId);
        if (!startNode || !endNode)
            return;
        const sBox = startNode.absoluteBoundingBox;
        const eBox = endNode.absoluteBoundingBox;
        if (!sBox || !eBox)
            return;
        const magnets = getConnectionMagnets(conn, sBox, eBox);
        const connNode = figma.currentPage.findOne(n => n.id === conn.connectorId);
        if (connNode) {
            if (connNode.type === 'CONNECTOR') {
                // ConnectorNode: magnet 방향만 최신화 (위치는 Figma가 자동 추적)
                const c = connNode;
                c.connectorStart = { endpointNodeId: conn.startId, magnet: magnets.start };
                c.connectorEnd = { endpointNodeId: conn.endId, magnet: magnets.end };
            }
            else if (connNode.type === 'LINE' || connNode.type === 'VECTOR') {
                // VectorNode 폴백: 경로 재계산
                if (connNode.type === 'LINE') {
                    const p1 = edgePoint(sBox, magnets.start);
                    const p2 = edgePoint(eBox, magnets.end);
                    // 구형 LINE 노드 호환
                    const dx = p2.x - p1.x, dy = p2.y - p1.y;
                    const len = Math.sqrt(dx * dx + dy * dy);
                    const line = connNode;
                    line.x = p1.x;
                    line.y = p1.y;
                    line.resize(Math.max(len, 1), 0);
                    line.rotation = -Math.atan2(dy, dx) * (180 / Math.PI);
                }
                else {
                    const v = connNode;
                    const origNet = v.vectorNetwork;
                    const isElbowed = origNet.vertices.length === 4;
                    const wpts = getRoutePoints(sBox, eBox, magnets, isElbowed ? 'ELBOWED' : 'STRAIGHT');
                    const minX = Math.min(...wpts.map(p => p.x));
                    const minY = Math.min(...wpts.map(p => p.y));
                    const newVerts = wpts.map((p, i) => {
                        var _a;
                        return (Object.assign(Object.assign({}, ((_a = origNet.vertices[i]) !== null && _a !== void 0 ? _a : {})), { x: p.x - minX, y: p.y - minY }));
                    });
                    yield v.setVectorNetworkAsync({
                        vertices: newVerts,
                        segments: Array.from(origNet.segments),
                        regions: Array.from((_a = origNet.regions) !== null && _a !== void 0 ? _a : []),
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
    });
}
// ─── 메시지 처리 ──────────────────────────────────────────────
figma.ui.onmessage = (msg) => __awaiter(void 0, void 0, void 0, function* () {
    switch (msg.type) {
        case 'init':
            syncUI();
            break;
        case 'add-selection':
            handleAddSelection();
            break;
        case 'remove-frame':
            handleRemoveFrame(msg.id);
            break;
        case 'clear-frames':
            saveIds([]);
            syncUI();
            break;
        case 'focus-frame':
            handleFocusFrame(msg.id);
            break;
        case 'connect':
            yield handleConnect(msg);
            break;
        case 'delete-conn':
            handleDeleteConn(msg.connectorId);
            break;
        case 'focus-conn':
            handleFocusConn(msg.connectorId);
            break;
        case 'arrange':
            handleArrange(msg.direction, msg.gap);
            break;
    }
});
// ─── 핸들러 ──────────────────────────────────────────────────
function handleAddSelection() {
    const sel = figma.currentPage.selection.filter(n => isFlowNode(n));
    if (sel.length === 0) {
        toast('캔버스에서 프레임을 먼저 선택해주세요.', true);
        return;
    }
    const stored = getStoredIds();
    const added = sel.filter(n => !stored.includes(n.id));
    if (added.length === 0) {
        toast('이미 모두 추가된 프레임입니다.', true);
        return;
    }
    saveIds([...stored, ...added.map(n => n.id)]);
    syncUI();
    toast(`${added.length}개 프레임이 추가되었습니다.`);
}
function handleRemoveFrame(id) {
    saveIds(getStoredIds().filter(i => i !== id));
    syncUI();
}
function handleFocusFrame(id) {
    const node = figma.currentPage.findOne(n => n.id === id);
    if (node) {
        figma.currentPage.selection = [node];
        figma.viewport.scrollAndZoomIntoView([node]);
    }
}
function handleDeleteConn(connectorId) {
    const conns = getStoredConns();
    const conn = conns.find(c => c.connectorId === connectorId);
    const connector = figma.currentPage.findOne(n => n.id === connectorId);
    if (connector)
        connector.remove();
    if (conn === null || conn === void 0 ? void 0 : conn.labelGroupId) {
        const label = figma.currentPage.findOne(n => n.id === conn.labelGroupId);
        if (label)
            label.remove();
    }
    saveConns(conns.filter(c => c.connectorId !== connectorId));
    syncUI();
    toast('연결이 삭제되었습니다.');
}
function handleFocusConn(connectorId) {
    const node = figma.currentPage.findOne(n => n.id === connectorId);
    if (node) {
        figma.currentPage.selection = [node];
        figma.viewport.scrollAndZoomIntoView([node]);
    }
}
function handleConnect(msg) {
    return __awaiter(this, void 0, void 0, function* () {
        var _a, _b;
        try {
            const startId = msg.startId;
            const endId = msg.endId;
            const startNode = figma.currentPage.findOne(n => n.id === startId);
            const endNode = figma.currentPage.findOne(n => n.id === endId);
            if (!startNode || !endNode) {
                toast('프레임을 찾을 수 없습니다.', true);
                return;
            }
            if (startNode.id === endNode.id) {
                toast('같은 프레임끼리는 연결할 수 없습니다.', true);
                return;
            }
            const sBox = startNode.absoluteBoundingBox;
            const eBox = endNode.absoluteBoundingBox;
            if (!sBox || !eBox) {
                toast('프레임 위치를 확인할 수 없습니다.', true);
                return;
            }
            const rgb = hexToRgb(msg.color);
            const startMagnet = normalizeMagnetPreference(msg.startMagnet);
            const endMagnet = normalizeMagnetPreference(msg.endMagnet);
            const magnets = resolveConnectionMagnets(startId, endId, sBox, eBox, startMagnet, endMagnet);
            const label = ((_a = msg.label) !== null && _a !== void 0 ? _a : '').trim();
            let connectorId;
            let isVector = false;
            let labelGroupId = null;
            const strokeWeight = msg.strokeWeight || 2;
            const lineType = msg.lineType || 'ELBOWED';
            const direction = msg.direction || 'forward';
            const typeEndCap = msg.endCap;
            // 방향에 따라 시작/끝 화살표 결정
            let startCap = 'NONE';
            let endCap = typeEndCap;
            if (direction === 'backward') {
                startCap = typeEndCap;
                endCap = 'NONE';
            }
            else if (direction === 'both') {
                startCap = typeEndCap;
                endCap = typeEndCap;
            }
            else if (direction === 'none') {
                startCap = 'NONE';
                endCap = 'NONE';
            }
            // 이 Figma Design 버전에서 createConnector 미지원 → VectorNode 사용
            // documentchange 이벤트로 프레임 이동 감지 후 경로 재계산
            const v = yield createVectorArrow(sBox, eBox, magnets, rgb, msg.dashed, strokeWeight, startCap, endCap, lineType);
            connectorId = v.id;
            isVector = true;
            toast('연결 완료!');
            if (label) {
                const group = yield createLabel(sBox, eBox, label, rgb);
                labelGroupId = (_b = group === null || group === void 0 ? void 0 : group.id) !== null && _b !== void 0 ? _b : null;
            }
            const conns = getStoredConns();
            conns.push({
                connectorId, startId, endId, typeId: msg.typeId, label, labelGroupId, isVector,
                startMagnet: magnets.start, endMagnet: magnets.end,
            });
            saveConns(conns);
            syncUI();
        }
        catch (e) {
            toast(`오류: ${e instanceof Error ? e.message : String(e)}`, true);
        }
    });
}
function calcMagnets(s, e) {
    const dx = (e.x + e.width / 2) - (s.x + s.width / 2);
    const dy = (e.y + e.height / 2) - (s.y + s.height / 2);
    const a = Math.abs(Math.atan2(dy, dx));
    if (a < Math.PI / 4 || a > 3 * Math.PI / 4)
        return dx > 0 ? { start: 'RIGHT', end: 'LEFT' } : { start: 'LEFT', end: 'RIGHT' };
    return dy > 0 ? { start: 'BOTTOM', end: 'TOP' } : { start: 'TOP', end: 'BOTTOM' };
}
function normalizeMagnetPreference(value) {
    return value === 'TOP' || value === 'BOTTOM' || value === 'LEFT' || value === 'RIGHT'
        ? value
        : 'AUTO';
}
function getPrimaryAxis(s, e) {
    const dx = (e.x + e.width / 2) - (s.x + s.width / 2);
    const dy = (e.y + e.height / 2) - (s.y + s.height / 2);
    const a = Math.abs(Math.atan2(dy, dx));
    return (a < Math.PI / 4 || a > 3 * Math.PI / 4) ? 'horizontal' : 'vertical';
}
function getConnectionMagnets(conn, s, e) {
    if (conn.startMagnet && conn.endMagnet) {
        return { start: conn.startMagnet, end: conn.endMagnet };
    }
    return calcMagnets(s, e);
}
function getMagnetCandidates(s, e) {
    const base = calcMagnets(s, e);
    const axis = getPrimaryAxis(s, e);
    const candidates = axis === 'horizontal'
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
function scoreMagnetPair(s, e, pair) {
    const p1 = edgePoint(s, pair.start);
    const p2 = edgePoint(e, pair.end);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    return Math.sqrt(dx * dx + dy * dy);
}
function findAvailableMagnets(startId, endId, s, e) {
    var _a, _b, _c, _d, _e, _f;
    const related = getStoredConns().filter(conn => (conn.startId === startId && conn.endId === endId) ||
        (conn.startId === endId && conn.endId === startId));
    const startUsage = new Map();
    const endUsage = new Map();
    for (const conn of related) {
        let relatedStartMagnet = conn.startMagnet;
        let relatedEndMagnet = conn.endMagnet;
        if (!relatedStartMagnet || !relatedEndMagnet) {
            const relatedStartNode = figma.currentPage.findOne(n => n.id === conn.startId);
            const relatedEndNode = figma.currentPage.findOne(n => n.id === conn.endId);
            const relatedStartBox = relatedStartNode === null || relatedStartNode === void 0 ? void 0 : relatedStartNode.absoluteBoundingBox;
            const relatedEndBox = relatedEndNode === null || relatedEndNode === void 0 ? void 0 : relatedEndNode.absoluteBoundingBox;
            if (relatedStartBox && relatedEndBox) {
                const inferred = calcMagnets(relatedStartBox, relatedEndBox);
                relatedStartMagnet = inferred.start;
                relatedEndMagnet = inferred.end;
            }
        }
        if (!relatedStartMagnet || !relatedEndMagnet)
            continue;
        if (conn.startId === startId && conn.endId === endId) {
            startUsage.set(relatedStartMagnet, ((_a = startUsage.get(relatedStartMagnet)) !== null && _a !== void 0 ? _a : 0) + 1);
            endUsage.set(relatedEndMagnet, ((_b = endUsage.get(relatedEndMagnet)) !== null && _b !== void 0 ? _b : 0) + 1);
        }
        else {
            startUsage.set(relatedEndMagnet, ((_c = startUsage.get(relatedEndMagnet)) !== null && _c !== void 0 ? _c : 0) + 1);
            endUsage.set(relatedStartMagnet, ((_d = endUsage.get(relatedStartMagnet)) !== null && _d !== void 0 ? _d : 0) + 1);
        }
    }
    const candidates = getMagnetCandidates(s, e);
    let best = candidates[0];
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
        const usageScore = ((_e = startUsage.get(candidate.start)) !== null && _e !== void 0 ? _e : 0) +
            ((_f = endUsage.get(candidate.end)) !== null && _f !== void 0 ? _f : 0);
        const distanceScore = scoreMagnetPair(s, e, candidate) / 100000;
        const score = usageScore + distanceScore;
        if (score < bestScore) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}
function resolveConnectionMagnets(startId, endId, s, e, startPreference, endPreference) {
    if (startPreference !== 'AUTO' && endPreference !== 'AUTO') {
        return { start: startPreference, end: endPreference };
    }
    const autoChoice = findAvailableMagnets(startId, endId, s, e);
    if (startPreference === 'AUTO' && endPreference === 'AUTO')
        return autoChoice;
    const candidates = getMagnetCandidates(s, e).filter(candidate => (startPreference === 'AUTO' || candidate.start === startPreference) &&
        (endPreference === 'AUTO' || candidate.end === endPreference));
    if (candidates.length === 0) {
        return {
            start: startPreference === 'AUTO' ? autoChoice.start : startPreference,
            end: endPreference === 'AUTO' ? autoChoice.end : endPreference,
        };
    }
    candidates.sort((a, b) => {
        const aPenalty = (a.start === autoChoice.start ? 0 : 1) +
            (a.end === autoChoice.end ? 0 : 1);
        const bPenalty = (b.start === autoChoice.start ? 0 : 1) +
            (b.end === autoChoice.end ? 0 : 1);
        if (aPenalty !== bPenalty)
            return aPenalty - bPenalty;
        return scoreMagnetPair(s, e, a) - scoreMagnetPair(s, e, b);
    });
    return candidates[0];
}
function edgePoint(b, m) {
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    if (m === 'RIGHT')
        return { x: b.x + b.width, y: cy };
    if (m === 'LEFT')
        return { x: b.x, y: cy };
    if (m === 'BOTTOM')
        return { x: cx, y: b.y + b.height };
    if (m === 'TOP')
        return { x: cx, y: b.y };
    return { x: cx, y: cy };
}
function getRoutePoints(s, e, magnets, lineType) {
    const p1 = edgePoint(s, magnets.start);
    const p2 = edgePoint(e, magnets.end);
    if (lineType !== 'ELBOWED')
        return [p1, p2];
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
function createVectorArrow(s, e, magnets, rgb, dashed, strokeWeight, startCap, endCap, lineType) {
    return __awaiter(this, void 0, void 0, function* () {
        const wpts = getRoutePoints(s, e, magnets, lineType);
        // 바운딩박스 기준 로컬 좌표로 변환
        const minX = Math.min(...wpts.map(p => p.x));
        const minY = Math.min(...wpts.map(p => p.y));
        const vertices = wpts.map((p, i) => {
            const base = { x: p.x - minX, y: p.y - minY, handleMirroring: 'NONE' };
            if (i === 0)
                return Object.assign(Object.assign({}, base), { strokeCap: startCap });
            if (i === wpts.length - 1)
                return Object.assign(Object.assign({}, base), { strokeCap: endCap });
            return base;
        });
        const segments = wpts.slice(0, -1).map((_, i) => ({
            start: i, end: i + 1,
            tangentStart: { x: 0, y: 0 },
            tangentEnd: { x: 0, y: 0 },
        }));
        const v = figma.createVector();
        yield v.setVectorNetworkAsync({ vertices, segments, regions: [] });
        v.x = minX;
        v.y = minY;
        v.strokes = [{ type: 'SOLID', color: rgb }];
        v.strokeWeight = strokeWeight;
        v.fills = [];
        if (dashed)
            v.dashPattern = [8, 4];
        v.name = '[FlowArrow]';
        return v;
    });
}
// Bug 3 fix: bg → group 먼저 추가한 뒤 text를 맨 위로 올림
function createLabel(s, e, label, color) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            yield figma.loadFontAsync({ family: 'Inter', style: 'Medium' });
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
            bg.x = midX - bg.width / 2;
            bg.y = midY - bg.height / 2;
            text.x = bg.x + ph;
            text.y = bg.y + pv;
            // bg 먼저 그룹에 넣고 text를 index 1(맨 위)에 삽입
            const g = figma.group([bg], figma.currentPage);
            g.insertChild(1, text);
            g.name = `[FlowLabel] ${label}`;
            return g;
        }
        catch (_a) {
            return null;
        }
    });
}
// ─── 자동 배치 ────────────────────────────────────────────────
function handleArrange(direction, gap) {
    const frames = getValidFrames(getStoredIds());
    if (frames.length === 0) {
        toast('배치할 프레임이 없습니다.', true);
        return;
    }
    const sx = frames[0].x, sy = frames[0].y;
    if (direction === 'horizontal') {
        let x = sx;
        for (const f of frames) {
            f.x = x;
            f.y = sy;
            x += f.width + gap;
        }
    }
    else if (direction === 'vertical') {
        let y = sy;
        for (const f of frames) {
            f.x = sx;
            f.y = y;
            y += f.height + gap;
        }
    }
    else {
        const cols = Math.ceil(Math.sqrt(frames.length));
        let col = 0, x = sx, y = sy, rowH = 0;
        for (const f of frames) {
            f.x = x;
            f.y = y;
            rowH = Math.max(rowH, f.height);
            x += f.width + gap;
            col++;
            if (col >= cols) {
                col = 0;
                x = sx;
                y += rowH + gap;
                rowH = 0;
            }
        }
    }
    figma.viewport.scrollAndZoomIntoView(frames);
    toast('자동 배치 완료!');
}
// ─── 유틸 ────────────────────────────────────────────────────
function hexToRgb(hex) {
    const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!r)
        return { r: 0.2, g: 0.4, b: 1 };
    return { r: parseInt(r[1], 16) / 255, g: parseInt(r[2], 16) / 255, b: parseInt(r[3], 16) / 255 };
}
function toast(message, isError = false) {
    figma.ui.postMessage({ type: 'toast', message, isError });
}
