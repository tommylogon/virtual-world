/**
 * tools/unit/run.cjs  -  zero-dependency unit test runner for browser-global JS modules.
 *
 * The sandbox's global object IS `window` (exactly like a browser classic
 * script), so modules written as `window.Foo = ...` resolve their bare
 * cross-module references naturally.
 *
 * Test files call the injected globals:
 *   test('name', () => { ... });
 *   assertEq(got, want, 'label');  assertTrue/assertFalse(v, 'label');
 *
 * Usage:  node tools/unit/run.cjs        (exit 0 = green, 1 = failures)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const UNIT_DIR = __dirname;

// The window object doubles as the vm global  -  browser semantics.
const win = {
    console,
    AbortController,
    AbortSignal,
    // browser globals used by shared helpers but absent from a bare vm context
    URL, URLSearchParams,
    // stubs used by plan-tracker.js
    worldState: { data: { time_ticks: 0 } },
    // llm-client.js reads these as bare globals (`VW?.events?.log`, `config?.`)
    // inside its methods. Both are feature-detected with optional chaining, so
    // empty objects exercise the real code path without pulling in config.js
    // (which needs the DOM) or the event-stream singleton.
    VW: {},
    config: {},
    Lit: { html: (strings, ...values) => strings.join('') },
    // A real (tiny) bus, not a no-op: turn-feed's ring subscribes to 'log' and
    // silently installs nothing when `on` is missing, so a log-only stub would
    // make its filtering tests pass for the wrong reason. The real
    // event-stream.js cannot be loaded here  -  its EventBus constructor pulls in
    // the DOM-heavy StreamTurnCards.
    events: (() => {
        const subs = new Map();
        return {
            log(text, className, meta, actor) {
                const payload = { text, className, meta, actor: actor || null };
                for (const cb of subs.get('log') || []) cb(payload);
            },
            on(name, cb) {
                if (!subs.has(name)) subs.set(name, []);
                subs.get(name).push(cb);
            },
            off(name, cb) {
                const list = subs.get(name) || [];
                const i = list.indexOf(cb);
                if (i >= 0) list.splice(i, 1);
            },
            trackPhase: () => {},
            trackAction: () => {},
        };
    })(),
    // test API (populated below)
    test: null,
    assertEq: null,
    assertTrue: null,
    assertFalse: null,
    // Test affordance for reading repo files from inside the vm sandbox, where
    // `require` does not exist. Guard tests that check the *sources* (rather
    // than a runtime registry) use these; nothing under test reads a file.
    __readFile: (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'),
    __exists: (rel) => fs.existsSync(path.join(ROOT, rel)),
    __listDir: (rel) => fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })
        .map((d) => (d.isDirectory() ? d.name + '/' : d.name)),
    // `vm` contexts do not inherit the host's timers, and several modules
    // schedule work (a layout redraw, a debounce). Synchronous stubs keep a test
    // from having to care: nothing under test depends on the delay.
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    queueMicrotask: (fn) => { fn(); },
    // help-center.js runs `init()` at load, which installs document listeners and
    // reads the seen-flags out of localStorage. Neither exists in a bare vm
    // context, so both are stubbed permissively: a fake element absorbs any
    // createElement/appendChild chain and the listener registrations are no-ops.
    // Nothing under test touches the DOM  -  the registry is plain data.
    localStorage: {
        _v: new Map(),
        getItem(k) { return this._v.has(k) ? this._v.get(k) : null; },
        setItem(k, val) { this._v.set(k, String(val)); },
        removeItem(k) { this._v.delete(k); },
    },
    storage: {
        _map: new Map(),
        async getConfig(k) { return this._map.has(k) ? this._map.get(k) : null; },
        async setConfig(k, v) { this._map.set(k, String(v)); },
        async getProfile() { return null; },
        async saveProfile() {},
        async getProfiles() { return []; },
    },
    document: {
        readyState: 'complete',
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
        createElement: () => makeStubEl(),
        createElementNS: () => makeStubEl(),
        head: makeStubEl(),
        body: makeStubEl(),
    },
};
function makeStubEl() {
    const el = {
        style: {}, dataset: {}, classList: { add: () => {}, remove: () => {} },
        children: [], textContent: '', innerHTML: '', className: '',
        setAttribute() {}, getAttribute: () => null, removeAttribute() {},
        appendChild(c) { this.children.push(c); return c; },
        removeChild() {}, remove() {}, insertBefore(c) { this.children.push(c); return c; },
        addEventListener() {}, removeEventListener() {},
        querySelector: () => null, querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
        scrollIntoView() {},
    };
    return el;
}
win.window = win;
vm.createContext(win);

function load(relPath) {
    const fullPath = path.join(ROOT, relPath);
    if (!fs.existsSync(fullPath)) return;
    const src = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(src, win, { filename: relPath });
}

// ── test API ──
const tests = [];
let currentFile = '';
win.test = (name, fn) => tests.push({ file: currentFile, name, fn });
win.assertEq = (got, want, label) => {
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g !== w) throw new Error(`${label || 'assertEq'}: got ${g}, want ${w}`);
};
win.assertTrue = (value, label) => {
    if (!value) throw new Error(`${label || 'assertTrue'}: expected truthy, got ${value}`);
};
win.assertFalse = (value, label) => {
    if (value) throw new Error(`${label || 'assertFalse'}: expected falsy, got ${value}`);
};

// ── load production modules (browser-global style) ──
load('static/js/shared/json-utils.js');
load('static/js/shared/json-schemas.js');
load('static/js/shared/item-containment.js');
load('static/js/shared/scope-options.js');
load('static/js/shared/trigger-suggest-ai.js');
// trigger-types.js must precede trigger-graph.js: the action node reads the
// behavior action catalog from window.TriggerTypes at RENDER time (task-388
// Phase 3), and trigger-graph.js falls back to an empty catalog when it is
// absent, which would make the round-trip tests vacuously pass.
load('static/js/shared/trigger-types.js');
load('static/js/shared/trigger-def.js');
load('static/js/shared/trigger-graph.js');
load('static/js/shared/trigger-editor.js');
load('static/js/agent/vital-thresholds.js');
load('static/js/agent/simultaneous.js');
load('static/js/agent/sim-round.js');
load('static/js/agent/turn-queue.js');
const unitWorldStateStub = win.worldState;
load('static/js/world-state.js');
win.worldState = unitWorldStateStub;
load('static/js/agent/actions.generated.js');
load('static/js/agent/action-normalizer.js');
load('static/js/agent/response-parser.js');
load('static/js/agent/turn-feed.js');
load('static/js/agent/plan-grounding.js');
load('static/js/agent/plan-manager.js');
load('static/js/agent/action-tiers.js');
load('static/js/agent/turn-scene-view.js');
load('static/js/agent/turn-you-strip.js');
load('static/js/agent/turn-minimap.js');
load('static/js/agent/human-turn-composer.js');
load('static/js/llm-client.js');
load('static/js/commons/commons-api.js');
load('static/js/commons/commons-state.js');
load('static/js/commons/commons-agent.js');
load('static/js/agent/plan-tracker.js');
load('static/js/agent/involuntary.js');
load('static/js/character-art.js');
load('static/js/inspector/sprite-sheet-geometry.js');
load('static/js/inspector/sprite-sheet.js');
load('static/js/inspector/doc-panel.js');
load('static/js/inspector/helpers.js');
load('static/js/inspector/inspector-view-base.js');
load('static/js/shared/components/ui-primitives.js');
load('static/js/inspector/components.js');
// paperdoll-view.js only touches worldState/Lit at call time; its face filter
// (areasForFacing) and navigate render are driven by tools/unit/test_paperdoll_facing.js.
load('static/js/inspector/paperdoll-view.js');
load('static/js/inspector/persona-view.js');
load('static/js/inspector/mind-view.js');
// agent-view.js reads InspectorHelpers.esc at eval time, so helpers.js must
// come first. Its generators are plain async functions over injectable globals
// (llmClient / ApiClient / worldState), which is what the tag-generation tests
// drive.
load('static/js/inspector/agent-view.js');
// auto-dress-modal.js is loaded after agent-view.js because _autoDress calls
// window.AutoDressModal at click time (not at eval time), but grouping first
// keeps the load order matching the template's script order.
load('static/js/inspector/auto-dress-modal.js');
load('static/js/inspector/entity-editor.js');
load('static/js/agent/prompt-builder/helpers.js');
load('static/js/agent/threat-detector.js');
load('static/js/agent/prompt-builder/character-state.js');
load('static/js/agent/prompt-builder/memory-context.js');
load('static/js/agent/prompt-builder/context-sections.js');
load('static/js/agent/prompt-builder/schema-fragments.js');
load('static/js/agent/prompt-builder/conversation-context.js');
// turn-prompts.js only needs window.PromptBuilder at eval time; its phase
// builders reach for the other prompt-builder modules at call time. Loading it
// makes the prompt-section helpers (e.g. summaryLine, task-479) unit-testable.
load('static/js/agent/prompt-builder/contextual-actions.js');
load('static/js/agent/prompt-builder/turn-prompts.js');
load('static/js/agent/prompt-builder/system-prompt.js');
load('static/js/agent/prompt-builder/room-context.js');
load('static/js/agent/action-interpreter.js');
// capture.js - the shared "what would this character's turn prompt be?"
// capture used by the benchmark harnesses. It only reaches the other
// prompt-builder modules at call time, so it loads after them.
load('static/js/agent/prompt-builder/capture.js');
load('static/js/context-window.js');
load('static/js/nl-editor/staging.js');
load('static/js/nl-editor/diff.js');
load('static/js/nl-editor/tools.js');
load('static/js/nl-editor/budget.js');
load('static/js/nl-editor/agent-loop.js');
load('static/js/graph/physics.js');
load('static/js/graph/overlays.js');
load('static/js/graph/graph-background.js');
load('static/js/graph/graph-export.js');
load('static/js/graph/event-handlers.js');
load('static/js/graph/tooltips.js');
load('static/js/graph/separation.js');
load('static/js/graph/relative-layout.js');
load('static/js/graph/layout-engine.js');
load('static/js/graph/toolbar.js');
load('static/js/graph/scope-tree.js');
load('static/js/soak/soak-format.js');
load('static/js/soak/soak-charts.js');
load('static/js/soak/soak-spacetime.js');
load('static/js/ui/timeskip.js');
// The Play Mode stream sandbox is a plain collaborator over the stream bus's
// fields plus a fake `#event-stream` element; it touches the DOM only when
// entered, so it loads bare. tools/unit/test_play_mode_stream.js drives it.
load('static/js/stream/stream-sandbox.js');
// The event-log export projections/renderers are plain functions over the DOM +
// plain records; the fake element in test_event_log_export.js drives it.
load('static/js/ui/event-log-export.js');
// Loads after the document/localStorage stubs above; its `init()` only installs
// listeners, so the registry it exports is intact for the guard test.
load('static/js/ui/help-center.js');
load('static/js/worldpainter/grid-model.js');
// Pure card/prose pre-parse + prompt builder for the Persona import
// (task-843): no DOM, no network  -  loads cleanly in this sandbox.
load('static/js/character-import.js');
load('static/js/api.js');
load('static/js/audio.js');
load('static/js/inspector/lore-view.js');
load('static/js/inspector/area-view.js');
load('static/js/inspector/item-view.js');
load('static/js/inspector/way-view.js');
load('static/js/inspector/memory-view.js');
load('static/js/inspector/behaviors-view.js');
load('static/js/ui/settings-view.js');

// ── discover + run test files ──
const filterArg = process.argv[2] ? path.basename(process.argv[2]) : null;
const testFiles = fs.readdirSync(UNIT_DIR).filter(f => /^test_.*\.js$/.test(f) && (!filterArg || f.includes(filterArg))).sort();
for (const file of testFiles) {
    currentFile = file;
    const src = fs.readFileSync(path.join(UNIT_DIR, file), 'utf8');
    vm.runInContext(src, win, { filename: `tools/unit/${file}` });
}

let passed = 0;
const failures = [];
// Async test support: `await t.fn()` is a no-op for a sync test and lets a
// module whose mechanism is a promise (the LLM tag generators) assert
// *after* the round-trip instead of racing the runner.
(async () => {
    for (const t of tests) {
        try {
            await t.fn();
            passed++;
            console.log(`  ok  ${t.file} :: ${t.name}`);
        } catch (err) {
            failures.push({ t, err });
            console.error(`FAIL  ${t.file} :: ${t.name}\n      ${err.message}`);
        }
    }

    console.log(`\n${passed} passed, ${failures.length} failed (${testFiles.length} test files)`);
    process.exit(failures.length ? 1 : 0);
})();
