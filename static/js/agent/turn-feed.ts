/**
 * turn-feed.js  -  "What happened" feed + since-your-turn digest for the
 *
 * @module agent/turn-feed  -  the human panel's feed and turn digest
 * @contributes a viewer-scoped ring buffer of log rows, digest rendering, and audio propagation
 * @powers Event stream, The human turn  -  the "since your turn" summary: your own rows, your room, and speech that carries
 * @relates subscribes to event-stream's log bus; rendered by human-turn-composer
 * @docs docs/virtualWorld/Gameplay/Turn Queue & Human Turns.md
 * human turn panel (task-333 full redesign; digest = task-334 lane 2).
 *
 * Subscribes to the app event bus ('log' emissions from event-stream.js)
 * and keeps a small ring buffer. The panel renders the tail as its feed;
 * entries emitted between two panel opens form the turn-start digest.
 * Interjection (lane 3) posts guest speech through the normal command
 * path without touching turn state.
 *
 * Load AFTER event-stream.js, BEFORE human-turn-composer.js.
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.

// Named `TurnFeedModule` because the global `TurnFeed` ambient declaration
// below would otherwise collide with a same-named const.
const TurnFeedModule = (() => {
    'use strict';

    const MAX = 60;
    const _ring: FeedEntry[] = [];
    let _seq = 0;
    let _digestMark = 0;
    let _installed = false;
    let _observerMode = true;

    function install(): void {
        if (_installed) return;
        if (typeof events === 'undefined' || typeof events.on !== 'function') return;
        events.on('log', (data: FeedEntry) => {
            const text = String((data && data.text) ?? '').trim();
            if (!text) return;
            // This ring backs the human panel's "What happened" feed and its
            // turn digest, so it holds TURN rows only. It subscribes to the
            // whole app log, which is also where save/load, library, graph and
            // loadout operations report themselves  -  "scenario saved" is
            // console output, not something that happened in the fiction.
            // Filtering here rather than in isObserverVisible closes the whole
            // class: parseEntry re-labels a system row as an action whenever
            // _tryParsePrefixedName matches, so any saved/loaded line that
            // happened to read "<Name> <action>" surfaced as your turn's action.
            // The one system row that IS a turn row  -  an NPC doing nothing  - 
            // stays.
            const className = (data && data.className) || '';
            if ((className === 'system-msg' || className === 'agent-msg')
                && !/did nothing this turn/.test(text)) return;
            _ring.push({
                text,
                className,
                actor: (data && data.actor) || null,
                seq: ++_seq,
            });
            if (_ring.length > MAX) _ring.shift();
        });
        _installed = true;
    }

    /* ── viewer scoping ─────────────────────────────────────────────── */

    // The feed and the "since your turn" digest must only show what the human
    // could perceive: their own rows plus rows acted by characters standing in
    // the same area. Otherwise the panel leaks the whole world (task-333).
    function _viewerName() {
        if (typeof config !== 'undefined' && config && config.controllingPlayer) {
            return config.controllingPlayer;
        }
        if (typeof worldState !== 'undefined' && worldState && worldState.data
                && worldState.data.active_player) {
            return worldState.data.active_player;
        }
        return null;
    }

    function _areaOf(name: string | null): string | null {
        if (!name || name === 'World') return null;
        const players = (typeof worldState !== 'undefined' && worldState && worldState.data)
            ? worldState.data.players : null;
        const p = players ? players[name] : null;
        return (p && p.current_area) || null;
    }

    // Sound model mirrored from engine/sound.py + engine/runtime_config.py.
    // Speech penetration vs accumulated way barriers decides who hears a line.
    const SOUND: {
        speech: Record<string, number>;
        barrier: Record<string, number>;
        seeThrough: number;
        noise: Record<string, number>;
    } = {
        speech: { whisper: 0, normal: 1, sing: 1, shout: 2, scream: 3 },
        barrier: { open: 0.5, closed: 1, locked: 1, blocked: 1, hidden: 2 },
        seeThrough: 0.75,
        noise: { silent: 0, quiet: 0, normal: 1, loud: 2, chaotic: 2 },
    };

    function _barrierFor(wayProps: Record<string, unknown> | undefined): number {
        const props = wayProps || {};
        const state = String(props.current_state || 'open');
        if (state === 'closed' || state === 'blocked' || state === 'locked') {
            const custom = parseFloat(String(props.sound_barrier));
            if (!isNaN(custom)) return custom;                 // per-door acoustic mass
        }
        if (props.see_through) return SOUND.seeThrough;        // windows/grates
        const barrier = SOUND.barrier[state];
        return barrier != null ? barrier : SOUND.barrier.open;
    }

    function _noiseLevel(areaNode: { properties?: { environment?: Record<string, unknown> } } | undefined): number {
        const env = (areaNode && areaNode.properties && areaNode.properties.environment) || {};
        const key = String(env.noise || 'quiet').toLowerCase();
        const noiseLevel = SOUND.noise[key];
        return noiseLevel != null ? noiseLevel : 0;                              // item absorption not modelled here
    }

    /** Areas whose occupants can hear *volume* speech from *originAreaName*.
     *  Mirrors engine/sound.py propagate_sound(): BFS accumulating barriers; a
     *  neighbour hears when penetration - accumulated > 0, and the path keeps
     *  propagating with the accumulated total. */
    function _areasHearingFrom(originAreaName: string, volume: string): string[] {
        const graph = (typeof worldState !== 'undefined' && worldState) ? worldState.graph : null;
        if (!graph || !originAreaName) return [];
        const nodes: Record<string, TurnFeedGraphNode> = graph.nodes || {};
        const edges: GraphEdge[] = graph.edges || [];
        const norm = (s: unknown) => String(s || '').toLowerCase();
        let originId: string | null = null;
        for (const [id, n] of Object.entries(nodes)) {
            if (n && n.type === 'area' && norm(n.name) === norm(originAreaName)) { originId = id; break; }
        }
        if (!originId) return [];
        const key = volume === 'say' ? 'normal' : volume;
        const speech = SOUND.speech[key] != null ? SOUND.speech[key] : 1;
        const penetration = speech - _noiseLevel(nodes[originId]);
        if (penetration <= 0) return [];                       // sound never leaves the room
        const heard: string[] = [];
        const visited = new Set<string>([originId]);
        const queue: [string, number][] = [[originId, 0]];
        while (queue.length) {
            const [curId, accumulated] = queue.shift()!;
            for (const edge of edges) {
                if (edge.type !== 'connection' || edge.source !== curId) continue;
                const way = nodes[edge.target];
                if (!way || way.type !== 'way') continue;
                let nextId: string | null = null;
                for (const e2 of edges) {
                    if (e2.type === 'connection' && e2.source === edge.target && e2.target !== curId) {
                        nextId = e2.target;
                        break;
                    }
                }
                if (!nextId || visited.has(nextId)) continue;
                const acc = accumulated + _barrierFor(way.properties || {});
                if (penetration - acc > 0) {
                    visited.add(nextId);
                    heard.push(nodes[nextId] ? String(nodes[nextId].name) : nextId);
                    queue.push([nextId, acc]);
                }
            }
        }
        return heard;
    }

    function _viewerContext(): ViewerContext {
        const viewer = _viewerName();
        return { viewer, viewerArea: _areaOf(viewer), audible: new Map<string, string[]>() };
    }

    function _actorAudibleToViewer(actorArea: string, volume: string, ctx: ViewerContext): boolean {
        if (!actorArea || !ctx.viewerArea) return false;
        const cacheKey = actorArea + '|' + volume;
        if (!ctx.audible.has(cacheKey)) {
            ctx.audible.set(cacheKey, _areasHearingFrom(actorArea, volume));
        }
        return ctx.audible.get(cacheKey)!.indexOf(ctx.viewerArea) !== -1;
    }

    function _perceivableByViewer(entry: FeedEntry, ctx?: ViewerContext): boolean {
        if (!entry || !entry.actor || entry.actor === 'World') return true; // engine/world rows
        ctx = ctx || _viewerContext();
        if (!ctx.viewer) return true;                                       // cannot scope
        if (entry.actor === ctx.viewer) return true;                        // your own turn
        const actorArea = _areaOf(entry.actor);
        if (!actorArea || !ctx.viewerArea) return false;
        if (actorArea === ctx.viewerArea) return true;                      // same room
        // Audio propagation: speech carries through ways per the sound model
        // (whispers are penetration 0, so they stay private).
        const parsed = parseEntry(entry);
        if (parsed && parsed.type === 'speech') {
            return _actorAudibleToViewer(actorArea, parsed.volume || 'say', ctx);
        }
        return false;
    }

    function _scopedRing(): FeedEntry[] {
        const ctx = _viewerContext();
        return _ring.filter((e: FeedEntry) => _perceivableByViewer(e, ctx));
    }

    /* ── structured parsing ─────────────────────────────────────────── */

    function _parseActor(text: string): string | null {
        const m = text.match(/^\[([^\]]+)\]/);
        return m ? m[1] : null;
    }

    function parseEntry(entry: FeedEntry): ParsedEntry | null {
        const text = String(entry.text || '').trim();
        const cls = String(entry.className || '');
        if (!text) return null;

        // record_turn_event already stamps the actor on the event
        // (engine/logging_events.py). Trust it over re-deriving one from the
        // prose: the text heuristic (_tryParsePrefixedName) matches a closed
        // action list, so "kyrie johansen unwraps the protein bar" matched
        // nothing, fell through to a null actor, and every unattributed NPC
        // line rendered as "You". World/engine rows keep their null.
        const structuralActor = (entry.actor && entry.actor !== 'World') ? entry.actor : null;

        const isSpeech = cls.includes('msg-speech');
        const isWhisper = cls.includes('msg-whisper');
        const isAction = cls.includes('msg-action');
        const isEmote = cls.includes('msg-emote');
        const isResult = cls.includes('msg-result');
        const isThought = cls.includes('msg-thought');
        const isSystem = cls.includes('system-msg') || cls.includes('msg-npc') ||
                         cls.includes('msg-reflection') || cls.includes('msg-recall') ||
                         cls.includes('msg-prune') || cls.includes('error-msg');

        if (isSpeech || isWhisper) {
            let actor = structuralActor;
            let content = text;
            let volume = 'say';
            const quoted = text.match(/^\[([^\]]+)\]\s*(?:whispers?[:,\s]+|says?[:,\s]+|shouts?[:,\s]+|screams?[:,\s]+)?["“](.+?)["”]/i);
            if (quoted) {
                if (!actor) actor = quoted[1];
                content = quoted[2];
                if (/whisper/i.test(text)) volume = 'whisper';
                else if (/shout/i.test(text)) volume = 'shout';
                else if (/scream/i.test(text)) volume = 'scream';
            } else {
                if (!actor) actor = _parseActor(text);
                content = text.replace(/^\[[^\]]+\]\s*(?:whispers?[:,\s]+|says?[:,\s]+|shouts?[:,\s]+|screams?[:,\s]+)?/, '').replace(/^["“]|["”]$/g, '');
            }
            return { type: isWhisper ? 'whisper' : 'speech', actor, content, volume };
        }

        if (isAction) {
            let actor = structuralActor;
            let content = text;
            const m = text.match(/^\[Action\]\s+(.+)/i);
            if (m) {
                content = m[1];
                const named = actor ? null : _tryParsePrefixedName(content);
                if (named) {
                    actor = named.actor;
                    content = named.content;
                }
            } else {
                const a = actor || _parseActor(text);
                if (a) { actor = a; content = text.replace(/^\[[^\]]+\]\s*/, ''); }
            }
            return { type: 'action', actor, content };
        }

        if (isEmote) {
            const named = structuralActor ? null : _tryParsePrefixedName(text);
            return {
                type: 'emote',
                actor: structuralActor || (named ? named.actor : null),
                content: structuralActor ? text : (named ? named.content : text),
            };
        }

        if (isResult) {
            // bug-518: carry the actor the emitter stamped on the row, so an
            // NPC's result is attributed to that NPC instead of falling through
            // to the player (`!parsed.actor` => isPlayer). A row with no actor
            // (a human action, or a system row) still renders as "You".
            return { type: 'result', actor: structuralActor, content: text };
        }

        if (isThought) {
            const m = text.match(/^\[([^\]]+)\s+inner\]\s*(.*)/);
            return { type: 'thought', actor: m ? m[1] : null, content: m ? m[2] : text };
        }

        if (isSystem) {
            let actor = null;
            let content = text;
            let kind = 'system';
            if (/did nothing this turn/.test(text)) {
                const m = text.match(/^[^\w]*(\S+)\s+did nothing/);
                actor = m ? m[1] : null;
                content = 'did nothing this turn';
                kind = 'npc';
            } else if (/recalled/.test(text)) {
                const named = _tryParsePrefixedName(text);
                if (named) {
                    actor = named.actor;
                    content = named.content;
                } else {
                    content = text.replace(/^[^\W_]*\s*/, '').trim();
                }
                kind = 'recall';
            } else if (/passed|Restarting|ended|No |Char not found/.test(text)) {
                actor = 'World';
            } else {
                const named = _tryParsePrefixedName(text);
                if (named) {
                    actor = named.actor;
                    content = named.content;
                    kind = 'action';
                }
            }
            return { type: kind, actor, content };
        }

        if (text.startsWith('[Action]')) {
            return { type: 'action', actor: 'You', content: text.replace(/^\[Action\]\s*/, '') };
        }

        return { type: 'unknown', actor: null, content: text };
    }

    function _tryParsePrefixedName(text: string): { actor: string; content: string } | null {
        const m = text.match(/^([A-Za-z][A-Za-z .]{0,40}?)\s+(fidgets|looks|smiles|frowns|sighs|shrugs|gestures|steps|moves|turns|walks|runs|stands|sits|kneels|crouches|peeks|glances|stares|watches|listens|bites|chews|drinks|eats|holds|carries|pulls|pushes|opens|closes|takes|drops|examines|searches|attacks|grabs|hugs|kisses|slaps|kicks|punches|dodges|blocks|parries|jumps|climbs|crawls|dashes|approaches|leads|escapes|struggles|rests|sleeps|waits|stands|says|whispers|shouts|screams|thinks|remembers|notices|realizes|understands|knows|believes|hopes|wants|needs|tries|starts|begins|continues|stops|ends|finishes|completes|fails|succeeds|manages|attempts|pretends|acts|performs|plays|works|functions|operates|runs|shakes|trembles|vibrates|glows|shines|flashes|fades|appears|materializes|vanishes|ignites|burns|cools|heats|freezes|melts|breaks|shatters|cracks|splits|tears|rips|cuts|slashes|stabs|shoots|fires|launches|throws|catches|grabs|holds|carries|drags|pulls|pushes|presses|squeezes|crushes|smashes|hits|strikes|beats|defeats|wins|loses|falls|trips|stumbles|collapses|passes|faints|dies|lives|survives|escapes|flees|chases|follows|pursues|hunts|searches|looks|sees|hears|smells|tastes|feels|touches|reaches|arrives|comes|goes|leaves|departs|returns|stays|remains|waits|lingers|hovers|floats|flies|swims|sinks|dives|jumps|leaps|bounds|hops|skips|marches|parades|processes|files)\b/i);
        if (m) {
            const actor = m[1].trim();
            const content = text.slice(m[0].length).trim();
            if (actor.includes(' ') || /^[A-Z]/.test(actor)) {
                return { actor, content };
            }
        }
        return null;
    }

    function structuredEntries(rawEntries: FeedEntry[]): ParsedEntry[] {
        return rawEntries.map(parseEntry).filter((e): e is ParsedEntry => Boolean(e));
    }

    let _sceneNameMap = new Map<string, string>();

    function setScenePeople(people: Array<{ name?: string; display_name?: string }> | null | undefined): void {
        _sceneNameMap = new Map<string, string>();
        if (!Array.isArray(people)) return;
        for (const p of people) {
            const display = String(p.display_name || p.name || '').trim();
            if (!display) continue;
            if (p.name) _sceneNameMap.set(String(p.name).trim().toLowerCase(), display);
            if (p.display_name) _sceneNameMap.set(String(p.display_name).trim().toLowerCase(), display);
        }
    }

    function _stripDuplicateActorPrefix(actor: string | null, text: string): string {
        let clean = (text || '').trim();
        if (!actor || !clean) return clean;
        const lowerActor = actor.trim().toLowerCase();
        const bracketPrefix = '[' + lowerActor + ']';
        if (clean.toLowerCase().startsWith(bracketPrefix)) {
            clean = clean.slice(bracketPrefix.length).trim();
        }
        if (clean.toLowerCase().startsWith(lowerActor + ' ')) {
            clean = clean.slice(actor.trim().length).trim();
        }
        return clean;
    }

    function isObserverVisible(parsed: ParsedEntry | null): boolean {
        if (!parsed) return false;
        if (parsed.type === 'thought' || parsed.type === 'recall' || parsed.type === 'system') return false;
        if (parsed.type === 'action' && /^(plan|replan|think|observe|decide|react)\b/i.test(parsed.content.trim())) return false;
        if (parsed.type === 'action' && /replanned/i.test(parsed.content)) return false;
        if (parsed.type === 'emote') {
            const stripped = _stripDuplicateActorPrefix(parsed.actor, parsed.content).replace(/[.!?\s]+$/g, '').toLowerCase();
            if (!stripped || stripped === 'none' || stripped === 'nothing') return false;
        }
        if (parsed.type === 'result' && /Welcome to|Available Commands:/i.test(parsed.content)) return false;
        if (parsed.type === 'result' && /^You pause to gather your thoughts and form a plan\.?$/i.test(parsed.content.trim())) return false;
        return true;
    }

    function truncateResult(text: string, _max = 220): string {
        return text || '';
    }

    function observerName(actorName: string | null): string {
        if (!actorName) return 'someone';
        const activePlayer = activePlayerName();
        if (!activePlayer || actorName === activePlayer) return actorName;
        const mapped = _sceneNameMap.get(actorName.trim().toLowerCase());
        if (mapped) return mapped;
        const desc = (worldState.data && worldState.data.players && worldState.data.players[actorName]) ? (worldState.data.players[actorName].description || '') : '';
        if (typeof PromptBuilder !== 'undefined' && typeof PromptBuilder.anonymousName === 'function') {
            return PromptBuilder.anonymousName(activePlayer, actorName, desc) || actorName;
        }
        return actorName;
    }

    function buildConciseNarrative(rawEntries: FeedEntry[]): string {
        const entries = structuredEntries(rawEntries).filter(isObserverVisible);
        if (!entries.length) return '';

        const playerName = activePlayerName() || 'You';
        const sentences: string[] = [];

        for (const e of entries) {
            const actor = (!e.actor || e.actor === playerName) ? 'You' : observerName(e.actor);
            if (e.type === 'speech') {
                sentences.push(actor + ' says, "' + e.content + '"');
            } else if (e.type === 'whisper') {
                sentences.push(actor + ' whispers');
            } else if (e.type === 'action') {
                const cleaned = e.content.replace(/^(go|approach|dash|open|close|take|drop|use|examine|attack|grab|lead|steal|give|rest|wait|stand|escape|struggle)\s+/i, '').trim();
                if (cleaned) sentences.push(actor + ' ' + cleaned);
            } else if (e.type === 'emote') {
                const body = _stripDuplicateActorPrefix(e.actor, e.content);
                if (body) sentences.push(actor + ' ' + body);
            } else if (e.type === 'result') {
                const t = truncateResult(e.content, 140);
                if (t) sentences.push(t);
            }
        }

        const text = sentences.join('. ') + (sentences.length ? '.' : '');
        return text;
    }

    /* ── summary builder ───────────────────────────────────────────── */

    function buildSummary(rawEntries: FeedEntry[]): string {
        const entries = structuredEntries(rawEntries);
        if (!entries.length) return '';

        const playerName = activePlayerName() || 'You';
        const actors = new Set<string>();
        const byActor = new Map<string, ParsedEntry[]>();

        for (const e of entries) {
            const key = e.actor || '???';
            actors.add(key);
            if (!byActor.has(key)) byActor.set(key, []);
            byActor.get(key)!.push(e);
        }

        const parts: string[] = [];
        for (const actor of actors) {
            if (actor === playerName || actor === 'World' || actor === '⚙️' || actor === 'LLM') continue;
            const list = byActor.get(actor) || [];
            const speech = list.filter((e: ParsedEntry) => e.type === 'speech' || e.type === 'whisper').map((e: ParsedEntry) => '"' + e.content + '"').join(', ');
            const actions = list.filter((e: ParsedEntry) => e.type === 'action').map((e: ParsedEntry) => e.content).join(', ');
            const emotes = list
                .filter((e: ParsedEntry) => e.type === 'emote')
                .map((e: ParsedEntry) => _stripDuplicateActorPrefix(actor, e.content))
                .filter((t: string) => {
                    const norm = t.replace(/[.!?\s]+$/g, '').toLowerCase();
                    return !!norm && norm !== 'none' && norm !== 'nothing';
                })
                .join(', ');
            const bits: string[] = [];
            if (speech) bits.push('said ' + speech);
            if (emotes) bits.push(emotes);
            if (actions) bits.push(actions);
            if (bits.length) parts.push(actor + ' ' + bits.join(' while '));
        }

        const playerBits = (byActor.get(playerName) || []).filter((e: ParsedEntry) => e.type === 'action').map((e: ParsedEntry) => e.content).join(', ');
        if (playerBits) parts.push('You ' + playerBits);

        const text = parts.join('. ') + (parts.length ? '.' : '');
        return text;
    }

    /* ── rendering ─────────────────────────────────────────────────── */

    function ensureFeedStyles() {
        if (document.getElementById('tf-styles')) return;
        const style = document.createElement('style');
        style.id = 'tf-styles';
        style.textContent = `
            .tf-summary { color:#e8c49a; font-size:12px; line-height:1.5; padding:7px 10px 8px; background:#241a10; border:1px solid #40301c; border-radius:8px; margin-bottom:8px; }
            .tf-summary b { color:#ffb37a; }
            .tf-toggle { display:flex; align-items:center; justify-content:flex-end; gap:4px; margin:0 0 8px; }
            .tf-toggle button { background:#1d212a; border:1px solid #2a303b; color:#8b95a1; border-radius:6px; padding:3px 9px; font-size:10.5px; cursor:pointer; }
            .tf-toggle button:hover { color:#d2dae5; border-color:#3f4959; }
            .tf-toggle button.on { background:#2b1f42; color:#d9baff; border-color:#5b4286; font-weight:600; }
            .tf-turn-marker { font-size:10.5px; text-transform:uppercase; letter-spacing:1px; color:#78828e; margin:8px 0 6px; display:flex; align-items:center; gap:8px; }
            .tf-turn-marker::after { content:""; flex:1; border-top:1px solid #232932; }
            .tf-group { margin-bottom:9px; padding-left:8px; border-left:2px solid #232932; }
            .tf-group.tf-you { border-left-color:#4f9cf9; }
            .tf-group.tf-other { border-left-color:#d9baff; }
            .tf-group.tf-world { border-left-color:#3a4350; }
            .tf-row { display:flex; gap:8px; padding:3px 0; line-height:1.45; font-size:12px; }
            .tf-icon { width:18px; text-align:center; flex:none; opacity:.9; }
            .tf-body { min-width:0; }
            .tf-actor { font-weight:600; color:#e6e8ee; margin-right:5px; }
            .tf-actor.tf-you { color:#ffb37a; }
            .tf-actor.tf-other { color:#d9baff; }
            .tf-actor.tf-world { color:#6b7686; }
            .tf-quote { color:#e8c49a; font-style:italic; }
            .tf-quote::before { content:open-quote; }
            .tf-quote::after { content:close-quote; }
            .tf-action { color:#bcd3ec; }
            .tf-emote { color:#d9c9a9; font-style:italic; }
            .tf-result { color:#98a3ae; }
            .tf-system { color:#6b7686; font-style:italic; }
            .tf-meta { font-size:10.5px; color:#55606c; margin-top:2px; }
            .tf-badge { display:inline-block; font-size:10px; padding:1px 6px; border-radius:999px; background:#1d212a; border:1px solid #2a303b; color:#8b95a1; margin-left:6px; vertical-align:middle; }
            .tf-recap-card { background:linear-gradient(180deg, rgba(56,39,18,0.68), rgba(34,25,14,0.72)); border:1px solid #594022; border-left:3px solid #e3a857; border-radius:8px; padding:6px 11px; }
            .tf-recap-card.quiet { padding:5px 11px; background:rgba(34,25,14,0.45); border-color:#44321c; }
            .tf-recap-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
            .tf-recap-title { font-size:10.5px; text-transform:uppercase; letter-spacing:1.1px; color:#f2c179; font-weight:700; flex:none; }
            .tf-recap-count { font-size:10.5px; color:#b89464; background:rgba(24,18,10,0.55); border:1px solid #4d371d; border-radius:999px; padding:1px 7px; flex:none; }
            .tf-recap-inline { font-size:11.5px; color:#b89d79; font-style:italic; min-width:0; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .tf-recap-toggle { margin-left:auto; background:none; border:0; color:#c8a472; font-size:11px; cursor:pointer; padding:1px 4px; flex:none; }
            .tf-recap-toggle:hover { color:#ffe0b2; }
            .tf-recap-body { margin-top:5px; display:flex; flex-direction:column; gap:2px; max-height:105px; overflow-y:auto; font-size:12px; line-height:1.42; color:#efd8ba; }
            .tf-recap-body.collapsed { display:none; }
            .tf-recap-item { display:flex; gap:6px; align-items:baseline; }
            .tf-recap-actor { font-weight:600; color:#ffd08a; flex:none; }
            .tf-recap-actor.you { color:#8ac0ff; }
            .tf-recap-text { color:#ecd8be; min-width:0; }
            .tf-recap-quiet { color:#a98d69; font-style:italic; font-size:11.5px; }
        `;
        document.head.appendChild(style);
    }

    /**
     * Resolve the controlled character's display name from the live state.
     *
     * `worldState.activePlayer` is the accessor; the persisted key is
     * `active_player`. A save (or a hand-built test state) may carry the older
     * camelCase `data.activePlayer`. Reading only the last of those makes an
     * unknown name fall back to "You", which then fails to match the actor
     * carried on a human's own result row (bug-518).
     */
    function activePlayerName(): string | null {
        if (typeof worldState === 'undefined' || !worldState) return null;
        const ws = worldState as unknown as {
            activePlayer?: string | null;
            data?: { activePlayer?: string | null; active_player?: string | null } | null;
        };
        return ws.activePlayer
            || (ws.data && (ws.data.activePlayer || ws.data.active_player))
            || null;
    }

    let _recapCollapsed = false;

    /**
     * Render a pinned current-area recap card into *host* (Concept B Chronicle Desk).
     * Summarizes recent observable entries grouped by actor without silent truncation
     * and strips meta-plan / placeholder-emote clutter.
     */
    function renderRecap(host: HTMLElement | null, limit = 14, entries: FeedEntry[] | null = null): void {
        if (!host) return;
        install();
        ensureFeedStyles();
        host.textContent = '';

        const raw = (entries || _scopedRing()).slice(-limit);
        const visible = structuredEntries(raw).filter(isObserverVisible);
        const playerName = activePlayerName() || 'You';

        const byActor = new Map<string, { label: string; isPlayer: boolean; speech: string[]; emotes: string[]; actions: string[]; results: string[] }>();
        for (const e of visible) {
            const isPlayer = !e.actor || e.actor === 'You' || e.actor === playerName;
            const key = isPlayer ? '__you__' : String(e.actor);
            if (!byActor.has(key)) {
                byActor.set(key, {
                    label: isPlayer ? 'You' : observerName(e.actor),
                    isPlayer,
                    speech: [],
                    emotes: [],
                    actions: [],
                    results: [],
                });
            }
            const bucket = byActor.get(key)!;
            if (e.type === 'speech') {
                bucket.speech.push('"' + e.content + '"');
            } else if (e.type === 'whisper') {
                bucket.speech.push(isPlayer ? 'whispered "' + e.content + '"' : 'whispered quietly');
            } else if (e.type === 'emote') {
                const body = _stripDuplicateActorPrefix(e.actor, e.content);
                if (body) bucket.emotes.push(body);
            } else if (e.type === 'action') {
                if (e.content) bucket.actions.push(e.content);
            } else if (e.type === 'result' && e.content) {
                bucket.results.push(e.content);
            }
        }

        const rows: Array<{ label: string; isPlayer: boolean; summary: string }> = [];
        for (const bucket of byActor.values()) {
            const clauses: string[] = [];
            if (bucket.speech.length) clauses.push('said ' + bucket.speech.join(', '));
            if (bucket.actions.length) clauses.push(bucket.actions.join('; '));
            if (bucket.emotes.length) clauses.push(bucket.emotes.join('; '));
            if (!clauses.length && bucket.results.length) clauses.push(bucket.results.join(' '));
            if (clauses.length) {
                rows.push({ label: bucket.label, isPlayer: bucket.isPlayer, summary: clauses.join(' - ') });
            }
        }

        const card = document.createElement('div');
        card.className = 'tf-recap-card' + (!rows.length ? ' quiet' : '');

        const head = document.createElement('div');
        head.className = 'tf-recap-head';
        const title = document.createElement('span');
        title.className = 'tf-recap-title';
        title.textContent = 'What just happened here';
        head.appendChild(title);

        const count = document.createElement('span');
        count.className = 'tf-recap-count';
        count.textContent = visible.length ? `${visible.length} observable` : 'quiet';
        head.appendChild(count);

        if (!rows.length) {
            const inlineQuiet = document.createElement('span');
            inlineQuiet.className = 'tf-recap-inline';
            inlineQuiet.textContent = 'Nobody else has acted in this area yet.';
            head.appendChild(inlineQuiet);
            card.appendChild(head);
            host.appendChild(card);
            return;
        }

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'tf-recap-toggle';
        toggleBtn.textContent = _recapCollapsed ? '▸ show' : '▾ hide';
        head.appendChild(toggleBtn);
        card.appendChild(head);

        const body = document.createElement('div');
        body.className = 'tf-recap-body' + (_recapCollapsed ? ' collapsed' : '');

        toggleBtn.addEventListener('click', () => {
            _recapCollapsed = !_recapCollapsed;
            body.classList.toggle('collapsed', _recapCollapsed);
            toggleBtn.textContent = _recapCollapsed ? '▸ show' : '▾ hide';
        });

        for (const r of rows) {
            const item = document.createElement('div');
            item.className = 'tf-recap-item';
            const actorSpan = document.createElement('span');
            actorSpan.className = 'tf-recap-actor' + (r.isPlayer ? ' you' : '');
            actorSpan.textContent = r.label + ':';
            const txtSpan = document.createElement('span');
            txtSpan.className = 'tf-recap-text';
            txtSpan.textContent = r.summary;
            item.appendChild(actorSpan);
            item.appendChild(txtSpan);
            body.appendChild(item);
        }

        card.appendChild(body);
        host.appendChild(card);
    }

    function renderStructured(host: HTMLElement, limit = 14, entries: FeedEntry[] | null = null): void {
        install();
        host.textContent = '';
        const tail = (entries || _scopedRing()).slice(-limit);
        if (!tail.length) {
            const empty = document.createElement('div');
            empty.className = 'tfd-line tfd-empty';
            empty.textContent = 'nothing yet  -  the world is quiet.';
            host.appendChild(empty);
            return;
        }

        ensureFeedStyles();

        const toggle = document.createElement('div');
        toggle.className = 'tf-toggle';
        const conciseBtn = document.createElement('button');
        conciseBtn.type = 'button';
        conciseBtn.textContent = 'Concise';
        const detailedBtn = document.createElement('button');
        detailedBtn.type = 'button';
        detailedBtn.textContent = 'Detailed';
        toggle.appendChild(conciseBtn);
        toggle.appendChild(detailedBtn);

        const useConcise = () => {
            _observerMode = true;
            conciseBtn.classList.add('on');
            detailedBtn.classList.remove('on');
            renderObserverFeed(host, tail, toggle);
        };
        const useDetailed = () => {
            _observerMode = false;
            detailedBtn.classList.add('on');
            conciseBtn.classList.remove('on');
            renderDetailedFeed(host, limit, entries, toggle);
        };

        conciseBtn.addEventListener('click', useConcise);
        detailedBtn.addEventListener('click', useDetailed);

        if (_observerMode) useConcise();
        else useDetailed();
    }

    function renderObserverFeed(host: HTMLElement, rawEntries: FeedEntry[], toggleEl?: HTMLElement): void {
        host.textContent = '';
        ensureFeedStyles();
        if (toggleEl) host.appendChild(toggleEl);

        if (!rawEntries.length) {
            const empty = document.createElement('div');
            empty.className = 'tfd-line tfd-empty';
            empty.textContent = 'nothing observable yet  -  the world is quiet.';
            host.appendChild(empty);
            return;
        }

        const narrative = buildConciseNarrative(rawEntries);
        const sumEl = document.createElement('div');
        sumEl.className = 'tf-summary';
        const b = document.createElement('b');
        b.textContent = 'Observed:';
        sumEl.appendChild(b);
        const textSpan = document.createElement('span');
        textSpan.textContent = ' ' + (narrative || 'No other characters acted.');
        sumEl.appendChild(textSpan);
        host.appendChild(sumEl);

        let currentTick = null;
        let lastActor = null;
        let lastType = null;

        for (const entry of rawEntries) {
            const parsed = parseEntry(entry);
            if (!parsed || !isObserverVisible(parsed)) continue;

            const tickMatch = entry.text.match(/Tick\s+(\d+)/i);
            const tick = tickMatch ? tickMatch[1] : null;
            if (tick && tick !== currentTick) {
                currentTick = tick;
                const marker = document.createElement('div');
                marker.className = 'tf-turn-marker';
                marker.textContent = 'Tick ' + tick;
                host.appendChild(marker);
                lastActor = null;
                lastType = null;
            }

            const playerName = activePlayerName() || 'You';
            const isPlayer = !parsed.actor || parsed.actor === 'You' || parsed.actor === playerName;
            const actorKey = parsed.actor || '???';
            const displayActor = isPlayer ? 'You' : observerName(parsed.actor);
            const changeActor = lastActor !== actorKey;
            const changeType = lastType !== parsed.type;
            const needGap = changeActor || changeType;

            if (needGap && lastActor !== null) {
                const spacer = document.createElement('div');
                spacer.style.height = '4px';
                host.appendChild(spacer);
            }

            const group = document.createElement('div');
            group.className = 'tf-group ' + (isPlayer ? 'tf-you' : 'tf-other');

            const row = document.createElement('div');
            row.className = 'tf-row';

            const icon = document.createElement('span');
            icon.className = 'tf-icon';
            const icons: Record<string, string> = { speech: '💬', whisper: '🔒', action: '▶️', emote: '🎭', result: '🔎', npc: '👾' };
            icon.textContent = icons[parsed.type] || '•';

            const body = document.createElement('div');
            body.className = 'tf-body';

            if (displayActor) {
                const actorEl = document.createElement('span');
                actorEl.className = 'tf-actor ' + (isPlayer ? 'tf-you' : 'tf-other');
                actorEl.textContent = displayActor;
                body.appendChild(actorEl);
            }

            const contentEl = document.createElement('span');
            if (parsed.type === 'speech') {
                contentEl.className = 'tf-quote';
                contentEl.textContent = parsed.content;
                const meta = document.createElement('div');
                meta.className = 'tf-meta';
                meta.textContent = (parsed.volume && parsed.volume !== 'say' ? 'said · ' + parsed.volume : 'said');
                body.appendChild(contentEl);
                body.appendChild(meta);
            } else if (parsed.type === 'whisper') {
                contentEl.className = 'tf-action';
                contentEl.textContent = 'whispered';
                const meta = document.createElement('div');
                meta.className = 'tf-meta';
                meta.textContent = parsed.volume && parsed.volume !== 'say' ? parsed.volume : '';
                body.appendChild(contentEl);
                if (meta.textContent) body.appendChild(meta);
            } else if (parsed.type === 'action') {
                contentEl.className = 'tf-action';
                contentEl.textContent = truncateResult(parsed.content, 180);
                body.appendChild(contentEl);
            } else if (parsed.type === 'emote') {
                contentEl.className = 'tf-emote';
                contentEl.textContent = _stripDuplicateActorPrefix(parsed.actor, parsed.content);
                body.appendChild(contentEl);
            } else if (parsed.type === 'result') {
                contentEl.className = 'tf-result';
                contentEl.textContent = truncateResult(parsed.content, 180);
                body.appendChild(contentEl);
            } else {
                contentEl.textContent = parsed.content;
                body.appendChild(contentEl);
            }

            row.appendChild(icon);
            row.appendChild(body);
            group.appendChild(row);
            host.appendChild(group);

            lastActor = actorKey;
            lastType = parsed.type;
        }
    }

    function renderDetailedFeed(host: HTMLElement, limit = 14, entries: FeedEntry[] | null = null, toggleEl?: HTMLElement): void {
        install();
        host.textContent = '';
        ensureFeedStyles();
        if (toggleEl) host.appendChild(toggleEl);

        const tail = (entries || _scopedRing()).slice(-limit);
        if (!tail.length) {
            const empty = document.createElement('div');
            empty.className = 'tfd-line tfd-empty';
            empty.textContent = 'nothing yet  -  the world is quiet.';
            host.appendChild(empty);
            return;
        }

        const summary = buildSummary(tail);
        const sumEl = document.createElement('div');
        sumEl.className = 'tf-summary';
        const b = document.createElement('b');
        b.textContent = 'Since your turn:';
        sumEl.appendChild(b);
        const textSpan = document.createElement('span');
        textSpan.textContent = ' ' + (summary || 'No other characters acted.');
        sumEl.appendChild(textSpan);
        host.appendChild(sumEl);

        let currentTick = null;
        let lastActor = null;
        let lastType = null;

        for (const entry of tail) {
            const parsed = parseEntry(entry);
            if (!parsed) continue;

            const tickMatch = entry.text.match(/Tick\s+(\d+)/i);
            const tick = tickMatch ? tickMatch[1] : null;
            if (tick && tick !== currentTick) {
                currentTick = tick;
                const marker = document.createElement('div');
                marker.className = 'tf-turn-marker';
                marker.textContent = 'Tick ' + tick;
                host.appendChild(marker);
                lastActor = null;
                lastType = null;
            }

            const playerName = activePlayerName();
            const isPlayer = parsed.actor === 'You' || (!!playerName && parsed.actor === playerName);
            const actorKey = parsed.actor || '???';
            const changeActor = lastActor !== actorKey;
            const changeType = lastType !== parsed.type;
            const needGap = changeActor || changeType;

            if (needGap && lastActor !== null) {
                const spacer = document.createElement('div');
                spacer.style.height = '4px';
                host.appendChild(spacer);
            }

            const group = document.createElement('div');
            group.className = 'tf-group ' + (isPlayer ? 'tf-you' : 'tf-other');

            const row = document.createElement('div');
            row.className = 'tf-row';

            const icon = document.createElement('span');
            icon.className = 'tf-icon';
            const icons: Record<string, string> = { speech: '💬', whisper: '🔒', action: '▶️', emote: '🎭', result: '🔎', system: '⚙️', npc: '👾', recall: '🧠', thought: '💭', unknown: '•' };
            icon.textContent = icons[parsed.type] || '•';

            const body = document.createElement('div');
            body.className = 'tf-body';

            if (parsed.actor) {
                const actorEl = document.createElement('span');
                actorEl.className = 'tf-actor ' + (isPlayer ? 'tf-you' : 'tf-other');
                actorEl.textContent = parsed.actor;
                body.appendChild(actorEl);
            }

            const contentEl = document.createElement('span');
            if (parsed.type === 'speech' || parsed.type === 'whisper') {
                contentEl.className = 'tf-quote';
                contentEl.textContent = parsed.content;
                const meta = document.createElement('div');
                meta.className = 'tf-meta';
                meta.textContent = (parsed.type === 'whisper' ? 'whispered' : 'said') + (parsed.volume && parsed.volume !== 'say' ? ' · ' + parsed.volume : '');
                body.appendChild(contentEl);
                body.appendChild(meta);
            } else if (parsed.type === 'action') {
                contentEl.className = 'tf-action';
                contentEl.textContent = truncateResult(parsed.content, 180);
                body.appendChild(contentEl);
            } else if (parsed.type === 'emote') {
                contentEl.className = 'tf-emote';
                contentEl.textContent = _stripDuplicateActorPrefix(parsed.actor, parsed.content);
                body.appendChild(contentEl);
            } else if (parsed.type === 'result') {
                contentEl.className = 'tf-result';
                contentEl.textContent = truncateResult(parsed.content, 180);
                body.appendChild(contentEl);
            } else if (parsed.type === 'system' || parsed.type === 'npc' || parsed.type === 'recall') {
                contentEl.className = 'tf-system';
                contentEl.textContent = parsed.content;
                body.appendChild(contentEl);
            } else {
                contentEl.textContent = parsed.content;
                body.appendChild(contentEl);
            }

            row.appendChild(icon);
            row.appendChild(body);
            group.appendChild(row);
            host.appendChild(group);

            lastActor = actorKey;
            lastType = parsed.type;
        }
    }

    /** Render the last *limit* entries into *host* (plain DOM). */
    function render(host: HTMLElement, limit = 14): void {
        renderStructured(host, limit);
    }

    /** Mark the boundary for "since your turn" (call when the panel closes). */
    function markTurnEnd(): void {
        install();
        _digestMark = _seq;
    }

    /** Entries logged since the last markTurnEnd()  -  the turn-start digest. */
    function digest(): FeedEntry[] {
        install();
        const ctx = _viewerContext();
        return _ring.filter((e: FeedEntry) => e.seq > _digestMark && _perceivableByViewer(e, ctx));
    }

    function clearDigest(): void { _digestMark = _seq; }

    function setObserverMode(value: unknown): void {
        _observerMode = !!value;
    }

    function getObserverMode(): boolean {
        return _observerMode;
    }

    return { render, renderRecap, setScenePeople, markTurnEnd, digest, clearDigest, parseEntry, structuredEntries, buildSummary, setObserverMode, getObserverMode, activePlayerName };
})();

(window as unknown as { TurnFeed: typeof TurnFeedModule }).TurnFeed = TurnFeedModule;

// Declared below the first value statement on purpose: TypeScript drops a
// file's leading JSDoc block when the first statement is type-only, which would
// strip the `@module` header tools/js_module_index.py reads.
interface FeedEntry {
    text: string;
    className: string;
    actor: string | null;
    seq: number;
}

interface ParsedEntry {
    type: string;
    actor: string | null;
    content: string;
    volume?: string;
}

interface ViewerContext {
    viewer: string | null;
    viewerArea: string | null;
    audible: Map<string, string[]>;
}

interface TurnFeedGraphNode {
    id?: string;
    type?: string;
    name?: string;
    properties?: Record<string, unknown>;
}

interface GraphEdge {
    type?: string;
    source: string;
    target: string;
}
