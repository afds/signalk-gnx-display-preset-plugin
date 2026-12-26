import { PLUGIN_ID, DEFAULT_SRC } from "./protocol";
import { buildSelectPreset } from "./n2k";
import { parseExpression, extractPaths, ExprNode } from "./parser";
import { evaluate } from "./expression";
import { PluginOptions, ProfileConfig } from "./types";

const pgnDefinitions = require("./pgns");

const DEFAULT_PROFILE_NAME = "default";
const DEFAULT_DEBOUNCE_MS = 1000;

// navigation.racing.status values are those published by signalk-garmin-race-timer-plugin
const DEFAULT_PROFILES: ProfileConfig[] = [
  {
    name: DEFAULT_PROFILE_NAME,
    presets: [
      {
        // Not countdownPaused: an idle timer also reports that, which would hold this preset indefinitely
        name: "Racing timer",
        when: "navigation.racing.status == 'countdown'",
      },
      {
        // Enter below 80 degrees, leave above 100: the wide band avoids flapping on a beam reach
        name: "Upwind",
        when: "navigation.racing.status == 'racing' AND environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)",
      },
      {
        // No hysteresis: Upwind is evaluated first, so its own deadband already covers this boundary
        name: "Downwind",
        when: "navigation.racing.status == 'racing' AND environment.wind.angleTrueWater OUTSIDE(-80deg, 80deg)",
      },
      {
        name: "Sailing",
        when: "true",
      },
    ],
  },
  {
    // For signalk-racer's own start timer, which publishes no navigation.racing.status.
    // startTime != '' is false while startTime is null or missing, i.e. the timer is not started.
    name: "signalk-racer",
    presets: [
      {
        name: "Racing timer",
        when: "navigation.racing.timeToStart > 0 AND navigation.racing.startTime != ''",
      },
      {
        name: "Upwind",
        when: "navigation.racing.timeToStart == 0 AND navigation.racing.startTime != '' AND environment.wind.angleTrueWater BETWEEN(-80deg, 80deg, 20deg)",
      },
      {
        name: "Downwind",
        when: "navigation.racing.timeToStart == 0 AND navigation.racing.startTime != '' AND environment.wind.angleTrueWater OUTSIDE(-80deg, 80deg)",
      },
      {
        name: "Sailing",
        when: "true",
      },
    ],
  },
];

export default function (app: any) {
  const debug = (...args: any[]) => app.debug(...args);

  let options: PluginOptions;
  let unsubscribes: Array<() => void> = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceFirstScheduledAt: number | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPresetIndex: number | null = null;
  let parsedPresets: (ExprNode | null)[] = [];

  function src(): number {
    return options.sourceAddress ?? DEFAULT_SRC;
  }

  function getActiveProfile(): ProfileConfig | undefined {
    return options.profiles?.find((p) => p.name === options.activeProfile);
  }

  function sendPreset(index: number): void {
    app.emit("nmea2000JsonOut", buildSelectPreset(index, src()));
  }

  // Anything emitted before the CAN connection has claimed an address is silently dropped,
  // so repeat the current selection once output is possible.
  function onN2kOutAvailable(): void {
    if (lastPresetIndex === null) return;
    debug("NMEA 2000 output available, re-sending preset %d", lastPresetIndex);
    sendPreset(lastPresetIndex);
  }

  function evaluateNow(): void {
    const profile = getActiveProfile();
    if (!profile) return;

    let result: number | null = null;
    for (let i = 0; i < parsedPresets.length; i++) {
      const node = parsedPresets[i];
      if (!node) continue;
      const previouslyActive = lastPresetIndex === i;
      if (evaluate(node, (path) => app.getSelfPath(path + ".value"), previouslyActive)) {
        result = i;
        break;
      }
    }

    if (result !== null && result !== lastPresetIndex) {
      debug("Preset changed: %s -> %d", lastPresetIndex, result);
      sendPreset(result);
      lastPresetIndex = result;
    } else if (result === null && lastPresetIndex !== null) {
      debug("No preset matches, was %d", lastPresetIndex);
      lastPresetIndex = null;
    }
  }

  function scheduleEvaluation(): void {
    const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    const now = Date.now();

    // Track when we first scheduled an evaluation (since the last one fired)
    // so we can enforce a maxWait bound even under continuous updates.
    if (debounceFirstScheduledAt === null) {
      debounceFirstScheduledAt = now;
    }

    // maxWait caps how long evaluation can be deferred when deltas arrive
    // faster than debounceMs (otherwise the debounce starves indefinitely).
    const maxWait = debounceMs * 2;
    const remainingMaxWait = Math.max(0, debounceFirstScheduledAt + maxWait - now);
    const delay = Math.min(debounceMs, remainingMaxWait);

    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      debounceFirstScheduledAt = null;
      evaluateNow();
    }, delay);
  }

  const plugin = {
    id: PLUGIN_ID,
    name: "GNX Display Preset Selector",
    description: "Automatically selects GNX display presets based on Signal K path conditions",

    schema: {
      type: "object" as const,
      title: "GNX Display Preset Selector",
      properties: {
        sourceAddress: {
          type: "integer" as const,
          title: "Source Address",
          description: "NMEA 2000 source address for preset commands (note: the CAN gateway may override this)",
          default: DEFAULT_SRC,
          minimum: 0,
          maximum: 253,
        },
        activeProfile: {
          type: "string" as const,
          title: "Active Profile",
          description: "Name of the profile to activate (must match a profile name below)",
          default: DEFAULT_PROFILE_NAME,
        },
        debounceMs: {
          type: "integer" as const,
          title: "Debounce (ms)",
          description: "Delay in milliseconds before sending a preset command after conditions change",
          default: DEFAULT_DEBOUNCE_MS,
          minimum: 0,
        },
        profiles: {
          type: "array" as const,
          title: "Profiles",
          default: DEFAULT_PROFILES,
          items: {
            type: "object" as const,
            title: "Profile",
            required: ["name", "presets"],
            properties: {
              name: {
                type: "string" as const,
                title: "Profile Name",
              },
              presets: {
                type: "array" as const,
                title: "Presets",
                minItems: 4,
                maxItems: 4,
                items: {
                  type: "object" as const,
                  title: "Preset",
                  properties: {
                    name: {
                      type: "string" as const,
                      title: "Preset Name (optional)",
                      description: "Display label for this preset",
                    },
                    when: {
                      type: "string" as const,
                      title: "Condition Expression",
                      description:
                        "Operators: == != > < >= <= BETWEEN(min, max [, hysteresis]) OUTSIDE(min, max [, hysteresis]). " +
                        "Logic: AND OR NOT ( ). Append 'deg' for degree-to-radian conversion. " +
                        "The optional hysteresis argument is a deadband applied to the boundaries while this preset is already active, to prevent flapping.",
                    },
                  },
                },
              },
            },
          },
        },
      },
    },

    uiSchema: {
      profiles: {
        items: {
          presets: {
            items: {
              when: { "ui:widget": "textarea" },
            },
          },
        },
      },
    },

    start: function (props: PluginOptions) {
      options = {
        sourceAddress: props.sourceAddress ?? DEFAULT_SRC,
        activeProfile: props.activeProfile ?? DEFAULT_PROFILE_NAME,
        debounceMs: props.debounceMs ?? DEFAULT_DEBOUNCE_MS,
        profiles: props.profiles ?? DEFAULT_PROFILES,
      };
      lastPresetIndex = null;
      parsedPresets = [];
      unsubscribes = [];
      debounceFirstScheduledAt = null;

      app.emitPropertyValue("canboat-custom-pgns", pgnDefinitions);
      debug("Registered custom PGN definitions");

      const profile = getActiveProfile();
      if (!profile) {
        app.setPluginStatus("No active profile configured");
        debug('No profile matching "%s"', options.activeProfile);
        return;
      }

      // Parse all preset expressions
      const allPaths = new Set<string>();
      const parseErrors: string[] = [];
      for (const preset of (profile.presets ?? []).slice(0, 4)) {
        if (preset.when && preset.when.trim()) {
          try {
            const node = parseExpression(preset.when);
            parsedPresets.push(node);
            for (const p of extractPaths(node)) {
              allPaths.add(p);
            }
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            app.error(`Failed to parse expression for preset "${preset.name}": ${msg}`);
            parseErrors.push(`Parse error in "${preset.name}": ${msg}`);
            parsedPresets.push(null);
          }
        } else {
          parsedPresets.push(null);
        }
      }

      // Set last: a later status would replace the error in the admin UI
      const reportStatus = (status: string) => {
        if (parseErrors.length > 0) app.setPluginError(parseErrors.join("; "));
        else app.setPluginStatus(status);
      };

      if (!parsedPresets.some((node) => node !== null)) {
        reportStatus("Active profile has no conditions");
        debug('Profile "%s" has no usable conditions', profile.name);
        return;
      }

      const paths = Array.from(allPaths);
      reportStatus(`Running profile "${profile.name}" (${paths.length} paths)`);

      app.on("nmea2000OutAvailable", onN2kOutAvailable);

      if (paths.length > 0) {
        debug("Subscribing to paths: %j", paths);
        app.subscriptionmanager.subscribe(
          {
            context: "vessels.self",
            subscribe: paths.map((path) => ({ path, period: 1000 })),
          },
          unsubscribes,
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            app.error(msg);
            app.setPluginError(msg);
          },
          (_delta: any) => {
            scheduleEvaluation();
          },
        );
      }

      // Also covers profiles that only use true/false and so have no path updates to react to
      initialTimer = setTimeout(() => {
        initialTimer = null;
        evaluateNow();
      }, 1000);

      debug('Plugin started with profile "%s"', profile.name);
    },

    stop: function () {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      debounceFirstScheduledAt = null;
      if (initialTimer) {
        clearTimeout(initialTimer);
        initialTimer = null;
      }
      app.removeListener("nmea2000OutAvailable", onN2kOutAvailable);
      unsubscribes.forEach((f) => f());
      unsubscribes = [];
      lastPresetIndex = null;
      parsedPresets = [];
      debug("Plugin stopped");
    },

    registerWithRouter: function (router: any) {
      router.get("/state", (_req: any, res: any) => {
        res.json({
          activeProfile: options?.activeProfile ?? null,
          activePreset: lastPresetIndex,
          profiles: (options?.profiles ?? []).map((p) => p.name),
        });
      });
    },
  };

  return plugin;
}
