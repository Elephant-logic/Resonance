/**
 * VBM Engine — Physics & Gameplay Systems
 * =========================================
 *
 * Systems (add to world in order):
 *
 *   HexSpatialHash        priority 3  — O(1) neighbour lookup via hex grid
 *   VBMFieldSystem        priority 4  — resonant attraction/repulsion forces
 *   VBMEnergySystem       priority 5  — doubling-circuit energy propagation
 *   VBMParticleSystem     priority 6  — arc particles when family nodes absorb
 *   GameStateSystem       priority 7  — score, combos, lives, mode FSM
 *   VBMCollisionSystem    priority 8  — proximity events, entity merging
 *
 * New components registered:
 *   Physics     { vx, vy, vz, mass, drag, fixed }
 *   Energy      { charge, maxCharge, absorbing, emitting, cascadeLevel }
 *   Particle    { life, maxLife, vx, vy, vz, dr, fromId, toId }
 *   GameAgent   { type, score, lives, cooldown }
 *
 * Events emitted:
 *   energy-transfer   { from, to, amount, cascadeLevel }
 *   family-absorb     { entityId, energy, position }
 *   family-emit       { entityId, particles }
 *   cascade-complete  { chain, totalEnergy, combo }
 *   entity-merge      { a, b, newId, dr }
 *   score-change      { score, delta, combo, reason }
 *   game-over         { finalScore, highScore }
 *   game-start        { mode }
 */

import { System, VBM } from './vbm-engine-core.js'

// ─────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────

const DOUBLING_NEXT = { 1:2, 2:4, 4:8, 8:7, 7:5, 5:1 }
const DOUBLING_PREV = { 2:1, 4:2, 8:4, 7:8, 5:7, 1:5 }
const FAMILY        = new Set([3, 6, 9])
const RESONANT_PAIRS = [[1,8],[2,7],[4,5],[3,6]]

function isResonant(a, b) {
  return RESONANT_PAIRS.some(([x,y]) => (a===x&&b===y)||(a===y&&b===x)) || (a===9&&b===9)
}

function doublingIndex(dr) {
  return [1,2,4,8,7,5].indexOf(dr)
}

// ─────────────────────────────────────────────
// HEX SPATIAL HASH
// ─────────────────────────────────────────────
// Converts world XY → hex cell coordinates and buckets entities.
// Query neighbours in O(k) where k = entities per cell.

export class HexSpatialHash {
  constructor(cellSize = 80) {
    this.cellSize = cellSize
    this._cells   = new Map()   // key → Set<entityId>
    this._entityCell = new Map() // entityId → key
  }

  _key(q, r) { return `${q},${r}` }

  _worldToHex(x, y) {
    const q = Math.round(x / this.cellSize)
    const r = Math.round(y / this.cellSize - q * 0.5)
    return [q, r]
  }

  insert(id, x, y) {
    const [q, r] = this._worldToHex(x, y)
    const key = this._key(q, r)
    const prev = this._entityCell.get(id)
    if (prev === key) return  // no cell change

    // Remove from old cell
    if (prev !== undefined) {
      const old = this._cells.get(prev)
      if (old) { old.delete(id); if (old.size === 0) this._cells.delete(prev) }
    }
    if (!this._cells.has(key)) this._cells.set(key, new Set())
    this._cells.get(key).add(id)
    this._entityCell.set(id, key)
  }

  remove(id) {
    const key = this._entityCell.get(id)
    if (key === undefined) return
    const cell = this._cells.get(key)
    if (cell) { cell.delete(id); if (cell.size === 0) this._cells.delete(key) }
    this._entityCell.delete(id)
  }

  // Returns all entity IDs within radius cells of (x,y), excluding self
  nearby(x, y, radius = 1, selfId = -1) {
    const [qc, rc] = this._worldToHex(x, y)
    const results = []
    for (let dq = -radius; dq <= radius; dq++) {
      for (let dr = -radius; dr <= radius; dr++) {
        const key = this._key(qc+dq, rc+dr)
        const cell = this._cells.get(key)
        if (!cell) continue
        for (const id of cell) {
          if (id !== selfId) results.push(id)
        }
      }
    }
    return results
  }

  clear() { this._cells.clear(); this._entityCell.clear() }
}

// ─────────────────────────────────────────────
// SYSTEM: HEX SPATIAL HASH UPDATER
// ─────────────────────────────────────────────

export class HexSpatialHashSystem extends System {
  constructor(world, cellSize = 80) {
    super(world)
    this.priority = 3
    this.hash = new HexSpatialHash(cellSize)
    world.spatialHash = this.hash  // expose globally
  }
  update(dt) {
    const { components } = this.world
    const ids = components.query('Transform', 'VBMNode')
    for (const id of ids) {
      const tr = components.get(id, 'Transform')
      this.hash.insert(id, tr.worldX ?? 0, tr.worldY ?? 0)
    }
  }
}

// ─────────────────────────────────────────────
// SYSTEM: VBM FIELD (force field)
// ─────────────────────────────────────────────
// Resonant pairs attract, same-DR repel, family nodes pull doublers

export class VBMFieldSystem extends System {
  constructor(world, config = {}) {
    super(world)
    this.priority = 4
    this.cfg = {
      attractStrength:  180,
      repelStrength:    120,
      familyPull:       260,
      damping:          0.88,
      maxForce:         400,
      interactRadius:   160,
      ...config
    }
  }

  init() {
    // Register Physics component if not already
    if (!this.world.components._stores.has('Physics')) {
      this.world.components.register('Physics', {
        vx: 0, vy: 0, vz: 0,
        mass: 1, drag: 0.92, fixed: false
      })
    }
  }

  update(dt) {
    const { components, spatialHash } = this.world
    if (!spatialHash) return

    const ids = components.query('Physics', 'Transform', 'VBMNode')
    const cfg = this.cfg

    for (const id of ids) {
      const phys = components.get(id, 'Physics')
      if (phys.fixed) continue

      const tr  = components.get(id, 'Transform')
      const vbm = components.get(id, 'VBMNode')
      const x   = tr.worldX ?? 0
      const y   = tr.worldY ?? 0

      let fx = 0, fy = 0

      // Pull toward origin (torus field boundary)
      const distO = Math.sqrt(x*x + y*y)
      if (distO > 280) {
        const scale = (distO - 280) * 0.8
        fx -= (x / distO) * scale
        fy -= (y / distO) * scale
      }

      // Neighbour interactions
      const neighbours = spatialHash.nearby(x, y, 2, id)
      for (const nid of neighbours) {
        const ntr  = components.get(nid, 'Transform')
        if (!ntr) continue
        const nvbm = components.get(nid, 'VBMNode')
        if (!nvbm) continue

        const nx = ntr.worldX ?? 0
        const ny = ntr.worldY ?? 0
        const dx = x - nx
        const dy = y - ny
        const dist = Math.sqrt(dx*dx + dy*dy) + 0.001
        if (dist > cfg.interactRadius) continue

        const falloff = 1 - dist / cfg.interactRadius
        const norm_x = dx / dist
        const norm_y = dy / dist

        if (isResonant(vbm.dr, nvbm.dr)) {
          // Resonant pairs attract
          const f = cfg.attractStrength * falloff * falloff
          fx -= norm_x * f
          fy -= norm_y * f
        } else if (vbm.dr === nvbm.dr) {
          // Same DR repels
          const f = cfg.repelStrength * falloff
          fx += norm_x * f
          fy += norm_y * f
        }

        // Family nodes pull doublers
        if (FAMILY.has(nvbm.dr) && !FAMILY.has(vbm.dr)) {
          const f = cfg.familyPull * falloff * falloff * nvbm.energy * 0.3
          fx -= norm_x * f
          fy -= norm_y * f
        }

        // Minimum separation
        if (dist < 55) {
          const push = (55 - dist) * 3.0
          fx += norm_x * push
          fy += norm_y * push
        }
      }

      // Clamp and apply
      const fmag = Math.sqrt(fx*fx + fy*fy)
      if (fmag > cfg.maxForce) {
        fx = fx/fmag * cfg.maxForce
        fy = fy/fmag * cfg.maxForce
      }

      phys.vx = (phys.vx + fx * dt) * phys.drag
      phys.vy = (phys.vy + fy * dt) * phys.drag

      // Write back to local transform
      const node = this.world.scene.getNode(id)
      if (node) {
        node.local.x += phys.vx * dt
        node.local.y += phys.vy * dt
      }
    }
  }
}

// ─────────────────────────────────────────────
// SYSTEM: VBM ENERGY PROPAGATION
// ─────────────────────────────────────────────
// Energy flows along the doubling circuit: 1→2→4→8→7→5→1
// Family nodes absorb from all doublers and emit as light

export class VBMEnergySystem extends System {
  constructor(world, config = {}) {
    super(world)
    this.priority = 5
    this.cfg = {
      transferRadius:   120,
      transferRate:     0.35,   // fraction per second
      familyAbsorb:     0.6,
      familyDecay:      0.7,
      maxCharge:        1.0,
      chargeDecay:      0.08,
      cascadeThreshold: 0.7,    // charge level to trigger cascade
      ...config
    }
    this._cascadeChains = []  // active cascade chains
  }

  init() {
    if (!this.world.components._stores.has('Energy')) {
      this.world.components.register('Energy', {
        charge:       0,
        maxCharge:    1,
        absorbing:    false,
        emitting:     false,
        cascadeLevel: 0,
        lastTransfer: 0
      })
    }
  }

  // Inject energy into an entity (called by collision/player action)
  inject(entityId, amount) {
    const energy = this.world.components.get(entityId, 'Energy')
    if (!energy) return
    energy.charge = Math.min(energy.maxCharge, energy.charge + amount)
  }

  update(dt) {
    const { components, events, spatialHash } = this.world
    if (!spatialHash) return

    const cfg  = this.cfg
    const now  = performance.now()
    const ids  = components.query('Energy', 'VBMNode', 'Transform')

    for (const id of ids) {
      const energy = components.get(id, 'Energy')
      const vbm    = components.get(id, 'VBMNode')
      const tr     = components.get(id, 'Transform')

      // Natural decay
      energy.charge = Math.max(0, energy.charge - cfg.chargeDecay * dt)
      energy.emitting  = energy.charge > 0.1
      energy.absorbing = false

      const x = tr.worldX ?? 0
      const y = tr.worldY ?? 0

      if (energy.charge < 0.05) continue

      const neighbours = spatialHash.nearby(x, y, 2, id)

      if (FAMILY.has(vbm.dr)) {
        // ── Family node: absorb from nearby doublers ──────────────
        let absorbed = 0
        for (const nid of neighbours) {
          const nEnergy = components.get(nid, 'Energy')
          const nVbm    = components.get(nid, 'VBMNode')
          if (!nEnergy || !nVbm) continue
          if (FAMILY.has(nVbm.dr)) continue

          const ntr   = components.get(nid, 'Transform')
          const dx    = x - (ntr.worldX ?? 0)
          const dy    = y - (ntr.worldY ?? 0)
          const dist  = Math.sqrt(dx*dx + dy*dy)
          if (dist > cfg.transferRadius) continue

          const amount = nEnergy.charge * cfg.familyAbsorb * dt
          if (amount < 0.001) continue

          nEnergy.charge  = Math.max(0, nEnergy.charge - amount)
          energy.charge   = Math.min(energy.maxCharge, energy.charge + amount * 0.5)
          absorbed += amount

          events.emit('energy-transfer', {
            from: nid, to: id, amount, cascadeLevel: nEnergy.cascadeLevel
          })
        }

        if (absorbed > 0.1) {
          energy.absorbing = true
          vbm.energy = 1.5 + absorbed * 2
          // Big absorption → emit event for particle burst
          if (absorbed > 0.3) {
            events.emit('family-absorb', {
              entityId: id,
              energy:   absorbed,
              position: { x, y }
            })
          }
        }

        energy.charge = Math.max(0, energy.charge - cfg.familyDecay * dt)

      } else {
        // ── Doubling node: pass energy to next in sequence ────────
        const nextDR = DOUBLING_NEXT[vbm.dr]
        if (!nextDR) continue

        let transferred = false
        for (const nid of neighbours) {
          if (transferred) break
          const nVbm = components.get(nid, 'VBMNode')
          if (!nVbm || nVbm.dr !== nextDR) continue

          const ntr  = components.get(nid, 'Transform')
          const dx   = x - (ntr.worldX ?? 0)
          const dy   = y - (ntr.worldY ?? 0)
          const dist = Math.sqrt(dx*dx + dy*dy)
          if (dist > cfg.transferRadius) continue

          const nEnergy = components.get(nid, 'Energy')
          if (!nEnergy) continue

          const amount = energy.charge * cfg.transferRate * dt
          energy.charge  = Math.max(0, energy.charge - amount)
          nEnergy.charge = Math.min(nEnergy.maxCharge, nEnergy.charge + amount)
          nEnergy.cascadeLevel = energy.cascadeLevel + 1

          events.emit('energy-transfer', {
            from: id, to: nid,
            amount,
            cascadeLevel: energy.cascadeLevel
          })

          // Full circuit cascade?
          if (nEnergy.cascadeLevel >= 6) {
            events.emit('cascade-complete', {
              chain:       nEnergy.cascadeLevel,
              totalEnergy: amount,
              combo:       Math.floor(nEnergy.cascadeLevel / 6)
            })
            nEnergy.cascadeLevel = 0
          }

          transferred = true
        }
      }

      // Update VBM pulse energy from charge
      vbm.energy = 1 + energy.charge * 2
    }
  }
}

// ─────────────────────────────────────────────
// SYSTEM: VBM PARTICLE SYSTEM
// ─────────────────────────────────────────────
// Arc particles that travel along doubling-circuit paths.
// Rendered by the game demo via Canvas2D overlay (or handed to GPU renderer).

export class VBMParticleSystem extends System {
  constructor(world, config = {}) {
    super(world)
    this.priority = 6
    this.cfg = {
      particlesPerAbsorb: 18,
      particleLife:       1.4,
      arcSpeed:           180,
      ...config
    }
    this.particles = []   // live particle pool
    this._pool     = []   // dead particle pool
  }

  init() {
    // Listen for family absorb events
    this.world.events.on('family-absorb', ({ entityId, energy, position }) => {
      this._burst(position, energy, entityId)
    })

    this.world.events.on('cascade-complete', ({ chain, totalEnergy, combo }) => {
      // Extra burst on cascade
      const ids = this.world.components.query('VBMNode', 'Transform')
      for (const id of ids) {
        const vbm = this.world.components.get(id, 'VBMNode')
        if (!FAMILY.has(vbm.dr)) continue
        const tr = this.world.components.get(id, 'Transform')
        this._burst({ x: tr.worldX ?? 0, y: tr.worldY ?? 0 }, totalEnergy * combo * 0.5, id)
      }
    })
  }

  _alloc() {
    return this._pool.pop() ?? {
      x:0, y:0, vx:0, vy:0, life:0, maxLife:0,
      dr:1, r:1, g:1, b:1, size:3, alpha:1,
      arcAngle:0, arcRadius:0, arcCenter:[0,0], useArc:false
    }
  }

  _burst(pos, energy, sourceId) {
    const count = Math.ceil(this.cfg.particlesPerAbsorb * (0.5 + energy))
    const vbm   = this.world.components.get(sourceId, 'VBMNode')

    for (let i = 0; i < count; i++) {
      const p = this._alloc()
      const angle   = Math.random() * Math.PI * 2
      const speed   = 60 + Math.random() * this.cfg.arcSpeed
      const drIdx   = doublingIndex(Math.ceil(Math.random() * 9))
      const hue     = (drIdx >= 0 ? drIdx / 6 : 0.48)

      p.x        = pos.x + (Math.random() - 0.5) * 20
      p.y        = pos.y + (Math.random() - 0.5) * 20
      p.vx       = Math.cos(angle) * speed
      p.vy       = Math.sin(angle) * speed
      p.life     = this.cfg.particleLife * (0.6 + Math.random() * 0.8)
      p.maxLife  = p.life
      p.dr       = vbm ? vbm.dr : 9
      p.size     = 2 + Math.random() * 4

      // VBM colour
      p.r = 0.5 + 0.5 * Math.cos(2 * Math.PI * hue)
      p.g = 0.5 + 0.5 * Math.cos(2 * Math.PI * (hue + 0.33))
      p.b = 0.5 + 0.5 * Math.cos(2 * Math.PI * (hue + 0.67))

      // Some particles travel in arcs (along doubling circuit geometry)
      if (Math.random() < 0.4) {
        p.useArc    = true
        p.arcAngle  = angle
        p.arcRadius = 60 + Math.random() * 80
        p.arcCenter = [pos.x, pos.y]
        p.vx        = 0
        p.vy        = 0
      } else {
        p.useArc = false
      }

      p.alpha = 1
      this.particles.push(p)
    }
  }

  update(dt) {
    const alive = []
    for (const p of this.particles) {
      p.life -= dt
      if (p.life <= 0) { this._pool.push(p); continue }

      const t = 1 - p.life / p.maxLife
      p.alpha = Math.pow(1 - t, 0.6)

      if (p.useArc) {
        p.arcAngle += dt * (1.8 + p.arcRadius * 0.004)
        p.x = p.arcCenter[0] + Math.cos(p.arcAngle) * p.arcRadius * (1 + t * 0.5)
        p.y = p.arcCenter[1] + Math.sin(p.arcAngle) * p.arcRadius * (1 + t * 0.5)
        p.arcRadius *= 1 + dt * 0.4
      } else {
        // Gravity toward origin
        const dist = Math.sqrt(p.x*p.x + p.y*p.y) + 0.001
        p.vx -= (p.x / dist) * 30 * dt
        p.vy -= (p.y / dist) * 30 * dt
        p.vx *= 0.98
        p.vy *= 0.98
        p.x += p.vx * dt
        p.y += p.vy * dt
      }

      p.size = (2 + (p.maxLife - p.life) * 1.5) * (1 - t * 0.4)
      alive.push(p)
    }
    this.particles = alive
  }

  // Draw onto a canvas 2D context (call from render loop)
  draw(ctx, cx, cy) {
    for (const p of this.particles) {
      const px = cx + p.x, py = cy + p.y
      const col = `rgba(${(p.r*255)|0},${(p.g*255)|0},${(p.b*255)|0},${p.alpha.toFixed(3)})`
      ctx.beginPath()
      ctx.arc(px, py, p.size, 0, Math.PI * 2)
      ctx.fillStyle = col
      ctx.fill()
      // Glow trail
      ctx.beginPath()
      ctx.arc(px, py, p.size * 2.5, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(${(p.r*255)|0},${(p.g*255)|0},${(p.b*255)|0},${(p.alpha*0.15).toFixed(3)})`
      ctx.fill()
    }
  }
}

// ─────────────────────────────────────────────
// SYSTEM: VBM COLLISION
// ─────────────────────────────────────────────
// Proximity events + entity merging when two same-DR nodes collide

export class VBMCollisionSystem extends System {
  constructor(world, config = {}) {
    super(world)
    this.priority = 8
    this.cfg = {
      collideRadius: 52,
      mergeRadius:   28,
      cooldown:      800,   // ms between merges for same entity
      ...config
    }
    this._cooldowns = new Map()  // entityId → timestamp
  }

  update(dt) {
    const { components, events, spatialHash } = this.world
    if (!spatialHash) return

    const now  = performance.now()
    const cfg  = this.cfg
    const ids  = components.query('VBMNode', 'Transform', 'Physics')
    const checked = new Set()

    for (const id of ids) {
      const tr  = components.get(id, 'Transform')
      const vbm = components.get(id, 'VBMNode')
      const x   = tr.worldX ?? 0
      const y   = tr.worldY ?? 0

      const neighbours = spatialHash.nearby(x, y, 1, id)

      for (const nid of neighbours) {
        const pairKey = id < nid ? `${id}:${nid}` : `${nid}:${id}`
        if (checked.has(pairKey)) continue
        checked.add(pairKey)

        const ntr  = components.get(nid, 'Transform')
        const nvbm = components.get(nid, 'VBMNode')
        if (!ntr || !nvbm) continue

        const dx   = x - (ntr.worldX ?? 0)
        const dy   = y - (ntr.worldY ?? 0)
        const dist = Math.sqrt(dx*dx + dy*dy)

        if (dist > cfg.collideRadius) continue

        // Resonance proximity — inject energy
        if (isResonant(vbm.dr, nvbm.dr)) {
          const eA = components.get(id,  'Energy')
          const eB = components.get(nid, 'Energy')
          if (eA) this._injectEnergy(id, eA, 0.04 * dt)
          if (eB) this._injectEnergy(nid, eB, 0.04 * dt)
          events.emit('vbm-resonance', { entityA: id, entityB: nid, dist })
        }

        // Merge: same DR + very close + not family
        if (dist < cfg.mergeRadius &&
            vbm.dr === nvbm.dr &&
            !FAMILY.has(vbm.dr)) {

          const cdA = this._cooldowns.get(id)  ?? 0
          const cdB = this._cooldowns.get(nid) ?? 0
          if (now - cdA < cfg.cooldown || now - cdB < cfg.cooldown) continue

          this._merge(id, nid, vbm.dr)
          this._cooldowns.set(id, now)
        }
      }
    }
  }

  _injectEnergy(id, energy, amount) {
    energy.charge = Math.min(energy.maxCharge, energy.charge + amount)
  }

  _merge(idA, idB, dr) {
    const { components, events, world } = this
    const trA  = components.get(idA, 'Transform')
    const trB  = components.get(idB, 'Transform')
    const eA   = components.get(idA, 'Energy')
    const eB   = components.get(idB, 'Energy')

    // New DR = digital root of (drA + drB) → next in doubling or family escalation
    const newDR = VBM.digitalRoot((dr * 2))
    const mx    = ((trA.worldX ?? 0) + (trB.worldX ?? 0)) * 0.5
    const my    = ((trA.worldY ?? 0) + (trB.worldY ?? 0)) * 0.5

    // Spawn merged entity
    const newId = world.spawn({
      Transform: { x: mx, y: my },
      VBMNode: {
        dr:      newDR,
        faction: FAMILY.has(newDR) ? 'family' : 'doubling',
        radius:  68,
        pulseAmount: 0.4,
        spinSpeed:   0.3
      },
      Mesh:    { shape: FAMILY.has(newDR) ? 'sphere' : 'torus', visible: true, alpha: 1 },
      Physics: { vx: 0, vy: 0, mass: 1.4, drag: 0.90, fixed: false },
      Energy:  { charge: (eA?.charge ?? 0) + (eB?.charge ?? 0), maxCharge: 1, cascadeLevel: 0 }
    }, 'merged')

    world.scene.createNode(newId, world.scene.root, `merged-${newDR}`)
    const node = world.scene.getNode(newId)
    if (node) { node.local.x = mx; node.local.y = my }

    events.emit('entity-merge', { a: idA, b: idB, newId, dr: newDR })

    // Destroy originals
    world.destroy(idA)
    world.destroy(idB)
  }
}

// ─────────────────────────────────────────────
// SYSTEM: GAME STATE
// ─────────────────────────────────────────────

export const GameMode = {
  ATTRACT:   'attract',   // demo / attract screen, auto-play
  PLAYING:   'playing',   // active game
  PAUSED:    'paused',
  GAMEOVER:  'gameover',
  VICTORY:   'victory'
}

export class GameStateSystem extends System {
  constructor(world, config = {}) {
    super(world)
    this.priority = 7
    this.cfg = {
      startLives:      3,
      scorePerTransfer: 10,
      scorePerCascade:  500,
      scorePerMerge:    250,
      comboWindow:      2.0,   // seconds to maintain combo
      winScore:         50000,
      ...config
    }

    this.mode        = GameMode.ATTRACT
    this.score       = 0
    this.highScore   = parseInt(localStorage.getItem('vbm-highscore') ?? '0')
    this.lives       = this.cfg.startLives
    this.combo       = 1
    this.comboTimer  = 0
    this.totalEnergy = 0
    this.cascades    = 0
    this.merges      = 0
    this._t          = 0
  }

  init() {
    const { events } = this.world

    events.on('energy-transfer', ({ amount, cascadeLevel }) => {
      if (this.mode !== GameMode.PLAYING) return
      this._addScore(this.cfg.scorePerTransfer * this.combo, 'transfer')
      this.totalEnergy += amount
      this._refreshCombo()
    })

    events.on('cascade-complete', ({ combo }) => {
      if (this.mode !== GameMode.PLAYING) return
      this.cascades++
      this.combo = Math.min(16, this.combo + combo)
      this._addScore(this.cfg.scorePerCascade * this.combo, 'cascade')
      this._refreshCombo()
    })

    events.on('entity-merge', ({ dr }) => {
      if (this.mode !== GameMode.PLAYING) return
      this.merges++
      const bonus = FAMILY.has(dr) ? 3 : 1
      this._addScore(this.cfg.scorePerMerge * this.combo * bonus, 'merge')
      this._refreshCombo()
    })

    events.on('family-absorb', ({ energy }) => {
      if (this.mode !== GameMode.PLAYING) return
      this._addScore(Math.round(energy * 200 * this.combo), 'absorb')
    })
  }

  _addScore(delta, reason) {
    delta = Math.round(delta)
    this.score += delta
    this.world.events.emit('score-change', {
      score: this.score, delta, combo: this.combo, reason
    })
    if (this.score >= this.cfg.winScore) this._victory()
  }

  _refreshCombo() {
    this.comboTimer = this.cfg.comboWindow
  }

  startGame() {
    this.mode       = GameMode.PLAYING
    this.score      = 0
    this.lives      = this.cfg.startLives
    this.combo      = 1
    this.comboTimer = 0
    this.cascades   = 0
    this.merges     = 0
    this.totalEnergy= 0
    this.world.events.emit('game-start', { mode: this.mode })
  }

  pauseGame() {
    this.mode = this.mode === GameMode.PAUSED ? GameMode.PLAYING : GameMode.PAUSED
  }

  _victory() {
    this.mode = GameMode.VICTORY
    if (this.score > this.highScore) {
      this.highScore = this.score
      localStorage.setItem('vbm-highscore', this.highScore)
    }
    this.world.events.emit('game-over', { finalScore: this.score, highScore: this.highScore, victory: true })
  }

  loseLife() {
    this.lives--
    if (this.lives <= 0) {
      this.mode = GameMode.GAMEOVER
      if (this.score > this.highScore) {
        this.highScore = this.score
        localStorage.setItem('vbm-highscore', this.highScore)
      }
      this.world.events.emit('game-over', { finalScore: this.score, highScore: this.highScore, victory: false })
    }
  }

  update(dt) {
    this._t += dt
    if (this.mode === GameMode.PAUSED || this.mode === GameMode.GAMEOVER || this.mode === GameMode.VICTORY) return

    // Combo decay
    if (this.comboTimer > 0) {
      this.comboTimer -= dt
      if (this.comboTimer <= 0) {
        this.combo = Math.max(1, Math.floor(this.combo * 0.5))
        this.comboTimer = 0
      }
    }
  }
}

// ─────────────────────────────────────────────
// PLAYER INPUT HANDLER
// ─────────────────────────────────────────────
// Translates mouse/touch clicks into energy injections.
// Attach to canvas after world is built.

export class VBMInputHandler {
  constructor(world, canvas, energySystem) {
    this.world  = world
    this.canvas = canvas
    this.energy = energySystem
    this._onDown = this._onDown.bind(this)
    canvas.addEventListener('pointerdown', this._onDown)
  }

  _onDown(e) {
    const { world } = this
    const gameState = world._systems.find(s => s instanceof GameStateSystem)
    if (gameState && gameState.mode === GameMode.ATTRACT) {
      gameState.startGame()
      return
    }
    if (gameState && gameState.mode !== GameMode.PLAYING) return

    // Find nearest entity to click
    const rect = this.canvas.getBoundingClientRect()
    const dpr  = window.devicePixelRatio || 1
    const cx   = (this.canvas.width  / dpr) * 0.5
    const cy   = (this.canvas.height / dpr) * 0.5
    const mx   = (e.clientX - rect.left) - cx
    const my   = (e.clientY - rect.top)  - cy

    let closestId   = -1
    let closestDist = 80  // max click radius

    world.components.query('VBMNode', 'Transform').forEach(id => {
      const tr  = world.components.get(id, 'Transform')
      const dx  = (tr.worldX ?? 0) - mx
      const dy  = (tr.worldY ?? 0) - my
      const d   = Math.sqrt(dx*dx + dy*dy)
      if (d < closestDist) { closestDist = d; closestId = id }
    })

    if (closestId !== -1) {
      this.energy.inject(closestId, 0.65)
      world.events.emit('player-tap', { entityId: closestId, x: mx, y: my })
    }
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._onDown)
  }
}

// ─────────────────────────────────────────────
// FACTORY: build physics-enabled flower
// ─────────────────────────────────────────────

export function spawnPhysicsFlower(world, rings = 4, radius = 62) {
  const pts = VBM.hexGrid(rings)

  for (const pt of pts) {
    const isFamily = FAMILY.has(pt.dr)
    const id = world.spawn({
      Transform: { x: pt.x * radius, y: pt.y * radius },
      VBMNode: {
        dr:          pt.dr,
        faction:     isFamily ? 'family' : 'doubling',
        radius,
        pulseAmount: 0.3,
        spinSpeed:   0.2
      },
      Mesh:    { shape: isFamily ? 'sphere' : 'torus', visible: true, alpha: 1 },
      Physics: {
        vx:    (Math.random() - 0.5) * 8,
        vy:    (Math.random() - 0.5) * 8,
        mass:  isFamily ? 1.8 : 1.0,
        drag:  isFamily ? 0.95 : 0.91,
        fixed: pt.ring === 0  // center node is fixed
      },
      Energy:  { charge: 0, maxCharge: 1, cascadeLevel: 0 }
    }, isFamily ? 'family-node' : 'doubling-node')

    const node = world.scene.createNode(id, world.scene.root, `cell-${pt.index}`)
    node.local.x = pt.x * radius
    node.local.y = pt.y * radius
  }

  return world
}
