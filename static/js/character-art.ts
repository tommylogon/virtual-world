/**
 * character-art — one resolver for a character's live art, plus a portrait viewer.
 *
 * @module character-art — emotion-aware profile/full-body art + a portrait overlay
 * @contributes CharacterArt.avatarFor/fullArtFor/artFor/artForNodeId (pure) + open()
 * @powers the graph node avatar, the turn-composer people chips, and examine portraits
 * @relates reads worldState graph nodes + players; used by network-manager, turn-scene-view, agent-lens
 * @docs docs/virtualWorld/Characters/Character Images & Expression Packs.md
 *
 * Everywhere a character is shown small (a graph node, a "People here" chip) the
 * art should follow their CURRENT emotion, not the static neutral full body. The
 * expression pack stores per-key `profile`/`full`; this module owns the one
 * fallback chain so those consumers cannot drift:
 *
 *   profile: expressions[emotion].profile -> expressions.neutral.profile -> profile_image -> image
 *   full:    expressions[emotion].full    -> expressions.neutral.full    -> image
 *
 * `open()` is the "big" view: current full body if the character has one,
 * otherwise the profile enlarged. It is opened by examining a character (and by
 * clicking a chip's avatar).
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.
(window as unknown as { CharacterArt: CharacterArtApi }).CharacterArt = (() => {
    'use strict';

    // Canonical expression keys (fallback if InspectorHelpers isn't loaded yet).
    const CANONICAL: string[] = ['neutral', 'happy', 'sad', 'angry', 'surprised',
        'fearful', 'disgusted', 'confused', 'determined', 'exhausted', 'smug',
        'worried', 'curious', 'embarrassed', 'proud', 'bored', 'suspicious',
        'hopeful', 'frustrated', 'relieved', 'defiant', 'sleepy', 'shocked',
        'amused', 'concerned', 'confident', 'nervous', 'playful', 'serious',
        'tearful', 'thoughtful'];

    /**
     * Engine expression key -> authored art key, read from InspectorHelpers
     * (the source of truth). The affect engine emits its own vocabulary
     * (`afraid`, `ashamed`), which is not the authored art vocabulary, so a
     * direct slot lookup for the engine's key misses on a pack authored
     * against EXPRESSION_ORDER. Tried only after the direct lookup fails, so
     * packs already storing engine names keep rendering unchanged.
     */
    function _artAliases(): Record<string, string> {
        return ((window as unknown as {
            InspectorHelpers?: { EXPRESSION_ART_ALIASES?: Record<string, string> };
        }).InspectorHelpers)?.EXPRESSION_ART_ALIASES || {};
    }

    function _expr(props: CharacterArtProps | null | undefined): Record<string, ArtSlot> {
        return (props && props.expressions) || {};
    }
    /** The slot for `key`, falling back to its authored-art alias. */
    function _slot(props: CharacterArtProps | null | undefined, key: string): ArtSlot {
        const expr = _expr(props);
        const direct = expr[key];
        if (direct && Object.keys(direct).length) return direct;
        const alias = _artAliases()[key];
        return (alias && expr[alias]) || direct || {};
    }

    /**
     * Profile (bust/avatar) for a character, chosen by emotion.
     * @param {object} props - graph node properties (expressions/profile_image/image)
     * @param {string} [emotionKey] - defaults to 'neutral'
     * @returns {string} image URL or ''
     */
    function avatarFor(props: CharacterArtProps | null | undefined, emotionKey?: string): string {
        const emotion = emotionKey || 'neutral';
        return _slot(props, emotion).profile
            || _slot(props, 'neutral').profile
            || (props && (props.profile_image || props.image))
            || '';
    }

    /**
     * Full-body art for a character, chosen by emotion.
     * @param {object} props
     * @param {string} [emotionKey]
     * @returns {string} image URL or ''
     */
    function fullArtFor(props: CharacterArtProps | null | undefined, emotionKey?: string): string {
        const emotion = emotionKey || 'neutral';
        return _slot(props, emotion).full
            || _slot(props, 'neutral').full
            || (props && props.image)
            || '';
    }

    /** Both renders at once. */
    function artFor(props: CharacterArtProps | null | undefined, emotionKey?: string): { profile: string; full: string } {
        return { profile: avatarFor(props, emotionKey), full: fullArtFor(props, emotionKey) };
    }

    /** Current emotion key for a named player (worldState), else 'neutral'. */
    function emotionOf(name: string): string {
        try {
            const p = window.worldState && worldState.players && worldState.players[name];
            return (p && p.emotion && p.emotion.current) || 'neutral';
        } catch (e) {
            return 'neutral';
        }
    }

    /**
     * The expression key that should drive a character's art.
     *
     * Preferred: ``emotion.expression`` — the server's canonical key derived from
     * the affect map (the state events/decisions actually produced). Falls back
     * to ``emotion.current`` only when it is itself a canonical key (the legacy
     * free-text moods like "relieved but vigilant" are not), else 'neutral'.
     */
    function emotionKeyFor(player: CharacterArtPlayerLike | null | undefined): string {
        if (!player) return 'neutral';
        const e = player.emotion || {};
        if (e.expression) return e.expression;
        const cur = e.current;
        const order = ((window as unknown as { InspectorHelpers?: { EXPRESSION_ORDER?: string[] } }).InspectorHelpers)?.EXPRESSION_ORDER
            || CANONICAL;
        return (cur && order.indexOf(cur) !== -1) ? cur : 'neutral';
    }

    /** Same as emotionKeyFor but keyed by character name. */
    function emotionKeyForName(name: string): string {
        try {
            return emotionKeyFor(window.worldState && worldState.players && worldState.players[name]);
        } catch (e) {
            return 'neutral';
        }
    }

    /** Graph node by id, tolerating either worldState accessor. */
    function _node(nodeId: string): CharacterArtNode | null {
        try {
            if (window.worldState && typeof worldState.getNode === 'function') {
                const n = worldState.getNode(nodeId);
                if (n) return n;
            }
            return window.worldState && worldState.graph && worldState.graph.nodes
                && worldState.graph.nodes[nodeId];
        } catch (e) {
            return null;
        }
    }

    /**
     * Resolve {name, emotion, profile, full} for a graph node id. The node's real
     * name gives the current emotion (the node carries the art, the player carries
     * the mood).
     */
    function artForNodeId(nodeId: string): CharacterArtResolved {
        const node = _node(nodeId);
        const props = (node && node.properties) || {};
        const name = (node && node.name) || '';
        const emotion = name ? emotionKeyForName(name) : 'neutral';
        return Object.assign({ name, emotion }, artFor(props, emotion));
    }

    // ── portrait viewer (DOM) ────────────────────────────────────────

    let _overlay: HTMLElement | null = null;
    let _escHandler: ((e: KeyboardEvent) => void) | null = null;

    function close(): void {
        if (_escHandler) {
            document.removeEventListener('keydown', _escHandler, true);
            _escHandler = null;
        }
        if (_overlay) { _overlay.remove(); _overlay = null; }
    }

    function _esc(v: unknown): string {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /**
     * Open the large portrait overlay.
     * @param {object} opts - {name, nodeId, props, emotionKey, full, profile}
     *   Give nodeId (preferred — resolves name/props/emotion) or props directly.
     */
    function open(opts: PortraitOpenOptions = {}): void {
        close();
        let name = opts.name || '';
        let profile = opts.profile || '';
        let full = opts.full || '';
        let emotion = opts.emotionKey || 'neutral';
        if (opts.nodeId) {
            const a = artForNodeId(opts.nodeId);
            name = name || a.name;
            profile = profile || a.profile;
            full = full || a.full;
            emotion = opts.emotionKey || a.emotion;
        } else if (opts.props) {
            profile = profile || avatarFor(opts.props, emotion);
            full = full || fullArtFor(opts.props, emotion);
        }
        // Big view = full body if there is one, else the profile enlarged.
        const big = full || profile;
        if (!big) return;   // nothing to show

        const root = document.createElement('div');
        root.id = 'character-portrait';
        root.style.cssText = 'position:fixed;inset:0;z-index:13500;background:rgba(0,0,0,0.82);'
            + 'display:flex;align-items:center;justify-content:center;cursor:zoom-out;';
        const hasBoth = !!(full && profile && full !== profile);
        root.replaceChildren(document.createRange().createContextualFragment(`
            <div style="max-width:96vw;max-height:96vh;display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px;">
                <div style="color:#e6e8ee;font-size:14px;font-weight:600;">${_esc(name || 'portrait')}</div>
                ${hasBoth ? `<div style="display:flex;gap:6px;">
                    <button type="button" class="cp-tab" data-src="${_esc(full)}" style="padding:4px 12px;border-radius:999px;border:1px solid #4a3668;background:#2b1f42;color:#d9baff;cursor:pointer;font-size:11.5px;">🧍 Full body</button>
                    <button type="button" class="cp-tab" data-src="${_esc(profile)}" style="padding:4px 12px;border-radius:999px;border:1px solid #333a45;background:#1d212a;color:#9aa3b2;cursor:pointer;font-size:11.5px;">🖼 Profile</button>
                </div>` : ''}
                <img id="cp-img" src="${_esc(big)}" alt="${_esc(name)}" loading="lazy" decoding="async"
                     style="max-width:92vw;max-height:80vh;object-fit:contain;border-radius:10px;border:1px solid #333a45;box-shadow:0 20px 70px rgba(0,0,0,.8);background:#141820;">
                <div style="color:#78828e;font-size:11px;">${emoLabel(emotion)}${hasBoth ? ' · click a tab to switch' : ''} · click anywhere to close</div>
            </div>`));
        root.addEventListener('click', close);
        document.body.appendChild(root);
        _overlay = root;
        _escHandler = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                close();
            }
        };
        document.addEventListener('keydown', _escHandler, true);

        root.querySelectorAll<HTMLElement>('.cp-tab').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const img = root.querySelector<HTMLImageElement>('#cp-img');
                if (img) img.src = btn.dataset.src as string;
                root.querySelectorAll<HTMLElement>('.cp-tab').forEach(b => {
                    const on = b === btn;
                    b.style.background = on ? '#2b1f42' : '#1d212a';
                    b.style.color = on ? '#d9baff' : '#9aa3b2';
                    b.style.borderColor = on ? '#4a3668' : '#333a45';
                });
            });
        });
    }

    function emoLabel(emotion: string): string {
        return emotion ? `showing: ${String(emotion).replace(/_/g, ' ')}` : '';
    }

    return { avatarFor, fullArtFor, artFor, artForNodeId, emotionOf,
             emotionKeyFor, emotionKeyForName, open, close };
})();

/*
 * Type declarations live below the first value statement on purpose: TypeScript
 * drops a file's leading JSDoc block when the first statement is type-only, and
 * `tools/js_module_index.py` reads `@module` out of the emitted `.js`.
 */

/** One entry of an expression pack: the profile and full renders for a key. */
interface ArtSlot {
    profile?: string;
    full?: string;
}

/** The art-bearing fields of a character graph node's properties. */
interface CharacterArtProps {
    expressions?: Record<string, ArtSlot> | null;
    profile_image?: string | null;
    image?: string | null;
}

interface CharacterArtNode {
    name?: string;
    properties?: CharacterArtProps | null;
}

interface CharacterArtPlayerLike {
    emotion?: { current?: string; expression?: string } | null;
}

interface CharacterArtResolved {
    name: string;
    emotion: string;
    profile: string;
    full: string;
}

interface PortraitOpenOptions {
    name?: string;
    nodeId?: string;
    props?: CharacterArtProps | null;
    emotionKey?: string;
    full?: string;
    profile?: string;
}

interface CharacterArtApi {
    avatarFor(props: CharacterArtProps | null | undefined, emotionKey?: string): string;
    fullArtFor(props: CharacterArtProps | null | undefined, emotionKey?: string): string;
    artFor(props: CharacterArtProps | null | undefined, emotionKey?: string): { profile: string; full: string };
    artForNodeId(nodeId: string): CharacterArtResolved;
    emotionOf(name: string): string;
    emotionKeyFor(player: CharacterArtPlayerLike | null | undefined): string;
    emotionKeyForName(name: string): string;
    open(opts?: PortraitOpenOptions): void;
    close(): void;
}
