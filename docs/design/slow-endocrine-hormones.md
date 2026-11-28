# Slow Endocrine Layer (Hormones) - Design Specification

## 1. Purpose and Non-Goals

VirtualWorld already models fast physiological reactions and long-term psychological continuity, but it lacks a **medium-timescale (hours-to-days) endocrine layer** between them:

```mermaid
flowchart LR
    A["Seconds - Minutes\nAutonomic (8 channels)\n+ Acute Emotion Matrix"] -->|"sustained threat / exertion"| B["Hours - Days\nSlow Endocrine Layer\ncortisol · melatonin · oxytocin · endorphins"]
    C["World Clock + Light\n+ Relationships + Touch\n+ Reproductive Cycle"] -->|"circadian / social / phase"| B
    B -->|"vulnerability_load\nsleep quality\nfear damping\npain masking"| A
    B -->|"sleep pressure\nBackgroundSimulation"| D["Vitals & Activities\nEnergy · Sanity · Sleep"]
    E["Days - Months\nMemories · Relationships · Traits"] <-->|"trust / trauma history"| B
```

### Strict Anti-Duplication Rules

Every hormone is evaluated against existing systems so VirtualWorld never maintains two sources of truth:

| Biological Hormone | Existing ViWo System | Decision |
|---|---|---|
| **Adrenaline** (epinephrine) | `Player.emotion_matrix.autonomic["heart_rate"]`, `breathing`, `muscle_tension` with `AUTONOMIC_INERTIA_DECAY` (`engine/emotion_matrix/schema.py`) | **Do not duplicate.** Adrenaline already lives in `autonomic`. |
| **Dopamine** | `engine/novelty.py`, `Entertainment` vital, GIMP goals | **Do not duplicate.** |
| **Serotonin** | `regulation_capacity`, `FAMILY_BASELINES` (`engine/emotion_matrix/`) | **Do not duplicate.** |
| **Estrogen / Progesterone / Testosterone** | `engine/reproductive_cycle.py` (`task-928`: follicular / ovulation / heat / luteal / menstrual phases) | **Keep phase-based.** Couple cycle phases into `cortisol` sensitivity and `oxytocin` responsiveness instead of simulating raw pg/mL curves. |
| **Cortisol** | Partially approximated by instantaneous `vulnerability_load`, no multi-hour/multi-day stress hangover | **Add (`cortisol`, 0..100).** |
| **Melatonin** | Missing; `Energy` drains linearly without clock-hour or light-driven sleep pressure | **Add (`melatonin`, 0..100).** |
| **Oxytocin** | Missing; `relationships` track closeness/trust, but trusted presence or touch does not chemically buffer stress | **Add (`oxytocin`, 0..100).** |
| **Endorphins** | Partially approximated by `numbness_ticks`, not coupled to combat exertion or acute pain | **Add (`endorphins`, 0..100, lightweight).** |

---

## 2. Data Model (`Player.hormones`)

Stored as a flat dict on `Player` (default initialized in `Player.__init__`, serialized in `WorldSerializer._serialize_player` / `_deserialize_player` in `engine/serialization.py`):

```python
DEFAULT_HORMONES = {
    "cortisol": 15.0,    # 0..100 (resting baseline ~15; >60 chronic strain; >80 wired/frayed)
    "melatonin": 10.0,   # 0..100 (circadian target driven by local hour + ambient light)
    "oxytocin": 15.0,    # 0..100 (resting baseline ~15; rises with trusted presence/touch/comfort)
    "endorphins": 5.0,   # 0..100 (acute pain/exertion/laughter buffer; decays in 20-60 min)
}
```

### Non-Living & Species Gate

Reuses `species_autonomic_mode(player)` from `engine/emotion_matrix/autonomic.py`:
- `undead`, `ghost`, `construct`, or `player.state == "dead"`: endocrine updates are skipped and channels remain inert (`0.0`).
- Nocturnal species/traits (e.g., `nocturnal`, `goblin` if tagged nocturnal): phase-shift the `melatonin` circadian curve by +12 hours so night dwellers feel alert at night and sleepy at midday.

---

## 3. Channel Physics and Equations

All updates run deterministically (zero LLM calls) once per turn cycle in `TickManager.tick_turn()` and across `timeskip` / `fork-soak` intervals using exponential relaxation so any step size `dt_min` (5 minutes or 12 hours) stays numerically stable:

```python
alpha = 1.0 - math.exp(-dt_min / tau_min)
value = value + (target - value) * alpha
```

### 3.1 Cortisol (Slow Stress / HPA Axis)
- **Timescale:** fast rise (`tau_rise = 45 min`), slow decay (`tau_decay = 480 min` / 8 hours; slower still if `Energy < 30` or unresolved rumination).
- **Inputs (raises `cortisol`):**
  - Sustained `autonomic["heart_rate"] >= 40` or acute `fear` / `anger` / `shame` / `guilt` >= 40 in `emotion_matrix.families`.
  - Severe vital deficits (`Hunger >= 80`, `Thirst >= 80`, `HP / Max_HP < 0.5`, `hypothermia`, `frightened`).
  - Luteal / menstrual phase modifier from `engine/reproductive_cycle.py` (+5..10 baseline sensitivity).
- **Clearance (lowers `cortisol`):**
  - Deep sleep (`activity.type == "sleeping"`): 2.0x faster clearance.
  - High `oxytocin` (`>= 45`): dampens cortisol rise by up to 35% and accelerates clearance by up to 1.6x.
  - Safe resting / meditation (`activity.type in ("resting", "meditating", "bathing")`).

### 3.2 Melatonin (Circadian Sleep Pressure)
- **Timescale:** tracks circadian target with `tau = 90 min`.
- **Inputs:**
  - Local clock hour `h` from `world.datetime_for_tick(world.time_ticks)` (shifted by 12h for nocturnal traits).
  - Baseline circadian curve: low (`~10`) from 08:00 to 19:00, ramps smoothly after 20:00, peaks (`~85`) between 23:30 and 04:30, drops sharply after 06:30.
  - **Light coupling** (`world.lighting.get_ambient_light(area_id, env)`):
    - Bright daylight / high light (`>= 70`) suppresses melatonin target by up to `-25`.
    - Darkness (`<= 20`) during evening/night boosts melatonin target by `+10`.
  - **Cortisol antagonism:** high `cortisol >= 65` suppresses effective sleep onset (wired-and-tired state) by offsetting melatonin sleep comfort.

### 3.3 Oxytocin (Social Soothing & Bonding Buffer)
- **Timescale:** rises over `tau_rise = 20 min`, decays over `tau_decay = 180 min` (3 hours).
- **Inputs (raises `oxytocin`):**
  - Sharing a room with a character whose `relationships[other]` has high `closeness >= 40` or `trust >= 40` (gentle steady rise toward 45-65).
  - Positive physical touch / comfort / warm speech / intimacy actions (e.g., hug, hold hand, comfort, tend wound, warm tone in `speech.py` / `action_handlers.py`): immediate pulse `+12..+25`.
  - Estrus / heat phase in `reproductive_cycle.py`: slightly higher responsiveness to trusted presence.
- **Inputs (suppresses `oxytocin`):**
  - Active betrayal, hostile speech from a trusted person, or severe `frightened` + isolation.

### 3.4 Endorphins (Acute Exertion / Pain / Laughter Buffer)
- **Timescale:** rapid pulse, decays over `tau_decay = 35 min`.
- **Inputs:**
  - Combat / `dash` / heavy physical exertion, acute injury shock (`HP` drop), or positive laughter / `happiness` spike.
- **Effect:**
  - Temporarily masks moderate pain / injury penalty during crisis (so a wounded character can still flee or fight for a few turns before the crash hits when endorphins drop).

---

## 4. Integration Points (Coexistence Map)

| Existing File / Symbol | How Endocrine Hooks In |
|---|---|
| `engine/hormones.py` (new) | Single owner of `DEFAULT_HORMONES`, `tick_hormones(player, world, dt_min)`, `pulse_hormone(player, name, delta)`, and `render_hormone_somatic_cues(player)`. |
| `engine/tick_manager.py` (`TickManager.tick_turn`) | Calls `tick_hormones(player, self.gs, elapsed_minutes)` once per turn cycle for each active living character (respecting `entity_exists_at`). During sleeping, scales `SLEEP_ENERGY_REGEN` and `Sanity` recovery by `(1.0 - 0.35 * cortisol_excess) * (1.0 + 0.15 * melatonin_depth)`. |
| `engine/emotion_matrix/autonomic.py` (`compute_vulnerability_load`) | Adds `+0.00..+0.22` vulnerability load when `cortisol >= 55` (`"lingering tension"`) and subtracts `0.05..0.12` calming buffer when `oxytocin >= 55`. |
| `engine/emotion_matrix/autonomic.py` (`render_own_body_prompt`) | Appends at most 1-2 short lived-body sentences from `render_hormone_somatic_cues(player)` when a channel crosses threshold. Zero raw numbers, zero hormone names (`Interiority & Subtext.md`). |
| `engine/background_simulation.py` (`_act` / `_sleep`) | Uses `melatonin >= 65` to lower `REST_SEEK_ENERGY` threshold so background NPCs naturally go to bed at night instead of staying awake until `Energy` hits 0. |
| `engine/serialization.py` (`_serialize_player`, `_deserialize_player`) | Persists `player.hormones` (automatically round-tripped by saves, `TimelineManager` checkpoints, and `fork-soak`). |
| `routes/action_handlers.py` / `engine/speech.py` | Fires small `pulse_hormone` calls on comfort/touch/warm-speech (`oxytocin`), combat/dash/injury (`endorphins`, `cortisol`). |
| `static/js/inspector/mind-view.ts` | Optional compact author-only readout bars (Cortisol / Melatonin / Oxytocin / Endorphins) inside Mind -> Physiology; never injected into LLM prompts. |

---

## 5. Prompt Interiority Rules (`Interiority & Subtext.md`)

Characters **never** see clinical labels (`"Cortisol: 78"`, `"Melatonin: 82"`). Only concrete bodily sensations appear when thresholds are crossed:

- **`cortisol >= 65` (wired / chronic stress):** *"A tight, frayed edge lingers behind your eyes; even the quiet feels brittle."*
- **`cortisol >= 65` + `melatonin >= 65` (wired and tired):** *"Your eyelids feel heavy with the hour, yet your nerves refuse to let go."*
- **`melatonin >= 70` (circadian sleepiness):** *"A warm, heavy drag settles behind your eyes; the late hour is pulling at you."*
- **`oxytocin >= 55` (soothed by trusted presence):** *"Some of the tightness in your chest eases; having someone you trust nearby steadies your breathing."*
- **`endorphins >= 50` (crisis numbness / exertion rush):** *"A dull, buzzing heat blunts the sharpest sting of exertion and bruises for the moment."*

---

## 6. Phased Implementation Plan

1. **Phase 1 - Core Module & Persistence:** Create `engine/hormones.py`, add `Player.hormones` in `player.py`, wire `WorldSerializer` round-trip, and call `tick_hormones()` in `TickManager.tick_turn()`. Add unit tests (`tests/test_hormones.py`) covering rise/decay across 5-min turns and 24-hour timeskips, nocturnal shift, and undead/construct gating.
2. **Phase 2 - Simulation Coupling:** Wire `cortisol` and `oxytocin` into `compute_vulnerability_load()` (`engine/emotion_matrix/autonomic.py`), sleep quality in `TickManager.tick_turn()`, circadian bedtime nudges in `BackgroundSimulation`, and event pulses in `speech.py` / combat / touch actions.
3. **Phase 3 - Interiority & Inspector UI:** Wire `render_hormone_somatic_cues()` into `render_own_body_prompt()` (enforcing zero clinical jargon) and add an author-only Physiology bar group in `static/js/inspector/mind-view.ts`.
