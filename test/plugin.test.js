const { expect } = require('chai')
const EventEmitter = require('events')
const pluginFactory = require('../dist/').default

function createMockApp(pathStore) {
  const app = new EventEmitter()
  app.emitted = []
  const origEmit = app.emit.bind(app)
  app.emit = function (event, ...args) {
    if (event === 'nmea2000JsonOut') {
      app.emitted.push(args[0])
    }
    return origEmit(event, ...args)
  }
  app.debug = () => {}
  app.error = () => {}
  app.setPluginStatus = () => {}
  app.setPluginError = () => {}
  app.emitPropertyValue = () => {}
  app.getSelfPath = (path) => pathStore[path]

  // Mock subscription manager: captures the delta callback so tests can trigger it
  app._deltaCb = null
  app._subscribedPaths = null
  app.subscriptionmanager = {
    subscribe: (command, unsubscribes, errCb, deltaCb) => {
      app._subscribedPaths = command.subscribe.map(s => s.path)
      app._deltaCb = deltaCb
      unsubscribes.push(() => {
        app._deltaCb = null
        app._subscribedPaths = null
      })
    }
  }

  return app
}

function createMockRouter() {
  const routes = { get: {} }
  return {
    get: (path, handler) => { routes.get[path] = handler },
    _routes: routes
  }
}

function createMockRes() {
  const res = {
    body: null,
    json: function (data) { res.body = data; return res }
  }
  return res
}

const DEFAULT_CONFIG = {
  sourceAddress: 0,
  activeProfile: 'test',
  debounceMs: 10,
  profiles: [
    {
      name: 'test',
      presets: [
        { name: 'countdown', when: "navigation.racing.status == 'countdown'" },
        { name: 'racing', when: "navigation.racing.status == 'racing'" },
        { name: 'finished', when: "navigation.racing.status == 'finished'" },
        { name: '', when: "navigation.racing.status == 'practice'" }
      ]
    }
  ]
}

describe('Plugin lifecycle', () => {
  it('creates plugin with correct id and name', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    expect(plugin.id).to.equal('signalk-gnx-display-preset')
    expect(plugin.name).to.equal('GNX Display Preset Selector')
  })

  it('has a configuration schema', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    expect(plugin.schema).to.exist
    expect(plugin.schema.properties.profiles).to.exist
    expect(plugin.schema.properties.activeProfile).to.exist
  })

  it('has a uiSchema with textarea for when field', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    expect(plugin.uiSchema).to.exist
    expect(plugin.uiSchema.profiles.items.presets.items.when['ui:widget']).to.equal('textarea')
  })

  it('starts and stops without errors', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start(DEFAULT_CONFIG)
    plugin.stop()
  })

  it('registers custom PGN definitions on start', () => {
    const app = createMockApp({})
    let registeredPgns = null
    app.emitPropertyValue = (key, value) => {
      if (key === 'canboat-custom-pgns') registeredPgns = value
    }
    const plugin = pluginFactory(app)
    plugin.start(DEFAULT_CONFIG)
    expect(registeredPgns).to.exist
    expect(registeredPgns.PGNs).to.have.lengthOf(1)
    expect(registeredPgns.PGNs[0].PGN).to.equal(61184)
    plugin.stop()
  })
})


describe('Subscription setup', () => {
  it('subscribes to paths from active profile', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start(DEFAULT_CONFIG)
    expect(app._subscribedPaths).to.include('navigation.racing.status')
    plugin.stop()
  })

  it('does not subscribe if no profile matches', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, activeProfile: 'nonexistent' })
    expect(app._subscribedPaths).to.be.null
    plugin.stop()
  })

  it('does not subscribe if active profile has no conditions', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start({
      ...DEFAULT_CONFIG,
      profiles: [{ name: 'test', presets: [{ when: '' }, { when: '' }, { when: '' }, { when: '' }] }]
    })
    expect(app._subscribedPaths).to.be.null
    plugin.stop()
  })

  it('unsubscribes on stop', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start(DEFAULT_CONFIG)
    expect(app._subscribedPaths).to.not.be.null
    plugin.stop()
    expect(app._deltaCb).to.be.null
  })
})


describe('Preset emission', () => {
  it('emits PGN when condition matches', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })

    app._deltaCb({})

    setTimeout(() => {
      expect(app.emitted.length).to.be.greaterThan(0)
      const pgn = app.emitted[app.emitted.length - 1]
      expect(pgn.pgn).to.equal(61184)
      expect(pgn['Command']).to.equal(0x84)
      expect(pgn['Preset Index']).to.equal(0)
      expect(pgn['Manufacturer Code']).to.equal(229)
      expect(pgn['Industry Code']).to.equal(4)
      plugin.stop()
      done()
    }, 20)
  })

  it('selects second preset when first does not match', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'racing' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })

    app._deltaCb({})

    setTimeout(() => {
      const pgn = app.emitted[app.emitted.length - 1]
      expect(pgn['Preset Index']).to.equal(1)
      plugin.stop()
      done()
    }, 20)
  })

  it('does not emit when no conditions match', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'unknown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })

    // Clear any emissions from initial timer
    app.emitted = []
    app._deltaCb({})

    setTimeout(() => {
      expect(app.emitted).to.have.lengthOf(0)
      plugin.stop()
      done()
    }, 20)
  })

  it('does not re-emit when preset stays the same', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })

    app._deltaCb({})

    setTimeout(() => {
      const countAfterFirst = app.emitted.length
      app._deltaCb({})

      setTimeout(() => {
        expect(app.emitted.length).to.equal(countAfterFirst)
        plugin.stop()
        done()
      }, 20)
    }, 20)
  })

  it('emits new PGN when preset changes', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })

    app._deltaCb({})

    setTimeout(() => {
      const countAfterFirst = app.emitted.length
      pathStore['navigation.racing.status.value'] = 'racing'
      app._deltaCb({})

      setTimeout(() => {
        expect(app.emitted.length).to.be.greaterThan(countAfterFirst)
        const pgn = app.emitted[app.emitted.length - 1]
        expect(pgn['Preset Index']).to.equal(1)
        plugin.stop()
        done()
      }, 20)
    }, 20)
  })

  it('when: "true" acts as unconditional fallback', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'unknown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    const config = {
      ...DEFAULT_CONFIG,
      debounceMs: 5,
      profiles: [{
        name: 'test',
        presets: [
          { name: 'racing', when: "navigation.racing.status == 'racing'" },
          { name: 'fallback', when: 'true' },
          { name: '', when: '' },
          { name: '', when: '' }
        ]
      }]
    }
    plugin.start(config)

    app._deltaCb({})

    setTimeout(() => {
      const pgn = app.emitted[app.emitted.length - 1]
      expect(pgn['Preset Index']).to.equal(1)
      plugin.stop()
      done()
    }, 20)
  })

  it('uses configured source address', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, sourceAddress: 42, debounceMs: 5 })

    app._deltaCb({})

    setTimeout(() => {
      const pgn = app.emitted[app.emitted.length - 1]
      expect(pgn.src).to.equal(42)
      plugin.stop()
      done()
    }, 20)
  })
})


describe('Debounce', () => {
  it('coalesces rapid updates into single evaluation', function (done) {
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 30 })

    // Clear initial timer emissions
    app.emitted = []

    // Fire multiple rapid deltas
    app._deltaCb({})
    app._deltaCb({})
    app._deltaCb({})

    setTimeout(() => {
      // Should have at most 1 emission (debounce coalesced)
      expect(app.emitted.length).to.be.at.most(1)
      plugin.stop()
      done()
    }, 60)
  })

  it('does not starve under continuous deltas (enforces maxWait)', function (done) {
    // Regression test: before the fix, a stream of deltas arriving faster than
    // debounceMs would keep resetting the debounce timer indefinitely, so
    // evaluateNow() would never run and the preset would never switch.
    this.timeout(2000)
    const pathStore = { 'navigation.racing.status.value': 'countdown' }
    const app = createMockApp(pathStore)
    const plugin = pluginFactory(app)
    const debounceMs = 50
    plugin.start({ ...DEFAULT_CONFIG, debounceMs })

    // Establish preset 0 (countdown)
    app._deltaCb({})

    setTimeout(() => {
      expect(app.emitted[app.emitted.length - 1]['Preset Index']).to.equal(0)

      // Now transition to racing and fire a steady stream of deltas
      // at 20ms intervals (well under debounceMs=50).
      pathStore['navigation.racing.status.value'] = 'racing'
      let fired = 0
      const stream = setInterval(() => {
        app._deltaCb({})
        if (++fired >= 30) clearInterval(stream)
      }, 20)

      // Within 2*debounceMs (the maxWait bound) plus a little slack, we must
      // have emitted the new preset (index 1) despite the continuous stream.
      setTimeout(() => {
        clearInterval(stream)
        const lastPgn = app.emitted[app.emitted.length - 1]
        expect(lastPgn['Preset Index']).to.equal(1)
        plugin.stop()
        done()
      }, debounceMs * 2 + 80)
    }, debounceMs + 20)
  })
})


describe('REST API', () => {
  it('GET /state returns plugin state', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    const router = createMockRouter()
    plugin.registerWithRouter(router)
    plugin.start(DEFAULT_CONFIG)

    const res = createMockRes()
    router._routes.get['/state']({}, res)

    expect(res.body.activeProfile).to.equal('test')
    expect(res.body.activePreset).to.be.null
    expect(res.body.profiles).to.deep.equal(['test'])
    plugin.stop()
  })
})


describe('Startup robustness', () => {
  const profileOf = (...whens) => ({
    activeProfile: 'test',
    debounceMs: 5,
    profiles: [{ name: 'test', presets: whens.map(when => ({ name: when, when })) }]
  })

  function recordStatus(app) {
    const calls = []
    app.setPluginStatus = (msg) => calls.push({ type: 'status', msg })
    app.setPluginError = (msg) => calls.push({ type: 'error', msg })
    return calls
  }

  it('re-sends the active preset when NMEA 2000 output becomes available', function (done) {
    const app = createMockApp({ 'navigation.racing.status.value': 'racing' })
    const plugin = pluginFactory(app)
    plugin.start({ ...DEFAULT_CONFIG, debounceMs: 5 })
    app._deltaCb({})

    setTimeout(() => {
      expect(app.emitted.map(m => m['Preset Index'])).to.deep.equal([1])
      app.emit('nmea2000OutAvailable')
      expect(app.emitted.map(m => m['Preset Index'])).to.deep.equal([1, 1])

      plugin.stop()
      expect(app.listenerCount('nmea2000OutAvailable')).to.equal(0)
      done()
    }, 20)
  })

  it('sends nothing on NMEA 2000 output available when no preset is active', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start(DEFAULT_CONFIG)
    app.emit('nmea2000OutAvailable')
    expect(app.emitted).to.have.lengthOf(0)
    plugin.stop()
  })

  it('leaves the parse error as the final status, naming every broken preset', () => {
    const app = createMockApp({})
    const calls = recordStatus(app)
    const plugin = pluginFactory(app)
    plugin.start(profileOf('a.b = 1', "c.d == 'x'", 'e.f >', 'true'))
    const last = calls[calls.length - 1]
    expect(last.type).to.equal('error')
    expect(last.msg).to.include('a.b = 1').and.to.include('e.f >')
    plugin.stop()
  })

  it('leaves the parse error as the final status when no paths remain', () => {
    const app = createMockApp({})
    const calls = recordStatus(app)
    const plugin = pluginFactory(app)
    plugin.start(profileOf('a.b = 1', '', '', ''))
    expect(calls[calls.length - 1].type).to.equal('error')
    plugin.stop()
  })

  it('sends a preset for a profile whose only condition is true', function (done) {
    this.timeout(3000)
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start(profileOf('', '', 'true', ''))
    setTimeout(() => {
      expect(app.emitted.map(m => m['Preset Index'])).to.deep.equal([2])
      plugin.stop()
      done()
    }, 1100)
  })

  it('does not throw when the active profile has no presets', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    expect(() => plugin.start({ activeProfile: 'test', profiles: [{ name: 'test' }] })).to.not.throw()
    plugin.stop()
  })

  it('uses the default profile when started without configuration', () => {
    const app = createMockApp({})
    const plugin = pluginFactory(app)
    plugin.start({})
    expect(app._subscribedPaths).to.have.members(['navigation.racing.status', 'environment.wind.angleTrueWater'])
    plugin.stop()
  })
})


describe('Default profile', () => {
  function presetFor(status, twaDeg, done, check) {
    const app = createMockApp({
      'navigation.racing.status.value': status,
      'environment.wind.angleTrueWater.value': twaDeg * Math.PI / 180
    })
    const plugin = pluginFactory(app)
    plugin.start({ debounceMs: 5 })
    app._deltaCb({})
    setTimeout(() => {
      plugin.stop()
      try { check(app.emitted.map(m => m['Preset Index'])); done() } catch (e) { done(e) }
    }, 20)
  }

  // The values published by signalk-garmin-race-timer-plugin
  for (const [status, twa, expected] of [
    ['countdown', 40, 0],
    ['countdownPaused', 40, 3], // also reported by an idle timer
    ['racing', -40, 1],
    ['racing', 150, 2],
    ['raceFinished', 40, 3]
  ]) {
    it(`${status} at ${twa} degrees selects preset ${expected}`, function (done) {
      presetFor(status, twa, done, emitted => expect(emitted).to.deep.equal([expected]))
    })
  }

  it('does not flap between upwind and downwind on a beam reach', async () => {
    const store = { 'navigation.racing.status.value': 'racing' }
    const app = createMockApp(store)
    const plugin = pluginFactory(app)
    plugin.start({ debounceMs: 1 })
    for (const deg of [78, 88, 98, 82, 102, 92, 82, 98, 78, 98]) {
      store['environment.wind.angleTrueWater.value'] = deg * Math.PI / 180
      app._deltaCb({})
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    plugin.stop()
    expect(app.emitted.map(m => m['Preset Index'])).to.deep.equal([1, 2, 1])
  })
})


describe('README profile tables', () => {
  const readme = require('fs').readFileSync(require('path').join(__dirname, '../README.md'), 'utf8')

  for (const [name, heading] of [['default', '### Default profile'], ['signalk-racer', '### Using with signalk-racer']]) {
    it(`matches the built-in ${name} profile`, () => {
      const section = readme.split(heading + '\n')[1].split(/\n##+ /)[0]
      const documented = [...section.matchAll(/^\| \d \| ([^|]+) \| `([^`]+)` \|$/gm)].map(m => ({ name: m[1], when: m[2] }))
      const profile = pluginFactory(createMockApp({})).schema.properties.profiles.default.find(p => p.name === name)
      expect(documented).to.deep.equal(profile.presets)
    })
  }
})


describe('signalk-racer profile', () => {
  const START = '2026-10-30T10:05:00.000Z'

  // The values racer's own timer publishes
  for (const [state, timeToStart, startTime, twa, expected] of [
    ['idle', 300, undefined, 40, 3],
    ['counting down', 200, START, 40, 0],
    ['racing upwind', 0, START, -40, 1],
    ['racing downwind', 0, START, 150, 2],
    ['reset', 300, null, 40, 3]
  ]) {
    it(`${state} selects preset ${expected}`, async () => {
      const app = createMockApp({
        'navigation.racing.timeToStart.value': timeToStart,
        'navigation.racing.startTime.value': startTime,
        'environment.wind.angleTrueWater.value': twa * Math.PI / 180
      })
      const plugin = pluginFactory(app)
      plugin.start({ activeProfile: 'signalk-racer', debounceMs: 1 })
      app._deltaCb({})
      await new Promise(resolve => setTimeout(resolve, 15))
      plugin.stop()
      expect(app.emitted.map(m => m['Preset Index'])).to.deep.equal([expected])
    })
  }
})
