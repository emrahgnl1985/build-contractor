// ============================================================
// src/components/designer/Canvas.tsx
// Konva.js-based deck design canvas with:
// - Drag-and-drop deck sections
// - Dimension input (real-world ft/m)
// - Material fill per section
// - Cost estimation
// - Auto-save to Supabase
// ============================================================
'use client'

import { useRef, useState, useCallback, useEffect } from 'react'
import { Stage, Layer, Rect, Text, Transformer, Line, Group } from 'react-konva'
import type Konva from 'konva'
import { createClient } from '@/lib/supabase/client'
import type { Design, Material, DesignDimensions } from '@/types/database.types'
import { useDebounce } from '@/hooks/useDebounce'

// ── Types ─────────────────────────────────────────────────────

interface DeckSection {
  id: string
  x: number
  y: number
  width: number
  height: number
  realWidth: number   // in feet
  realHeight: number  // in feet
  label: string
  materialId: string | null
  color: string
  rotation: number
}

interface CanvasState {
  sections: DeckSection[]
  gridEnabled: boolean
  snapToGrid: boolean
  gridSize: number    // pixels
  scaleX: number      // pixels per foot
  scaleY: number
}

interface DesignerCanvasProps {
  design: Design
  materials: Material[]
  onCostUpdate?: (cost: number) => void
}

// ── Constants ─────────────────────────────────────────────────

const CANVAS_WIDTH  = 900
const CANVAS_HEIGHT = 600
const DEFAULT_SCALE = 30  // 30px per foot  →  1ft = 30px

const MATERIAL_COLORS: Record<string, string> = {
  decking:    '#D4A574',
  composite:  '#8B6F47',
  pvc:        '#C8C8C8',
  wood:       '#A0522D',
  framing:    '#8FBC8F',
}

// ── Component ─────────────────────────────────────────────────

export function DesignerCanvas({ design, materials, onCostUpdate }: DesignerCanvasProps) {
  const stageRef = useRef<Konva.Stage | null>(null)
  const transformerRef = useRef<Konva.Transformer | null>(null)

  const [state, setState] = useState<CanvasState>({
    sections: (design.canvas_data?.sections as DeckSection[]) ?? [],
    gridEnabled: true,
    snapToGrid: true,
    gridSize: DEFAULT_SCALE,
    scaleX: DEFAULT_SCALE,
    scaleY: DEFAULT_SCALE,
  })

  const [selectedId, setSelectedId]       = useState<string | null>(null)
  const [isDirty, setIsDirty]             = useState(false)
  const [isSaving, setIsSaving]           = useState(false)
  const [dimensions, setDimensions]       = useState<DesignDimensions>(design.dimensions)

  const supabase = createClient()

  // Debounce save by 1.5s after last change
  const debouncedState = useDebounce(state, 1500)

  useEffect(() => {
    if (!isDirty) return
    saveDesign()
  }, [debouncedState])

  // ── Cost calculation ────────────────────────────────────────

  const calculateCost = useCallback(() => {
    let total = 0
    state.sections.forEach(section => {
      const mat = materials.find(m => m.id === section.materialId)
      if (!mat) return
      const area = section.realWidth * section.realHeight
      const pricePerSqft = mat.price_per_sqft ?? 0
      total += area * pricePerSqft
    })
    onCostUpdate?.(total)
    return total
  }, [state.sections, materials])

  useEffect(() => { calculateCost() }, [calculateCost])

  // ── Auto-save ───────────────────────────────────────────────

  async function saveDesign() {
    setIsSaving(true)
    try {
      await supabase.from('designs').update({
        canvas_data:   { sections: state.sections },
        dimensions,
        cost_estimate: calculateCost(),
        version:       design.version + 1,
      }).eq('id', design.id)
    } catch (err) {
      console.error('Auto-save failed:', err)
    } finally {
      setIsSaving(false)
      setIsDirty(false)
    }
  }

  // ── Section management ──────────────────────────────────────

  function addSection() {
    const section: DeckSection = {
      id:         crypto.randomUUID(),
      x:          50,
      y:          50,
      width:      DEFAULT_SCALE * 10,   // 10ft default
      height:     DEFAULT_SCALE * 8,    // 8ft default
      realWidth:  10,
      realHeight: 8,
      label:      `Section ${state.sections.length + 1}`,
      materialId: null,
      color:      '#D4A574',
      rotation:   0,
    }

    setState(prev => ({
      ...prev,
      sections: [...prev.sections, section]
    }))
    setSelectedId(section.id)
    setIsDirty(true)
  }

  function deleteSection(id: string) {
    setState(prev => ({ ...prev, sections: prev.sections.filter(s => s.id !== id) }))
    setSelectedId(null)
    setIsDirty(true)
  }

  function updateSection(id: string, updates: Partial<DeckSection>) {
    setState(prev => ({
      ...prev,
      sections: prev.sections.map(s => s.id === id ? { ...s, ...updates } : s)
    }))
    setIsDirty(true)
  }

  // ── Konva event handlers ────────────────────────────────────

  function handleStageClick(e: Konva.KonvaEventObject<MouseEvent>) {
    if (e.target === e.target.getStage()) setSelectedId(null)
  }

  function handleSectionDragEnd(e: Konva.KonvaEventObject<DragEvent>, id: string) {
    const node = e.target
    let x = node.x()
    let y = node.y()

    if (state.snapToGrid) {
      x = Math.round(x / state.gridSize) * state.gridSize
      y = Math.round(y / state.gridSize) * state.gridSize
      node.position({ x, y })
    }

    updateSection(id, { x, y })
  }

  function handleTransformEnd(e: Konva.KonvaEventObject<Event>, section: DeckSection) {
    const node = e.target
    const scaleX = node.scaleX()
    const scaleY = node.scaleY()
    node.scaleX(1)
    node.scaleY(1)

    const newWidth  = Math.round(node.width()  * scaleX)
    const newHeight = Math.round(node.height() * scaleY)

    updateSection(section.id, {
      x:          node.x(),
      y:          node.y(),
      width:      newWidth,
      height:     newHeight,
      realWidth:  Math.round(newWidth  / state.scaleX * 10) / 10,
      realHeight: Math.round(newHeight / state.scaleY * 10) / 10,
      rotation:   node.rotation(),
    })
  }

  // ── Grid rendering ──────────────────────────────────────────

  function renderGrid() {
    if (!state.gridEnabled) return null
    const lines = []
    const gs = state.gridSize

    for (let x = 0; x <= CANVAS_WIDTH; x += gs) {
      lines.push(<Line key={`v${x}`} points={[x, 0, x, CANVAS_HEIGHT]} stroke="#E5E7EB" strokeWidth={0.5} />)
    }
    for (let y = 0; y <= CANVAS_HEIGHT; y += gs) {
      lines.push(<Line key={`h${y}`} points={[0, y, CANVAS_WIDTH, y]} stroke="#E5E7EB" strokeWidth={0.5} />)
    }
    return lines
  }

  // ── Selected section details ────────────────────────────────

  const selectedSection = state.sections.find(s => s.id === selectedId) ?? null

  // ── Render ──────────────────────────────────────────────────

  return (
    <div className="flex h-full gap-4">
      {/* Canvas */}
      <div className="flex-1 overflow-hidden rounded-lg border bg-white dark:bg-zinc-900 shadow-sm">
        <div className="flex items-center justify-between border-b px-4 py-2 text-sm">
          <div className="flex items-center gap-3">
            <button
              onClick={addSection}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
            >
              + Add Section
            </button>
            {selectedSection && (
              <button
                onClick={() => deleteSection(selectedSection.id)}
                className="rounded-md border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
              >
                Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 text-muted-foreground text-xs">
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.gridEnabled}
                onChange={e => setState(prev => ({ ...prev, gridEnabled: e.target.checked }))}
                className="rounded"
              />
              Grid
            </label>
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.snapToGrid}
                onChange={e => setState(prev => ({ ...prev, snapToGrid: e.target.checked }))}
                className="rounded"
              />
              Snap
            </label>
            <span className={isSaving ? 'text-blue-500' : isDirty ? 'text-yellow-500' : 'text-green-500'}>
              {isSaving ? '⟳ Saving…' : isDirty ? '● Unsaved' : '✓ Saved'}
            </span>
          </div>
        </div>

        <Stage
          ref={stageRef}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          onClick={handleStageClick}
          className="overflow-auto"
        >
          {/* Grid layer */}
          <Layer>{renderGrid()}</Layer>

          {/* Sections layer */}
          <Layer>
            {state.sections.map(section => (
              <Group
                key={section.id}
                id={section.id}
                x={section.x}
                y={section.y}
                rotation={section.rotation}
                draggable
                onClick={() => setSelectedId(section.id)}
                onDragEnd={e => handleSectionDragEnd(e, section.id)}
                onTransformEnd={e => handleTransformEnd(e, section)}
              >
                <Rect
                  width={section.width}
                  height={section.height}
                  fill={section.color}
                  opacity={0.85}
                  stroke={selectedId === section.id ? '#3B82F6' : '#8B6914'}
                  strokeWidth={selectedId === section.id ? 2 : 1}
                  cornerRadius={4}
                />
                <Text
                  text={`${section.label}\n${section.realWidth}' × ${section.realHeight}'`}
                  fontSize={11}
                  fill="#4B3000"
                  width={section.width}
                  height={section.height}
                  align="center"
                  verticalAlign="middle"
                  padding={4}
                />
              </Group>
            ))}

            <Transformer
              ref={transformerRef}
              boundBoxFunc={(oldBox, newBox) => {
                if (newBox.width < 30 || newBox.height < 30) return oldBox
                return newBox
              }}
            />
          </Layer>
        </Stage>
      </div>

      {/* Properties panel */}
      <div className="w-64 shrink-0 space-y-4 overflow-y-auto rounded-lg border p-4 text-sm">
        {selectedSection ? (
          <>
            <h3 className="font-medium">Section Properties</h3>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Label</label>
              <input
                type="text"
                value={selectedSection.label}
                onChange={e => updateSection(selectedSection.id, { label: e.target.value })}
                className="w-full rounded border px-2 py-1 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Width (ft)</label>
                <input
                  type="number"
                  value={selectedSection.realWidth}
                  min={1}
                  onChange={e => {
                    const realWidth = parseFloat(e.target.value)
                    updateSection(selectedSection.id, {
                      realWidth,
                      width: realWidth * state.scaleX,
                    })
                  }}
                  className="w-full rounded border px-2 py-1 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Depth (ft)</label>
                <input
                  type="number"
                  value={selectedSection.realHeight}
                  min={1}
                  onChange={e => {
                    const realHeight = parseFloat(e.target.value)
                    updateSection(selectedSection.id, {
                      realHeight,
                      height: realHeight * state.scaleY,
                    })
                  }}
                  className="w-full rounded border px-2 py-1 text-sm"
                />
              </div>
            </div>

            <div className="rounded bg-muted px-3 py-2 text-xs">
              Area: <span className="font-medium">{(selectedSection.realWidth * selectedSection.realHeight).toFixed(1)} sq ft</span>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Material</label>
              <select
                value={selectedSection.materialId ?? ''}
                onChange={e => {
                  const mat = materials.find(m => m.id === e.target.value)
                  updateSection(selectedSection.id, {
                    materialId: e.target.value || null,
                    color: mat ? (MATERIAL_COLORS[mat.category] ?? '#D4A574') : '#D4A574',
                  })
                }}
                className="w-full rounded border px-2 py-1 text-sm"
              >
                <option value="">— None —</option>
                {materials.map(mat => (
                  <option key={mat.id} value={mat.id}>
                    {mat.name} ({mat.brand}) — ${mat.price_per_sqft}/sqft
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : (
          <div className="text-muted-foreground text-xs text-center pt-8">
            Click a section to edit its properties
          </div>
        )}

        {/* Cost summary */}
        <div className="border-t pt-4 mt-4 space-y-2">
          <h3 className="font-medium">Cost Estimate</h3>
          {state.sections.map(section => {
            const mat = materials.find(m => m.id === section.materialId)
            if (!mat) return null
            const area = section.realWidth * section.realHeight
            const cost = area * (mat.price_per_sqft ?? 0)
            return (
              <div key={section.id} className="flex justify-between text-xs text-muted-foreground">
                <span>{section.label}</span>
                <span>${cost.toFixed(0)}</span>
              </div>
            )
          })}
          <div className="flex justify-between font-semibold border-t pt-2 mt-2">
            <span>Materials total</span>
            <span>${calculateCost().toFixed(0)}</span>
          </div>
          <p className="text-xs text-muted-foreground">Excludes labor, permits &amp; hardware</p>
        </div>
      </div>
    </div>
  )
}

// ============================================================
// src/hooks/useDebounce.ts
// ============================================================
// export function useDebounce<T>(value: T, delay: number): T {
//   const [debouncedValue, setDebouncedValue] = useState(value)
//   useEffect(() => {
//     const timer = setTimeout(() => setDebouncedValue(value), delay)
//     return () => clearTimeout(timer)
//   }, [value, delay])
//   return debouncedValue
// }
