/**
 * action-normalizer.js  -  Action schema translation and validation
 *
 * Converts structured LLM action fields {action, item, target, relation}
 * into the free-text command strings the backend expects, and validates
 * that the chosen actionWord is actually allowed.
 *
 * Load BEFORE agent-engine.js.
 *
 * @module agent/action-normalizer  -  LLM action → backend command translation
 * @contributes ActionNormalizer: field→command-string mapping plus actionWord validation
 * @powers Use / use on  -  turning the LLM's structured action JSON into a command the engine can execute
 * @relates used by agent-engine; mirrors the actionWord list advertised in the system prompt
 * @docs docs/virtualWorld/AI & Narration/Agent Engine.md
 */
// GENERATED: source is the sibling .ts. Do not hand-edit; run `npm run build:ts`.

// Local name differs from the global (`ActionNormalizer` is declared in
// types/globals.d.ts) so the two do not collide in the build's scope.
const ActionNormalizerModule = (() => {
    'use strict';

    const _registry = (window as unknown as { Actions?: { VALID_ACTIONS?: string[]; MATURE_ACTIONS?: string[]; VALID_SET?: Set<string>; MATURE_SET?: Set<string>; allActions?: (m: boolean) => Set<string> } }).Actions;
    const VALID_ACTIONS = _registry?.VALID_SET || new Set(_registry?.VALID_ACTIONS || [
        'do', 'go', 'dash', 'crawl', 'climb', 'jump', 'grab', 'escape', 'struggle',
        'open', 'close', 'take', 'get', 'pickup', 'drop', 'throw', 'toss', 'put', 'place', 'give', 'hand',
        'steal', 'use', 'eat', 'drink', 'examine', 'speak', 'say', 'look', 'inventory',
        'i', 'inv', 'stats', 'status', 'rest', 'sleep', 'fumble', 'toggle', 'attack',
        'manifest', 'vanish', 'relieve', 'read', 'search', 'inspect', 'check', 'light',
        'ignite', 'snatch', 'collect', 'hit', 'strike', 'punch', 'yell', 'shout',
        'whisper', 'scream', 'pick', 'wear', 'equip', 'remove', 'unequip', 'wait',
        'nothing', 'pause', 'stay', 'stand', 'listen', 'lead', 'approach',
        'stow', 'combine', 'split', 'craft', 'make', 'teach',
        'bind', 'enchant', 'fear', 'interest', 'write', 'inscribe',
        'use_on', 'consume', 'quaff', 'release', 'wake',
        'text', 'message', 'call', 'answer', 'hangup', 'stop',
        'hide', 'sneak', 'conceal', 'unhide', 'reveal',
        'swim', 'dive', 'flee', 'disengage', 'withdraw', 'disarm', 'frisk',
        'find', 'fix', 'treat', 'mount', 'ride', 'saddle', 'dismount',
        'recall', 'plan', 'replan', 'goal', 'schedule', 'offer', 'obligation',
        'name', 'label', 'guess'
    ]);

    // task-211: intimacy actionNames are only valid actions in mature worlds. Kept
    // out of the base set so non-mature scenarios never accept/emit them.
    const MATURE_ACTIONS = _registry?.MATURE_SET || new Set(_registry?.MATURE_ACTIONS || ['kiss', 'caress', 'lick', 'suck', 'bite', 'pinch', 'blow', 'tickle']);
    const INTENSITY_ADVERBS: Record<string, string> = { light: 'gently', firm: 'firmly' };

    function matureEnabled() {
        // MUST stay `window.config`, not bare `config`: the bare form throws
        // ReferenceError when config.js has not loaded (the unit sandbox never
        // loads it), where `window.config` is simply undefined. Rewriting it to
        // satisfy the type checker is what broke test_fear_actions.
        const cfg = (window as unknown as { config?: { matureContent?: boolean } }).config;
        return !!(cfg && cfg.matureContent);
    }

    let _matureCache: Set<string> | null = null;
    function allActions() {
        if (_registry && _registry.allActions) {
            return _registry.allActions(matureEnabled());
        }
        if (!matureEnabled()) return VALID_ACTIONS;
        if (!_matureCache) _matureCache = new Set([...VALID_ACTIONS, ...MATURE_ACTIONS]);
        return _matureCache;
    }

    /**
     * Why an action was refused. The categories are NOT interchangeable and
     * must never collapse into one generic failure:
     *
     *   - `schema_invalid`  - the model emitted a malformed payload. An
     *     ENGINE-side interface failure. Never reported as something the world
     *     did to the character.
     *   - `unknown_action`    - the command was well-formed but used a actionWord the
     *     engine does not implement. Also engine-side.
     *   - `empty`           - no action was chosen (speech-only turn).
     *
     * A well-formed command that the WORLD refuses (a locked door, a missing
     * item) is not in this list: that comes back from the backend as an
     * action result, not as a skip.
     */
    type ActionFailureCategory = 'schema_invalid' | 'unknown_action' | 'empty';

    interface ActionVerdict {
        ok: boolean;
        category: ActionFailureCategory;
        detail: string;
    }

    /**
     * A stringified object - the fingerprint of a model that nested its action
     * ("action": {"action":"take", ...}) before the normalizer could unwrap it.
     * It must never reach the world as a command.
     */
    function looksStringifiedObject(value: unknown): boolean {
        if (typeof value !== 'string') return false;
        const t = value.trim();
        return t === '[object Object]' || (t.startsWith('{') && t.endsWith('}'));
    }

    /**
     * Classify an action string. Distinguishes the three ways an action can
     * fail so the caller can report each honestly (task: the engine was
     * telling characters the house had supernatural rules when the real cause
     * was a malformed command).
     */
    function classifyAction(action: unknown, charName?: string): ActionVerdict {
        if (typeof action !== 'string' || action.trim() === '') {
            return { ok: false, category: 'empty', detail: 'no action given' };
        }
        const trimmed = action.trim();
        if (looksStringifiedObject(trimmed)) {
            return {
                ok: false,
                category: 'schema_invalid',
                detail: 'the action payload was a nested object, not a command string',
            };
        }
        if (trimmed.includes('command from') || trimmed.includes('your ') || trimmed.includes('your_') || trimmed.includes('](')) {
            return { ok: false, category: 'schema_invalid', detail: 'the action text was prose, not a command' };
        }
        const actionWord = trimmed.split(/\s+/)[0].toLowerCase();
        if (!allActions().has(actionWord)) {
            return { ok: false, category: 'unknown_action', detail: `"${actionWord}" is not an action you know how to take` };
        }
        if (charName) {
            const player = worldState.data?.players?.[charName];
            const area = player?.current_area ? worldState.areas?.[player.current_area] : null;
            if (area?.exits) {
                const exitNames = Object.keys(area.exits).map((exitName: string) => exitName.toLowerCase());
                if (exitNames.includes(trimmed.toLowerCase())) return { ok: true, category: 'empty', detail: '' };
            }
        }
        return { ok: true, category: 'empty', detail: '' };
    }

    /** Check whether an action string uses a supported actionWord or matches a known exit name. */
    function isValidAction(action: unknown, charName?: string) {
        if (typeof action !== 'string' || action.trim() === '') return false;
        const trimmed = action.trim();
        if (trimmed.includes('command from') || trimmed.includes('your ') || trimmed.includes('your_') || trimmed.includes('](')) return false;
        const actionWord = trimmed.split(/\s+/)[0].toLowerCase();
        if (allActions().has(actionWord)) return true;
        if (charName) {
            const player = worldState.data?.players?.[charName];
            const area = player?.current_area ? worldState.areas?.[player.current_area] : null;
            if (area?.exits) {
                const exitNames = Object.keys(area.exits).map(exitName => exitName.toLowerCase());
                if (exitNames.includes(trimmed.toLowerCase())) return true;
            }
        }
        return false;
    }

    /** Convert structured {action, item, target, relation} into a backend command string. */
    function normalizeStructuredAction(p: StructuredAction | null | undefined) {
        if (!p) return '';
        // Schema recovery: some models nest the action as an object
        // {"action": {"action":"take","item":"lighter"}} instead of a string.
        // Unwrap one level so the actionWord/item/target are recovered instead of
        // becoming "[object Object]".
        let src: Record<string, unknown> = p as Record<string, unknown>;
        if (p && typeof p.action === 'object' && p.action !== null) {
            const nested = p.action as Record<string, unknown>;
            if (typeof nested.action === 'string') {
                src = { ...p, ...nested };
            } else {
                // A nested object with no actionWord in it is not recoverable. Return
                // an empty command so the caller reports a schema error rather
                // than stringifying the object into the world.
                return '';
            }
        }
        const actionWord = String(src.action || '').trim();
        if (!actionWord) return '';
        const item = String(src.item || '').trim();
        const target = String(src.target || '').trim();
        const relation = String(p.relation || '').trim().toLowerCase() || 'on';
        // The object being acted on may land in either "item" (e.g. the LLM wrote
        // {"action":"examine","item":"front_door"}) or "target". Fall back to item for
        // any actionWord whose object is a thing/place/person so a missing "target" doesn't
        // silently degrade the action to a bare actionWord.
        const obj = target || item;
        const isPlain = /\s/.test(actionWord) || /^(use .* on |go |take |open |close |examine |attack |whisper |say |shout |scream )/.test(actionWord);
        if (isPlain) return actionWord;
        switch (actionWord) {
            case 'use': return item && target ? `use ${item} on ${target}` : (item ? `use ${item}` : 'use');
            case 'use_on':
            case 'write':
            case 'inscribe': {
                // task-433: a text payload becomes a quoted inscription
                // ("use ink pen on \"parchment\" \"hello\""), which is the only
                // form the command parser carries as `params`.
                const text = String(src.text || '').trim();
                if (item && target && text) {
                    const t = target.replace(/"/g, "'");
                    const x = text.replace(/"/g, "'");
                    return `use ${item} on "${t}" "${x}"`;
                }
                // task-196: amount for quantity ("use 2 eggs on pan").
                const amount = parseInt(String(src.amount ?? ''), 10);
                if (item && target && Number.isInteger(amount) && amount > 1) {
                    return `use ${amount} ${item} on ${target}`;
                }
                return item && target ? `use ${item} on ${target}` : (item ? `use ${item}` : 'use');
            }
            case 'go': case 'dash': case 'crawl': case 'climb': case 'jump': return obj ? `${actionWord} ${obj}` : actionWord;
            case 'approach': return obj ? `approach ${obj}` : actionWord;
            case 'open': case 'close': return (item || target) ? `${actionWord} ${item || target}` : actionWord;
            case 'take': case 'drop': case 'pickup': return item ? `${actionWord} ${item}` : actionWord;
            case 'throw': case 'toss': {
                const rel = ['to', 'over', 'through', 'at', 'into'].includes(relation) ? relation : 'to';
                return item && target ? `throw ${item} ${rel} ${target}` : (item ? `throw ${item}` : actionWord);
            }
            case 'put': case 'place': {
                const rel = ['on', 'under', 'beside', 'behind', 'at', 'in'].includes(relation) ? relation : 'on';
                return item && target ? `put ${item} ${rel} ${target}` : (item ? `put ${item}` : actionWord);
            }
            case 'give': case 'hand': return item && target ? `give ${item} to ${target}` : actionWord;
            case 'teach': return item && target ? `teach ${item} to ${target}` : actionWord;
            case 'eat': case 'consume': return (item || target) ? `eat ${item || target}` : 'eat';
            case 'drink': case 'quaff': return (item || target) ? `drink ${item || target}` : 'drink';
            case 'steal': return item && target ? `steal ${item} from ${target}` : (item ? `steal ${item}` : actionWord);
            case 'lead': return obj ? `lead ${obj}` : actionWord;
            case 'listen': case 'stand': return actionWord;
            case 'search': return (item || target) ? `search ${item || target}` : 'search';
            case 'examine': case 'read': case 'inspect': case 'check': return (item || target) ? `examine ${item || target}` : actionWord;
            case 'attack': {
                const where = String(src.where || '').trim();
                return where ? `attack ${obj} on ${where}` : (obj ? `attack ${obj}` : actionWord);
            }
            case 'kiss': case 'caress': case 'lick': case 'suck':
            case 'bite': case 'pinch': case 'blow': case 'tickle': {
                // task-211: intimacy actionNames carry body part + intensity.
                // Schema: {action:"kiss", target:"lydia", where:"neck", intensity:"light|normal|firm"}
                if (!matureEnabled()) return 'look';
                if (!obj) return actionWord;
                const where = String(src.where || '').trim();
                const intensity = String(src.intensity || 'normal').trim().toLowerCase();
                const adv = INTENSITY_ADVERBS[intensity] || '';
                const parts = [];
                if (adv) parts.push(adv);
                parts.push(actionWord, obj);
                if (where) parts.push('on', where);
                return parts.join(' ');
            }
            case 'grab': return obj ? `grab ${obj}` : actionWord;
            // task-610: person-directed actionNames the scene menu now drafts. Without
            // these cases the target was silently dropped (bare "wake"/"release").
            case 'wake': return obj ? `wake ${obj}` : actionWord;
            case 'release': return obj ? `release ${obj}` : actionWord;
            case 'fear': case 'interest': return obj ? `${actionWord} ${obj}` : actionWord;
            case 'escape': case 'struggle': return actionWord;
            case 'wear': case 'equip': return item ? `wear ${item}` : actionWord;
            case 'remove': case 'unequip': return item ? `remove ${item}` : actionWord;
            case 'rest': case 'sleep': {
                const dur = item && /^\d+$/.test(item) ? item : (target && /^\d+$/.test(target) ? target : '');
                return dur ? `${actionWord} ${dur}` : actionWord;
            }
            case 'whisper': case 'say': case 'shout': case 'scream': case 'speak': return actionWord;
            case 'toggle': case 'light': case 'ignite': case 'stow': case 'call':
            case 'craft': case 'make': case 'combine': case 'split':
            case 'disarm': case 'frisk': case 'find': case 'fix': case 'treat':
            case 'mount': case 'ride': case 'saddle': case 'dismount':
            case 'swim': case 'dive': case 'flee': case 'disengage': case 'withdraw':
            case 'hide': case 'sneak': case 'conceal': case 'unhide': case 'reveal':
            case 'recall': case 'plan': case 'replan': case 'goal': case 'schedule':
            case 'offer': case 'obligation': case 'name': case 'label': case 'guess':
            case 'stop': case 'answer': case 'hangup':
                return obj ? `${actionWord} ${obj}` : actionWord;
            case 'text': case 'message':
                return item && target ? `${actionWord} ${target} ${item}` : (obj ? `${actionWord} ${obj}` : actionWord);
            case 'look': case 'inventory': case 'i': case 'inv': case 'stats': case 'status': case 'wait': case 'nothing': case 'pause': case 'stay': case 'relieve': case 'fumble': case 'manifest': case 'vanish': case 'snatch': case 'collect': case 'hit': case 'strike': case 'punch': case 'yell': return actionWord;
            case 'bind': case 'enchant': {
                // task-242: agent-authored item trigger. Schema:
                //   {action:"bind", item:"<name>", when:"on_use|on_take|...", effect:"message|...", effect_params:{...}}
                // Command: `bind <item> <when>:<effect> [json params]`
                const when = String(src.when || src.trigger_type || 'on_use').trim();
                const effect = String(src.effect || src.effect_type || 'message').trim();
                const extra = src.effect_params && Object.keys(src.effect_params).length
                    ? ' ' + JSON.stringify(src.effect_params)
                    : '';
                return item ? `bind ${item} ${when}:${effect}${extra}` : actionWord;
            }
            default: return actionWord;
        }
    }

    /**
     * The text a character is told when their command was refused.
     *
     * This is POLICY, and it lives next to the classifier that produces the
     * category so the two cannot drift. The wording matters: a malformed
     * command is an ENGINE-side refusal, and the old blanket "You try to X,
     * but you can't do that" made characters invent supernatural barriers to
     * explain a malformed JSON payload. The character is told what actually
     * happened - the command never reached the world.
     *
     * A well-formed command the WORLD refuses (a locked door) is not here:
     * that comes back from the backend as an action result.
     */
    function rejectionText(category: string, rejectedAction: string): string {
        if (category === 'schema_invalid') {
            return 'Your command was malformed, so it never reached the world. Nothing happened.';
        }
        if (category === 'empty') {
            return 'You did not act.';
        }
        return `You tried to ${rejectedAction}, but that is not something you know how to do. Nothing happened.`;
    }

    /** Canonical optional speech delivery tones (mirrors engine/speech_tone.py). */
    const SPEECH_TONES = ['warm', 'teasing', 'sarcastic', 'cold', 'hostile', 'serious', 'apologetic', 'guarded'] as const;
    const TONE_ALIASES: Record<string, string> = {
        warm: 'warm', warmly: 'warm', gentle: 'warm', gently: 'warm', kind: 'warm', soft: 'warm', affectionate: 'warm', reassuring: 'warm',
        teasing: 'teasing', teasingly: 'teasing', playful: 'teasing', playfully: 'teasing', joking: 'teasing', banter: 'teasing',
        sarcastic: 'sarcastic', sarcastically: 'sarcastic', ironic: 'sarcastic', dry: 'sarcastic', dryly: 'sarcastic', snarky: 'sarcastic', condescending: 'sarcastic', patronizing: 'sarcastic', mocking: 'sarcastic',
        cold: 'cold', coldly: 'cold', flat: 'cold', flatly: 'cold', detached: 'cold', dismissive: 'cold', curt: 'cold', icy: 'cold',
        hostile: 'hostile', sharp: 'hostile', sharply: 'hostile', harsh: 'hostile', snapping: 'hostile', aggressive: 'hostile', angry: 'hostile', bitter: 'hostile',
        serious: 'serious', seriously: 'serious', grave: 'serious', earnest: 'serious', urgent: 'serious', firm: 'serious', stern: 'serious',
        apologetic: 'apologetic', apologetically: 'apologetic', sorry: 'apologetic', contrite: 'apologetic', hesitant: 'apologetic', sheepish: 'apologetic',
        guarded: 'guarded', guardedly: 'guarded', defensive: 'guarded', tense: 'guarded', wary: 'guarded', evasive: 'guarded',
    };
    const TONE_ADVERBS: Record<string, string> = {
        warm: 'warmly',
        teasing: 'teasingly',
        sarcastic: 'sarcastically',
        cold: 'coldly',
        hostile: 'sharply',
        serious: 'seriously',
        apologetic: 'apologetically',
        guarded: 'guardedly',
        mocking: 'in a sharp, mocking tone',
        strained: 'in a strained, forced tone',
    };

    function normalizeSpeechTone(raw: unknown): string | null {
        if (raw == null) return null;
        const s = String(raw).trim().toLowerCase();
        if (!s || s === 'none' || s === 'null' || s === 'neutral' || s === 'plain' || s === 'normal' || s === 'default') return null;
        if (TONE_ALIASES[s]) return TONE_ALIASES[s];
        const tokens = s.match(/[a-z]+/g) || [];
        for (const tok of tokens) {
            if (TONE_ALIASES[tok]) return TONE_ALIASES[tok];
        }
        return null;
    }

    /** Extract optional speech delivery tone from a parsed response object. */
    function extractSpeechTone(p: StructuredAction | null | undefined): string | null {
        if (!p) return null;
        return normalizeSpeechTone(p.tone ?? p.speech_tone ?? p.speechTone);
    }

    /** Perceived tone -> natural spoken delivery phrase for stream / room context. */
    function toneAdverb(tone: string | null | undefined): string {
        if (!tone) return '';
        return TONE_ADVERBS[String(tone).trim().toLowerCase()] || '';
    }

    /** Extract speech text + volume + optional delivery tone from a parsed response object. */
    function extractSpeechVolume(p: StructuredAction | null | undefined): { speech: unknown; volume: string; tone: string | null } {
        if (!p) return { speech: null, volume: 'say', tone: null };
        let speech: unknown = null;
        let volume = 'say';
        const normVol = (v: unknown) => {
            const s = String(v || '').toLowerCase();
            if (s === 'whisper' || s === 'shout' || s === 'scream' || s === 'sing') return s;
            if (s === 'speak' || s === 'talk') return 'say';
            return 'say';
        };
        if (p.speech != null && p.speech !== '') { speech = p.speech; volume = normVol(p.volume); }
        else if (p.whisper != null) { speech = p.whisper; volume = 'whisper'; }
        else if (p.say != null) { speech = p.say; volume = normVol(p.volume); }
        else if (p.shout != null) { speech = p.shout; volume = 'shout'; }
        else if (p.scream != null) { speech = p.scream; volume = 'scream'; }
        const tone = speech != null && speech !== '' ? extractSpeechTone(p) : null;
        return { speech, volume, tone };
    }

    /** Volume → actionWord for event stream labels. */
    function volAction(volume: string): string {
        return VOL_ACTIONS[volume || 'say'] || 'says';
    }

    return {
        SPEECH_TONES,
        isValidAction,
        classifyAction,
        looksStringifiedObject,
        rejectionText,
        normalizeStructuredAction,
        normalizeSpeechTone,
        extractSpeechTone,
        toneAdverb,
        extractSpeechVolume,
        volAction
    };
})();

(window as unknown as { ActionNormalizer: typeof ActionNormalizerModule }).ActionNormalizer = ActionNormalizerModule;

const VOL_ACTIONS: Record<string, string> = { whisper: 'whispers', say: 'says', sing: 'sings', shout: 'shouts', scream: 'screams' };

// Declared below the first value statement on purpose: TypeScript drops a
// file's leading JSDoc block when the first statement is type-only, which would
// strip the `@module` header tools/js_module_index.py reads.
interface StructuredAction {
    action?: unknown;
    item?: unknown;
    target?: unknown;
    relation?: unknown;
    text?: unknown;
    amount?: unknown;
    where?: unknown;
    intensity?: unknown;
    when?: unknown;
    trigger_type?: unknown;
    effect?: unknown;
    effect_type?: unknown;
    effect_params?: Record<string, unknown>;
    speech?: unknown;
    volume?: unknown;
    whisper?: unknown;
    say?: unknown;
    shout?: unknown;
    scream?: unknown;
    [key: string]: unknown;
}
