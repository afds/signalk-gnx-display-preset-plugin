# signalk-gnx-display-preset-plugin

[![npm version](https://img.shields.io/npm/v/signalk-gnx-display-preset-plugin.svg)](https://www.npmjs.com/package/signalk-gnx-display-preset-plugin)
[![npm downloads](https://img.shields.io/npm/dm/signalk-gnx-display-preset-plugin.svg)](https://www.npmjs.com/package/signalk-gnx-display-preset-plugin)

Signal K plugin that automatically switches Garmin GNX display presets based on configurable condition expressions evaluated against Signal K data paths.

## Use case

When racing, different display layouts are useful at different times — a countdown timer during the start sequence, upwind instruments when beating, downwind instruments when running. This plugin monitors Signal K paths and sends NMEA 2000 commands to your GNX display to switch presets automatically.

## Requirements

- A Signal K server with an NMEA 2000 connection that can transmit, on the same network as the GNX display.
- For the default racing profile:
  - `navigation.racing.status`. This path is not part of the Signal K specification. [signalk-garmin-race-timer-plugin](https://github.com/afds/signalk-garmin-race-timer-plugin) ([npm](https://www.npmjs.com/package/signalk-garmin-race-timer-plugin)) publishes it from a Garmin race timer on the NMEA 2000 network, with the values `countdown`, `countdownPaused`, `racing` and `raceFinished`. Without it, or another source of the same values, the default profile always selects the Sailing preset.
  - `environment.wind.angleTrueWater`, the true wind angle in radians, negative to port. If your instruments do not send it, [signalk-derived-data](https://github.com/SignalK/signalk-derived-data) can calculate it.

Profiles that use other paths do not need the race timer plugin. For example, [signalk-racer](https://github.com/gregw/signalk-racer) can be used instead, with the built-in [`signalk-racer` profile](#using-with-signalk-racer).

## Configuration

| Setting | Default | Description |
|---|---|---|
| Source Address | `0` | NMEA 2000 source address (0-253) for preset commands (CAN gateway may override) |
| Active Profile | `default` | Name of the profile to activate |
| Debounce (ms) | `1000` | Delay before evaluating after a path updates. While updates keep arriving, the delay is at most twice this value |
| Profiles | see below | Array of profile configurations; the built-in [`default`](#default-profile) and [`signalk-racer`](#using-with-signalk-racer) profiles are used when none are configured |

### Profiles and presets

Each profile contains exactly 4 presets (matching the 4 GNX display preset slots). Each preset has a name and a `when` expression. Presets are evaluated in order — the first match wins.

### Condition expressions

Each preset's `when` field accepts a human-readable expression string:

```
navigation.racing.status == 'racing' AND environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)
```

#### Operators

| Operator | Example | Description |
|---|---|---|
| `==` | `path == 'value'` | Equals (string or number) |
| `!=` | `path != 'value'` | Not equals |
| `>` | `path > 10` | Greater than |
| `<` | `path < 10` | Less than |
| `>=` | `path >= 10` | Greater than or equal |
| `<=` | `path <= 10` | Less than or equal |
| `BETWEEN(min, max [, hysteresis])` | `path BETWEEN(-90, 90, 5)` | Value >= min and <= max (inclusive) |
| `OUTSIDE(min, max [, hysteresis])` | `path OUTSIDE(-90, 90, 5)` | Value < min or > max |

#### Hysteresis (optional)

`BETWEEN` and `OUTSIDE` accept an optional third argument — a non-negative deadband that widens the accepted range *while the preset is already active*. The entry threshold stays strict; the exit threshold becomes sticky. This prevents rapid flapping between presets when a value oscillates around a boundary.

Example — Upwind preset is entered within ±80° and stays active until the wind angle drifts past ±100°:

```
environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)
```

The `deg` suffix works for the hysteresis argument too, since the tokenizer converts degrees to radians uniformly.

Because the first match wins, a preset's hysteresis has no effect at a boundary where an earlier preset already matches. In the default profile only Upwind needs it: Downwind takes over past ±100°, and Upwind again within ±80°. In between, the current preset stays, so wind noise on a beam reach does not make the display flap.

Hysteresis is currently supported only on `BETWEEN` and `OUTSIDE`. Other comparison operators (`>`, `<`, `>=`, `<=`) do not accept a hysteresis argument.

#### Logic

| Keyword | Description |
|---|---|
| `AND` | Both sides must be true |
| `OR` | Either side must be true |
| `NOT` | Inverts the following expression |
| `( )` | Group expressions to override precedence |

Precedence: `NOT` > `AND` > `OR` (standard boolean).

A comparison with a path that has no value is false, whichever operator is used, including `!=`. `NOT` inverts that: `NOT path == 'value'` is true when the path is missing.

#### Values

Paths may contain letters, digits, `.`, `_` and `-`. Strings must be in single quotes. Numbers are plain decimals such as `-0.5`.

#### Constants

Use `true` for a fallback preset that always matches, and `false` (or empty) for an unused preset slot.

#### Units

Append `deg` to any number to convert degrees to radians for comparison against Signal K values. It must be lowercase and directly follow the number (`90deg`, not `90 deg`):

```
environment.wind.angleTrueWater BETWEEN(-90deg, 90deg)
```

### Default profile

The plugin ships with two profiles: `default`, and [`signalk-racer`](#using-with-signalk-racer) for use with that plugin's own timer. The `default` profile is:

| Preset | Name | Expression |
|---|---|---|
| 0 | Racing timer | `navigation.racing.status == 'countdown'` |
| 1 | Upwind | `navigation.racing.status == 'racing' AND environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)` |
| 2 | Downwind | `navigation.racing.status == 'racing' AND environment.wind.angleTrueWater OUTSIDE(-80deg, 80deg)` |
| 3 | Sailing | `true` |

The race status comes from [signalk-garmin-race-timer-plugin](https://github.com/afds/signalk-garmin-race-timer-plugin); see [Requirements](#requirements).

Preset 0 takes priority: while the countdown is running, the Racing timer display is always shown regardless of wind angle. Preset 3 uses `true` which always matches — since presets 0-2 are evaluated first, it acts as a general sailing fallback when no other preset applies (including after the race has finished, and when Signal K paths are missing).

A paused countdown also selects Sailing. The race timer reports `countdownPaused` both when a countdown is paused and when it has been reset and is idle, so including it would keep the Racing timer preset on whenever the timer is switched on but not in use. To show the timer in both cases anyway, use `navigation.racing.status == 'countdown' OR navigation.racing.status == 'countdownPaused'` for preset 0.

### Using with signalk-racer

[signalk-racer](https://github.com/gregw/signalk-racer) ([npm](https://www.npmjs.com/package/signalk-racer)) is recommended for start line data, such as the distance to the line and time to burn, and has a start timer that needs no Garmin race timer.

- **Together with signalk-garmin-race-timer-plugin:** the default profile works as it is. The race timer plugin publishes the race status, and racer (2.1.0 or later) follows the same timer.
- **With racer's own timer only:** racer does not publish `navigation.racing.status`, so the default profile would always select Sailing. Set Active Profile to `signalk-racer` instead:

| Preset | Name | Expression |
|---|---|---|
| 0 | Racing timer | `navigation.racing.timeToStart > 0 AND navigation.racing.startTime != ''` |
| 1 | Upwind | `navigation.racing.timeToStart == 0 AND navigation.racing.startTime != '' AND environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)` |
| 2 | Downwind | `navigation.racing.timeToStart == 0 AND navigation.racing.startTime != '' AND environment.wind.angleTrueWater OUTSIDE(-80deg, 80deg)` |
| 3 | Sailing | `true` |

If you saved this plugin's configuration before this profile was added, it is not in your list of profiles: add a profile named `signalk-racer` with the expressions above.

`navigation.racing.startTime != ''` is true only while a start time is set, so a timer that has not been started selects Sailing. Racer has no "finished" state: Upwind and Downwind stay in use until you reset its timer.

## REST API

The plugin exposes a single endpoint:

```
GET /plugins/signalk-gnx-display-preset/state
```

Returns:

```json
{
  "activeProfile": "default",
  "activePreset": 1,
  "profiles": ["default", "signalk-racer"]
}
```

`activePreset` is `null` when no preset conditions are met.

## How it works

1. On start, the plugin parses all `when` expressions into an internal AST and subscribes to the Signal K paths they reference.
2. When any subscribed path updates, evaluation is scheduled (debounced).
3. Presets are evaluated in order (0-3). The first preset whose expression matches is selected.
4. If the selected preset differs from the current one, the plugin emits a PGN 61184 (Garmin proprietary) NMEA 2000 command to switch the GNX display.
5. When the NMEA 2000 connection becomes able to transmit, the current preset is sent again, since commands sent earlier are lost.

The plugin does not read back the preset shown on the display. If you change it by hand or power-cycle the display, the plugin does not send the preset again until the selected preset changes or the plugin restarts.

If an expression cannot be parsed, its preset is skipped and the error is shown as the plugin status.

Expressions are parsed once at startup — at runtime the plugin only traverses a small cached AST. The CPU load is negligible, even at high Signal K data rates.

## Disclaimer

This project is an independent demo and is not affiliated with, endorsed by, or connected to Garmin or its subsidiaries. "Garmin" and "GNX" are trademarks of Garmin. Use at your own risk. The authors assume no liability for any damage to equipment or loss of functionality resulting from the use of this software.

## License

Apache-2.0
