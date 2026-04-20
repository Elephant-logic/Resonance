/**
 * VBM Game Engine — ECS + Scene Graph Core
 * ==========================================
 * Drop this into your project and import it:
 *   import { World, SceneNode, components } from './vbm-engine-core.js'
 *
 * Or load it as a module script in HTML:
 *   <script type="module" src="vbm-engine-core.js"></script>
 */

// ─────────────────────────────────────────────
// SECTION 1: VBM MATH (the physics soul)
// ─────────────────────────────────────────────

export const VBM = {
  // Reduce any integer to its digital root (1–9)
  digitalRoot(n) {
    if (n <= 0) return 9
    const r = Math.abs(Math.floor(n)) % 9
    return r === 0 ? 9 : r
  },

  // The doubling circuit: 1→2→4→8→7→5→1
  DOUBLING: [1, 2, 4, 8, 7, 5],

  // The family group (axis of symmetry): 3, 6, 9
  FAMILY: [3, 6, 9],

  // Returns which "faction" a digital root belongs to
  faction(dr) {
    if (this.FAMILY.includes(dr)) return 'family'
    return 'doubling'
  },

  // Position of dr in the doubling sequence (0–5), or -1 if family
  doublingIndex(dr) {
    return this.DOUBLING.indexOf(dr)
  },

  // Canonical angle for a digital root on the VBM wheel (radians)
  angle(dr) {
    const idx = this.DOUBLING.indexOf(dr)
    if (idx !== -1) return (idx / 6) * Math.PI * 2
    return (this.FAMILY.indexOf(dr) / 3) * Math.PI * 2
  },

  // Are two digital roots "resonant"? (complementary pairs: 1+8, 2+7, 4+5, 3+6, 9+9)
  resonant(drA, drB) {
    const pairs = [[1,8],[2,7],[4,5],[3,6],[9,9]]
    return pairs.some(([a,b]) => (drA===a && drB===b) || (drA===b && drB===a))
  },

  // Pulse amplitude for entity i at time t
  pulse(i, t, amount = 0.3) {
    const dr = this.digitalRoot(i + 1)
    return 1 + amount * Math.sin(t * 2 + this.angle(dr))
  },

  // Generate hex grid centers (flat-top), returns [{x,y,dr}]
  hexGrid(rings) {
    const dirs = [
      [1,0],[0.5,Math.sqrt(3)/2],[-0.5,Math.sqrt(3)/2],
      [-1,0],[-0.5,-Math.sqrt(3)/2],[0.5,-Math.sqrt(3)/2]
    ]
    const pts = [{ x:0, y:0, ring:0 }]
    for (let ring = 1; ring <= rings; ring++) {
      let pos = [ring*dirs[4][0], ring*dirs[4][1]]
      for (let d = 0; d < 6; d++) {
        for (let s = 0; s < ring; s++) {
          pts.push({ x:pos[0], y:pos[1], ring })
          pos = [pos[0]+dirs[d][0], pos[1]+dirs[d][1]]
        }
      }
    }
    return pts.map((p,i) => ({ ...p, dr: VBM.digitalRoot(i+1), index: i }))
  }
}


// ─────────────────────────────────────────────
// SECTION 2: COMPONENT STORE
// ─────────────────────────────────────────────
// Stores component data in flat typed arrays for cache efficiency.
// Each component type is registered with a schema.

export class ComponentStore {
  constructor() {
    this._stores = new Map()   // componentName → { schema, data: Map<entityId, object> }
  }

  // Register a component type with a default schema
  // e.g. store.register('Transform', { x:0, y:0, z:0, rotX:0, rotY:0, rotZ:0, scaleX:1, scaleY:1, scaleZ:1 })
  register(name, schema) {
    this._stores.set(name, { schema, data: new Map() })
    return this
  }

  // Add a component to an entity (merges with schema defaults)
  add(entityId, componentName, values = {}) {
    const store = this._stores.get(componentName)
    if (!store) throw new Error(`Component "${componentName}" not registered`)
    store.data.set(entityId, { ...store.schema, ...values })
    return this
  }

  // Get a component from an entity (returns null if not present)
  get(entityId, componentName) {
    const store = this._stores.get(componentName)
    if (!store) return null
    return store.data.get(entityId) ?? null
  }

  // Remove a component from an entity
  remove(entityId, componentName) {
    this._stores.get(componentName)?.data.delete(entityId)
    return this
  }

  // Remove ALL components for an entity (called on entity destroy)
  purge(entityId) {
    for (const store of this._stores.values()) {
      store.data.delete(entityId)
    }
  }

  // Query: returns all entityIds that have ALL listed component types
  query(...componentNames) {
    const results = []
    // Use the smallest store as the iteration set
    const sorted = componentNames
      .map(n => this._stores.get(n))
      .filter(Boolean)
      .sort((a, b) => a.data.size - b.data.size)

    if (sorted.length === 0) return results

    for (const entityId of sorted[0].data.keys()) {
      if (componentNames.every(n => this._stores.get(n)?.data.has(entityId))) {
        results.push(entityId)
      }
    }
    return results
  }

  // Iterate over all entities with a component, calling fn(entityId, component)
  each(componentName, fn) {
    const store = this._stores.get(componentName)
    if (!store) return
    for (const [entityId, data] of store.data) {
      fn(entityId, data)
    }
  }
}


// ─────────────────────────────────────────────
// SECTION 3: ENTITY MANAGER
// ─────────────────────────────────────────────

export class EntityManager {
  constructor() {
    this._nextId = 1
    this._alive = new Set()
    this._recycled = []       // IDs waiting to be reused
    this._tags = new Map()    // entityId → Set<string>
  }

  create(tag = null) {
    const id = this._recycled.length > 0 ? this._recycled.pop() : this._nextId++
    this._alive.add(id)
    if (tag) this.tag(id, tag)
    return id
  }

  destroy(id) {
    this._alive.delete(id)
    this._tags.delete(id)
    this._recycled.push(id)
  }

  isAlive(id) {
    return this._alive.has(id)
  }

  tag(id, tag) {
    if (!this._tags.has(id)) this._tags.set(id, new Set())
    this._tags.get(id).add(tag)
    return this
  }

  hasTag(id, tag) {
    return this._tags.get(id)?.has(tag) ?? false
  }

  withTag(tag) {
    const result = []
    for (const [id, tags] of this._tags) {
      if (tags.has(tag)) result.push(id)
    }
    return result
  }

  get count() { return this._alive.size }
}


// ─────────────────────────────────────────────
// SECTION 4: SCENE GRAPH
// ─────────────────────────────────────────────
// A tree of SceneNodes. Each node owns a local 2D/3D transform
// and resolves a world transform by multiplying up the chain.

export class SceneNode {
  constructor(entityId, name = '') {
    this.entityId = entityId
    this.name = name
    this.parent = null
    this.children = []

    // Local transform (2D for now, extend to mat4 when moving to WebGPU)
    this.local = {
      x: 0, y: 0, z: 0,
      rotX: 0, rotY: 0, rotZ: 0,
      scaleX: 1, scaleY: 1, scaleZ: 1
    }

    // World transform (computed by TransformSystem each frame)
    this.world = { ...this.local }

    // VBM-specific: digital root of this node drives its physics
    this.digitalRoot = 1
    this.active = true
    this.metadata = {}   // free slot for user data
  }

  addChild(node) {
    if (node.parent) node.parent.removeChild(node)
    node.parent = this
    this.children.push(node)
    return this
  }

  removeChild(node) {
    this.children = this.children.filter(c => c !== node)
    node.parent = null
    return this
  }

  // Detach from parent and re-attach to a new one
  reparent(newParent) {
    if (this.parent) this.parent.removeChild(this)
    newParent.addChild(this)
    return this
  }

  // Walk the subtree depth-first (pre-order), calling fn(node)
  traverse(fn) {
    fn(this)
    for (const child of this.children) child.traverse(fn)
  }

  // Find first descendant matching predicate
  find(predicate) {
    if (predicate(this)) return this
    for (const child of this.children) {
      const found = child.find(predicate)
      if (found) return found
    }
    return null
  }

  // Compute flat world transform from local + parent's world
  // (2D version — replace with mat4 multiply for full 3D)
  _updateWorldTransform() {
    if (!this.parent) {
      this.world = { ...this.local }
      return
    }
    const p = this.parent.world
    const cosR = Math.cos(p.rotZ)
    const sinR = Math.sin(p.rotZ)
    const lx = this.local.x * p.scaleX
    const ly = this.local.y * p.scaleY

    this.world.x       = p.x + lx*cosR - ly*sinR
    this.world.y       = p.y + lx*sinR + ly*cosR
    this.world.z       = p.z + this.local.z
    this.world.rotZ    = p.rotZ + this.local.rotZ
    this.world.rotX    = p.rotX + this.local.rotX
    this.world.rotY    = p.rotY + this.local.rotY
    this.world.scaleX  = p.scaleX * this.local.scaleX
    this.world.scaleY  = p.scaleY * this.local.scaleY
    this.world.scaleZ  = p.scaleZ * this.local.scaleZ
  }
}


// ─────────────────────────────────────────────
// SECTION 5: SYSTEM BASE CLASS
// ─────────────────────────────────────────────

export class System {
  // Override in subclasses
  constructor(world) {
    this.world = world
    this.enabled = true
    this.priority = 0   // lower runs first
  }

  // Called once when the system is registered
  init() {}

  // Called every frame. dt = delta time in seconds.
  update(dt) {}

  // Called when the world is destroyed
  destroy() {}
}


// ─────────────────────────────────────────────
// SECTION 6: BUILT-IN SYSTEMS
// ─────────────────────────────────────────────

// Walks the scene graph top-down and recomputes world transforms
export class TransformSystem extends System {
  constructor(world) {
    super(world)
    this.priority = 0   // must run first
  }
  update(dt) {
    this.world.scene.root.traverse(node => {
      node._updateWorldTransform()
      // Push world transform back into the component store
      const t = this.world.components.get(node.entityId, 'Transform')
      if (t) {
        t.worldX = node.world.x
        t.worldY = node.world.y
        t.worldZ = node.world.z
        t.worldRotZ = node.world.rotZ
        t.worldScaleX = node.world.scaleX
        t.worldScaleY = node.world.scaleY
      }
    })
  }
}

// Drives VBMNode components — pulse, resonance detection, digital root energy
export class VBMPhysicsSystem extends System {
  constructor(world) {
    super(world)
    this.priority = 1
    this._t = 0
  }
  update(dt) {
    this._t += dt
    const t = this._t
    const { components, events } = this.world

    // Update all VBMNode pulses
    const nodes = components.query('VBMNode', 'Transform')
    const positions = []

    for (const id of nodes) {
      const vbm = components.get(id, 'VBMNode')
      vbm.pulse = VBM.pulse(id, t, vbm.pulseAmount)
      vbm.phase = (vbm.dr / 9) * Math.PI * 2 + t * vbm.spinSpeed
      vbm.energy = vbm.faction === 'family' ? 1.5 : 1.0

      const tr = components.get(id, 'Transform')
      positions.push({ id, x: tr.worldX ?? 0, y: tr.worldY ?? 0, vbm })
    }

    // Resonance detection — check nearby pairs
    // (O(n²) here; swap for spatial hash when n > 500)
    for (let i = 0; i < positions.length; i++) {
      for (let j = i + 1; j < positions.length; j++) {
        const a = positions[i], b = positions[j]
        const dx = a.x - b.x, dy = a.y - b.y
        const dist = Math.sqrt(dx*dx + dy*dy)
        if (dist < this.world.config.resonanceRadius && VBM.resonant(a.vbm.dr, b.vbm.dr)) {
          events.emit('vbm-resonance', { entityA: a.id, entityB: b.id, dist })
        }
      }
    }
  }
}

// Calls update() on all Script components (user JS behaviours)
export class ScriptSystem extends System {
  constructor(world) {
    super(world)
    this.priority = 2
  }
  update(dt) {
    this.world.components.each('Script', (id, script) => {
      if (script.onUpdate) script.onUpdate(id, dt, this.world)
    })
  }
}


// ─────────────────────────────────────────────
// SECTION 7: EVENT BUS
// ─────────────────────────────────────────────

export class EventBus {
  constructor() {
    this._listeners = new Map()
  }

  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, [])
    this._listeners.get(event).push(fn)
    return () => this.off(event, fn)   // returns unsubscribe function
  }

  off(event, fn) {
    const list = this._listeners.get(event)
    if (list) this._listeners.set(event, list.filter(f => f !== fn))
  }

  emit(event, data = {}) {
    const list = this._listeners.get(event)
    if (list) for (const fn of list) fn(data)
  }

  once(event, fn) {
    const unsub = this.on(event, data => { fn(data); unsub() })
  }
}


// ─────────────────────────────────────────────
// SECTION 8: SCENE (wraps the node tree)
// ─────────────────────────────────────────────

export class Scene {
  constructor(world) {
    this.world = world
    // Root is a special node not attached to any entity
    this.root = new SceneNode(0, 'Root')
    this.root.digitalRoot = 9
    this._nodeMap = new Map()   // entityId → SceneNode
  }

  // Create a node for an entity and attach it to the tree
  createNode(entityId, parentNode = this.root, name = '') {
    const node = new SceneNode(entityId, name)
    const vbm = this.world.components.get(entityId, 'VBMNode')
    if (vbm) node.digitalRoot = vbm.dr
    parentNode.addChild(node)
    this._nodeMap.set(entityId, node)
    return node
  }

  // Remove a node (and all children) from the scene
  removeNode(entityId) {
    const node = this._nodeMap.get(entityId)
    if (!node) return
    node.traverse(n => this._nodeMap.delete(n.entityId))
    if (node.parent) node.parent.removeChild(node)
  }

  // Look up the scene node for any entity
  getNode(entityId) {
    return this._nodeMap.get(entityId) ?? null
  }
}


// ─────────────────────────────────────────────
// SECTION 9: WORLD (top-level container)
// ─────────────────────────────────────────────

export class World {
  constructor(config = {}) {
    this.config = {
      resonanceRadius: 80,
      maxEntities: 100_000,
      ...config
    }

    this.entities   = new EntityManager()
    this.components = new ComponentStore()
    this.events     = new EventBus()
    this.scene      = new Scene(this)
    this._systems   = []
    this._running   = false
    this._lastTime  = 0
    this._rafId     = null

    // Register built-in component schemas
    this._registerBuiltinComponents()

    // Register built-in systems
    this.addSystem(new TransformSystem(this))
    this.addSystem(new VBMPhysicsSystem(this))
    this.addSystem(new ScriptSystem(this))
  }

  _registerBuiltinComponents() {
    this.components
      .register('Transform', {
        x:0, y:0, z:0,
        rotX:0, rotY:0, rotZ:0,
        scaleX:1, scaleY:1, scaleZ:1,
        worldX:0, worldY:0, worldZ:0,
        worldRotZ:0, worldScaleX:1, worldScaleY:1
      })
      .register('VBMNode', {
        dr: 1,           // digital root
        faction: 'doubling',
        pulse: 1,        // computed each frame
        phase: 0,        // computed each frame
        energy: 1,       // computed each frame
        pulseAmount: 0.3,
        spinSpeed: 0.2,
        radius: 60       // base render radius
      })
      .register('Mesh', {
        shape: 'circle',   // 'circle' | 'hex' | 'torus' | 'custom'
        visible: true,
        alpha: 1,
        color: null        // null = derive from VBMNode dr + palette
      })
      .register('Script', {
        onUpdate: null,    // fn(entityId, dt, world)
        onEvent: null      // fn(event, data, world)
      })
      .register('Camera', {
        fov: 75,
        near: 0.1,
        far: 10000,
        zoom: 1
      })
      .register('Light', {
        type: 'point',
        intensity: 1,
        color: '#ffffff',
        radius: 200
      })
  }

  // ── Entity helpers ──────────────────────────────

  // Spawn an entity with components in one call
  // e.g. world.spawn({ Transform: {x:100,y:50}, VBMNode: {dr:3}, Mesh:{} })
  spawn(componentMap = {}, tag = null) {
    const id = this.entities.create(tag)
    for (const [name, values] of Object.entries(componentMap)) {
      this.components.add(id, name, values)
    }
    return id
  }

  destroy(entityId) {
    this.scene.removeNode(entityId)
    this.components.purge(entityId)
    this.entities.destroy(entityId)
    this.events.emit('entity-destroyed', { entityId })
  }

  // ── System management ───────────────────────────

  addSystem(system) {
    this._systems.push(system)
    this._systems.sort((a, b) => a.priority - b.priority)
    system.init()
    return this
  }

  removeSystem(SystemClass) {
    const idx = this._systems.findIndex(s => s instanceof SystemClass)
    if (idx !== -1) {
      this._systems[idx].destroy()
      this._systems.splice(idx, 1)
    }
    return this
  }

  // ── Game loop ────────────────────────────────────

  start() {
    if (this._running) return
    this._running = true
    this._lastTime = performance.now()
    this.events.emit('world-start')
    this._tick()
  }

  stop() {
    this._running = false
    if (this._rafId) cancelAnimationFrame(this._rafId)
    this.events.emit('world-stop')
  }

  _tick() {
    if (!this._running) return
    const now = performance.now()
    const dt = Math.min((now - this._lastTime) / 1000, 0.1)   // cap at 100ms
    this._lastTime = now

    for (const system of this._systems) {
      if (system.enabled) system.update(dt)
    }

    this.events.emit('tick', { dt })
    this._rafId = requestAnimationFrame(() => this._tick())
  }

  // Manual single-step (useful for editor/paused mode)
  step(dt = 0.016) {
    for (const system of this._systems) {
      if (system.enabled) system.update(dt)
    }
    this.events.emit('tick', { dt })
  }
}


// ─────────────────────────────────────────────
// SECTION 10: VBM RENDER SYSTEM (Canvas 2D)
// ─────────────────────────────────────────────
// Bridges the engine to your existing canvas rendering.
// Swap this for a WebGPU RenderSystem when ready.

export class CanvasRenderSystem extends System {
  constructor(world, canvas, getPalette) {
    super(world)
    this.priority = 10   // runs last
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.getPalette = getPalette ?? ((phase, alpha) => `hsla(${40+20*Math.sin(phase)},80%,55%,${alpha})`)
    this.trailAlpha = 0.06
    this._t = 0
  }

  update(dt) {
    this._t += dt
    const { ctx, canvas, world } = this
    const W = canvas.width, H = canvas.height
    const cx = W/2, cy = H/2

    // Trail
    ctx.fillStyle = `rgba(0,0,0,${this.trailAlpha})`
    ctx.fillRect(0, 0, W, H)

    // Draw all entities with Mesh + VBMNode
    const ids = world.components.query('Mesh', 'VBMNode', 'Transform')
    for (const id of ids) {
      const mesh = world.components.get(id, 'Mesh')
      if (!mesh.visible) continue

      const vbm  = world.components.get(id, 'VBMNode')
      const tr   = world.components.get(id, 'Transform')

      const px = cx + (tr.worldX ?? tr.x)
      const py = cy + (tr.worldY ?? tr.y)
      const r  = vbm.radius * vbm.pulse * (tr.worldScaleX ?? tr.scaleX)

      ctx.lineWidth = vbm.faction === 'family' ? 1.6 : 0.9
      ctx.beginPath()
      ctx.arc(px, py, r, 0, Math.PI * 2)
      ctx.strokeStyle = this.getPalette(vbm.phase, mesh.alpha)
      ctx.stroke()

      // Family nodes get a golden ratio inner ring
      if (vbm.faction === 'family') {
        ctx.beginPath()
        ctx.arc(px, py, r * 0.618, 0, Math.PI * 2)
        ctx.strokeStyle = this.getPalette(vbm.phase + Math.PI/3, mesh.alpha * 0.5)
        ctx.stroke()
      }
    }
  }
}


// ─────────────────────────────────────────────
// SECTION 11: FACTORY — build your flower/torus
//             from the hex grid in one call
// ─────────────────────────────────────────────

export const Factory = {
  // Spawn a full Flower of Life as hex-grid entities attached to the scene
  flowerOfLife(world, rings = 5, radius = 60) {
    const pts = VBM.hexGrid(rings)
    const parentNode = world.scene.root

    for (const pt of pts) {
      const id = world.spawn({
        Transform: { x: pt.x * radius, y: pt.y * radius },
        VBMNode:   {
          dr: pt.dr,
          faction: VBM.faction(pt.dr),
          radius,
          pulseAmount: 0.3,
          spinSpeed: 0.2
        },
        Mesh: { shape: 'circle', visible: true, alpha: 1 }
      }, `hex-cell`)

      const node = world.scene.createNode(id, parentNode, `cell-${pt.index}`)
      node.local.x = pt.x * radius
      node.local.y = pt.y * radius
    }
    return world
  },

  // Attach a user script to any entity
  attachScript(world, entityId, { onUpdate, onEvent } = {}) {
    world.components.add(entityId, 'Script', { onUpdate, onEvent })
    return world
  }
}


// ─────────────────────────────────────────────
// SECTION 12: QUICK-START EXAMPLE
// ─────────────────────────────────────────────
//
// import { World, CanvasRenderSystem, Factory, VBM } from './vbm-engine-core.js'
//
// const canvas = document.getElementById('c')
// canvas.width = window.innerWidth
// canvas.height = window.innerHeight
//
// const world = new World({ resonanceRadius: 80 })
//
// // Add the canvas renderer
// const palette = (phase, alpha) =>
//   `hsla(${40+20*Math.sin(phase)},80%,55%,${alpha})`
// world.addSystem(new CanvasRenderSystem(world, canvas, palette))
//
// // Build the flower
// Factory.flowerOfLife(world, rings=5, radius=60)
//
// // Listen for resonance events
// world.events.on('vbm-resonance', ({ entityA, entityB }) => {
//   console.log(`Resonance between ${entityA} and ${entityB}!`)
//   // trigger bloom, play sound, update score, etc.
// })
//
// // Attach a script to entity 1
// Factory.attachScript(world, 1, {
//   onUpdate: (id, dt, world) => {
//     const tr = world.components.get(id, 'Transform')
//     tr.x += Math.sin(performance.now()/1000) * 0.5
//   }
// })
//
// world.start()
