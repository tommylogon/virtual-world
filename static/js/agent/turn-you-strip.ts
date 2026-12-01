/**
 * turn-you-strip.js - the "You" strip for the human turn panel
 * (task-333 full redesign): vitals bars, visible condition chips,
 * carrying/wearing chips with context menus, activity chip with stop,
 * and the collapsible "what you know" (recent memories).
 *
 * Data comes from GET /api/scene/<char> → scene.you. Menu buttons only
 * FILL THE DRAFT via handlers.onDraft - nothing submits from here.
 *
 * Load AFTER turn-scene-view.js (shares its context-menu helper),
 * BEFORE human-turn-composer.js.
 *
 * @module agent/turn-you-strip - the "You" strip
 * @contributes TurnYouStrip: vitals bars, condition chips, carrying/wearing menus, activity stop, known memories
 * @powers The human turn - the at-a-glance "what state am I in" row of the turn panel
 * @relates reads scene.you from turn-scene-view's API; fills the draft via onDraft
 * @docs docs/virtualWorld/Gameplay/Turn Queue & Human Turns.md
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.

const TurnYouStrip = (() => {
    'use strict';

    const STYLE_ID = 'tys-styles';

    function ensureStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            .htc-you { background:#161a22; padding:10px 12px; display:flex; flex-direction:column; gap:10px; }
            .htc-you-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
            .htc-you-section { padding-top:8px; border-top:1px solid #242b38; }
            .tys-sec-head { flex:1 0 100%; display:flex; align-items:center; gap:8px; margin-bottom:2px; }
            .htc-you-vitals { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
            .tys-group-label { flex:1 0 100%; font-size:9.5px; text-transform:uppercase; letter-spacing:1.1px; color:#6b7686; margin-top:4px; font-weight:600; }
            .tys-group-label:first-child { margin-top:0; }
            .tys-label { font-size:10px; text-transform:uppercase; letter-spacing:1px; color:#6b7686; font-weight:600; }
            .tys-vital { display:inline-flex; align-items:center; gap:5px; font-size:11.5px; color:#c8d1dc;
                         background:#1d222d; border:1px solid #2b3240; border-radius:7px; padding:4px 8px; }
            .tys-vital:hover { border-color:#4f9cf9; }
            .tys-vital.tys-drive { border-color:#3b3124; background:#1c1915; }
            .tys-vital-sub { font-size:9.5px; color:#7b8696; margin-left:2px; }
            .tys-bar { width:48px; height:6px; background:#11151d; border-radius:3px; overflow:hidden; }
            .tys-bar i { display:block; height:100%; border-radius:3px; }
            .tys-cond { font-size:11px; color:#ffb37a; background:#241a10; border:1px solid #40301c;
                        border-radius:999px; padding:2px 9px; }
            .tys-inv { font-size:11.5px; padding:4px 10px; background:#232834; border:1px solid #333a45;
                       border-radius:999px; color:#d4dce6; cursor:pointer; }
            .tys-inv:hover { border-color:#4f9cf9; color:#ffffff; background:#1d2733; }
            .tys-dur { font-size:9px; color:#8b95a1; margin-left:4px; text-transform:uppercase; letter-spacing:.5px; }
            .tys-load { font-size:10.5px; color:#9aa3b2; border:1px solid #333a45; border-radius:999px;
                        padding:2px 9px; background:#1a1e28; }
            .tys-load-warn { color:#ffd28f; border-color:#4a3a1c; background:#201a10; }
            .tys-load-bad { color:#ff7a7a; border-color:#4a2020; background:#1f1112; }
            .tys-activity { cursor:pointer; color:#ffd28f; }
            .tys-known-toggle { background:none; border:0; color:#7b8696; font-size:11px; cursor:pointer; margin-left:auto; }
            .tys-known-toggle:hover { color:#d4dce6; }
            .htc-you .tys-known, .tys-known-panel { font-size:12px; color:#9aa3b2; line-height:1.5;
                                  border-left:2px solid #2e3646; padding-left:10px; display:grid; gap:6px; }
        `;
        document.head.appendChild(style);
    }

    function el(tag: string, cls?: string | null, text?: string | null): HTMLElement {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    // Preferred display order; any vitals outside this list render after
    // it (task-342: the strip shows ALL vitals, not a hardcoded six).
    const VITAL_ORDER = ['HP', 'Energy', 'Hunger', 'Thirst', 'Hygiene', 'Bladder',
                         'Temperature', 'Sanity', 'Social', 'Entertainment', 'Mana'];

    function orderedVitals(vitals: Record<string, unknown>): string[] {
        const keys = Object.keys(vitals || {})
            .filter(k => !k.startsWith('Max_'));
        const head = VITAL_ORDER.filter(k => keys.includes(k));
        return head.concat(keys.filter(k => !head.includes(k)).sort());
    }

    function isDriveVital(key: string): boolean {
        const pol = (typeof window !== 'undefined' && (window as any).worldState?.data?.vital_polarity) || {};
        if (pol[key] === 'drive') return true;
        if (pol[key] === 'pool') return false;
        return ['Hunger', 'Thirst', 'Bladder'].includes(key);
    }

    function driveHint(key: string, val: number): string {
        if (val <= 10) {
            if (key === 'Thirst') return 'hydrated';
            if (key === 'Hunger') return 'full';
            if (key === 'Bladder') return 'ok';
            return 'low';
        }
        if (val >= 75) return 'urgent';
        return '';
    }

    function vitalBar(vitals: Record<string, unknown>, key: string, charName?: string): HTMLElement {
        const raw = vitals[key];
        const pct = _vitalColor().percent(vitals, key);
        const suffix = _vitalColor().suffix(key);
        const isDrive = isDriveVital(key);
        const wrap = el('span', 'tys-vital' + (isDrive ? ' tys-drive' : ''));
        wrap.style.cursor = 'pointer';
        const _val = Math.round(Number(raw) || 0);
        const _nl = (window.PromptBuilder?.describeVital?.(vitals, key) || '').trim();
        const _why = _vitalThresholds()?.explain?.(key) || '';
        const polNote = isDrive
            ? 'Drive: fills from 0 (satisfied) toward 100 (urgent).'
            : (key === 'Temperature' ? 'Comfort band: 35-39°C.' : 'Pool: drains from 100 (full) toward 0.');
        const tsv = _turnSceneView();
        if (tsv?.attachHover) {
            tsv.attachHover(wrap, () => wrap, () => ({
                title: `${key} ${_val}${suffix}`,
                body: [polNote, _why, _nl || 'no pressing need here.'].filter(Boolean).join('\n'),
                foot: 'click for details',
            }));
        }
        wrap.appendChild(el('span', null, key));
        const bar = el('span', 'tys-bar');
        const fill = el('i');
        fill.style.width = (isDrive && _val === 0 ? 4 : pct).toFixed(0) + '%';
        fill.style.background = _vitalColor().bar(vitals, key);
        bar.appendChild(fill);
        wrap.appendChild(bar);
        wrap.appendChild(el('span', null, `${_val}${suffix}`));
        if (isDrive) {
            const sub = driveHint(key, _val);
            if (sub) wrap.appendChild(el('span', 'tys-vital-sub', sub));
        }
        wrap.addEventListener('click', () => {
            const openModal = (window as unknown as { openVitalModal?: (c: string, k: string) => void }).openVitalModal;
            if (typeof openModal === 'function' && charName) {
                openModal(charName, key);
            }
        });
        return wrap;
    }

    // Natural-language durability label from uses/max_uses (task-161) -
    // humans read "worn", never "3/10".
    function durabilityLabel(item: CarryItem): string {
        const state = String(item.current_state || '').toLowerCase();
        if (state === 'broken') return 'broken';
        const maxUses = parseInt(String(item.max_uses), 10) || 0;
        const uses = parseInt(String(item.uses ?? -1), 10);
        if (maxUses <= 0 || uses < 0) {
            if (state && state !== 'normal') return state;
            return '';
        }
        const ratio = uses / maxUses;
        if (uses <= 0) return 'broken';
        if (ratio <= 0.25) return 'about to break';
        if (ratio <= 0.5) return 'battered';
        if (ratio <= 0.9) return 'worn';
        return 'pristine';
    }

    // Natural-language carry-load chip for row 1 (task-156 presentation) -
    // same tier words the agent prompt uses.
    function loadChip(you: SceneYou): HTMLElement | null {
        const load = you.carry_load;
        if (!load) return null;
        const ratio = load.ratio || 0;
        let label = '';
        let cls = 'tys-load';
        if (ratio >= 1.0) { label = 'cannot carry more'; cls += ' tys-load-bad'; }
        else if (ratio >= 0.8) { label = 'carrying your limit'; cls += ' tys-load-bad'; }
        else if (ratio >= 0.5) { label = 'heavily loaded'; cls += ' tys-load-warn'; }
        else if (ratio >= 0.25) { label = 'light load'; }
        else { label = 'barely carrying anything'; }
        const chip = el('span', cls, `⚖️ ${label}`);
        const tsv = _turnSceneView();
        if (tsv?.attachHover) {
            tsv.attachHover(chip, () => chip, () => ({
                title: 'Carry load',
                body: `You're ${label}. You can stow or drop things (stow <item>) to lighten up.`,
                foot: '',
            }));
        }
        return chip;
    }

    function invButtons(kind: string, items: CarryItem[], handlers: StripHandlers): TurnYouStripMenuButton[] {
        const buttons: TurnYouStripMenuButton[] = [];
        const scene = handlers.scene || null;
        const people = (scene && Array.isArray(scene.people)) ? scene.people : [];
        const ways = (scene && Array.isArray(scene.ways)) ? scene.ways : [];
        const roomItems = (scene && Array.isArray(scene.items)) ? scene.items : [];

        for (const item of items || []) {
            const actions = Array.isArray(item.actions) ? item.actions : [];
            const nameLower = String(item.name || '').toLowerCase();
            const stateLower = String(item.current_state || '').toLowerCase();
            const isComms = /phone|radio|walkie|comms|cell/.test(nameLower);
            const isToggleable = actions.includes('toggle') || /flashlight|torch|lamp|lantern|phone|lighter/.test(nameLower) || stateLower === 'lit' || stateLower === 'on';

            buttons.push({
                label: `Examine ${item.name}`,
                run: () => ({ action: 'examine', item: item.name, target: '' }),
            });
            if (isComms) {
                if (people.length) {
                    buttons.push({
                        label: 'Text contact…',
                        sub: {
                            title: `Text whom with ${item.name}?`,
                            buttons: people.slice(0, 15).map((p: any) => ({
                                label: String(p.display_name || p.name || ''),
                                run: () => ({ action: `text ${String(p.name || p.display_name || '')}`, item: '', target: '' }),
                            })),
                        },
                    });
                } else {
                    buttons.push({
                        label: 'Text message…',
                        run: () => ({ action: 'text', item: '', target: '' }),
                    });
                }
                buttons.push({
                    label: 'Call contact…',
                    run: () => ({ action: 'call', item: '', target: '' }),
                });
            }
            if (isToggleable) {
                buttons.push({
                    label: `Toggle ${item.name} (on/off)`,
                    run: () => ({ action: 'toggle', item: item.name, target: '' }),
                });
            }
            if (kind === 'carried') {
                if (actions.includes('use')) {
                    buttons.push({ label: `Use ${item.name}`,
                        run: () => ({ action: 'use', item: item.name, target: '' }) });
                }
                if (ways.length || roomItems.length) {
                    const targets = [
                        ...ways.map((w: any) => ({ label: String(w.name || w.direction || ''), val: String(w.name || w.direction || '') })),
                        ...roomItems.map((ri: any) => ({ label: String(ri.display_name || ri.name || ''), val: String(ri.name || '') })),
                    ].slice(0, 20);
                    buttons.push({
                        label: `Use ${item.name} on…`,
                        sub: {
                            title: `Use ${item.name} on what?`,
                            buttons: targets.map((t) => ({
                                label: t.label,
                                run: () => ({ action: `use ${item.name} on`, item: t.val, target: '' }),
                            })),
                        },
                    });
                }
                if (actions.includes('eat') || actions.includes('food')) {
                    buttons.push({ label: `Eat ${item.name}`,
                        run: () => ({ action: 'eat', item: item.name, target: '' }) });
                }
                if (actions.includes('drink')) {
                    buttons.push({ label: `Drink ${item.name}`,
                        run: () => ({ action: 'drink', item: item.name, target: '' }) });
                }
                if (actions.includes('wear') || actions.includes('equip')) {
                    buttons.push({ label: `Wear / equip ${item.name}`,
                        run: () => ({ action: 'wear', item: item.name, target: '' }) });
                }
                if (people.length) {
                    buttons.push({
                        label: `Give ${item.name} to…`,
                        sub: {
                            title: `Give ${item.name} to whom?`,
                            buttons: people.slice(0, 15).map((p: any) => ({
                                label: String(p.display_name || p.name || ''),
                                run: () => ({ action: `give ${item.name} to`, item: String(p.display_name || p.name || ''), target: '' }),
                            })),
                        },
                    });
                }
                buttons.push({ label: `Drop ${item.name}`, danger: true,
                    run: () => ({ action: 'drop', item: item.name, target: '' }) });
            } else {
                if (actions.includes('use')) {
                    buttons.push({ label: `Use ${item.name}`,
                        run: () => ({ action: 'use', item: item.name, target: '' }) });
                }
                buttons.push({ label: `Remove ${item.name}${item.slot ? ` (${item.slot})` : ''}`,
                    run: () => ({ action: 'remove', item: item.name, target: '' }) });
            }
        }
        return buttons;
    }

    function renderKnown(host: HTMLElement, you: SceneYou): void {
        ensureStyles();
        host.textContent = '';
        const box = el('div', 'tys-known-panel');
        const memories = (you && you.recent_memories) || [];
        const abilities = (you && you.known_abilities) || [];
        if (!memories.length && !abilities.length) {
            box.appendChild(el('div', null, 'nothing worth noting yet.'));
        }
        for (const memory of memories) box.appendChild(el('div', null, memory));
        if (abilities.length) {
            const sep = el('div', null, '- abilities -');
            sep.style.marginTop = '6px';
            sep.style.fontWeight = 'bold';
            box.appendChild(sep);
            for (const ab of abilities) box.appendChild(el('div', null, ab));
        }
        host.appendChild(box);
    }

    /**
     * Render the strip into *host*.
     * handlers: { onDraft(parts), menu(x, y, title, buttons) }
     */
    function render(host: HTMLElement, you: SceneYou, handlers: StripHandlers) {
        ensureStyles();
        host.textContent = '';
        host.className = 'htc-you';
        if (!you) return;

        // row 1 - vitals (split into Pools vs Drives for clear polarity) + conditions + activity
        const row1 = el('div', 'htc-you-row htc-you-vitals');
        const vitals = you.vitals || {};
        const allKeys = orderedVitals(vitals);
        const poolKeys = allKeys.filter(k => !isDriveVital(k));
        const driveKeys = allKeys.filter(k => isDriveVital(k));

        row1.appendChild(el('span', 'tys-group-label', 'Pools (100 = full)'));
        for (const key of poolKeys) {
            row1.appendChild(vitalBar(vitals, key, you.name));
        }
        if (driveKeys.length) {
            row1.appendChild(el('span', 'tys-group-label', 'Drives (0 = satisfied · 100 = urgent)'));
            for (const key of driveKeys) {
                row1.appendChild(vitalBar(vitals, key, you.name));
            }
        }
        for (const cond of you.conditions || []) {
            const label = String(cond).replace(/_/g, ' ');
            row1.appendChild(el('span', 'tys-cond', label));
        }
        const activity = you.activity;
        if (activity && activity.type) {
            let dur = '';
            if (activity.duration_ticks) {
                dur = ` · ${activity.elapsed_ticks || 0}/${activity.duration_ticks}m`;
            } else if (activity.duration_minutes) {
                const left = Math.max(0, Math.ceil(
                    (Number(activity.duration_minutes) || 0) -
                    (Number(activity.elapsed_minutes) || 0)));
                dur = ` · ${left}m left`;
            }
            const what = activity.type === 'cooking' && activity.recipe_id
                ? `cooking ${String(activity.recipe_id).replace(/_/g, ' ')}` : activity.type;
            const chip = el('button', 'tys-inv tys-activity',
                            `⏸ ${what}${dur} ✕`);
            chip.title = 'active activity - the turn queue skips you while it lasts';
            const stopAction = activity.type === 'cooking' ? 'stop' : 'wake';
            chip.addEventListener('click', () => handlers.onDraft({ action: stopAction, item: '', target: '' }));
            row1.appendChild(chip);
        }
        const loadChipEl = loadChip(you);
        host.appendChild(row1);

        // row 2 - carrying (kept as host.children[1] with direct .tys-inv children)
        const row2 = el('div', 'htc-you-row htc-you-section');
        const carryHead = el('div', 'tys-sec-head');
        carryHead.appendChild(el('span', 'tys-label', `Carrying (${(you.carrying || []).length})`));
        if (loadChipEl) carryHead.appendChild(loadChipEl);
        row2.appendChild(carryHead);
        const lookScene = { area: { dark: false } };
        const attachLookHover = (chip: HTMLElement, item: CarryItem) => {
            const tsv = _turnSceneView();
            if (!tsv?.attachHover || !tsv?.lookLines) return;
            tsv.attachHover(
                chip, () => chip,
                () => tsv.lookLines(lookScene, 'item', item) as HoverCard);
        };
        const carried = you.carrying || [];
        for (const item of carried) {
            const label = String(item.display_name || item.name || '');
            const chip = el('button', 'tys-inv', label);
            const dur = durabilityLabel(item);
            if (dur) {
                const tag = el('span', 'tys-dur', ' - ' + dur);
                chip.appendChild(tag);
            }
            attachLookHover(chip, item);
            chip.addEventListener('click', (e) =>
                handlers.menu(e.clientX, e.clientY, label,
                              invButtons('carried', [item], handlers)));
            row2.appendChild(chip);
        }
        if (!carried.length) row2.appendChild(el('span', 'tys-label', '-'));
        host.appendChild(row2);

        // row 3 - wearing (clean stacked subsection; omit legacy known toggle when Memories dock tab is present)
        const row3 = el('div', 'htc-you-row htc-you-section');
        const wearHead = el('div', 'tys-sec-head');
        wearHead.appendChild(el('span', 'tys-label', `Wearing (${(you.wearing || []).length})`));
        if (!handlers.hideInlineKnown) {
            const knownBtn = el('button', 'tys-known-toggle', '▸ what you know');
            let knownOpen = false;
            let knownBox: HTMLElement | null = null;
            knownBtn.addEventListener('click', () => {
                knownOpen = !knownOpen;
                knownBtn.textContent = knownOpen ? '▾ what you know' : '▸ what you know';
                if (knownOpen) {
                    knownBox = el('div', 'tys-known');
                    const memories = you.recent_memories || [];
                    if (!memories.length && !you.known_abilities?.length) knownBox.appendChild(el('div', null, 'nothing worth noting yet.'));
                    for (const memory of memories) knownBox.appendChild(el('div', null, memory));
                    const abilities = you.known_abilities || [];
                    if (abilities.length) {
                        const sep = el('div', null, '- abilities -');
                        sep.style.marginTop = '6px';
                        sep.style.fontWeight = 'bold';
                        knownBox.appendChild(sep);
                        for (const ab of abilities) knownBox.appendChild(el('div', null, ab));
                    }
                    host.appendChild(knownBox);
                } else if (knownBox) {
                    knownBox.remove();
                    knownBox = null;
                }
            });
            wearHead.appendChild(knownBtn);
        }
        row3.appendChild(wearHead);
        const worn = you.wearing || [];
        for (const item of worn) {
            const label = String(item.display_name || item.name || '');
            const chip = el('button', 'tys-inv', label);
            const dur = durabilityLabel(item);
            if (dur) {
                const tag = el('span', 'tys-dur', ' - ' + dur);
                chip.appendChild(tag);
            }
            attachLookHover(chip, item);
            chip.addEventListener('click', (e) =>
                handlers.menu(e.clientX, e.clientY, label,
                              invButtons('worn', [item], handlers)));
            row3.appendChild(chip);
        }
        if (!worn.length) row3.appendChild(el('span', 'tys-label', '-'));
        host.appendChild(row3);
    }

    return { render, renderKnown, durabilityLabel };
})();
(window as unknown as { TurnYouStrip: typeof TurnYouStrip }).TurnYouStrip = TurnYouStrip;

/**
 * Type declarations live BELOW the first value statement on purpose: TypeScript
 * drops a file's leading JSDoc when the first statement is type-only, and
 * `tools/js_module_index.py` reads `@module` out of the emitted .js.
 *
 * The three accessors are the same story: `VitalColor`, `VitalThresholds` and
 * `TurnSceneView` are real runtime globals but are not declared in
 * types/globals.d.ts, which is a shared hub under concurrent edit, so they are
 * read through local casts rather than added there.
 */
function _vitalColor(): VitalColorApi {
    return (window as unknown as { VitalColor: VitalColorApi }).VitalColor;
}

function _vitalThresholds(): VitalThresholdsApi | undefined {
    return (window as unknown as { VitalThresholds?: VitalThresholdsApi }).VitalThresholds;
}

function _turnSceneView(): TurnSceneViewApi | undefined {
    return (window as unknown as { TurnSceneView?: TurnSceneViewApi }).TurnSceneView;
}

/** A carried or worn item chip. */
interface CarryItem {
    name: string;
    actions?: string[];
    slot?: string;
    uses?: number;
    max_uses?: number;
    [key: string]: unknown;
}

/** The `scene.you` payload from GET /api/scene/<char>. */
interface SceneYou {
    name?: string;
    vitals?: Record<string, unknown>;
    conditions?: unknown[];
    activity?: {
        type?: string;
        duration_ticks?: number;
        elapsed_ticks?: number;
        duration_minutes?: number;
        elapsed_minutes?: number;
        recipe_id?: string;
    };
    carry_load?: { ratio?: number } | null;
    carrying?: CarryItem[];
    wearing?: CarryItem[];
    recent_memories?: string[];
    known_abilities?: string[];
}

/** One entry of a TurnSceneView context menu. */
interface TurnYouStripMenuButton {
    label: string;
    danger?: boolean;
    run?: () => { action: string; item: string; target: string };
    sub?: { title: string; buttons: TurnYouStripMenuButton[] };
}

/** What human-turn-composer.js passes to render(). */
interface StripHandlers {
    onDraft(parts: { action: string; item: string; target: string }): void;
    menu(x: number, y: number, title: string, buttons: TurnYouStripMenuButton[]): void;
    scene?: { people?: unknown[]; ways?: unknown[]; items?: unknown[] } | null;
    hideInlineKnown?: boolean;
}

/** The hover-card body attachHover renders. */
interface HoverCard {
    title: string;
    body: string;
    foot: string;
}

interface VitalColorApi {
    percent(vitals: Record<string, unknown>, key: string): number;
    suffix(key: string): string;
    bar(vitals: Record<string, unknown>, key: string): string;
}

interface VitalThresholdsApi {
    explain?(key: string): string;
}

interface TurnSceneViewApi {
    attachHover(
        target: HTMLElement,
        resolveTarget: () => HTMLElement,
        card: () => HoverCard,
    ): void;
    lookLines(scene: unknown, kind: string, item: unknown): unknown;
}
