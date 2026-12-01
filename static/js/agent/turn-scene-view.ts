/**
 * turn-scene-view.js  -  scene-first view for the human turn panel
 * (task-333 Phase 1)
 *
 * Fetches GET /api/scene/<char> and renders clickable chips for the area,
 * people, things and ways out. Hover = free look (a preview card  -  no turn
 * cost); click = a context menu whose entries FILL THE DRAFT via onDraft()
 *  -  nothing is ever submitted from here (compose-then-commit).
 *
 * Way menus follow the v2.7 mockup rules: labels stay clean, and hidden
 * aspects (locked / needs force) appear only through the backend's per-player
 * discovered flags (set by examining the way or failing to go through it).
 * Darkness: when scene.area.dark is true the chips degrade client-side.
 *
 * Load AFTER api.js, BEFORE human-turn-composer.js.
 *
 * @module agent/turn-scene-view  -  scene-first chips for the turn panel
 * @contributes TurnSceneView: GET /api/scene/<char> → clickable area/people/things/ways chips + draft-filling menus
 * @powers The human turn  -  seeing and choosing what's around you without spending the turn (hover = free look)
 * @relates feeds human-turn-composer via onDraft; shares the context-menu helper with turn-you-strip
 * @docs docs/virtualWorld/Gameplay/Turn Queue & Human Turns.md
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.

interface TurnSceneViewWindowSurface { TurnSceneView: unknown }
(window as unknown as TurnSceneViewWindowSurface).TurnSceneView = (() => {
    'use strict';

    const STYLE_ID = 'tsv-styles';

    /**
     * character-art.js is a classic-script global absent from the declared
     * Window surface. Read it lazily, never cached at load, because it may
     * not have run yet when this script first executes.
     */
    function characterArt(): TurnSceneViewArtApi | undefined {
        return (window as unknown as { CharacterArt?: TurnSceneViewArtApi }).CharacterArt;
    }

    function ensureStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #htc-scene { padding:0; border-bottom:0; }
            .tsv-room-banner { background:#181c24; border:1px solid #2b3240; border-radius:10px; padding:10px 14px; margin-bottom:10px; }
            .tsv-room-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px; }
            .tsv-room-name { font-size:14px; font-weight:700; letter-spacing:0.4px; color:#f0e6d2; background:none; border:1px solid transparent; border-radius:8px; padding:2px 8px 2px 4px; cursor:pointer; display:inline-flex; align-items:center; gap:6px; }
            .tsv-room-name:hover { border-color:#4f9cf9; background:#1d2733; }
            #htc-scene .tsv-desc { color:#9aa3b2; font-style:italic; line-height:1.48; margin:3px 0 0; font-size:12.5px; }
            .tsv-deck { display:grid; grid-template-columns:minmax(220px, 1.05fr) minmax(240px, 1.15fr); gap:10px; align-items:start; }
            @media (max-width: 980px) { .tsv-deck { grid-template-columns:1fr; } }
            .tsv-card { background:#181c24; border:1px solid #2a3140; border-radius:10px; padding:9px 11px; }
            .tsv-zone { margin-bottom:8px; }
            .tsv-zone:last-child { margin-bottom:0; }
            .tsv-zlabel { font-size:10px; text-transform:uppercase; letter-spacing:1.1px; color:#748091; margin-bottom:6px; display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight:600; }
            .tsv-tabbar { display:inline-flex; gap:4px; }
            .tsv-tabbtn { background:#13171f; border:1px solid #2a3140; color:#8b95a1; border-radius:6px; padding:2px 8px; font-size:10.5px; cursor:pointer; text-transform:none; letter-spacing:0; font-weight:500; }
            .tsv-tabbtn.on { background:#232c3d; color:#e6edf3; border-color:#4f9cf9; }
            .tsv-chips { display:flex; flex-wrap:wrap; gap:6px; }
            .tsv-people-grid { display:flex; flex-wrap:wrap; gap:7px; }
            .tsv-person-wrap { display:inline-flex; align-items:center; gap:4px; background:#202430; border:1px solid #3c2c52; border-radius:10px; padding:3px 6px 3px 4px; transition:border-color .15s, background .15s; }
            .tsv-person-wrap:hover { border-color:#a86ee0; background:#261d36; }
            .tsv-person-quick { background:#171a24; border:1px solid #3a2d4e; color:#caa6f7; border-radius:6px; padding:2px 7px; font-size:10.5px; cursor:pointer; }
            .tsv-person-quick:hover { background:#352452; color:#fff; border-color:#b48ce0; }
            .tsv-chip { display:inline-flex; align-items:center; gap:5px; padding:4px 10px;
                        background:#232834; border:1px solid #333a45; border-radius:999px;
                        color:#dfe3ea; font-size:12px; cursor:pointer; transition:all .15s; position:relative; }
            .tsv-chip:hover { border-color:#4f9cf9; background:#1d2733; transform:translateY(-1px); }
            .tsv-chip.tsv-exit { color:#a8e4d8; border-color:#2a4a44; border-radius:8px; padding:5px 9px; background:#172526; }
            .tsv-chip.tsv-exit:hover { border-color:#3fae94; background:#1b3332; }
            .tsv-chip.tsv-person { color:#eec9ff; border:0; background:transparent; padding:2px 6px 2px 2px; border-radius:8px; }
            .tsv-chip.tsv-person:hover { background:transparent; transform:none; }
            .tsv-exit-dest { font-size:11px; color:#8ba6a1; }
            .tsv-exit-badge { font-size:9.5px; text-transform:uppercase; letter-spacing:.5px; padding:1px 5px; border-radius:4px; border:1px solid #2d4d47; color:#57c98f; background:#11201f; }
            .tsv-exit-badge.shut { color:#e3b341; border-color:#4d3e1e; background:#221b10; }
            .tsv-exit-badge.locked { color:#ff8a8a; border-color:#5c2226; background:#241215; }
            /* Current-emotion profile thumbnail; click opens the big portrait. */
            .tsv-avatar { width:34px; height:34px; border-radius:50%; object-fit:cover;
                          border:1.5px solid #573d78; cursor:zoom-in; flex:none; }
            .tsv-chip .tsv-em { font-size:11px; color:#78828e; font-style:italic; }
            .tsv-chip.tsv-shut::before { content:'●'; color:#c96a46; font-size:7px; margin-right:-1px; }
            .tsv-hint { font-size:10.5px; color:#636f7d; margin-top:6px; }
            .tsv-light { display:inline-block; padding:2px 8px; font-size:11px;
                         border:1px solid #333a45; border-radius:999px; color:#9aa3b2; background:#141820; }
            .tsv-light-pitch_black { color:#8fa6c8; border-color:#2c3648; }
            .tsv-light-dim { color:#e3c88d; border-color:#4a3f28; }
            .tsv-light-bright, .tsv-light-blinding { color:#f0e0a0; border-color:#5c5128; }

            /* darkness degradation */
            #htc-scene.tsv-dark .tsv-chips { opacity:.45; }
            #htc-scene.tsv-dark .tsv-desc { color:#5b6570; }

            /* free-look hover card */
            .tsv-hovercard { position:fixed; z-index:13100; width:290px; background:#1a1f27;
                             border:1px solid #3a4350; border-radius:10px; padding:9px 11px;
                             box-shadow:0 14px 34px rgba(0,0,0,.75); pointer-events:none; }
            .tsv-hovercard .tsv-ht { font-size:12px; color:#e8edf2; font-weight:600; }
            .tsv-hovercard .tsv-hb { font-size:12px; color:#98a3ae; line-height:1.5; padding-top:4px; white-space:pre-wrap; }
            .tsv-hovercard .tsv-hf { font-size:10px; color:#57c98f; padding-top:5px; letter-spacing:.5px; }

            /* context menu */
            .tsv-scrim { position:fixed; inset:0; z-index:13190; }
            .tsv-ctx { position:fixed; z-index:13200; background:#1a1f27; border:1px solid #333b47;
                       border-radius:10px; padding:4px; min-width:200px; max-height:60vh; overflow-y:auto;
                       box-shadow:0 12px 30px rgba(0,0,0,.7); }
            .tsv-ctx-title { font-size:10.5px; color:#6b7686; padding:5px 9px 3px; text-transform:uppercase; letter-spacing:1px; }
            .tsv-ctx button { display:block; width:100%; text-align:left; background:none; border:0;
                              color:#d5dde5; padding:6px 9px; border-radius:6px; font-size:12.5px; cursor:pointer; }
            .tsv-ctx button:hover:not(:disabled) { background:rgba(79,156,249,.22); }
            .tsv-ctx button:disabled { color:#55606c; cursor:not-allowed; }
            .tsv-ctx button .why { float:right; font-size:10.5px; color:#55606c; max-width:120px; padding-left:8px; }
            .tsv-ctx button.tsv-danger { color:#ff9d9d; }
            .tsv-ctx button.tsv-danger:hover:not(:disabled) { background:rgba(201,58,58,.25); }
            .tsv-ctx button.tsv-back { color:#8b95a1; font-size:11.5px; border-bottom:1px solid #232932; border-radius:0; }
        `;
        document.head.appendChild(style);
    }

    function el(tagName: string, className?: string, text?: string): HTMLElement {
        const node = document.createElement(tagName);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    /** Draft payload → composer fields. parts: {action,item,target} */
    function draftParts(parts: Partial<DraftParts>): DraftParts {
        return {
            action: parts.action || '',
            item: parts.item || '',
            target: parts.target || '',
        };
    }

    /**
     * Legacy data stores the literal "none" for walk-through ways (the
     * engine's movement.py special-cases it). Return '' for none-like
     * values so the panel never gates Go/Open on them.
     */
    function requiresGate(way: WayLike): string {
        const req = String(way.requires || '').trim().toLowerCase();
        return (req && !['none', 'nothing', 'no'].includes(req)) ? way.requires as string : '';
    }

    /** Light band, mirroring engine/lighting.py Lighting.light_to_level. */
    const LIGHT_LABEL: Record<string, string> = {
        pitch_black: 'pitch dark',
        dim: 'dim',
        normal: 'normal',
        bright: 'bright',
        blinding: 'blinding',
    };

    function lightBand(pct: number): string {
        if (pct <= 20) return 'pitch_black';
        if (pct <= 40) return 'dim';
        if (pct <= 70) return 'normal';
        if (pct <= 90) return 'bright';
        return 'blinding';
    }

    // ── menu builders ────────────────────────────────────────────────

    function buildItemMenu(entry: SceneItem, dark = false, slotsOverride?: Record<string, number> | null, scene?: Scene): MenuButton[] {
        const s = slotsOverride !== undefined ? slotsOverride : slotsOf();
        // Backend contract: TriggerSystem._get_available_actions entries
        // ({action,label,enabled,reason}) already encode state gates.
        const actions = Array.isArray(entry.available_actions) ? entry.available_actions : [];
        const menus: MenuButton[] = [];
        // In the dark the chip reads "something", so the menu must not hand
        // over the real name in its header  -  that made the masking theatre.
        // The draft still carries the real name so the actionWord resolves.
        if (dark) {
            menus.push(applyBudgetGate({
                label: 'Feel around the shape',
                run: () => draftParts({ action: 'examine', item: entry.name }),
            }, 'examine', s));
        } else {
            menus.push(applyBudgetGate({
                label: `Examine ${entry.name}`,
                run: () => draftParts({ action: 'examine', item: entry.name }),
            }, 'examine', s));
        }
        for (const a of actions) {
            if (a.action === 'examine') continue;
            if (a.action === 'throw') {
                const ways = scene && Array.isArray(scene.ways) ? scene.ways : [];
                if (ways.length) {
                    menus.push(applyBudgetGate({
                        label: a.label || 'Throw toward...',
                        enabled: a.enabled !== false,
                        reason: a.reason || '',
                        sub: {
                            title: `Throw ${entry.name} where?`,
                            buttons: ways.slice(0, 20).map((w) => {
                                const wayTarget = w.direction || w.name;
                                const prep = w.requires && ['climb', 'jump'].includes(w.requires) ? 'over' : 'to';
                                return applyBudgetGate({
                                    label: `${w.name}${w.direction && w.direction !== w.name ? ` (${w.direction})` : ''}`,
                                    run: () => draftParts({ action: `throw ${entry.name} ${prep}`, target: wayTarget }),
                                }, 'throw', s);
                            }),
                        },
                    }, 'throw', s));
                    continue;
                }
            }
            menus.push(applyBudgetGate({
                label: a.label || a.action,
                enabled: a.enabled !== false,
                reason: a.reason || '',
                run: () => draftParts({ action: a.action === 'toggle' ? 'toggle' : a.action, item: entry.name }),
                danger: a.action === 'drop',
            }, a.action === 'toggle' ? 'toggle' : a.action, s));
        }
        return menus;
    }

    /**
     * True while the controlled character has a dash burst armed (task-784): the
     * dash's first hop landed and the finish is the only valid next action. Read
     * off the live state; the server is the enforcer, this only shapes the menu.
     */
    function burstPending(): boolean {
        const ws = (window as unknown as {
            worldState?: {
                data?: { active_player?: string; players?: Record<string, { burst_pending?: number }> };
                runtimeData?: { active_player?: string; players?: Record<string, { burst_pending?: number }> };
                runtimePlayer?: (name: string) => { burst_pending?: number } | null;
            };
        }).worldState;
        const d = ws && (ws.runtimeData || ws.data);
        if (!d || !d.players || !d.active_player) return false;
        const p = ws?.runtimePlayer?.(d.active_player) || d.players[d.active_player];
        return !!p && Number(p.burst_pending || 0) > 0;
    }

    /** The controlled character's remaining action slots, or null if unpublished. */
    function slotsOf(): Record<string, number> | null {
        const ws = (window as unknown as {
            worldState?: {
                data?: { active_player?: string; players?: Record<string, { action_points?: Record<string, number> }> };
                runtimeData?: { active_player?: string; players?: Record<string, { action_points?: Record<string, number> }> };
                runtimePlayer?: (name: string) => { action_points?: Record<string, number> } | null;
            };
        }).worldState;
        const d = ws && (ws.runtimeData || ws.data);
        const p = d && d.players && d.active_player
            ? (ws?.runtimePlayer?.(d.active_player) || d.players[d.active_player]) : undefined;
        const s = p ? p.action_points : null;
        if (!s || typeof s !== 'object' || !Object.keys(s).length) return null;
        return s;
    }

    /**
     * Check if an action's tier can be paid by the remaining turn slots (bug-562).
     * An unpublished budget (null or empty slots) disables nothing (bug-544).
     */
    function gateByBudget(actionWord: string, slots: Record<string, number> | null | undefined): { enabled: boolean; reason?: string } {
        if (!slots || !Object.keys(slots).length) return { enabled: true };
        const at = (window as unknown as {
            ActionTiers?: {
                tierOf?: (actionWord: string, props?: Record<string, unknown> | null) => string;
                canPay?: (slots: Record<string, number>, tier: string) => boolean;
            };
        }).ActionTiers;
        if (!at || typeof at.tierOf !== 'function' || typeof at.canPay !== 'function') return { enabled: true };
        const tier = at.tierOf(actionWord);
        if (tier === 'free') return { enabled: true };
        if (!at.canPay(slots, tier)) {
            return { enabled: false, reason: `no ${tier} action left` };
        }
        return { enabled: true };
    }

    function applyBudgetGate(button: MenuButton, actionWord: string, slots: Record<string, number> | null | undefined): MenuButton {
        if (button.enabled === false) return button;
        const gate = gateByBudget(actionWord, slots);
        if (!gate.enabled) {
            button.enabled = false;
            button.reason = gate.reason;
        }
        return button;
    }

    /**
     * A dash needs both its major (the hop) and a minor (the finish). With no
     * published budget, never hide (older saves) - the server is the enforcer.
     */
    function canInitiateDash(slots?: Record<string, number> | null): boolean {
        const s = slots !== undefined ? slots : slotsOf();
        if (!s || !Object.keys(s).length) return true;
        return (s.major || 0) > 0 && (s.minor || 0) > 0;
    }

    function buildWayMenu(way: SceneWay, conditions: string[], atWayId?: string | null, dark = false, slotsOverride?: Record<string, number> | null): MenuButton[] {
        const s = slotsOverride !== undefined ? slotsOverride : slotsOf();
        const grappled = (conditions || []).some((c: string) => String(c).toLowerCase().includes('grappl'));
        const requires = requiresGate(way);
        const closed = way.state !== 'open';
        const dirText = dark ? 'the way' : (way.direction || '');
        const shownName = dark ? 'the way' : way.name;
        const destText = (!dark && way.to) ? `${dirText} → ${way.to}` : dirText;
        // task-784: while a dash burst is armed the finish hop is the ONLY valid
        // action, so the menu offers exactly that (or an abort) and nothing else.
        if (burstPending()) {
            const finish: MenuButton[] = [];
            if (!requires && !grappled && !['locked', 'blocked'].includes(way.state)) {
                finish.push(applyBudgetGate({ label: `Finish dash ${destText}`, run: () => draftParts({ action: 'go', item: way.direction || way.name }) }, 'go', s));
            } else {
                finish.push({ label: `Finish dash ${destText}`, enabled: false, reason: requires ? `requires ${requires}` : (grappled ? 'something holds you back' : way.state) });
            }
            finish.push(applyBudgetGate({ label: 'Stop here (wait)', run: () => draftParts({ action: 'wait' }) }, 'wait', s));
            return finish;
        }
        const menus: MenuButton[] = [applyBudgetGate({
            label: dark ? 'Feel along the opening' : `Examine ${way.name}`,
            run: () => draftParts({ action: 'examine', item: way.name }),
        }, 'examine', s)];
        const targetWayId = way.way_id || way.id;
        if (atWayId !== targetWayId) {
            menus.push(applyBudgetGate({ label: `Approach ${dirText || shownName}`, run: () => draftParts({ action: 'approach', item: dirText || way.name }) }, 'approach', s));
        }
        if (requires) {
            menus.push({ label: `Go ${destText}`, enabled: false, reason: `requires ${requires}` });
        } else if (grappled) {
            menus.push({ label: `Go ${destText}`, enabled: false, reason: 'something holds you back' });
        } else if (way.state === 'locked') {
            // state only reported locked once discovered (backend flag)
            menus.push({ label: `Go ${dirText}`, enabled: false, reason: 'locked' });
        } else if (way.state === 'blocked') {
            menus.push({ label: `Go ${dirText}`, enabled: false, reason: 'blocked' });
        } else {
            menus.push(applyBudgetGate({ label: `Go ${destText}`, run: () => draftParts({ action: 'go', item: way.direction || way.name }) }, 'go', s));
        }
        // task-784: a dash is the burst's first hop  -  offered exactly when Go is,
        // and disabled when the minor to finish with is not there (the server
        // refuses a dash without it, so the menu never offers one that cannot end).
        if (!requires && !grappled && !['locked', 'blocked'].includes(way.state)) {
            if (canInitiateDash(s)) {
                menus.push({ label: `Dash ${destText}`, run: () => draftParts({ action: 'dash', item: way.direction || way.name }) });
            } else {
                menus.push({ label: `Dash ${destText}`, enabled: false, reason: 'needs a major and a minor action' });
            }
        }
        if (!requires && closed && !['locked', 'blocked'].includes(way.state)) {
            menus.push(applyBudgetGate({ label: `Open ${shownName}`, run: () => draftParts({ action: 'open', item: way.name }) }, 'open', s));
        }
        // An open passage (a compiled outdoor way, an authored `prevent_close`) has
        // no door to swing: movement._open_passage_block refuses `close`, so
        // offering Close is a actionWord that can only fail.
        if (!closed && !requires && !way.prevent_close) {
            menus.push(applyBudgetGate({ label: `Close ${shownName}`, run: () => draftParts({ action: 'close', item: way.name }) }, 'close', s));
        }
        return menus;
    }

    // task-610: the backend dispatches ~23 character-to-character actionNames but
    // the person menu exposed only Talk / Examine / Attack. This mirrors the
    // full person-directed set. The menu is an affordance only  -  every entry
    // drafts text the server validates, exactly like the way menu. Entries
    // whose argument the menu cannot know (a steal target's inventory, a
    // name alias) are deliberately not offered; see task-610 notes.
    function buildPersonMenu(person: ScenePerson, scene: Scene, slotsOverride?: Record<string, number> | null): MenuButton[] {
        const s = slotsOverride !== undefined ? slotsOverride : slotsOf();
        const you = ((scene && scene.you) || {}) as Partial<TurnSceneViewSceneYou>;
        const conditions = (you.conditions || []).map((c: unknown) => String(c).toLowerCase());
        const grappled = conditions.some((c) => c.includes('grappl'));
        const carrying = you.carrying || [];
        const holding = you.holding || [];
        const abilities = you.known_abilities || [];
        // Prefer the world's own toggle (the engine gate); the client config
        // mirrors it and is used only as a fallback before state loads.
        const mature = !!(
            (window.worldState && (worldState.runtimeData || worldState.data)
                && (worldState.runtimeData || worldState.data).mature_content)
            || ((window as unknown as { config?: { matureContent?: boolean } }).config?.matureContent)
        );
        const who = person.display_name;

        // Speaking to someone is two different things, so the menu offers both:
        //   · Whisper to them  -  directed. Only they hear it, plus anyone standing
        //     close enough to be "at" you who is a friend or better (the engine's
        //     whisper audience, engine/speech.py). Use it for a secret.
        //   · Say it aloud  -  undirected. Everyone in the area hears it, exactly
        //     as if you had simply spoken. This is the "the whole room can hear"
        //     option, and it is NOT addressed to this person in any way.
        const menus: MenuButton[] = [
            applyBudgetGate({ label: `Whisper to ${who}`, talk: true, volume: 'whisper', target: who }, 'whisper', s),
            applyBudgetGate({ label: `Say aloud (everyone hears)`, talk: true, volume: 'say' }, 'say', s),
        ];
        // Examine resolves real names, aliases, AND descriptive labels
        // (matching.py _match_character_name tiers)  -  the masked stranger
        // label drafts fine and resolves server-side.
        menus.push(applyBudgetGate({
            label: `Examine ${who}`,
            run: () => {
                // "Big overlay on examine": examining a character shows their
                // live art (current full body, else the profile enlarged) even
                // when the draft can't be submitted (react phase).
                const artView = characterArt();
                if (artView) artView.open({ name: person.display_name, nodeId: person.id });
                return draftParts({ action: 'examine', target: person.display_name });
            },
        }, 'examine', s));
        menus.push(applyBudgetGate({ label: `Approach ${who}`, run: () => draftParts({ action: 'approach', target: who }) }, 'approach', s));
        menus.push(applyBudgetGate({ label: `Attack ${who}`, danger: true, run: () => draftParts({ action: 'attack', target: who }) }, 'attack', s));
        menus.push(applyBudgetGate({ label: `Grab ${who} (grapple)`, run: () => draftParts({ action: 'grab', target: who }) }, 'grab', s));
        menus.push(applyBudgetGate({ label: `Lead ${who}`, run: () => draftParts({ action: 'lead', target: who }) }, 'lead', s));
        // Wake is only legal against someone with an activity  -  the engine
        // raises "isn't sleeping or busy" otherwise (Activities.wake). Offering
        // it on a standing, idle person is a actionWord that can only fail.
        if (person.activity) {
            menus.push(applyBudgetGate({ label: `Wake ${who}`, run: () => draftParts({ action: 'wake', target: who }) }, 'wake', s));
        }
        if (grappled) menus.push(applyBudgetGate({ label: 'Escape the grapple', run: () => draftParts({ action: 'escape' }) }, 'escape', s));
        // Release only means something for someone you actually hold, which
        // is what `you.holding` (the authoritative `grappled` edge) reports.
        if (holding.includes(person.name || who) || holding.includes(who)) {
            menus.push(applyBudgetGate({ label: `Release ${who}`, run: () => draftParts({ action: 'release', target: who }) }, 'release', s));
        }

        // Give: choose from what you are actually carrying. applyDraft joins
        // action/item/target with spaces, so the connector lives in the action
        // phrase ("give Dagger to" + "Tester"), not a separate field.
        if (carrying.length) {
            menus.push(applyBudgetGate({
                label: `Give… (${carrying.length})`,
                sub: {
                    title: `Give what to ${who}?`,
                    buttons: carrying.slice(0, 20).map((item) => applyBudgetGate({
                        label: item.name,
                        run: () => draftParts({ action: `give ${item.name} to`, target: who }),
                    }, 'give', s)),
                },
            }, 'give', s));
        }
        // Teach: choose from the abilities you know.
        if (abilities.length) {
            menus.push(applyBudgetGate({
                label: `Teach… (${abilities.length})`,
                sub: {
                    title: `Teach what to ${who}?`,
                    buttons: abilities.slice(0, 20).map((ability) => applyBudgetGate({
                        label: ability,
                        run: () => draftParts({ action: `teach skill:${ability} to`, target: who }),
                    }, 'teach', s)),
                },
            }, 'teach', s));
        }
        // Intimacy actionNames are only valid in mature worlds (task-211); offer the
        // submenu behind the same toggle the engine gates on.
        if (mature) {
            menus.push(applyBudgetGate({
                label: 'Intimacy…',
                sub: {
                    title: `Intimacy with ${who}`,
                    buttons: ['kiss', 'caress', 'lick', 'suck', 'bite', 'pinch', 'blow', 'tickle'].map((actionWord) => applyBudgetGate({
                        label: actionWord[0].toUpperCase() + actionWord.slice(1),
                        run: () => draftParts({ action: actionWord, target: who }),
                    }, actionWord, s)),
                },
            }, 'kiss', s));
        }
        return menus;
    }

    // ── hover look cards (free look) ─────────────────────────────────

    function lookLines(scene: Scene, kind: string, obj: LookTarget): LookCard {
        if (scene.area.dark && kind !== 'area') {
            return { title: '…something', body: 'too dark to make out much.', foot: 'free look · no turn cost' };
        }
        if (kind === 'area') {
            return {
                title: (obj.display_name || obj.name) as string,
                body: (obj.desc as string) + (obj.dark ? '\n\nthe light here is poor.' : ''),
                foot: 'free look · no turn cost',
            };
        }
        if (kind === 'exit') {
            const bits = [`${obj.direction}${obj.to ? ' → ' + obj.to : ''}`];
            if (obj.state === 'locked') bits.push('locked');
            else if (obj.state === 'blocked') bits.push('blocked');
            else if (obj.state !== 'open') bits.push('closed');
            let body = [obj.desc, bits.join(' · ')].filter(Boolean).join('\n');
            if (obj.visible_in_direction) body += `\n\nthrough it you can see: ${obj.visible_in_direction}`;
            else if (obj.see_through && obj.to) body += `\n\nthrough it: the ${obj.to}, faintly.`;
            if (obj.needs_force_known) body += '\n\nclearly stuck  -  opening it will take muscle.';
            if (obj.known_locked) body += '\n\nlocked.';
            const reqText = requiresGate(obj);
            if (reqText) body += `\n\ngetting through needs ${reqText}.`;
            if (obj.auto_close) body += '\n\nit swings shut behind people.';
            return { title: obj.name as string, body, foot: 'free look · no turn cost' };
        }
        if (kind === 'person') {
            let body = obj.desc as string;
            const aliases = Array.isArray(obj.aliases) && (obj.aliases as string[]).length
                ? (obj.aliases as string[]).join(', ')
                : '';
            if (aliases) body = `Also known as: ${aliases}\n\n` + body;
            if ((obj.tags as string[]).length) body += `\n\n(${(obj.tags as string[]).join(', ')})`;
            let foot = 'free look · no turn cost';
            if (!obj.name) {
                foot = obj.met
                    ? 'recognized - but you don\'t know their name yet'
                    : 'a stranger - you don\'t know their name yet';
            }
            return { title: obj.display_name as string, body, foot };
        }
        // scene item (or carried/worn item from the You strip  -  desc + slot)
        const stateBit = ['open'].includes(obj.state as string) ? ' · open' : '';
        const slotBit = obj.slot ? ` · ${obj.slot} slot` : '';
        return {
            title: `${obj.name}${stateBit}${slotBit}`,
            body: obj.desc as string,
            foot: 'free look · no turn cost',
        };
    }

    // ── render ───────────────────────────────────────────────────────

    function attachHover(host: HTMLElement, getPos: (e: MouseEvent) => HTMLElement,
                         getContent: () => LookCard | null): () => void {
        const card = el('div', 'tsv-hovercard');
        card.style.display = 'none';
        document.body.appendChild(card);
        const show = (e: MouseEvent) => {
            const content = getContent();
            if (!content) return;
            card.textContent = '';
            card.appendChild(el('div', 'tsv-ht', content.title));
            card.appendChild(el('div', 'tsv-hb', content.body));
            card.appendChild(el('div', 'tsv-hf', content.foot));
            const r = getPos(e).getBoundingClientRect();
            card.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 306)) + 'px';
            card.style.top = Math.min(r.bottom + 6, window.innerHeight - 160) + 'px';
            card.style.display = 'block';
        };
        const hide = () => { card.style.display = 'none'; };
        host.addEventListener('mouseenter', show);
        host.addEventListener('mouseleave', hide);
        host.addEventListener('click', hide);
        return hide;
    }

    function openMenu(x: number, y: number, title: string, buttons: MenuButton[],
                     onDraft?: (parts: DraftParts) => void,
                     onTalkFocus?: ((arg?: TalkFocus) => void) | null): void {
        closeMenu();
        const scrim = el('div', 'tsv-scrim');
        scrim.addEventListener('click', closeMenu);
        const box = el('div', 'tsv-ctx');
        box.appendChild(el('div', 'tsv-ctx-title', title));
        for (const b of buttons) {
            const btn = el('button') as HTMLButtonElement;
            if (b.danger) btn.classList.add('tsv-danger');
            if (b.talkFocus) btn.classList.add('tsv-back');
            btn.appendChild(document.createTextNode(b.label));
            if (b.reason) btn.appendChild(el('span', 'why', ' -  ' + b.reason));
            btn.disabled = b.enabled === false;
            btn.addEventListener('click', (e: MouseEvent) => {
                e.stopPropagation();
                closeMenu();
                if (b.enabled === false) return;
                // task-610: "talk" entries set the composer's speech volume
                // (and a directed-whisper target) instead of drafting a command.
                if (b.talk) { if (onTalkFocus) onTalkFocus({ volume: b.volume, target: b.target }); return; }
                // Nested menu (give/teach/intimacy): reopen at the same spot,
                // with a Back entry that rebuilds the parent list.
                if (b.sub) {
                    openMenu(x, y, b.sub.title,
                        ([{ label: '‹ back', sub: { title, buttons } }] as MenuButton[]).concat(b.sub.buttons),
                        onDraft, onTalkFocus);
                    return;
                }
                if (b.talkFocus) { if (onTalkFocus) onTalkFocus(); return; }
                if (typeof b.run === 'function' && onDraft) onDraft(b.run());
            });
            box.appendChild(btn);
        }
        box.style.left = Math.max(8, Math.min(x, window.innerWidth - 240)) + 'px';
        box.style.top = Math.min(y, window.innerHeight - 260) + 'px';
        document.body.appendChild(scrim);
        document.body.appendChild(box);
        _menuCleanup = () => { scrim.remove(); box.remove(); };
    }

    let _menuCleanup: (() => void) | null = null;
    function closeMenu(): void {
        if (_menuCleanup) { _menuCleanup(); _menuCleanup = null; }
    }

    // Scene cache to avoid redundant fetches. Keyed by character name.
    // Invalidated when tick changes or area changes.
    const _sceneCache: Record<string, { scene: Scene; tick: number; area: string }> = {};

    /**
     * Invalidate the scene cache for a character (call when forcing a refresh).
     */
    function invalidateCache(charName?: string): void {
        if (charName) {
            delete _sceneCache[charName];
        } else {
            // Clear all caches
            Object.keys(_sceneCache).forEach(k => delete _sceneCache[k]);
        }
    }

    /**
     * Fetch the raw scene payload (the composer also uses it for the
     * autocomplete datalist and meta line). Cached per character, invalidated
     * when the world tick or the character's area changes.
     */
    async function fetch(charName: string): Promise<Scene> {
        const focusedPlayer = (typeof worldState !== 'undefined' && worldState.runtimePlayer)
            ? worldState.runtimePlayer(charName) : null;
        const currentTick = (typeof worldState !== 'undefined' && worldState.runtimeData?.time_ticks)
            ?? (typeof worldState !== 'undefined' && worldState.tick) ?? 0;
        const currentArea = (focusedPlayer?.current_area
            || (typeof worldState !== 'undefined' && worldState.players?.[charName]?.current_area)) || '';
        const cached = _sceneCache[charName];

        if (cached && cached.tick === currentTick && cached.area === currentArea) {
            return cached.scene;
        }

        // NOTE: ApiClient is a top-level class (global binding, not a
        // window property)  -  reference it bare, like the rest of the app.
        const scene = await (ApiClient as unknown as { getScene(charName: string): Promise<Scene> }).getScene(charName);
        _sceneCache[charName] = { scene, tick: currentTick, area: currentArea };
        return scene;
    }

    /** Render a fetched scene payload into *host*. */
    function renderScene(host: HTMLElement, scene: Scene, handlers: SceneHandlers): void {
        ensureStyles();
        closeMenu();
        host.textContent = '';
        host.className = '';
        const dark = !!(scene.area && scene.area.dark);
        if (dark) host.classList.add('tsv-dark');

        const chipClick = (e: MouseEvent, title: string, buttons: MenuButton[]) =>
            openMenu(e.clientX, Math.min(e.clientY, window.innerHeight - 260),
                     title, buttons, handlers.onDraft, handlers.onTalkFocus);

        // area banner: room name + light badge + description
        const banner = el('div', 'tsv-room-banner');
        const areaRow = el('div', 'tsv-room-top');
        const areaBtn = el('button', 'tsv-room-name tsv-area',
                           '📍 ' + (scene.area.display_name || scene.area.name));
        areaBtn.addEventListener('click', (e) => chipClick(e, scene.area.name as string, [
            { label: 'Examine the room', run: () => draftParts({ action: 'examine', item: 'room' }) },
            { label: 'Look around', run: () => draftParts({ action: 'look' }) },
            { label: 'Search the room', run: () => draftParts({ action: 'search' }) },
            { label: 'Listen', run: () => draftParts({ action: 'listen' }) },
            { label: 'Speak…', talkFocus: true },
            { label: 'Say it to the room', talk: true, volume: 'say' },
            { label: 'Shout', talk: true, volume: 'shout' },
            { label: 'Scream', talk: true, volume: 'scream' },
        ]));
        attachHover(areaBtn, () => areaBtn,
                    () => lookLines(scene, 'area', Object.assign({}, scene.area, { dark })));
        areaRow.appendChild(areaBtn);
        const lightPct = scene.area.light_level;
        if (typeof lightPct === 'number') {
            areaRow.appendChild(el('span', 'tsv-light tsv-light-' + lightBand(lightPct),
                                   `${LIGHT_LABEL[lightBand(lightPct)]} · ${Math.round(lightPct)}%`));
        }
        banner.appendChild(areaRow);

        const desc = el('p', 'tsv-desc',
                        dark ? 'shapes in the gloom - details are lost.' : (scene.area.desc || ''));
        if (desc.textContent) banner.appendChild(desc);
        host.appendChild(banner);

        const humanizeLabel = (raw: string, areaName?: string): string => {
            let s = String(raw || '').trim();
            if (!s) return s;
            if (areaName) {
                const pref = areaName.toLowerCase().replace(/\s+/g, '_') + '-';
                if (s.toLowerCase().startsWith(pref)) s = s.slice(pref.length);
                const prefSpace = areaName.toLowerCase() + '-';
                if (s.toLowerCase().startsWith(prefSpace)) s = s.slice(prefSpace.length);
            }
            if (s.includes('_') || s.includes('-')) {
                s = s.replace(/[_-]+/g, ' ').replace(/\bback\b/i, '').replace(/\s+/g, ' ').trim();
            }
            return s;
        };

        const deck = el('div', 'tsv-deck');

        // Left card: People here (with portrait zoom + quick Whisper)
        const peopleCard = el('div', 'tsv-card');
        peopleCard.appendChild(el('div', 'tsv-zlabel', `People here (${scene.people.length})`));
        const peopleChips = el('div', 'tsv-people-grid');
        if (!scene.people.length) peopleChips.appendChild(el('span', 'tsv-hint', 'nobody else here.'));
        for (const p of scene.people) {
            const wrap = el('div', 'tsv-person-wrap');
            const chip = el('button', 'tsv-chip tsv-person', p.display_name);
            chip.addEventListener('click', (e) => chipClick(e, p.display_name, buildPersonMenu(p, scene)));
            attachHover(chip, () => chip, () => lookLines(scene, 'person', p));
            const art = characterArt()?.artForNodeId(p.id);
            if (art && art.profile) {
                const img = document.createElement('img');
                img.className = 'tsv-avatar';
                img.src = art.profile;
                img.alt = '';
                img.title = `Zoom ${p.display_name}'s portrait`;
                img.addEventListener('click', (e) => {
                    e.stopPropagation();
                    characterArt()?.open({ name: p.display_name, nodeId: p.id });
                });
                chip.insertBefore(img, chip.firstChild);
            }
            chip.title = '';
            wrap.appendChild(chip);

            const whisperBtn = el('button', 'tsv-person-quick', 'whisper');
            whisperBtn.title = `Whisper privately to ${p.display_name}`;
            whisperBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (handlers.onTalkFocus) handlers.onTalkFocus({ volume: 'whisper', target: p.display_name });
            });
            wrap.appendChild(whisperBtn);
            peopleChips.appendChild(wrap);
        }
        peopleCard.appendChild(peopleChips);
        deck.appendChild(peopleCard);

        // Right card: Ways out + Things (with compact All / Ways / Things switcher)
        const envCard = el('div', 'tsv-card');
        const envHeader = el('div', 'tsv-zlabel');
        envHeader.appendChild(el('span', undefined, 'Around you'));
        const tabBar = el('div', 'tsv-tabbar');
        const tabAll = el('button', 'tsv-tabbtn on', 'All');
        const tabWays = el('button', 'tsv-tabbtn', `Ways (${scene.ways.length})`);
        const tabThings = el('button', 'tsv-tabbtn', `Things (${scene.items.length})`);
        tabBar.appendChild(tabAll);
        tabBar.appendChild(tabWays);
        tabBar.appendChild(tabThings);
        envHeader.appendChild(tabBar);
        envCard.appendChild(envHeader);

        const waysZone = el('div', 'tsv-zone');
        waysZone.appendChild(el('div', 'tsv-zlabel', 'Ways out'));
        const wayChips = el('div', 'tsv-chips');
        if (!scene.ways.length) wayChips.appendChild(el('span', 'tsv-hint', 'no ways out.'));
        const minimapApi = () => (window as unknown as { TurnMinimap?: { highlightWay?(id: string | null): void } }).TurnMinimap;
        for (const way of scene.ways) {
            const shut = way.state !== 'open' && !way.see_through;
            const locked = way.state === 'locked' || way.state === 'blocked';
            const cleanName = dark ? 'a way' : humanizeLabel(way.name, scene.area.name);
            const chip = el('button', 'tsv-chip tsv-exit' + (shut ? ' tsv-shut' : ''));
            chip.appendChild(document.createTextNode(cleanName));
            if (!dark && way.to) {
                chip.appendChild(el('span', 'tsv-exit-dest', ` -> ${way.to}`));
            }
            const badgeText = locked
                ? (way.state === 'locked' ? '🔒 locked' : '⛔ blocked')
                : (requiresGate(way) ? `⛰ ${requiresGate(way)}` : (shut ? 'shut' : 'open'));
            const badgeCls = 'tsv-exit-badge' + (locked ? ' locked' : (shut ? ' shut' : ''));
            chip.appendChild(el('span', badgeCls, badgeText));
            chip.addEventListener('click', (e) =>
                chipClick(e, way.name, buildWayMenu(way, scene.you.conditions, scene.you.at_way_id, dark)));
            chip.addEventListener('mouseenter', () => minimapApi()?.highlightWay?.(way.way_id || way.id || null));
            chip.addEventListener('mouseleave', () => minimapApi()?.highlightWay?.(null));
            attachHover(chip, () => chip, () => lookLines(scene, 'exit', way));
            wayChips.appendChild(chip);
        }
        waysZone.appendChild(wayChips);
        envCard.appendChild(waysZone);

        const thingsZone = el('div', 'tsv-zone');
        thingsZone.appendChild(el('div', 'tsv-zlabel', 'Things you can see'));
        const itemChips = el('div', 'tsv-chips');
        if (!scene.items.length) itemChips.appendChild(el('span', 'tsv-hint', 'nothing of note.'));
        for (const item of scene.items) {
            const shown = dark ? 'something' : String((item as Record<string, unknown>).display_name || item.name);
            const chip = el('button', 'tsv-chip', shown);
            chip.addEventListener('click', (e) => chipClick(e, item.name, buildItemMenu(item, dark, undefined, scene)));
            attachHover(chip, () => chip, () => lookLines(scene, 'item', item));
            itemChips.appendChild(chip);
        }
        thingsZone.appendChild(itemChips);
        envCard.appendChild(thingsZone);

        const setEnvFilter = (mode: 'all' | 'ways' | 'things') => {
            tabAll.classList.toggle('on', mode === 'all');
            tabWays.classList.toggle('on', mode === 'ways');
            tabThings.classList.toggle('on', mode === 'things');
            waysZone.style.display = (mode === 'all' || mode === 'ways') ? '' : 'none';
            thingsZone.style.display = (mode === 'all' || mode === 'things') ? '' : 'none';
        };
        tabAll.addEventListener('click', () => setEnvFilter('all'));
        tabWays.addEventListener('click', () => setEnvFilter('ways'));
        tabThings.addEventListener('click', () => setEnvFilter('things'));

        deck.appendChild(envCard);
        host.appendChild(deck);

        host.appendChild(el('div', 'tsv-hint', burstPending()
            ? 'Finishing your dash - pick the way you cross next, or wait to stop here.'
            : 'hover = free look · click = actions · picks fill the draft, nothing fires until Act'));
    }

    /** Convenience wrapper: fetch + renderScene, with inline error note. */
    async function render(charName: string, host: HTMLElement, handlers: SceneHandlers): Promise<void> {
        let scene: Scene;
        try {
            scene = await fetch(charName);
        } catch (err) {
            ensureStyles();
            host.textContent = '';
            host.className = '';
            host.appendChild(el('div', 'tsv-hint', `scene unavailable (${(err as Error).message})`));
            return;
        }
        if (!scene || scene.error) {
            ensureStyles();
            host.textContent = '';
            host.className = '';
            host.appendChild(el('div', 'tsv-hint',
                `scene unavailable (${(scene && scene.error) || 'unknown'})`));
            return;
        }
        renderScene(host, scene, handlers);
    }

    /** Shared context-menu entry point (the You strip uses it too). */
    function menu(x: number, y: number, title: string, buttons: MenuButton[],
                 onDraft?: (parts: DraftParts) => void): void {
        openMenu(x, y, title, buttons, onDraft, null);
    }

    return { render, renderScene, fetch, menu, lookLines, attachHover, closeMenu, invalidateCache, buildWayMenu, buildItemMenu, buildPersonMenu };
})();

// ────────────────────────── local types ──────────────────────────
// Declared after the IIFE so the leading JSDoc block stays the first thing in
// the emitted .js and `@module` remains discoverable.

/** The three fields human-turn-composer reads out of a drafted command. */
interface DraftParts {
    action: string;
    item: string;
    target: string;
}

/**
 * One context-menu entry. The builders below push heterogeneous affordances
 * into one array  -  a draft command (`run`), a gated/no-op entry
 * (`enabled: false` + `reason`), a speech-volume entry (`talk` + `volume`),
 * a focus-only entry (`talkFocus`), and a nested submenu (`sub`)  -  so every
 * field is optional except the label.
 */
interface MenuButton {
    label: string;
    /** Produces the command to draft into the composer. */
    run?: () => DraftParts;
    /** `false` renders the row disabled and suppresses `run` on click. */
    enabled?: boolean;
    /** Shown right-aligned in the row; the reason it is disabled. */
    reason?: string;
    danger?: boolean;
    /** Focuses the speech row with this volume instead of drafting a command. */
    talk?: boolean;
    volume?: string;
    target?: string;
    /** Focuses the speech row without changing the volume. */
    talkFocus?: boolean;
    sub?: { title: string; buttons: MenuButton[] };
}

/** What `talk: true` entries hand to the composer's speech focus. */
interface TalkFocus {
    volume?: string;
    target?: string;
}

/** The free-look hover card: three text slots the renderer drops into divs. */
interface LookCard {
    title: string;
    body: string;
    foot: string;
}

/** Just the shape `requiresGate` reads off a way. */
interface WayLike {
    requires?: string;
    [key: string]: unknown;
}

/** One `available_actions` row from TriggerSystem._get_available_actions. */
interface AvailableAction {
    action: string;
    label?: string;
    enabled?: boolean;
    reason?: string;
}

interface SceneArea {
    display_name?: string;
    name?: string;
    desc?: string;
    dark?: boolean;
    [key: string]: unknown;
}

interface ScenePerson {
    id: string;
    display_name: string;
    /** Absent for a stranger the character has not learned the name of. */
    name?: string;
    desc: string;
    tags: string[];
    met?: boolean;
    /** Current activity type ("sleeping", …), null when idle. Gates Wake. */
    activity?: string | null;
    [key: string]: unknown;
}

interface CarriedItem {
    name: string;
    [key: string]: unknown;
}

interface SceneWay {
    id?: string;
    way_id?: string;
    name: string;
    direction?: string;
    to?: string;
    state: string;
    desc?: string;
    requires?: string;
    see_through?: boolean;
    /** Open passage  -  the engine refuses `close`, so no Close affordance. */
    prevent_close?: boolean;
    visible_in_direction?: string;
    needs_force_known?: boolean;
    known_locked?: boolean;
    auto_close?: boolean;
    [key: string]: unknown;
}

interface SceneItem {
    name: string;
    desc?: string;
    state?: string;
    slot?: string;
    available_actions?: AvailableAction[];
    [key: string]: unknown;
}

/** The "You" strip's slice of the scene: what the controlled character has. */
interface TurnSceneViewSceneYou {
    conditions: string[];
    at_way_id?: string | null;
    carrying: CarriedItem[];
    /** Identity keys of characters this one has grabbed or led. Gates Release. */
    holding?: string[];
    known_abilities: string[];
    [key: string]: unknown;
}

/** The payload GET /api/scene returns for the current character. */
interface Scene {
    area: SceneArea;
    people: ScenePerson[];
    items: SceneItem[];
    ways: SceneWay[];
    you: TurnSceneViewSceneYou;
    /** Set instead of the scene when the fetch could not produce one. */
    error?: string;
    [key: string]: unknown;
}

/**
 * The union member `lookLines` actually switches over. It is deliberately one
 * permissive shape rather than a discriminated union: the `kind` string and the
 * payload arrive together from the render loop, and every field is optional
 * because each of the four branches reads a disjoint subset.
 */
interface LookTarget {
    display_name?: string;
    name?: string;
    desc?: string;
    dark?: boolean;
    direction?: string;
    to?: string;
    state?: string;
    requires?: string;
    see_through?: boolean;
    visible_in_direction?: string;
    needs_force_known?: boolean;
    known_locked?: boolean;
    auto_close?: boolean;
    tags?: string[];
    met?: boolean;
    slot?: string;
    [key: string]: unknown;
}

/** The callbacks `renderScene` uses to reach the composer. */
interface SceneHandlers {
    onDraft?: (parts: DraftParts) => void;
    onTalkFocus?: (arg?: TalkFocus) => void;
}

/** The subset of character-art.js this panel touches. */
interface TurnSceneViewArtApi {
    open(ref: { name: string; nodeId: string }): void;
    artForNodeId(nodeId: string): { profile?: string } | null;
}
