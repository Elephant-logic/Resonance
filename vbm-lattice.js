/**
 * VBM INFINITE LATTICE ENGINE
 * ============================
 * The Flower of Life is the coordinate system of reality.
 * Every point in space has a hex address and a digital root.
 * Visibility functions decide what exists.
 * The same mathematics governs geometry and physics simultaneously.
 *
 * Core idea:
 *   - 3D hex lattice, infinite in all directions
 *   - f(q,r,s,t) → visible/invisible decides what you see
 *   - Digital root of coordinates → physics character of that cell
 *   - Zoom in → sub-lattice emerges at finer scale
 *   - Zoom out → macro structure appears
 *   - Same function, same physics, different resolution
 *
 * Environments are mathematical functions, not authored geometry.
 * A mountain isn't placed — it's the region where f() returns true.
 */

// ─────────────────────────────────────────────────────────────────
// VBM CORE MATHEMATICS
// ─────────────────────────────────────────────────────────────────

export const VBM = {
  // The foundational function — everything derives from this
  digitalRoot(n) {
    if (n === 0) return 9
    const r = Math.abs(Math.floor(n)) % 9
    return r === 0 ? 9 : r
  },

  // Digital root of a 3D coordinate — governs all physics at that point
  coordRoot(q, r, s) {
    return this.digitalRoot(Math.abs(q) + Math.abs(r) + Math.abs(s) + 1)
  },

  // Resonant pair check — these cells attract each other
  resonant(drA, drB) {
    const pairs = [[1,8],[2,7],[4,5],[3,6],[9,9]]
    return pairs.some(([a,b]) => (drA===a&&drB===b)||(drA===b&&drB===a))
  },

  DOUBLING: [1,2,4,8,7,5],
  FAMILY:   [3,6,9],

  // VBM colour for a digital root + phase
  colour(dr, phase, energy=1) {
    const fam = this.FAMILY.includes(dr)
    const h   = fam ? (0.48 + 0.06*Math.sin(phase)) : (0.08 + 0.06*[1,2,4,8,7,5].indexOf(dr)/5)
    const r   = 0.5+0.5*Math.cos(2*Math.PI*h)
    const g   = 0.5+0.5*Math.cos(2*Math.PI*(h+0.333))
    const b   = 0.5+0.5*Math.cos(2*Math.PI*(h+0.667))
    return [r*energy, g*energy, b*energy]
  },

  // Pulse — oscillation rate based on DR
  pulse(dr, t, strength=0.3) {
    const angle = (this.DOUBLING.indexOf(dr)/6)*Math.PI*2
    return 1 + strength * Math.sin(t*2 + angle)
  },

  // 3D hex coordinates to world XYZ
  hexToWorld(q, r, s, cellSize) {
    const x = cellSize * (Math.sqrt(3)*q + Math.sqrt(3)/2*r)
    const y = cellSize * s
    const z = cellSize * (3/2*r)
    return [x, y, z]
  },

  // World XYZ to nearest hex coordinate
  worldToHex(wx, wy, wz, cellSize) {
    const r = Math.round(wz / (cellSize * 1.5))
    const q = Math.round((wx/cellSize - Math.sqrt(3)/2*r) / Math.sqrt(3))
    const s = Math.round(wy / cellSize)
    return [q, r, s]
  }
}

// ─────────────────────────────────────────────────────────────────
// NOISE — for organic environment generation
// Seeded simplex-style noise, pure JS, no dependencies
// ─────────────────────────────────────────────────────────────────

class Noise {
  constructor(seed=42) {
    this._p = new Uint8Array(512)
    let s = seed>>>0
    for (let i=0;i<256;i++) this._p[i]=i
    for (let i=255;i>0;i--) {
      s=(s*1664525+1013904223)>>>0
      const j=s%(i+1)
      ;[this._p[i],this._p[j]]=[this._p[j],this._p[i]]
    }
    for (let i=0;i<256;i++) this._p[i+256]=this._p[i]
  }

  _fade(t){ return t*t*t*(t*(t*6-15)+10) }
  _lerp(a,b,t){ return a+t*(b-a) }
  _grad(h,x,y,z){
    h&=15
    const u=h<8?x:y, v=h<4?y:h===12||h===14?x:z
    return ((h&1)?-u:u)+((h&2)?-v:v)
  }

  get(x,y,z=0){
    const p=this._p
    const X=Math.floor(x)&255, Y=Math.floor(y)&255, Z=Math.floor(z)&255
    x-=Math.floor(x); y-=Math.floor(y); z-=Math.floor(z)
    const u=this._fade(x), v=this._fade(y), w=this._fade(z)
    const A=p[X]+Y, AA=p[A]+Z, AB=p[A+1]+Z
    const B=p[X+1]+Y, BA=p[B]+Z, BB=p[B+1]+Z
    return this._lerp(
      this._lerp(this._lerp(this._grad(p[AA],x,y,z),this._grad(p[BA],x-1,y,z),u),
                 this._lerp(this._grad(p[AB],x,y-1,z),this._grad(p[BB],x-1,y-1,z),u),v),
      this._lerp(this._lerp(this._grad(p[AA+1],x,y,z-1),this._grad(p[BA+1],x-1,y,z-1),u),
                 this._lerp(this._grad(p[AB+1],x,y-1,z-1),this._grad(p[BB+1],x-1,y-1,z-1),u),v),w
    )
  }

  // Fractal brownian motion — layered noise for natural terrain
  fbm(x,y,z,octaves=4,lacunarity=2,gain=0.5){
    let v=0, amp=1, freq=1, max=0
    for(let i=0;i<octaves;i++){
      v+=this.get(x*freq,y*freq,z*freq)*amp
      max+=amp; amp*=gain; freq*=lacunarity
    }
    return v/max
  }
}

// ─────────────────────────────────────────────────────────────────
// VISIBILITY FUNCTIONS
// f(q,r,s,t,noise,scale) → boolean
// These ARE the environments. No other geometry exists.
// ─────────────────────────────────────────────────────────────────

export const Environments = {

  // ── VOID — nothing visible, just the field ───────────────────
  void: () => false,

  // ── PLANE — infinite flat floor ─────────────────────────────
  plane: (q,r,s) => s === 0,

  // ── LANDSCAPE — organic terrain from noise ───────────────────
  landscape(q, r, s, t, noise, scale=1) {
    const height = Math.floor(noise.fbm(q*0.08*scale, r*0.08*scale, 0) * 8)
    return s <= height && s >= -1
  },

  // ── CAVE — hollow sphere shell you stand inside ──────────────
  cave(q, r, s, t, noise) {
    const dist = Math.sqrt(q*q + r*r*0.6 + s*s)
    const R    = 14
    const warp = noise.fbm(q*0.15, r*0.15, s*0.15) * 3
    return dist > R - 2 + warp && dist < R + warp
  },

  // ── CRYSTAL — faceted structure from DR geometry ─────────────
  crystal(q, r, s, t, noise) {
    const dist = Math.sqrt(q*q + r*r + s*s)
    const dr   = VBM.digitalRoot(Math.abs(q)+Math.abs(r)+Math.abs(s)+1)
    const fam  = VBM.FAMILY.includes(dr)
    // Family cells form spires, doubling cells form faces
    if (fam) return dist < 3 + Math.abs(s) * 0.8 && s >= 0
    return Math.abs(s) < dr * 0.4 + 1 && dist < 10
  },

  // ── CORRIDOR — tunnel through space ─────────────────────────
  corridor(q, r, s, t, noise) {
    const warpQ = noise.fbm(r*0.1, s*0.1, t*0.02) * 2
    const warpS = noise.fbm(q*0.1, r*0.05, t*0.02+5) * 1.5
    const inTube = Math.abs(q + warpQ) < 4 && s > warpS && s < 5 + warpS
    // Walls, floor, ceiling
    const wall   = (Math.abs(q + warpQ) > 3 && Math.abs(q + warpQ) < 5) && s > warpS && s < 5 + warpS
    const floor  = s <= warpS + 0.5 && Math.abs(q + warpQ) < 5
    const ceil   = s >= 4.5 + warpS && Math.abs(q + warpQ) < 5
    return wall || floor || ceil
  },

  // ── CATHEDRAL — soaring arched space ────────────────────────
  cathedral(q, r, s, t, noise) {
    const absQ = Math.abs(q), absR = Math.abs(r)
    // Nave floor
    if (s <= 0 && absQ < 8 && absR < 20) return true
    // Columns at intervals
    const colQ = Math.round(q / 4) * 4
    const colR = Math.round(r / 5) * 5
    if (Math.abs(q-colQ) < 1 && Math.abs(r-colR) < 1 && s > 0 && s < 14) return true
    // Vaulted ceiling — Gothic arch
    const archH = 12 + Math.cos((q/8)*Math.PI) * 4 * Math.max(0, 1 - absR/20)
    if (absQ < 8 && absR < 20 && s > archH - 1 && s < archH + 1) return true
    // Side walls
    if ((absQ > 7 && absQ < 9) && absR < 20 && s > 0 && s < 10) return true
    return false
  },

  // ── COSMOS — galaxy structure from doubling arcs ─────────────
  cosmos(q, r, s, t, noise) {
    const dist = Math.sqrt(q*q + r*r)
    const angle = Math.atan2(r, q)
    const dr = VBM.digitalRoot(Math.abs(q)+Math.abs(r)+Math.abs(s)+1)
    // Six spiral arms (doubling circuit)
    for (let arm=0; arm<6; arm++) {
      const armAngle = (arm/6)*Math.PI*2
      const spiralAngle = armAngle + dist * 0.15
      const dAngle = ((angle - spiralAngle) % (Math.PI*2) + Math.PI*2) % (Math.PI*2)
      const minDAngle = Math.min(dAngle, Math.PI*2 - dAngle)
      if (minDAngle < 0.35 && dist < 30 && Math.abs(s) < 1 + noise.get(q*0.1,r*0.1)*1.5) return true
    }
    // Galactic core
    if (dist < 4 && Math.abs(s) < 2) return true
    // Family node supernovae
    for (let fi=0; fi<3; fi++) {
      const a = (fi/3)*Math.PI*2
      const cx = Math.cos(a)*12, cz = Math.sin(a)*12
      const fd = Math.sqrt((q-cx)**2 + (r-cz)**2 + s*s)
      if (fd < 2.5) return true
    }
    return false
  },

  // ── FRACTAL — recursive hex structure ───────────────────────
  fractal(q, r, s, t, noise) {
    // A cell is visible if its coordinate's DR matches certain values
    // at multiple scales simultaneously — creates self-similar structure
    const dr1 = VBM.digitalRoot(Math.abs(q)+Math.abs(r)+Math.abs(s)+1)
    const dr2 = VBM.digitalRoot(Math.abs(Math.floor(q/3))+Math.abs(Math.floor(r/3))+Math.abs(Math.floor(s/3))+1)
    const dr3 = VBM.digitalRoot(Math.abs(Math.floor(q/9))+Math.abs(Math.floor(r/9))+Math.abs(Math.floor(s/9))+1)
    // Visible where the doubling circuit aligns at two scales
    return VBM.DOUBLING.includes(dr1) && (VBM.resonant(dr1,dr2) || VBM.resonant(dr2,dr3))
  },

  // ── GROWING — time-based organic growth ──────────────────────
  growing(q, r, s, t, noise) {
    const dist  = Math.sqrt(q*q + r*r*0.7 + s*s)
    const dr    = VBM.coordRoot(q, r, s)
    // Growth rate varies by DR — family nodes grow fastest
    const rate  = VBM.FAMILY.includes(dr) ? 1.4 : 0.8
    const grown = t * rate
    // Organic surface noise
    const surf  = noise.fbm(q*0.2, r*0.2, s*0.2+t*0.05) * 3
    return dist < grown + surf && s <= 0 + surf * 0.5
  },

  // ── RESONANCE FIELD — cells visible only where resonant pairs meet
  resonanceField(q, r, s, t, noise) {
    const dr   = VBM.coordRoot(q, r, s)
    const dist = Math.sqrt(q*q + r*r + s*s)
    // Check neighbours — visible if adjacent to resonant partner
    for (const [dq,dr2,ds] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
      const ndr = VBM.coordRoot(q+dq, r+dr2, s+ds)
      if (VBM.resonant(dr, ndr)) {
        const wave = Math.sin(dist*0.8 - t*1.5) > 0.2
        return wave
      }
    }
    return false
  }
}

// ─────────────────────────────────────────────────────────────────
// LATTICE CELL — one unit of the universe
// ─────────────────────────────────────────────────────────────────

class LatticeCell {
  constructor(q, r, s) {
    this.q = q; this.r = r; this.s = s
    this.dr      = VBM.coordRoot(q, r, s)
    this.charge  = 0      // energy 0-1
    this.phase   = (this.dr/9) * Math.PI * 2
    this.visible = false
    // Each cell is a cluster of Gaussians — count varies by DR
    this.splatCount = VBM.FAMILY.includes(this.dr) ? 120 : 80
  }

  get isFamilyNode() { return VBM.FAMILY.includes(this.dr) }
  get pulseFreq()    { return 432 * (this.dr / 9) }
}

// ─────────────────────────────────────────────────────────────────
// GAUSSIAN SPLAT GENERATOR — one cell → cluster of splats
// The cluster shape adapts to the cell's DR and energy
// ─────────────────────────────────────────────────────────────────

function cellToSplats(cell, wx, wy, wz, cellSize, t, buf, offset, rng) {
  const N      = cell.splatCount
  const dr     = cell.dr
  const fam    = cell.isFamilyNode
  const charge = cell.charge
  const phase  = cell.phase + t * 0.15
  const [cr,cg,cb] = VBM.colour(dr, phase, 1 + charge * 2)

  const STRIDE = 14

  for (let i = 0; i < N; i++) {
    const idx = offset + i
    if (idx * STRIDE + 13 >= buf.length) break

    // Splat position — distributed within cell volume
    // Shape varies by DR:
    // Family (3,6,9) → sphere
    // Doubling (1,2,4,8,7,5) → elongated along their circuit direction
    let sx, sy, sz, scX, scY, scZ

    if (fam) {
      // Sphere distribution
      const u = rng()*2-1, v = rng()*2-1, w = rng()*2-1
      const l = Math.sqrt(u*u+v*v+w*w) || 1
      const r = cellSize * 0.45 * Math.pow(rng(), 0.4)
      sx = wx + (u/l)*r; sy = wy + (v/l)*r; sz = wz + (w/l)*r
      const sc = cellSize * (0.04 + rng()*0.06)
      scX=sc; scY=sc; scZ=sc
    } else {
      // Hex-shaped distribution — flat disc aligned to hex plane
      const angle  = rng() * Math.PI * 2
      const radius = rng() * cellSize * 0.48
      const height = (rng()-0.5) * cellSize * 0.3
      sx = wx + Math.cos(angle) * radius
      sy = wy + height
      sz = wz + Math.sin(angle) * radius
      const sc = cellSize * (0.03 + rng()*0.04)
      scX = sc * 1.4; scY = sc * 0.35; scZ = sc * 1.4
    }

    // Rotation quaternion — random but consistent per-cell
    const ax=rng(), ay=rng(), az=rng()
    const al=Math.sqrt(ax*ax+ay*ay+az*az)||1
    const a=rng()*Math.PI*2
    const s2=Math.sin(a/2)
    const qRot=[ax/al*s2, ay/al*s2, az/al*s2, Math.cos(a/2)]

    // Opacity — family nodes denser, edges fade
    const coreness = 1 - Math.sqrt((sx-wx)**2+(sy-wy)**2+(sz-wz)**2)/(cellSize*0.5)
    const opacity  = Math.max(0.04, coreness * (0.4 + charge*0.5) * (fam?1.4:1))

    // Colour with energy modulation
    const energy = 1 + charge * (fam ? 3 : 1.5)
    const bright = energy * (0.7 + rng()*0.3)

    const base = idx * STRIDE
    buf[base+0]=sx; buf[base+1]=sy; buf[base+2]=sz
    buf[base+3]=qRot[0]; buf[base+4]=qRot[1]; buf[base+5]=qRot[2]; buf[base+6]=qRot[3]
    buf[base+7]=scX; buf[base+8]=scY; buf[base+9]=scZ
    buf[base+10]=opacity
    buf[base+11]=cr*bright; buf[base+12]=cg*bright; buf[base+13]=cb*bright
  }
}

// ─────────────────────────────────────────────────────────────────
// INFINITE LATTICE ENGINE — the universe itself
// ─────────────────────────────────────────────────────────────────

export class InfiniteLatticeEngine {
  constructor(opts = {}) {
    this._viewRadius  = opts.viewRadius  ?? 20    // cells visible in each direction
    this._cellSize    = opts.cellSize    ?? 1.0   // world units per cell
    this._scale       = opts.scale       ?? 1.0   // zoom level
    this._origin      = [0, 0, 0]                 // camera position in lattice space
    this._t           = 0
    this._noise       = new Noise(opts.seed ?? 42)
    this._envFn       = Environments.landscape    // current environment function
    this._envName     = 'landscape'

    // Cell cache — only generate cells in view
    this._cells       = new Map()   // key → LatticeCell
    this._visibleKeys = new Set()   // which cells are currently visible

    // Physics — energy field
    this._energyMap   = new Map()   // key → charge 0-1

    // Splat buffer for GPU
    this._splatBuf    = null
    this._splatCount  = 0
    this._dirty       = true        // need to rebuild splat buffer

    // Density — what fraction of visible cells actually render
    // 0.3 = 30% visible → reads as solid due to optical illusion
    this.density      = opts.density ?? 0.35

    // RNG seeded per-cell for consistent splat placement
    this._seedMap     = new Map()

    // Stats
    this.stats = { cells:0, splats:0, buildMs:0 }
  }

  // ── Set environment function ──────────────────────────────────
  setEnvironment(name) {
    this._envFn   = Environments[name] ?? Environments.landscape
    this._envName = name
    this._dirty   = true
    this._cells.clear()
    this._visibleKeys.clear()
  }

  // ── Move camera / change zoom ─────────────────────────────────
  moveTo(worldX, worldY, worldZ) {
    const [q,r,s] = VBM.worldToHex(worldX, worldY, worldZ, this._cellSize * this._scale)
    this._origin = [q, r, s]
    this._dirty  = true
  }

  zoom(factor) {
    this._scale = Math.max(0.01, Math.min(100, this._scale * factor))
    this._dirty = true
    this._cells.clear()  // cell cache invalid at new scale
  }

  // ── Inject energy at world position ──────────────────────────
  injectAt(worldX, worldY, worldZ, amount=0.8) {
    const [q,r,s] = VBM.worldToHex(worldX, worldY, worldZ, this._cellSize * this._scale)
    const key = `${q},${r},${s}`
    const cell = this._cells.get(key)
    if (cell) {
      cell.charge = Math.min(1, cell.charge + amount)
      this._dirty = true
    }
  }

  // ── Update physics — energy propagation ──────────────────────
  _updatePhysics(dt) {
    const NEXT = { 1:2, 2:4, 4:8, 8:7, 7:5, 5:1 }
    const decay = 0.06

    for (const [key, cell] of this._cells) {
      if (!cell.visible) continue
      cell.phase += dt * 0.2
      cell.charge = Math.max(0, cell.charge - decay * dt)

      if (cell.charge < 0.05) continue

      // Propagate to resonant neighbour in doubling circuit
      const nextDR = NEXT[cell.dr]
      if (!nextDR) continue

      // Find nearest visible neighbour with nextDR
      const [q,r,s] = [cell.q, cell.r, cell.s]
      const dirs = [
        [1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],
        [1,1,0],[-1,-1,0],[1,-1,0],[-1,1,0],
        [1,0,1],[1,0,-1],[-1,0,1],[-1,0,-1],
        [0,1,1],[0,1,-1],[0,-1,1],[0,-1,-1],
      ]
      for (const [dq,dr2,ds] of dirs) {
        const nKey = `${q+dq},${r+dr2},${s+ds}`
        const nb   = this._cells.get(nKey)
        if (!nb || !nb.visible) continue
        if (VBM.resonant(cell.dr, nb.dr)) {
          const transfer = cell.charge * 0.3 * dt
          cell.charge   -= transfer
          nb.charge      = Math.min(1, nb.charge + transfer)
          this._dirty    = true
          break
        }
      }
    }
  }

  // ── Determine which cells are visible ────────────────────────
  _updateVisibility() {
    const [oq, or_, os] = this._origin
    const R  = this._viewRadius
    const fn = this._envFn
    const t  = this._t
    const noise = this._noise

    this._visibleKeys.clear()

    // Iterate cells in view radius
    for (let q=oq-R; q<=oq+R; q++) {
      for (let r=or_-R; r<=or_+R; r++) {
        for (let s=os-Math.floor(R*0.6); s<=os+Math.floor(R*0.6); s++) {
          // Distance check (spherical view volume)
          const dist = Math.sqrt((q-oq)**2 + (r-or_)**2 + (s-os)**2)
          if (dist > R) continue

          // Evaluate visibility function
          const visible = fn(q, r, s, t, noise, this._scale)
          if (!visible) continue

          // Density filter — optical illusion
          // Use seeded random so it's stable (same cell = same decision)
          let seed = this._seedMap.get(`${q},${r},${s}`)
          if (seed === undefined) {
            seed = (Math.abs(q*73856093 ^ r*19349663 ^ s*83492791)) / 2147483647
            this._seedMap.set(`${q},${r},${s}`, seed)
          }
          if (seed > this.density) continue

          const key = `${q},${r},${s}`
          this._visibleKeys.add(key)

          // Get or create cell
          if (!this._cells.has(key)) {
            this._cells.set(key, new LatticeCell(q, r, s))
          }
          this._cells.get(key).visible = true
        }
      }
    }

    // Mark non-visible cells
    for (const [key, cell] of this._cells) {
      if (!this._visibleKeys.has(key)) cell.visible = false
    }
  }

  // ── Build splat buffer from visible cells ─────────────────────
  _buildSplatBuffer() {
    const start   = performance.now()
    const cells   = []
    const cs      = this._cellSize * this._scale

    for (const key of this._visibleKeys) {
      const cell = this._cells.get(key)
      if (cell) cells.push(cell)
    }

    const STRIDE      = 14
    const totalSplats = cells.reduce((sum,c) => sum+c.splatCount, 0)
    const buf         = new Float32Array(totalSplats * STRIDE)
    let   offset      = 0

    for (const cell of cells) {
      const [wx,wy,wz] = VBM.hexToWorld(cell.q, cell.r, cell.s, cs)
      // Per-cell seeded RNG for stable splat placement
      const seed = Math.abs(cell.q*31 + cell.r*37 + cell.s*41)
      let   s2   = (seed * 1664525 + 1013904223) >>> 0
      const rng  = () => { s2=(s2*1664525+1013904223)>>>0; return s2/4294967296 }
      cellToSplats(cell, wx, wy, wz, cs, this._t, buf, offset, rng)
      offset += cell.splatCount
    }

    this._splatBuf   = buf
    this._splatCount = totalSplats
    this._dirty      = false
    this.stats.cells = cells.length
    this.stats.splats = totalSplats
    this.stats.buildMs = Math.round(performance.now() - start)
    return { buf, count: totalSplats }
  }

  // ── Main update — call every frame ───────────────────────────
  update(dt) {
    this._t += dt
    this._updatePhysics(dt)

    // Rebuild visibility and splat buffer when dirty
    if (this._dirty) {
      this._updateVisibility()
      return this._buildSplatBuffer()
    }

    // Pulse update — modulate existing splats cheaply
    // (charge changes don't require full rebuild)
    return null
  }

  // ── Transition between environments ──────────────────────────
  // Cross-fade by lerping cell visibility probabilities
  async transitionTo(name, duration=2.0) {
    const newFn   = Environments[name]
    const oldFn   = this._envFn
    const start   = this._t

    this._transitioning = true
    this._transitionFn  = (t) => {
      const progress = Math.min(1, (t - start) / duration)
      // Blend: at progress=0 use old, at 1 use new
      return (q, r, s, t2, noise, scale) => {
        const inOld = oldFn(q, r, s, t2, noise, scale)
        const inNew = newFn(q, r, s, t2, noise, scale)
        if (inOld && inNew) return true
        if (inOld) return Math.random() > progress
        if (inNew) return Math.random() < progress
        return false
      }
    }

    // Gradually apply transition function
    const step = () => {
      if (!this._transitioning) return
      const p = Math.min(1, (this._t - start) / duration)
      this._envFn = this._transitionFn(this._t)
      this._dirty = true
      if (p < 1) setTimeout(step, 100)
      else {
        this._envFn   = newFn
        this._envName = name
        this._transitioning = false
        this._dirty   = true
      }
    }
    step()
  }

  // ── Getters ───────────────────────────────────────────────────
  get splatBuffer() { return this._splatBuf }
  get splatCount()  { return this._splatCount }
  get cellSize()    { return this._cellSize * this._scale }
  get scale()       { return this._scale }
  get time()        { return this._t }
}

// ─────────────────────────────────────────────────────────────────
// LATTICE CAMERA
// Navigates the infinite space — WASD + mouse + zoom
// Knows about the lattice coordinate system
// ─────────────────────────────────────────────────────────────────

export class LatticeCamera {
  constructor() {
    this.worldX = 0; this.worldY = 6; this.worldZ = 0
    this.yaw    = 0; this.pitch  = -0.3
    this.moveSpeed  = 4.0
    this.zoomSpeed  = 0.1
    this._keys  = {}
    this._drag  = false
    this._lx = 0; this._ly = 0
    // Smooth movement
    this._velX = 0; this._velY = 0; this._velZ = 0
  }

  attach(canvas) {
    window.addEventListener('keydown', e => this._keys[e.code]=true)
    window.addEventListener('keyup',   e => this._keys[e.code]=false)
    canvas.addEventListener('mousedown', e => {
      if(e.button===0){this._drag=true;this._lx=e.clientX;this._ly=e.clientY}
    })
    window.addEventListener('mouseup', () => this._drag=false)
    window.addEventListener('mousemove', e => {
      if(!this._drag)return
      this.yaw   -= (e.clientX - this._lx) * 0.003
      this.pitch  = Math.max(-1.4, Math.min(1.4, this.pitch - (e.clientY-this._ly)*0.003))
      this._lx = e.clientX; this._ly = e.clientY
    })
    canvas.addEventListener('wheel', e => {
      e.preventDefault()
      this.moveSpeed = Math.max(0.5, Math.min(50, this.moveSpeed * (1 + e.deltaY*0.001)))
    }, { passive:false })
    // Touch
    let lastTouches = null
    canvas.addEventListener('touchstart', e => { lastTouches=e.touches; this._drag=true })
    canvas.addEventListener('touchend', () => { this._drag=false; lastTouches=null })
    canvas.addEventListener('touchmove', e => {
      if(!lastTouches)return
      if(e.touches.length===1){
        this.yaw  -= (e.touches[0].clientX - lastTouches[0].clientX)*0.004
        this.pitch = Math.max(-1.4,Math.min(1.4,this.pitch-(e.touches[0].clientY-lastTouches[0].clientY)*0.004))
      }
      lastTouches = e.touches
    })
  }

  update(dt) {
    const sp = this.moveSpeed
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw)
    const cp = Math.cos(this.pitch)

    // Forward vector
    const fx = sy*cp, fy = Math.sin(this.pitch), fz = cy*cp
    // Right vector
    const rx = cy, rz = -sy

    let dx=0, dy=0, dz=0
    if(this._keys['KeyW']||this._keys['ArrowUp'])   { dx+=fx*sp; dy+=fy*sp; dz+=fz*sp }
    if(this._keys['KeyS']||this._keys['ArrowDown'])  { dx-=fx*sp; dy-=fy*sp; dz-=fz*sp }
    if(this._keys['KeyA']||this._keys['ArrowLeft'])  { dx-=rx*sp; dz-=rz*sp }
    if(this._keys['KeyD']||this._keys['ArrowRight']) { dx+=rx*sp; dz+=rz*sp }
    if(this._keys['Space'])                           dy += sp
    if(this._keys['ShiftLeft']||this._keys['ShiftRight']) dy -= sp

    // Smooth damping
    this._velX = this._velX*0.85 + dx*dt
    this._velY = this._velY*0.85 + dy*dt
    this._velZ = this._velZ*0.85 + dz*dt

    this.worldX += this._velX
    this.worldY += this._velY
    this.worldZ += this._velZ
  }

  get forwardDir() {
    return [
      Math.sin(this.yaw)*Math.cos(this.pitch),
      Math.sin(this.pitch),
      Math.cos(this.yaw)*Math.cos(this.pitch)
    ]
  }
}
