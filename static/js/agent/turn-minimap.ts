/**
 * turn-minimap.js - "where you've been" for the human turn panel (task-677)
 *
 * Fetches GET /api/players/<name>/map and draws the cells that character has
 * actually walked, per scope. Hovering a cell reports what was last observed
 * there - when, what, and who - and a way the character knows is blocked draws
 * a mark on the boundary between its two cells.
 *
 * Three rules this file exists to enforce, each of which was wrong in a draft:
 *
 * 1. **The unit is the cell, not the area.** `properties.cell` is not unique per
 *    area - the storey index is part of place identity (World Building/Grid to
 *    Graph.md:53) - so cells are keyed by x/y and a cell holding more than one
 *    area gets a stack badge instead of two overlapping squares.
 * 2. **A way mark straddles the boundary.** Ways carry a half-integer
 *    coordinate (engine/world_compile.py:2055), so the mark sits on the grid
 *    line between the two cells with a small hit box. Drawn inside a cell it
 *    swallows that cell's own hover.
 * 3. **Blocking is the server's decision.** The payload's `way_blocked` already
 *    applies the same knowledge rule the turn panel uses, so an unlearned locked
 *    way is never marked. There is deliberately no client-side copy of that rule.
 *
 * Load AFTER api.js and turn-scene-view.js, BEFORE human-turn-composer.js.
 *
 * @module agent/turn-minimap - visited-cell map for the turn panel
 * @contributes TurnMinimap: GET /api/players/<name>/map -> per-scope visited lattice, hover detail, boundary marks, fullscreen
 * @powers Where you've been
 * @relates reads the same observation rows the scene view reads; mounted by human-turn-composer after renderScene
 * @docs docs/virtualWorld/Gameplay/Turn Queue & Human Turns.md
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.

interface TurnMinimapWindowSurface { TurnMinimap: unknown }
(window as unknown as TurnMinimapWindowSurface).TurnMinimap = (() => {
    'use strict';

    const STYLE_ID = 'tmn-styles';
    const HOST_ID = 'htc-map';

    /** Cell edge in px. Recomputed per render from the scope's extent. */
    let _pitch = 26;

    /** Which cell's card is pinned open, as "<scope>:<x>,<y>"; null when none. */
    let _pinned: string | null = null;

    /** Latest render callback so dock mode / resize switches can repaint cleanly. */
    let _relayoutFn: (() => void) | null = null;

    /** Optional draft callback supplied by HumanTurnComposer for click-way-to-go. */
    let _onDraft: ((parts: { action: string; item: string; target: string }) => void) | null = null;

    /** Unique clip-path counter so inline + fullscreen maps never collide. */
    let _clipSeq = 0;

    function paintPins(grid: HTMLElement): void {
        const cells = grid.querySelectorAll('.tmn-cell');
        for (let i = 0; i < cells.length; i++) {
            cells[i].classList.toggle('tmn-pinned', (cells[i] as HTMLElement).dataset.pin === _pinned);
        }
    }

    function legend(isInterior = false): HTMLElement {
        const foot = el('div', 'tmn-foot');
        const items: Array<{ swStyle?: string; text: string; glyph?: string; glyphColor?: string }> = [
            { swStyle: 'background:#3b444f', text: 'been' },
            { swStyle: 'background:#2d5584', text: 'in sight' },
            { swStyle: 'background:#1e293b', text: 'charted' },
            { swStyle: 'background:#1f4a7d;border-color:#58a6ff', text: 'you' },
        ];
        if (isInterior) {
            items.push({ glyph: '↔ ', glyphColor: '#57c98f', text: 'open' });
            items.push({ glyph: '▪ ', glyphColor: '#e3b341', text: 'shut' });
            items.push({ glyph: '▲ ', glyphColor: '#57c98f', text: 'stairs' });
        }
        items.push({ glyph: '✖ ', glyphColor: '#f85149', text: 'known blocked' });
        for (const item of items) {
            const span = el('span');
            if (item.swStyle) {
                const sw = el('span', 'tmn-sw');
                sw.style.cssText = item.swStyle;
                span.appendChild(sw);
            } else if (item.glyph) {
                const markSpan = el('span');
                markSpan.style.cssText = `color:${item.glyphColor || '#f85149'};font-weight:700`;
                markSpan.textContent = item.glyph;
                span.appendChild(markSpan);
            }
            if (typeof document.createTextNode === 'function') {
                span.appendChild(document.createTextNode(item.text));
            } else {
                span.textContent = (span.textContent || '') + item.text;
            }
            foot.appendChild(span);
        }
        return foot;
    }

    function ensureStyles(): void {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${HOST_ID} { display:flex; flex-direction:column; height:100%; min-height:0; }
            /* The lattice styles are deliberately NOT scoped to #${HOST_ID}.
               The fullscreen overlay reuses the same .tmn-* classes but has no
               #${HOST_ID} ancestor, and scoping left its cells unstyled and
               invisible while every DOM measurement still passed. */
            .tmn-head { display:flex; align-items:center; gap:8px; margin-bottom:6px;
                                    flex-wrap:wrap; flex-shrink:0; }
            .tmn-label { font-size:10px; text-transform:uppercase; letter-spacing:1.2px;
                                     color:#7b8696; font-weight:600; }
            .tmn-sp { flex:1; }
            .tmn-panel select, .tmn-fullbar select {
                                 background:#21262d; color:#e6edf3; border:1px solid #333a45;
                                 border-radius:6px; font-size:11px; padding:3px 7px; max-width:190px; }
            .tmn-panel button, .tmn-fullbar button {
                                 background:#21262d; color:#b1bac4; border:1px solid #333a45;
                                 border-radius:6px; font-size:11px; padding:3px 8px; cursor:pointer; }
            .tmn-panel button:hover, .tmn-fullbar button:hover { background:#30363d; color:#e6edf3; }
            .tmn-stage { flex:1 1 auto; min-height:140px; display:flex; align-items:center; justify-content:center;
                         background:#090c11; border:1px solid #2b3240; border-radius:8px; overflow:hidden; padding:4px; }
            .tmn-grid { position:relative; overflow:hidden; background:#0a0e13;
                                    border:1px solid #262d38; border-radius:6px; flex:1 1 auto; width:100%;
                                    min-height:150px; display:flex; align-items:center; justify-content:center;
                                    cursor:grab; user-select:none; }
            .tmn-grid.tmn-dragging { cursor:grabbing; }
            .tmn-canvas { position:relative; flex:none; transform-origin:center center; will-change:transform; }
            .tmn-zoom-grp { display:inline-flex; align-items:center; gap:2px; }
            .tmn-zoom-grp button { padding:2px 6px; font-size:11px; min-width:24px; }
            .tmn-zoom-grp .tmn-zoom-pct { font-size:10.5px; color:#9aa6b5; min-width:42px; text-align:center; }
            .tmn-bg-svg { position:absolute; inset:0; z-index:0; pointer-events:none; display:block; }
            .tmn-ways-svg { position:absolute; inset:0; z-index:2; pointer-events:none; display:block; }
            .tmn-cell { position:absolute; z-index:3; box-sizing:border-box; background:#3b444f;
                                     border:1px solid #0a0e13; cursor:pointer; transition:transform .12s, box-shadow .12s; }
            .tmn-cell:hover { background:#4a5563; }
            .tmn-cell.tmn-visible { background:#2d5584; }
            .tmn-cell.tmn-visible:hover { background:#3b6a9f; }
            .tmn-cell.tmn-charted { background:#1e293b; border-color:#0a0e13; }
            .tmn-cell.tmn-charted:hover { background:#283548; }
            .tmn-cell.tmn-now { background:#1f4a7d; box-shadow:inset 0 0 0 2px #58a6ff; }
            .tmn-cell.tmn-pinned { box-shadow:inset 0 0 0 2px #e3b341; }
            .tmn-cell.tmn-has-bg { background:rgba(31, 41, 55, 0.32); border-color:rgba(148, 163, 184, 0.45); border-radius:5px; }
            .tmn-cell.tmn-has-bg:hover { background:rgba(79, 156, 249, 0.28); border-color:#93c5fd; }
            .tmn-cell.tmn-has-bg.tmn-visible { background:rgba(45, 85, 132, 0.24); border-color:rgba(96, 165, 250, 0.65); }
            .tmn-cell.tmn-has-bg.tmn-now { background:rgba(31, 74, 125, 0.36); border-color:#58a6ff; box-shadow:0 0 0 2px rgba(88,166,255,0.45), inset 0 0 0 1.5px #93c5fd; }
            .tmn-cell .tmn-n { position:absolute; top:0; right:1px; font-size:8px;
                                          color:#e3b341; font-weight:700; line-height:1; }
            .tmn-room-label { position:absolute; z-index:4; transform:translateX(-50%); pointer-events:none;
                              background:rgba(11, 15, 22, 0.86); color:#e6edf3; border:1px solid rgba(255,255,255,0.14);
                              border-radius:4px; padding:1px 5px; font-size:9.5px; white-space:nowrap; line-height:1.25; }
            .tmn-room-label.tmn-now-label { border-color:#58a6ff; color:#ffffff; font-weight:600; background:rgba(19, 34, 56, 0.92); }
            .tmn-mark { position:absolute; z-index:5; display:flex; align-items:center;
                                   justify-content:center; cursor:pointer; border-radius:999px;
                                   background:#12161e; border:1.5px solid #f85149; box-shadow:0 2px 8px rgba(0,0,0,.6); }
            .tmn-mark.tmn-way-open { border-color:#57c98f; }
            .tmn-mark.tmn-way-closed { border-color:#e3b341; }
            .tmn-mark.tmn-way-blocked { border-color:#f85149; }
            .tmn-mark.tmn-way-hot { transform:scale(1.25); box-shadow:0 0 0 3px rgba(87, 201, 143, 0.4); z-index:6; }
            .tmn-mark span { font-weight:700; line-height:1; }
            .tmn-foot { display:flex; gap:10px; margin-top:6px; font-size:10px; color:#7b8696;
                                    flex-wrap:wrap; flex-shrink:0; }
            .tmn-sw { display:inline-block; width:9px; height:9px; border-radius:2px;
                                  border:1px solid #333a45; margin-right:3px; vertical-align:-1px; }
            .tmn-loose { margin-top:6px; font-size:10.5px; color:#6b7686; line-height:1.45; flex-shrink:0; }
            .tmn-loose b { color:#8b949e; font-weight:500; }
            .tmn-empty { font-size:11px; color:#7b8696; padding:10px 4px; }
            /* Above #htc-overlay (13000) and .tmn-full (13450) so map tooltips and fullscreen
               never get buried behind the Human Turn Composer. */
            .tmn-tip { position:fixed; z-index:13550; max-width:320px; background:#0b0f14;
                       border:1px solid #333a45; border-radius:7px; padding:8px 10px;
                       box-shadow:0 10px 28px rgba(0,0,0,.7); pointer-events:none; display:none; }
            .tmn-tip h5 { margin:0 0 1px; font-size:12.5px; color:#e6edf3; }
            .tmn-tip .tmn-kind { font-size:9.5px; text-transform:uppercase; letter-spacing:1px;
                                color:#5b6570; margin-bottom:5px; }
            .tmn-tip .tmn-row { display:flex; gap:7px; font-size:11px; color:#8b949e;
                                padding:1.5px 0; line-height:1.45; }
            .tmn-tip .tmn-k { flex:0 0 58px; color:#5b6570; font-size:10px; padding-top:1px; }
            .tmn-tip .tmn-v { flex:1; color:#e6edf3; }
            .tmn-tip .tmn-chips span { display:inline-block; padding:0 5px; margin:0 3px 2px 0;
                                       border:1px solid #333a45; border-radius:9px; font-size:10px;
                                       color:#8b949e; }
            .tmn-tip .tmn-chips span.tmn-x { color:#f85149; border-color:#5c2226; }
            .tmn-tip .tmn-chips span.tmn-ok { color:#3fb950; border-color:#1f4a2c; }
            .tmn-full { position:fixed; inset:0; z-index:13450; background:rgba(4, 7, 12, 0.96); padding:20px;
                        display:flex; flex-direction:column; }
            .tmn-full .tmn-fullbar { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
        `;
        document.head.appendChild(style);
    }

    function el(tag: string, cls?: string, text?: string): HTMLElement {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function esc(text: string): string {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    async function apiGet(path: string): Promise<unknown> {
        const api = (window as unknown as { ApiClient?: { get(p: string): Promise<unknown> } }).ApiClient;
        if (!api) return null;
        return api.get(path);
    }

    /** The map payload for *charName*, or null when unavailable. */
    async function fetchMap(charName: string): Promise<MapPayload | null> {
        try {
            const data = await apiGet('/api/players/' + encodeURIComponent(charName) + '/map');
            if (!data || typeof data !== 'object') return null;
            const payload = data as MapPayload;
            return payload.error ? null : payload;
        } catch (err) {
            return null;
        }
    }

    function tipEl(): HTMLElement {
        let tip = document.getElementById('tmn-tip');
        if (!tip) {
            tip = el('div', 'tmn-tip');
            tip.id = 'tmn-tip';
            document.body.appendChild(tip);
        }
        return tip;
    }

    function showTip(html: string, ev: MouseEvent): void {
        const tip = tipEl();
        tip.textContent = '';
        if (typeof document.createRange === 'function') {
            tip.appendChild(document.createRange().createContextualFragment(html));
        } else {
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, 'text/html');
            while (doc.body.firstChild) {
                tip.appendChild(doc.body.firstChild);
            }
        }
        const walk = tip.querySelector('.tmn-walk');
        if (walk) {
            walk.addEventListener('click', function (e: Event) {
                e.stopPropagation();
                const area = walk.getAttribute('data-area') || '';
                const ts = (window as unknown as {
                    Timeskip?: { openDialog?: (prefill?: unknown) => void };
                }).Timeskip;
                if (ts && ts.openDialog) ts.openDialog({ intent: 'travel', target: area });
                hideTip();
            });
        }
        tip.style.display = 'block';
        moveTip(ev);
    }

    function moveTip(ev: MouseEvent): void {
        const tip = tipEl();
        if (tip.style.display === 'none') return;
        const box = tip.getBoundingClientRect();
        let left = ev.clientX + 16;
        let top = ev.clientY + 14;
        if (left + box.width > window.innerWidth - 10) left = ev.clientX - box.width - 14;
        if (top + box.height > window.innerHeight - 10) top = ev.clientY - box.height - 12;
        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
    }

    function hideTip(): void {
        tipEl().style.display = 'none';
    }

    function cellTipHtml(cell: MapCell, tick: number): string {
        const kind = cell.biome || cell.kind || 'area';
        const rows: string[][] = [];
        const seen = cell.current
            ? 'you are here'
            : (cell.is_visible && (cell.last_seen === null || cell.last_seen === undefined)
                ? 'in line of sight now'
                : (cell.is_charted && (cell.last_seen === null || cell.last_seen === undefined)
                    ? 'charted from afar'
                    : (cell.last_seen === tick || cell.last_seen === null || cell.last_seen === undefined
                        ? 'just now'
                        : 'tick ' + cell.last_seen)));
        rows.push(['seen', seen]);
        rows.push(['last known', cell.items.length
            ? cell.items.map(function (i) { return i.name; }).join(', ')
            : 'nothing you noticed']);
        // Unmet people have no name to show, so listing them one by one reads as
        // a stutter ("someone you have met" three times). Count them instead.
        const named = cell.people.filter(function (p) { return !!p.name; });
        const unnamed = cell.people.length - named.length;
        const whoParts: string[] = named.map(function (p) { return p.name as string; });
        if (unnamed === 1) whoParts.push('someone you have met');
        else if (unnamed > 1) whoParts.push(unnamed + ' people you have met');
        rows.push(['who was there', whoParts.length
            ? whoParts.join(', ')
            : 'nobody you have met']);
        const ways = cell.ways.length
            ? cell.ways.map(function (w) {
                const cls = w.state === 'blocked' || w.state === 'locked' ? ' tmn-x'
                    : (w.state === 'open' ? ' tmn-ok' : '');
                return '<span class="' + cls.trim() + '">' + esc(w.direction) + ' · ' + esc(w.state) + '</span>';
            }).join('')
            : '<span>no known ways out</span>';
        const at = cell.cell ? 'cell ' + cell.cell.x + ',' + cell.cell.y : 'no grid cell';
        // A known area you are not standing in can be walked to: hand the name to
        // the timeskip dialog as an intent=travel order (the engine takes the
        // span from the route). The click is wired in showTip().
        const walk = (cell.name && !cell.current && !cell.id.startsWith('__vis_'))
            ? '<div class="tmn-row"><span class="tmn-k"></span><span class="tmn-v">'
              + '<button type="button" class="tmn-walk" data-area="' + esc(cell.name)
              + '" title="Travel here - opens the timeskip dialog">⏩ Walk here</button>'
              + '</span></div>'
            : '';
        return '<h5>' + esc(cell.name) + '</h5>'
            + '<div class="tmn-kind">' + esc(kind) + ' · ' + at + '</div>'
            + rows.map(function (r) {
                return '<div class="tmn-row"><span class="tmn-k">' + r[0]
                    + '</span><span class="tmn-v">' + r[1] + '</span></div>';
            }).join('')
            + '<div class="tmn-row"><span class="tmn-k">ways</span>'
            + '<span class="tmn-v tmn-chips">' + ways + '</span></div>'
            + walk;
    }

    function markTipHtml(way: MapWay, cell: MapCell, toCell?: MapCell | null): string {
        const dest = toCell ? toCell.name : (way.name || 'beyond');
        const stateCls = (way.state === 'locked' || way.state === 'blocked') ? 'tmn-x' : (way.state === 'open' ? 'tmn-ok' : '');
        const clickNote = _onDraft && cell.current
            ? '<div class="tmn-row"><span class="tmn-k">action</span><span class="tmn-v">click to draft command</span></div>'
            : '';
        return '<h5>' + esc(way.name || way.direction) + '</h5>'
            + '<div class="tmn-kind">' + esc(cell.name) + ' &rarr; ' + esc(dest) + '</div>'
            + '<div class="tmn-row"><span class="tmn-k">state</span><span class="tmn-v tmn-chips">'
            + '<span class="' + stateCls + '">' + esc(way.state) + '</span></span></div>'
            + (way.visible_in_direction
                ? '<div class="tmn-row"><span class="tmn-k">beyond</span><span class="tmn-v">' + esc(way.visible_in_direction) + '</span></div>'
                : '')
            + clickNote;
    }

    /**
     * Draw one scope's visited cells plus the boundary marks between them.
     *
     * Fitted to the cells the character has actually been in, NOT to the
     * scope's painted extent. An earlier draft used the extent and rendered a
     * 680x340 box holding two squares - a megamap, which is the opposite of the
     * point: a memory map should be tight around what you remember, and the
     * fullscreen button is the big view.
     *
     * The default box fits the composer's 300px feed column (300 - 2x12 padding),
     * which is where the panel is mounted.
     *
     * Absolute positioning rather than a CSS grid: a way mark has to land on the
     * midpoint between two cell centres, and grid gutters make that arithmetic
     * wrong by a pixel per step.
     */
    /**
     * Give unpainted areas a cell, by walking the ways out of the ones we have.
     *
     * Only kraktooth_goblin_camp ships painted cells; every other scenario is
     * hand-authored and has none, so without this the lattice is empty and there
     * is nowhere to put a boundary mark. The payload is self-sufficient - each
     * way carries its raw compass direction and its far end - so this is a BFS
     * over the visited set from the character's own position, and it agrees with
     * painted cells when a world has both.
     */
    function placeUnpainted(areas: MapCell[]): MapCell[] {
        const placed = areas.map(function (a) { return Object.assign({}, a); });
        const byId = new Map<string, MapCell>();
        placed.forEach(function (a) {
            if (!a.cell) byId.set(a.id, a);
        });
        if (!byId.size) return placed;

        const STEP: Record<string, [number, number]> = {
            north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
            northeast: [1, -1], northwest: [-1, -1], southeast: [1, 1], southwest: [-1, 1],
            n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0],
            up: [0, -1], down: [0, 1], u: [0, -1], d: [0, 1]
        };

        // Seed at the character's own area so the lattice is anchored on them,
        // then walk outward. Occupied cells are respected, so a painted area
        // already sitting there wins over a derived one.
        const taken = new Set<string>();
        placed.forEach(function (a) {
            if (a.cell) taken.add(a.cell.x + ',' + a.cell.y);
        });

        const queue: MapCell[] = [];
        placed.forEach(function (a) { if (a.current && !a.cell) queue.push(a); });
        if (!queue.length) placed.forEach(function (a) { if (!a.cell) queue.push(a); });

        const seen = new Set<string>();
        while (queue.length) {
            const cur = queue.shift() as MapCell;
            if (seen.has(cur.id)) continue;
            seen.add(cur.id);
            cur.ways.forEach(function (w) {
                const next = w.to_area_id ? byId.get(w.to_area_id) : undefined;
                if (!next) return;
                if (!next.cell) {
                    // Place it one step from here. A way appears in both areas'
                    // lists, so the reverse pass agrees and first-wins is stable.
                    const step = STEP[(w.compass || '').toLowerCase()];
                    if (!step) return;
                    const from = cur.cell || { x: 0, y: 0 };
                    next.cell = { x: from.x + step[0], y: from.y + step[1] };
                }
                if (!seen.has(next.id)) queue.push(next);
            });
        }
        return placed;
    }

    function drawScope(
        grid: HTMLElement, areas: MapCell[], tick: number, scopeId: string,
        maxW = 360, maxH = 260, maxP = 32, visibleCells?: MapCellXY[], chartedCells?: MapCellXY[],
        scopeMeta?: MapScope | null
    ): void {
        const painted = areas.filter(function (a) { return a.cell && typeof a.cell.x === 'number'; });
        if (!painted.length && (!visibleCells || !visibleCells.length) && (!chartedCells || !chartedCells.length)) {
            // Unpainted world: derive cells from the ways out, then re-filter.
            const derived = placeUnpainted(areas).filter(function (a) {
                return a.cell && typeof a.cell.x === 'number';
            });
            if (!derived.length) {
                grid.style.width = '0px';
                grid.style.height = '0px';
                return;
            }
            drawPlaced(grid, derived, tick, scopeId, maxW, maxH, maxP, visibleCells, chartedCells, scopeMeta);
            return;
        }
        drawPlaced(grid, painted, tick, scopeId, maxW, maxH, maxP, visibleCells, chartedCells, scopeMeta);
    }

    function drawPlaced(
        grid: HTMLElement, painted: MapCell[], tick: number, scopeId: string,
        maxW: number, maxH: number, maxP: number, visibleCells?: MapCellXY[], chartedCells?: MapCellXY[],
        scopeMeta?: MapScope | null
    ): void {
        const isInterior = Boolean(scopeMeta && scopeMeta.mode === 'interior');
        const hasRefBg = Boolean(
            scopeMeta && scopeMeta.reference && scopeMeta.reference.image
            && typeof scopeMeta.w === 'number' && scopeMeta.w > 0
            && typeof scopeMeta.h === 'number' && scopeMeta.h > 0
        );
        const allCells = painted.slice();
        const byCellCoord = new Set<string>();
        allCells.forEach(function (a) {
            if (a.cell) byCellCoord.add(a.cell.x + ',' + a.cell.y);
        });

        const visSet = new Set<string>();
        if (Array.isArray(visibleCells)) {
            visibleCells.forEach(function (vc) {
                if (typeof vc.x === 'number' && typeof vc.y === 'number') {
                    const key = vc.x + ',' + vc.y;
                    visSet.add(key);
                    if (!byCellCoord.has(key)) {
                        byCellCoord.add(key);
                        allCells.push({
                            id: '__vis_' + vc.x + '_' + vc.y,
                            name: 'Cell (' + vc.x + ', ' + vc.y + ')',
                            cell: { x: vc.x, y: vc.y },
                            floor: 0,
                            scope_id: scopeId,
                            is_visible: true,
                            is_charted: true,
                            last_seen: null,
                            current: false,
                            items: [],
                            people: [],
                            ways: [],
                        });
                    }
                }
            });
        }

        const chrSet = new Set<string>();
        if (Array.isArray(chartedCells)) {
            chartedCells.forEach(function (cc) {
                if (typeof cc.x === 'number' && typeof cc.y === 'number') {
                    const key = cc.x + ',' + cc.y;
                    chrSet.add(key);
                    // Interior maps stay strictly topological (task-882): never synthesize
                    // unvisited placeholder boxes for stale charted cells outside visited/visible rooms.
                    if (!isInterior && !byCellCoord.has(key)) {
                        byCellCoord.add(key);
                        allCells.push({
                            id: '__chr_' + cc.x + '_' + cc.y,
                            name: 'Cell (' + cc.x + ', ' + cc.y + ')',
                            cell: { x: cc.x, y: cc.y },
                            floor: 0,
                            scope_id: scopeId,
                            is_visible: false,
                            is_charted: true,
                            last_seen: null,
                            current: false,
                            items: [],
                            people: [],
                            ways: [],
                        });
                    }
                }
            });
        }

        allCells.forEach(function (a) {
            if (a.cell) {
                const k = a.cell.x + ',' + a.cell.y;
                if (visSet.has(k)) a.is_visible = true;
                if (chrSet.has(k)) a.is_charted = true;
            }
        });

        // Bounds are the visited and visible cells, with a 1-cell breathing rim when
        // drawing fog-clipped interior background art so room cutouts do not flat-clip.
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        allCells.forEach(function (a) {
            minX = Math.min(minX, a.cell!.x);
            maxX = Math.max(maxX, a.cell!.x);
            minY = Math.min(minY, a.cell!.y);
            maxY = Math.max(maxY, a.cell!.y);
        });
        if (hasRefBg && isInterior && scopeMeta && scopeMeta.w && scopeMeta.h) {
            minX = Math.max(0, minX - 1);
            minY = Math.max(0, minY - 1);
            maxX = Math.min(scopeMeta.w - 1, maxX + 1);
            maxY = Math.min(scopeMeta.h - 1, maxY + 1);
        }
        const cols = Math.max(1, maxX - minX + 1);
        const rows = Math.max(1, maxY - minY + 1);

        const MIN_P = 4;
        const PAD = isInterior ? 16 : 10;
        const fitW = Math.max(40, maxW - PAD * 2);
        const fitH = Math.max(40, maxH - PAD * 2);
        const byW = Math.floor(fitW / cols);
        const byH = Math.floor(fitH / rows);
        _pitch = Math.max(MIN_P, Math.min(maxP, byW, byH));

        const gridW = PAD * 2 + cols * _pitch;
        const gridH = PAD * 2 + rows * _pitch;
        const canvas = el('div', 'tmn-canvas');
        canvas.style.width = gridW + 'px';
        canvas.style.height = gridH + 'px';
        grid.appendChild(canvas);

        const SVG_NS = 'http://www.w3.org/2000/svg';
        const canSvg = typeof document.createElementNS === 'function';

        // Fog-clipped reference map background (never reveals unvisited rooms or secrets).
        if (hasRefBg && canSvg && scopeMeta && scopeMeta.reference && scopeMeta.w && scopeMeta.h) {
            const ref = scopeMeta.reference;
            const rect = ref.rect || { x: 0, y: 0, w: scopeMeta.w, h: scopeMeta.h };
            const imgX = (rect.x - minX) * _pitch + PAD;
            const imgY = (rect.y - minY) * _pitch + PAD;
            const imgW = rect.w * _pitch;
            const imgH = rect.h * _pitch;

            const bgSvg = document.createElementNS(SVG_NS, 'svg');
            bgSvg.setAttribute('class', 'tmn-bg-svg');
            bgSvg.setAttribute('width', String(gridW));
            bgSvg.setAttribute('height', String(gridH));
            bgSvg.setAttribute('viewBox', `0 0 ${gridW} ${gridH}`);

            const defs = document.createElementNS(SVG_NS, 'defs');
            const clipId = 'tmn-fog-' + (++_clipSeq);
            const clip = document.createElementNS(SVG_NS, 'clipPath');
            clip.setAttribute('id', clipId);

            allCells.forEach(function (a) {
                if (!a.cell) return;
                // Only punch fog cutouts for visited or currently visible cells, never unvisited charted debris.
                if (a.id.startsWith('__chr_')) return;
                const cx = (a.cell.x - minX + 0.5) * _pitch + PAD;
                const cy = (a.cell.y - minY + 0.5) * _pitch + PAD;
                if (isInterior) {
                    const circle = document.createElementNS(SVG_NS, 'circle');
                    circle.setAttribute('cx', String(cx));
                    circle.setAttribute('cy', String(cy));
                    circle.setAttribute('r', String(a.current ? _pitch * 0.90 : _pitch * 0.74));
                    clip.appendChild(circle);
                } else {
                    const r = document.createElementNS(SVG_NS, 'rect');
                    r.setAttribute('x', String((a.cell.x - minX) * _pitch + PAD - 1));
                    r.setAttribute('y', String((a.cell.y - minY) * _pitch + PAD - 1));
                    r.setAttribute('width', String(_pitch + 2));
                    r.setAttribute('height', String(_pitch + 2));
                    r.setAttribute('rx', '3');
                    clip.appendChild(r);
                }
            });
            defs.appendChild(clip);
            bgSvg.appendChild(defs);

            const img = document.createElementNS(SVG_NS, 'image');
            img.setAttribute('href', ref.image);
            img.setAttribute('x', String(imgX));
            img.setAttribute('y', String(imgY));
            img.setAttribute('width', String(imgW));
            img.setAttribute('height', String(imgH));
            img.setAttribute('preserveAspectRatio', 'none');
            img.setAttribute('clip-path', `url(#${clipId})`);
            img.setAttribute('opacity', String(Math.max(0.75, Number(ref.opacity) || 0.85)));
            bgSvg.appendChild(img);
            canvas.appendChild(bgSvg);
        }

        // One square per cell; several areas in a cell stack into a badge.
        const byCell = new Map<string, MapCell[]>();
        allCells.forEach(function (a) {
            const key = a.cell!.x + ',' + a.cell!.y;
            if (!byCell.has(key)) byCell.set(key, []);
            (byCell.get(key) as MapCell[]).push(a);
        });

        byCell.forEach(function (stack, key) {
            const parts = key.split(',');
            const cx = parseInt(parts[0] as string, 10);
            const cy = parseInt(parts[1] as string, 10);
            const head = stack[0] as MapCell;
            const isVis = stack.some(function (a) { return a.is_visible; });
            const isChr = stack.some(function (a) { return a.is_charted; });
            const bgCls = hasRefBg ? ' tmn-has-bg' : '';
            const cell = el('div', 'tmn-cell' + bgCls + (head.current ? ' tmn-now' : (isVis ? ' tmn-visible' : (isChr ? ' tmn-charted' : ''))));
            cell.dataset.pin = scopeId + ':' + key;
            const leftPx = (cx - minX) * _pitch + PAD;
            const topPx = (cy - minY) * _pitch + PAD;
            cell.style.left = leftPx + 'px';
            cell.style.top = topPx + 'px';
            cell.style.width = _pitch + 'px';
            cell.style.height = _pitch + 'px';
            if (stack.length > 1) cell.appendChild(el('span', 'tmn-n', String(stack.length)));
            const pinKey = scopeId + ':' + key;
            if (_pinned === pinKey) cell.classList.add('tmn-pinned');
            cell.addEventListener('mouseenter', function (ev: MouseEvent) {
                showTip(cellTipHtml(head, tick), ev);
            });
            cell.addEventListener('mousemove', moveTip);
            cell.addEventListener('mouseleave', function () {
                if (_pinned !== pinKey) hideTip();
            });
            cell.addEventListener('click', function (ev: MouseEvent) {
                if (_pinned === pinKey) {
                    _pinned = null;
                    cell.classList.remove('tmn-pinned');
                    hideTip();
                    return;
                }
                _pinned = pinKey;
                showTip(cellTipHtml(head, tick), ev);
                paintPins(grid);
            });
            canvas.appendChild(cell);

            // Compact room label pill under interior rooms when cells are large enough
            if (isInterior && _pitch >= 22 && !head.id.startsWith('__')) {
                const lbl = el('div', 'tmn-room-label' + (head.current ? ' tmn-now-label' : ''), head.name);
                lbl.style.left = (leftPx + _pitch / 2) + 'px';
                lbl.style.top = (topPx + _pitch + 2) + 'px';
                canvas.appendChild(lbl);
            }
        });

        // Ways overlay: in interiors render all discovered doorways, stairs, and stubs;
        // on outdoor grids keep blocked boundary marks without cluttering every biome tile.
        const index = new Map<string, MapCell>();
        painted.forEach(function (a) {
            index.set(a.id, a);
        });

        const waySvg = (isInterior && canSvg) ? document.createElementNS(SVG_NS, 'svg') : null;
        if (waySvg) {
            waySvg.setAttribute('class', 'tmn-ways-svg');
            waySvg.setAttribute('width', String(gridW));
            waySvg.setAttribute('height', String(gridH));
            waySvg.setAttribute('viewBox', `0 0 ${gridW} ${gridH}`);
            canvas.appendChild(waySvg);
        }

        const STUB_DIR: Record<string, [number, number]> = {
            north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
            n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0],
            northeast: [0.75, -0.75], northwest: [-0.75, -0.75],
            southeast: [0.75, 0.75], southwest: [-0.75, 0.75],
            up: [0, -1], down: [0, 1],
        };
        const FALLBACK_STUBS: Array<[number, number]> = [[0, 1], [-1, 0], [1, 0], [0, -1]];
        const drawnWayPairs = new Set<string>();

        painted.forEach(function (from) {
            if (!from.cell) return;
            const fromVisited = Boolean(from.current || from.last_seen != null);
            const fx = (from.cell.x - minX + 0.5) * _pitch + PAD;
            const fy = (from.cell.y - minY + 0.5) * _pitch + PAD;
            let stubCount = 0;

            from.ways.forEach(function (way) {
                const to = way.to_area_id ? index.get(way.to_area_id) : undefined;
                const toVisited = Boolean(to && (to.current || to.last_seen != null));
                const isKnownBlocked = Boolean(way.solid && way.way_blocked && (way.state === 'locked' || way.state === 'blocked'));
                const isClosedDoor = way.state === 'closed' || (way.solid && !isKnownBlocked);

                // Outdoor biome grids: keep only known-blocked boundary marks (existing contract)
                if (!isInterior) {
                    if (!way.solid || !way.way_blocked || !to || !to.cell) return;
                    const mx = ((from.cell!.x + to.cell.x) / 2 + 0.5 - minX) * _pitch + PAD;
                    const my = ((from.cell!.y + to.cell.y) / 2 + 0.5 - minY) * _pitch + PAD;
                    const mark = el('div', 'tmn-mark tmn-way-blocked');
                    mark.dataset.wayId = way.way_id;
                    mark.style.left = (mx - 9) + 'px';
                    mark.style.top = (my - 9) + 'px';
                    mark.style.width = '18px';
                    mark.style.height = '18px';
                    const glyph = el('span', undefined, '✖');
                    glyph.style.color = '#f85149';
                    glyph.style.fontSize = Math.max(10, Math.round(_pitch * 0.55)) + 'px';
                    mark.appendChild(glyph);
                    mark.addEventListener('mouseenter', function (ev: MouseEvent) {
                        showTip(markTipHtml(way, from, to), ev);
                    });
                    mark.addEventListener('mousemove', moveTip);
                    mark.addEventListener('mouseleave', hideTip);
                    canvas.appendChild(mark);
                    return;
                }

                // Interior mode: render connectors only when at least one endpoint was actually visited,
                // and never leak unseen door stubs around rooms only glimpsed through an open doorway.
                if (to && to.cell) {
                    if (!fromVisited && !toVisited) return;
                } else {
                    if (!fromVisited) return;
                }

                const color = isKnownBlocked ? '#f85149' : (isClosedDoor ? '#e3b341' : '#57c98f');
                const clsState = isKnownBlocked ? 'tmn-way-blocked' : (isClosedDoor ? 'tmn-way-closed' : 'tmn-way-open');
                let mx = fx;
                let my = fy;
                let isStairJump = false;

                if (to && to.cell) {
                    const pairKey = [from.id, to.id].sort().join('|') + '|' + way.way_id;
                    if (drawnWayPairs.has(pairKey)) return;
                    drawnWayPairs.add(pairKey);

                    const tx = (to.cell.x - minX + 0.5) * _pitch + PAD;
                    const ty = (to.cell.y - minY + 0.5) * _pitch + PAD;
                    const manhattan = Math.abs(from.cell!.x - to.cell.x) + Math.abs(from.cell!.y - to.cell.y);
                    isStairJump = manhattan > 2 || from.floor !== to.floor || /stair|ladder/i.test(way.name || way.direction || '');

                    if (waySvg) {
                        if (isStairJump) {
                            const ctrlX = (fx + tx) / 2;
                            const ctrlY = Math.min(fy, ty) - Math.max(18, _pitch * 0.7);
                            const path = document.createElementNS(SVG_NS, 'path');
                            path.setAttribute('d', `M ${fx} ${fy} Q ${ctrlX} ${ctrlY} ${tx} ${ty}`);
                            path.setAttribute('fill', 'none');
                            path.setAttribute('stroke', color);
                            path.setAttribute('stroke-width', '2.2');
                            path.setAttribute('stroke-dasharray', '5 4');
                            path.setAttribute('opacity', '0.9');
                            waySvg.appendChild(path);
                            mx = 0.25 * fx + 0.5 * ctrlX + 0.25 * tx;
                            my = 0.25 * fy + 0.5 * ctrlY + 0.25 * ty;
                        } else {
                            const line = document.createElementNS(SVG_NS, 'line');
                            line.setAttribute('x1', String(fx));
                            line.setAttribute('y1', String(fy));
                            line.setAttribute('x2', String(tx));
                            line.setAttribute('y2', String(ty));
                            line.setAttribute('stroke', color);
                            line.setAttribute('stroke-width', '2.2');
                            line.setAttribute('opacity', '0.9');
                            waySvg.appendChild(line);
                            mx = (fx + tx) / 2;
                            my = (fy + ty) / 2;
                        }
                    } else {
                        mx = (fx + tx) / 2;
                        my = (fy + ty) / 2;
                    }
                } else {
                    // Way leading out to an unvisited area from a visited room: draw a directional stub
                    const compassKey = String(way.compass || '').toLowerCase();
                    let vec = STUB_DIR[compassKey];
                    if (!vec) {
                        if (/front|exit|south|out/i.test(way.name || way.direction || '')) vec = [0, 1];
                        else vec = FALLBACK_STUBS[stubCount % FALLBACK_STUBS.length];
                    }
                    stubCount += 1;
                    const stubLen = Math.max(16, _pitch * 0.92);
                    const ex = fx + vec[0] * stubLen;
                    const ey = fy + vec[1] * stubLen;
                    if (waySvg) {
                        const line = document.createElementNS(SVG_NS, 'line');
                        line.setAttribute('x1', String(fx));
                        line.setAttribute('y1', String(fy));
                        line.setAttribute('x2', String(ex));
                        line.setAttribute('y2', String(ey));
                        line.setAttribute('stroke', color);
                        line.setAttribute('stroke-width', '2');
                        line.setAttribute('stroke-dasharray', '3 3');
                        line.setAttribute('opacity', '0.85');
                        waySvg.appendChild(line);
                    }
                    mx = ex;
                    my = ey;
                }

                const badgeSize = Math.max(16, Math.min(20, Math.round(_pitch * 0.55)));
                const mark = el('div', 'tmn-mark ' + clsState);
                mark.dataset.wayId = way.way_id;
                mark.style.left = (mx - badgeSize / 2) + 'px';
                mark.style.top = (my - badgeSize / 2) + 'px';
                mark.style.width = badgeSize + 'px';
                mark.style.height = badgeSize + 'px';
                const glyphChar = isKnownBlocked ? '✖' : (isStairJump ? '▲' : (isClosedDoor ? '▪' : '↔'));
                const glyph = el('span', undefined, glyphChar);
                glyph.style.color = color;
                glyph.style.fontSize = Math.max(9, Math.round(badgeSize * 0.58)) + 'px';
                mark.appendChild(glyph);
                mark.addEventListener('mouseenter', function (ev: MouseEvent) {
                    showTip(markTipHtml(way, from, to), ev);
                });
                mark.addEventListener('mousemove', moveTip);
                mark.addEventListener('mouseleave', hideTip);
                mark.addEventListener('click', function (ev: MouseEvent) {
                    ev.stopPropagation();
                    if (_onDraft && from.current) {
                        const verb = isKnownBlocked ? 'examine' : 'go';
                        _onDraft({ action: verb, item: way.direction || way.name || '', target: '' });
                    }
                });
                canvas.appendChild(mark);
            });
        });
    }

    /** The scope holding the character's current area, else the first scope.
     *
     * The server emits `scopes` sorted by scope id, so the first <option> is the
     * alphabetically-first scope, not the one the character is standing in.
     * `areas[].current` is the server's own marker for `payload.current_area`, so
     * the fallback still works if the name and the id disagree. See bug-553.
     */
    function defaultScopeId(areas: MapCell[], scopes: MapScope[], currentArea?: string): string {
        const wanted = String(currentArea || '').trim().toLowerCase();
        let here = wanted
            ? areas.find(function (a) {
                return String(a.name || '').toLowerCase() === wanted
                    || String(a.id || '').toLowerCase() === wanted;
            })
            : undefined;
        if (!here) here = areas.find(function (a) { return a.current; });
        const scopeId = here ? here.scope_id : '';
        if (scopeId && scopes.some(function (s) { return s.id === scopeId; })) {
            return scopeId;
        }
        return scopes.length ? scopes[0].id : '';
    }

    function attachPanZoom(
        viewport: HTMLElement,
        pctBtn: HTMLElement | null,
    ): { apply(): void; zoomBy(step: number): void; reset(): void; destroy(): void } {
        let scale = 1;
        let tx = 0;
        let ty = 0;
        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let baseTx = 0;
        let baseTy = 0;

        function apply(): void {
            const canvas = viewport.querySelector ? (viewport.querySelector('.tmn-canvas') as HTMLElement | null) : null;
            if (canvas && canvas.style) {
                canvas.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px) scale(${scale.toFixed(2)})`;
            }
            if (pctBtn) pctBtn.textContent = Math.round(scale * 100) + '%';
        }

        function setScale(next: number): void {
            scale = Math.max(0.7, Math.min(2.8, Math.round(next * 100) / 100));
            apply();
        }

        function reset(): void {
            scale = 1;
            tx = 0;
            ty = 0;
            apply();
        }

        function onWheel(ev: WheelEvent): void {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            const delta = ev.deltaY < 0 ? 0.18 : -0.18;
            setScale(scale + delta);
        }

        function onMouseDown(ev: MouseEvent): void {
            if (ev.button !== 0) return;
            dragging = true;
            moved = false;
            startX = ev.clientX;
            startY = ev.clientY;
            baseTx = tx;
            baseTy = ty;
        }

        function onMouseMove(ev: MouseEvent): void {
            if (!dragging) return;
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            if (!moved && Math.abs(dx) + Math.abs(dy) > 4) {
                moved = true;
                viewport.classList?.add?.('tmn-dragging');
            }
            if (moved) {
                tx = baseTx + dx;
                ty = baseTy + dy;
                apply();
            }
        }

        function onMouseUp(): void {
            if (!dragging) return;
            dragging = false;
            viewport.classList?.remove?.('tmn-dragging');
        }

        function onClickCapture(ev: MouseEvent): void {
            if (moved) {
                if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
                if (typeof ev.preventDefault === 'function') ev.preventDefault();
                moved = false;
            }
        }

        if (typeof viewport.addEventListener === 'function') {
            viewport.addEventListener('wheel', onWheel as EventListener, { passive: false });
            viewport.addEventListener('mousedown', onMouseDown as EventListener);
            viewport.addEventListener('click', onClickCapture as EventListener, true);
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('mousemove', onMouseMove as EventListener);
            window.addEventListener('mouseup', onMouseUp as EventListener);
        }

        return {
            apply,
            zoomBy(step: number) { setScale(scale + step); },
            reset,
            destroy() {
                if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                    window.removeEventListener('mousemove', onMouseMove as EventListener);
                    window.removeEventListener('mouseup', onMouseUp as EventListener);
                }
            },
        };
    }

    function render(host: HTMLElement, payload: MapPayload): void {
        ensureStyles();
        const existing = document.getElementById(HOST_ID);
        if (existing) existing.remove();

        const wrap = el('div', 'tmn-panel');
        wrap.id = HOST_ID;

        const areas = Array.isArray(payload.areas) ? payload.areas : [];
        const scopes = Array.isArray(payload.scopes) ? payload.scopes : [];

        if (!areas.length) {
            wrap.appendChild(el('div', 'tmn-empty',
                'No map yet - this character has not been anywhere.'));
            host.insertBefore(wrap, host.firstChild);
            return;
        }

        const head = el('div', 'tmn-head');
        head.appendChild(el('span', 'tmn-label', 'Where you’ve been'));
        const sel = el('select') as HTMLSelectElement;
        sel.setAttribute('aria-label', 'Which scope to show');
        scopes.forEach(function (s) {
            const opt = el('option', undefined, s.name + ' (' + s.visited_cells + ')') as HTMLOptionElement;
            opt.value = s.id;
            sel.appendChild(opt);
        });
        if (!scopes.length) {
            const opt = el('option', undefined, 'no scope') as HTMLOptionElement;
            opt.value = '';
            sel.appendChild(opt);
        }
        // Open on the scope that holds the character, not the first server-sorted
        // option. See bug-553.
        sel.value = defaultScopeId(areas, scopes, payload.current_area);
        head.appendChild(sel);
        head.appendChild(el('span', 'tmn-sp'));

        const zoomGrp = el('span', 'tmn-zoom-grp');
        const zoomOut = el('button', undefined, '−');
        zoomOut.title = 'Zoom out';
        const zoomReset = el('button', 'tmn-zoom-pct', '100%');
        zoomReset.title = 'Reset zoom and pan';
        const zoomIn = el('button', undefined, '+');
        zoomIn.title = 'Zoom in';
        zoomGrp.appendChild(zoomOut);
        zoomGrp.appendChild(zoomReset);
        zoomGrp.appendChild(zoomIn);
        head.appendChild(zoomGrp);

        const fsBtn = el('button', undefined, '⛶');
        fsBtn.title = 'Open the map fullscreen';
        head.appendChild(fsBtn);
        wrap.appendChild(head);

        const grid = el('div', 'tmn-grid');
        wrap.appendChild(grid);

        const initScopeMeta = scopes.find(function (s) { return s.id === sel.value; }) || null;
        let foot = legend(Boolean(initScopeMeta && initScopeMeta.mode === 'interior'));
        wrap.appendChild(foot);

        const loose = areas.filter(function (a) { return !a.cell; });
        if (loose.length) {
            const note = el('div', 'tmn-loose');
            note.appendChild(el('b', undefined, 'No painted position: '));
            note.appendChild(document.createTextNode(
                loose.map(function (a) { return a.name; }).join(', ')
                + ' - these have no grid cell, so they are not on the lattice.'));
            wrap.appendChild(note);
        }

        host.insertBefore(wrap, host.firstChild);

        const tick = typeof payload.tick === 'number' ? payload.tick : 0;
        const panZoom = attachPanZoom(grid, zoomReset);
        zoomOut.addEventListener('click', function () { panZoom.zoomBy(-0.25); });
        zoomIn.addEventListener('click', function () { panZoom.zoomBy(0.25); });
        zoomReset.addEventListener('click', function () { panZoom.reset(); });

        function paint(): void {
            const scopeId = sel.value;
            const scopeMeta = scopes.find(function (s) { return s.id === scopeId; }) || null;
            const inScope = areas.filter(function (a) {
                return scopeId ? a.scope_id === scopeId : true;
            });
            const visCells = (!payload.visible_scope_id || payload.visible_scope_id === scopeId)
                ? payload.visible_cells
                : undefined;
            const chrCells = (!payload.visible_scope_id || payload.visible_scope_id === scopeId)
                ? payload.charted_cells
                : undefined;
            grid.textContent = '';
            const availW = (host.clientWidth && host.clientWidth > 120) ? Math.max(240, host.clientWidth - 20) : 360;
            const availH = (host.clientHeight && host.clientHeight > 120) ? Math.max(170, host.clientHeight - 76) : 250;
            const maxPitch = availW > 420 ? 50 : 38;
            drawScope(grid, inScope, tick, scopeId, availW, availH, maxPitch, visCells, chrCells, scopeMeta);
            panZoom.apply();
            const nextFoot = legend(Boolean(scopeMeta && scopeMeta.mode === 'interior'));
            if (foot && foot.parentNode === wrap) {
                wrap.replaceChild(nextFoot, foot);
            }
            foot = nextFoot;
        }

        _relayoutFn = paint;
        sel.addEventListener('change', function () { panZoom.reset(); paint(); });
        fsBtn.addEventListener('click', function () { openFullscreen(areas, scopes, tick, payload); });
        paint();
    }

    /** The same lattice, over the whole viewport. Escape closes it. */
    function openFullscreen(areas: MapCell[], scopes: MapScope[], tick: number, payload?: MapPayload): void {
        const prev = document.querySelector('.tmn-full');
        if (prev) prev.remove();
        hideTip();

        const overlay = el('div', 'tmn-full');
        const bar = el('div', 'tmn-fullbar');
        bar.appendChild(el('span', 'tmn-label', 'Map - fullscreen'));
        bar.appendChild(el('span', 'tmn-sp'));

        const zoomGrp = el('span', 'tmn-zoom-grp');
        const zoomOut = el('button', undefined, '−');
        zoomOut.title = 'Zoom out';
        const zoomReset = el('button', 'tmn-zoom-pct', '100%');
        zoomReset.title = 'Reset zoom and pan';
        const zoomIn = el('button', undefined, '+');
        zoomIn.title = 'Zoom in';
        zoomGrp.appendChild(zoomOut);
        zoomGrp.appendChild(zoomReset);
        zoomGrp.appendChild(zoomIn);
        bar.appendChild(zoomGrp);

        const close = el('button', undefined, 'close ✕');
        bar.appendChild(close);
        overlay.appendChild(bar);

        const sel = el('select') as HTMLSelectElement;
        sel.setAttribute('aria-label', 'Which scope to show');
        scopes.forEach(function (s) {
            const opt = el('option', undefined, s.name + ' (' + s.visited_cells + ')') as HTMLOptionElement;
            opt.value = s.id;
            sel.appendChild(opt);
        });
        bar.insertBefore(sel, zoomGrp);

        sel.value = defaultScopeId(areas, scopes, payload && payload.current_area);

        const grid = el('div', 'tmn-grid');
        overlay.appendChild(grid);
        const initFsMeta = scopes.find(function (s) { return s.id === sel.value; }) || null;
        let fsFoot = legend(Boolean(initFsMeta && initFsMeta.mode === 'interior'));
        overlay.appendChild(fsFoot);
        document.body.appendChild(overlay);

        const panZoom = attachPanZoom(grid, zoomReset);
        zoomOut.addEventListener('click', function () { panZoom.zoomBy(-0.25); });
        zoomIn.addEventListener('click', function () { panZoom.zoomBy(0.25); });
        zoomReset.addEventListener('click', function () { panZoom.reset(); });

        function paint(): void {
            const scopeId = sel.value;
            const scopeMeta = scopes.find(function (s) { return s.id === scopeId; }) || null;
            const inScope = areas.filter(function (a) {
                return scopeId ? a.scope_id === scopeId : true;
            });
            const visCells = (payload && (!payload.visible_scope_id || payload.visible_scope_id === scopeId))
                ? payload.visible_cells
                : undefined;
            const chrCells = (payload && (!payload.visible_scope_id || payload.visible_scope_id === scopeId))
                ? payload.charted_cells
                : undefined;
            grid.textContent = '';
            drawScope(grid, inScope, tick, scopeId, Math.max(360, window.innerWidth - 100),
                Math.max(280, window.innerHeight - 150), 62, visCells, chrCells, scopeMeta);
            panZoom.apply();
            const nextFoot = legend(Boolean(scopeMeta && scopeMeta.mode === 'interior'));
            if (fsFoot && fsFoot.parentNode === overlay) {
                overlay.replaceChild(nextFoot, fsFoot);
            }
            fsFoot = nextFoot;
        }

        function shut(): void {
            panZoom.destroy();
            overlay.remove();
            _pinned = null;
            hideTip();
            document.removeEventListener('keydown', onKey, true);
        }
        function onKey(ev: KeyboardEvent): void {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                shut();
            }
        }

        sel.addEventListener('change', function () { panZoom.reset(); paint(); });
        close.addEventListener('click', shut);
        document.addEventListener('keydown', onKey, true);
        paint();
    }

    /**
     * Mount the map into its dedicated pane.
     */
    async function mount(host: HTMLElement, charName: string, opts?: { onDraft?: (parts: { action: string; item: string; target: string }) => void }): Promise<void> {
        _onDraft = (opts && typeof opts.onDraft === 'function') ? opts.onDraft : null;
        const payload = await fetchMap(charName);
        if (!payload) return;
        render(host, payload);
    }

    function relayout(): void {
        if (typeof _relayoutFn === 'function') _relayoutFn();
    }

    function highlightWay(wayId: string | null): void {
        const marks = document.querySelectorAll('.tmn-mark');
        for (let i = 0; i < marks.length; i++) {
            const m = marks[i] as HTMLElement;
            m.classList.toggle('tmn-way-hot', Boolean(wayId && m.dataset.wayId === wayId));
        }
    }

    return { fetchMap, render, mount, relayout, highlightWay };
})();

// ────────────────────────── local types ──────────────────────────
// Declared after the IIFE so the leading JSDoc block stays the first thing in
// the emitted .js and `@module` remains discoverable.

interface MapCellXY { x: number; y: number }

interface MapWay {
    way_id: string;
    direction: string;
    compass?: string;
    to_area_id?: string | null;
    name?: string;
    state: string;
    real_state: string;
    solid: boolean;
    way_blocked: boolean;
    visible_in_direction?: string;
}

interface MapCell {
    id: string;
    name: string;
    cell?: MapCellXY | null;
    floor: number;
    scope_id: string;
    biome?: string;
    kind?: string;
    last_seen?: number | null;
    current: boolean;
    is_visible?: boolean;
    is_charted?: boolean;
    items: Array<{ id: string; name: string }>;
    people: Array<{ id: string; name?: string | null; display: string }>;
    ways: MapWay[];
}

interface MapScopeReference {
    image: string;
    opacity?: number;
    rect?: { x: number; y: number; w: number; h: number } | null;
    crop?: { x: number; y: number; w: number; h: number } | null;
}

interface MapScope {
    id: string;
    name: string;
    mode?: string;
    visited_cells: number;
    w?: number | null;
    h?: number | null;
    reference?: MapScopeReference | null;
}

interface MapPayload {
    error?: string;
    player?: string;
    current_area?: string;
    facing?: string | null;
    tick?: number;
    areas?: MapCell[];
    visible_cells?: MapCellXY[];
    charted_cells?: MapCellXY[];
    visible_scope_id?: string;
    scopes?: MapScope[];
}

